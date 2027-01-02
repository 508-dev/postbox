import { fixtureAdmin, ownerSession } from './session.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createApp } from '../server.mjs';
import { issueKey } from '../ai-access.mjs';

const config = {
  instanceId: 'fictional-instance',
  brands: [
    { id: 'tide', name: 'Tide Atlas', timezone: 'America/Los_Angeles', buffer: { threads: 'fixture-target' } },
    { id: 'fern', name: 'Fern & Fold', timezone: 'Europe/London', overview: false },
  ],
  users: ['owner', 'editor', 'agent', 'reader'].map(role => ({
    role, name: role, brandIds: ['tide'], tokenHash: createHash('sha256').update(role).digest('hex'),
  })),
};

async function fixture(t, sendBuffer, discover, appOptions = {}) {
  const path = await mkdtemp(join(tmpdir(), 'editorial-http-'));
  const dbPath = join(path, 'test.sqlite');
  let at = '2026-03-08T07:30:00.000Z';
  let app, base, session;
  const local = appOptions.config ?? structuredClone(config);
  const admin = fixtureAdmin(local, appOptions.admin);

  async function stop() {
    if (!app) return;
    await new Promise((resolve, reject) => app.server.close(error => error ? reject(error) : resolve()));
    await app.close();
    app = undefined;
  }

  async function start() {
    app = await createApp({ dbPath, clock: () => new Date(at), sendBuffer, discover, ...appOptions, config: local, admin });
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    session = undefined;
    base = `http://127.0.0.1:${app.server.address().port}`;
  }

  t.after(async () => {
    try { await stop(); } finally { await rm(path, { recursive: true, force: true }); }
  });
  await start();

  async function api(path, { role = 'owner', body, status = 200 } = {}) {
    if (role === 'owner' && admin.claimed() && !session) session = await ownerSession(base, local.users[0].login ? undefined : 'owner');
    const response = await fetch(`${base}/api/v1/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(role === 'owner' ? session : { authorization: `Bearer ${role}` }), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const data = await response.json();
    if (Array.isArray(status)) assert.ok(status.includes(response.status), JSON.stringify(data));
    else assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }

  const idea = async (body = {}, role) => (await api('ideas', {
    body: { brandId: 'tide', title: 'A fictional topic', ...body }, role, status: 201,
  })).idea;
  const draft = async (idea, role, channel = 'threads') => (await api('drafts', {
    body: { ideaId: idea.id, channel, text: 'A fictional draft' }, role, status: 201,
  })).draft;
  const act = async (draft, action, body = {}, options = {}) => {
    const result = await api(`drafts/${draft.id}/${action}`, { body: { version: draft.version, ...body }, ...options });
    return result.draft ?? result.error;
  };
  async function approved(item, channel) {
    const review = await act(await draft(item ?? await idea(), undefined, channel), 'submit');
    return act(review, 'approve');
  }
  async function scheduled(item) {
    return act(await approved(item), 'schedule', { scheduledAt: '2026-03-09T06:30:00Z' });
  }
  const getMetrics = key => fetch(base + '/metrics', { headers: { authorization: 'Bearer ' + key } });
  return { api, getMetrics, idea, draft, act, approved, scheduled, setTime: value => { session = undefined; at = value; }, start, stop, dbPath };
}

test('keeps the API locked until setup and reads new owner and brand settings immediately', async t => {
  const pending = { instanceId: 'fictional-pending', brands: [], users: [] };
  const admin = {
    claimed: () => pending.users.length > 0,
    setup({ code, id, name, timezone }, HttpError) {
      if (code !== 'fixture-code') throw new HttpError(403, 'invalid_code', 'Invalid setup code.');
      pending.brands.push({ id, name, timezone });
      pending.users.push(config.users[0]);
      return { token: 'owner' };
    },
    saveBrand({ id, name, timezone }) {
      const brand = { id, name, timezone };
      pending.brands.push(brand);
      return { brand };
    },
  };
  const { api } = await fixture(t, undefined, undefined, { config: pending, admin });
  assert.deepEqual(await api('health', { role: 'anonymous' }), { ok: true });
  assert.deepEqual(await api('setup/status', { role: 'anonymous' }), { required: true });
  await api('state', { status: 403 });
  const body = { code: 'fixture-code', id: 'garden', name: 'Fictional Garden', timezone: 'UTC' };
  await api('setup', { role: 'anonymous', body: { ...body, code: 'wrong' }, status: 403 });
  assert.deepEqual(await api('setup', { role: 'anonymous', body }), { token: 'owner' });
  await api('setup', { role: 'anonymous', body, status: 409 });
  assert.equal((await api('setup/status', { role: 'anonymous' })).ownerSetup, true);
  await api('state', { role: 'anonymous', status: 401 });
  const brand = { id: 'studio', name: 'Fictional Studio', timezone: 'Asia/Tokyo' };
  assert.deepEqual(await api('brands', { body: brand }), { brand });
  const state = await api('state');
  assert.equal(state.settingsEnabled, true);
  assert.deepEqual(state.brands.map(({ id, timezone }) => ({ id, timezone })), [
    { id: 'garden', timezone: 'UTC' }, { id: 'studio', timezone: 'Asia/Tokyo' },
  ]);
  await api('federation', { role: 'anonymous', status: 401 });
});

test('scopes IDs, actions, summaries, activity, and automation', async t => {
  const { api, idea, draft, act } = await fixture(t);
  await api('state', { role: 'unknown', status: 401 });
  await api('state', { role: 'reader', status: 403 });
  const hidden = await idea({ brandId: 'fern' });
  const hiddenDraft = await draft(hidden);
  await api('drafts', { role: 'editor', body: { ideaId: hidden.id, channel: 'threads', text: 'Draft' }, status: 404 });
  await act(hiddenDraft, 'edit', { text: 'Attempt' }, { role: 'editor', status: 404 });
  const visible = await draft(await idea({}, 'agent'), 'agent');
  assert.deepEqual(visible.allowedActions, []);
  await act(visible, 'submit', {}, { role: 'agent', status: 403 });
  const review = await act(visible, 'submit', {}, { role: 'editor' });
  await act(review, 'approve', {}, { role: 'editor', status: 403 });
  const state = await api('state', { role: 'editor' });
  assert.deepEqual(state.brands.map(brand => brand.id), ['tide']);
  assert.deepEqual(state.drafts.map(draft => draft.id), [visible.id]);
  assert.ok(state.activity.every(event => event.draftId === visible.id));
  assert.deepEqual((await api('summary', { role: 'reader' })).brands, [
    { id: 'tide', name: 'Tide Atlas', due: 0, review: 1, gaps: 7, uncertain: 0 },
  ]);
});

test('checks revisions and follows review, schedule, edit and handoff transitions', async t => {
  const { api, idea, draft, act } = await fixture(t);
  const original = await draft(await idea());
  const review = await act(original, 'submit');
  assert.equal((await act(original, 'edit', { text: 'Stale' }, { status: 409 })).code, 'revision_conflict');
  const changes = await act(review, 'request_changes', { note: 'Shorten the opening.' });
  assert.equal(changes.note, 'Shorten the opening.');
  const approved = await act(await act(changes, 'submit'), 'approve');
  const scheduled = await act(approved, 'schedule', { scheduledAt: '2026-03-09T06:30:00Z' });
  await act(scheduled, 'edit', { text: 'Forbidden' }, { role: 'editor', status: 403 });
  const rescheduled = await act(scheduled, 'schedule', { scheduledAt: '2026-03-09T07:30:00Z' });
  const edited = await act(rescheduled, 'edit', { text: 'New text' });
  assert.equal(edited.status, 'draft');
  assert.equal(edited.scheduledAt, null);
  const approvedAgain = await act(await act(edited, 'submit'), 'approve');
  const next = await act(approvedAgain, 'schedule', { scheduledAt: '2026-03-09T07:30:00Z' });
  const result = await act(next, 'handoff');
  assert.equal(result.status, 'handed_off');
  assert.deepEqual(result.allowedActions, []);
  assert.equal((await api('state')).activity[0].action, 'handoff');
});

test('deduplicates per brand, validates input, and derives expiry and DST-aware gaps', async t => {
  const { api, idea, draft, act, scheduled, setTime, start, stop } = await fixture(t);
  const manual = await idea({ body: null, source: null, externalId: null, expiresAt: null });
  for (const field of ['body', 'source', 'externalId', 'expiresAt']) assert.equal(manual[field], null);
  const event = { source: 'fixture', externalId: 'event', expiresAt: '2026-03-09T07:00:00Z' };
  await api('ideas', { body: { brandId: 'tide', title: 'An event', ...event, externalId: 'event\u0000suffix' }, status: 400 });
  const item = await idea(event);
  assert.notEqual((await idea({ ...event, brandId: 'fern' })).id, item.id);
  await api('drafts', { body: { ideaId: item.id, channel: 'threads', text: 'Prefix\u0000Suffix' }, status: 400 });
  const slot = await scheduled(item);
  assert.equal(slot.scheduledDate, '2026-03-08');
  await act(slot, 'schedule', { scheduledAt: event.expiresAt }, { status: 400 });
  const state = await api('state');
  const tideGaps = state.gaps.filter(gap => gap.brandId === 'tide').map(gap => gap.date);
  assert.deepEqual(tideGaps, ['2026-03-07', '2026-03-09', '2026-03-10', '2026-03-11', '2026-03-12', '2026-03-13']);
  setTime('2026-03-09T06:45:00.000Z');
  assert.equal((await api('summary')).brands[0].due, 1);
  setTime('2026-03-09T07:00:00.000Z');
  await stop();
  await start();
  const repeat = await api('ideas', { body: { brandId: 'tide', title: 'Changed title', ...event } });
  assert.equal(repeat.duplicate, true);
  assert.equal(repeat.idea.id, item.id);
  assert.equal(repeat.idea.title, item.title);
  assert.equal(repeat.idea.expired, true);
  await api('drafts', { body: { ideaId: item.id, channel: 'linkedin', text: 'Expired' }, status: 409 });
  await act(slot, 'handoff', {}, { status: 403 });
  assert.equal((await api('summary')).brands[0].due, 0);
  assert.equal((await act(slot, 'archive')).status, 'archived');
});

test('omits Buffer capability without a token and reserves delivery before provider IO', async t => {
  const previousToken = process.env.BUFFER_TOKEN;
  delete process.env.BUFFER_TOKEN;
  t.after(() => {
    if (previousToken === undefined) delete process.env.BUFFER_TOKEN;
    else process.env.BUFFER_TOKEN = previousToken;
  });
  const entered = Promise.withResolvers();
  const deliver = Promise.withResolvers();
  let calls = 0;
  const { api, scheduled, act, dbPath } = await fixture(t, async ({ channelId }) => {
    calls++;
    entered.resolve(channelId);
    return deliver.promise;
  });
  const slot = await scheduled();
  const before = await api('state');
  assert.deepEqual(before.brands[0].bufferChannels, []);
  assert.ok(!before.drafts[0].allowedActions.includes('buffer'));
  await act(slot, 'buffer', {}, { status: 403 });
  assert.equal(calls, 0);

  process.env.BUFFER_TOKEN = 'fictional-test-token';
  const delivery = api(`drafts/${slot.id}/buffer`, { body: { version: slot.version } });
  try {
    assert.equal(await Promise.race([entered.promise, delivery]), 'fixture-target');
    const sending = (await api('state')).drafts[0];
    assert.equal(sending.status, 'sending');
    assert.deepEqual(sending.allowedActions, []);
    assert.equal((await api('summary')).brands[0].gaps, 6);
    await act(slot, 'buffer', {}, { status: 409 });
    await act(sending, 'edit', { text: 'In flight' }, { status: 403 });

    // Take a database copy while the send is pending to model process loss.
    const observer = new DatabaseSync(dbPath);
    const recoveredPath = join(dbPath, '..', 'recovered.sqlite');
    try {
      observer.prepare('VACUUM INTO ?').run(recoveredPath);
    } finally {
      observer.close();
    }
    const recovered = await createApp({ dbPath: recoveredPath, config });
    try {
      const reader = new DatabaseSync(recoveredPath);
      try {
        const row = reader.prepare('SELECT status, version FROM drafts WHERE id = ?').get(slot.id);
        assert.equal(row.status, 'uncertain');
        assert.equal(row.version, sending.version + 1);
      } finally {
        reader.close();
      }
    } finally {
      await recovered.close();
    }
  } finally {
    deliver.resolve({ status: 'uncertain', message: 'Check Buffer before retrying.' });
    await delivery;
  }

  const { draft: uncertain, message } = await delivery;
  assert.equal(message, 'Check Buffer before retrying.');
  assert.equal((await api('summary')).brands[0].gaps, 6);
  assert.equal(uncertain.status, 'uncertain');
  await act(uncertain, 'buffer', {}, { status: 403 });
  assert.equal(calls, 1);
  assert.equal((await act(uncertain, 'resolve', { found: false })).status, 'scheduled');
  assert.equal((await api('state')).activity[0].action, 'resolve_absent');
});

test('returns to scheduled on explicit rejection and records a successful Buffer draft', async t => {
  const previousToken = process.env.BUFFER_TOKEN;
  process.env.BUFFER_TOKEN = 'fictional-test-token';
  t.after(() => {
    if (previousToken === undefined) delete process.env.BUFFER_TOKEN;
    else process.env.BUFFER_TOKEN = previousToken;
  });
  let sent = false;
  const { api, scheduled, act } = await fixture(t, async () => {
    if (sent) return { status: 'success', id: 'fictional-draft-id' };
    sent = true;
    return { status: 'rejected', message: 'Fixture rejection' };
  });
  const slot = await scheduled();
  const { draft: rejected, message } = await api(`drafts/${slot.id}/buffer`, { body: { version: slot.version } });
  assert.equal(message, 'Fixture rejection');
  assert.equal(rejected.status, 'scheduled');
  const completed = await act(rejected, 'buffer');
  assert.equal(completed.status, 'buffer_draft');
  assert.equal(completed.bufferId, 'fictional-draft-id');
  assert.deepEqual(completed.allowedActions, []);
  const state = await api('state');
  assert.deepEqual(state.brands[0].bufferChannels, ['threads']);
  assert.ok(!JSON.stringify(state).includes('fixture-target'));
});

test('keeps completed handoffs on the agenda and allows reconciliation after expiry', async t => {
  const previousToken = process.env.BUFFER_TOKEN;
  process.env.BUFFER_TOKEN = 'fictional-test-token';
  t.after(() => {
    if (previousToken === undefined) delete process.env.BUFFER_TOKEN;
    else process.env.BUFFER_TOKEN = previousToken;
  });
  const { api, idea, scheduled, act, setTime } = await fixture(t, async () => {
    throw new Error('Internal fixture error');
  });
  const event = await idea({ expiresAt: '2026-03-09T06:45:00Z' });
  const pending = await scheduled(event);
  const { draft: uncertain, message } = await api(`drafts/${pending.id}/buffer`, { body: { version: pending.version } });
  assert.equal(message, 'Buffer did not confirm the draft outcome. Check Buffer before retrying.');
  assert.equal(uncertain.status, 'uncertain');

  setTime('2026-03-09T06:45:00.000Z');
  const state = await api('state');
  const isGap = gap => gap.brandId === 'tide' && gap.date === pending.scheduledDate;
  assert.ok(state.gaps.some(isGap));
  assert.deepEqual(state.drafts.find(draft => draft.id === uncertain.id).allowedActions, ['resolve']);
  const found = await act(uncertain, 'resolve', { found: true });
  assert.equal(found.status, 'buffer_draft');
  assert.equal(found.expired, true);
  const resolved = await api('state');
  assert.equal(resolved.activity[0].action, 'resolve_found');
  assert.ok(!resolved.gaps.some(isGap));
});

test('reports overview preferences and keeps the newest 50 activity events per authorized brand', async t => {
  const { api, idea, draft } = await fixture(t);
  const fernDraft = await draft(await idea({ brandId: 'fern' }));
  const tideIdea = await idea();
  const oldest = await draft(tideIdea);
  await Promise.all(Array.from({ length: 50 }, () => draft(tideIdea)));

  const owner = await api('state');
  assert.deepEqual(owner.brands.map(({ id, overview }) => ({ id, overview })), [
    { id: 'tide', overview: true }, { id: 'fern', overview: false },
  ]);
  assert.equal(owner.activity.length, 51);
  assert.equal(owner.activity.at(-1).draftId, fernDraft.id);
  assert.ok(owner.activity.every(event => event.draftId !== oldest.id));
  assert.deepEqual((await api('state', { role: 'editor' })).activity, owner.activity.slice(0, 50));
  assert.deepEqual((await api('summary')).brands.map(({ id }) => id), ['tide', 'fern']);
});

test('catalog writes require an owner and state exposes account data only to the owner', async t => {
  const { api } = await fixture(t);
  const accountPaths = ['accounts', 'accounts/fixture/discover', 'accounts/fixture/archive'];
  const channelPaths = ['channels', 'channels/fixture/archive'];
  for (const role of ['editor', 'agent', 'reader']) {
    for (const path of [...accountPaths, ...channelPaths]) {
      await api(path, { role, body: {}, status: 403 });
    }
  }
  const owner = await api('state');
  assert.ok(Array.isArray(owner.accounts));
  assert.ok(owner.networks.some(network => network.id === 'bluesky'));
  assert.ok(owner.brands[0].channels.some(channel => channel.id === 'threads'));
  assert.equal(Object.hasOwn(await api('state', { role: 'editor' }), 'accounts'), false);
  assert.equal(Object.hasOwn(await api('summary'), 'accounts'), false);
});

function useTestToken(t, name, token) {
  const previous = process.env[name];
  process.env[name] = token;
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

test('enforces channel limits on approval and send while allowing drafts over the limit', async t => {
  useTestToken(t, 'BUFFER_TOKEN', 'fictional-legacy-token');
  let calls = 0;
  const { api, idea, act, approved, dbPath } = await fixture(t, async () => {
    calls++;
    return { status: 'success', id: 'fixture-draft' };
  });
  const item = await idea();
  const state = await api('state');
  const channel = state.brands[0].channels.find(channel => channel.id === 'threads');
  assert.equal(channel.unit, 'UTF-16 units');
  assert.equal(state.brands[1].channels.find(c => c.id === 'threads').unit, 'bytes');
  const overLimit = 'x'.repeat(channel.limit - 2) + '💡 ';
  const { draft: created } = await api('drafts', {
    status: 201, body: { ideaId: item.id, channel: channel.id, text: overLimit },
  });
  assert.equal(created.text, overLimit);
  const review = await act(created, 'submit');
  assert.equal((await act(review, 'approve', {}, { status: 400 })).code, 'channel_limit_exceeded');

  const ready = await approved(item);
  // Model an older approved draft whose text predates the current limit.
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare('UPDATE drafts SET text = ? WHERE id = ?').run(overLimit, ready.id);
  } finally {
    db.close();
  }
  assert.equal((await act(ready, 'buffer', {}, { status: 400 })).code, 'channel_limit_exceeded');
  assert.equal(calls, 0);
  assert.equal((await api('state')).drafts.find(draft => draft.id === ready.id).version, ready.version);
  await api('drafts', { status: 400, body: { ideaId: item.id, channel: 'x', text: 'Draft' } });
});

test('hands off an unscheduled approved draft using its account token and reconciles back to approved', async t => {
  useTestToken(t, 'BUFFER_TOKEN', 'fictional-legacy-token');
  useTestToken(t, 'POSTBOX_BUFFER_TEST_ACCOUNT', 'fictional-account-token');
  const requests = [];
  const outcomes = [
    { status: 'rejected', message: 'Rejected fixture' },
    { status: 'uncertain', message: 'Uncertain fixture' },
    { status: 'success', id: 'fixture-buffer-draft' },
  ];
  const target = { id: 'fictional-target', name: 'Fictional target', network: 'threads' };
  const { api, idea, approved, act } = await fixture(t, async request => {
    requests.push(request);
    return outcomes.shift();
  }, async () => [target]);
  await api('accounts', {
    body: { id: 'test-account', name: 'Fixture account', provider: 'buffer', plan: 'free', remoteId: 'fictional-organization' },
  });
  await api('accounts/test-account/discover', { body: {} });
  const { channel } = await api('channels', {
    body: { brandId: 'tide', name: 'Fixture destination', network: 'threads', accountId: 'test-account', targetId: target.id },
  });
  const ready = await approved(undefined, channel.id);
  assert.equal(ready.scheduledAt, null);
  assert.ok(ready.allowedActions.includes('buffer'));
  await act(ready, 'buffer', {}, { role: 'editor', status: 403 });

  const rejected = await api(`drafts/${ready.id}/buffer`, { body: { version: ready.version } });
  assert.equal(rejected.draft.status, 'approved');
  assert.equal(rejected.message, 'Rejected fixture');
  assert.equal((await api('state')).activity[0].action, 'buffer_rejected');
  const uncertain = await act(rejected.draft, 'buffer');
  assert.equal(uncertain.status, 'uncertain');
  await act(uncertain, 'buffer', {}, { status: 403 });
  const absent = await act(uncertain, 'resolve', { found: false });
  assert.equal(absent.status, 'approved');
  assert.equal(absent.scheduledAt, null);
  const completed = await act(absent, 'buffer');
  assert.equal(completed.status, 'buffer_draft');
  assert.equal(completed.bufferId, 'fixture-buffer-draft');
  assert.equal(completed.scheduledAt, null);
  assert.deepEqual(requests, Array.from({ length: 3 }, () => ({
    token: 'fictional-account-token', channelId: target.id, network: 'threads', text: ready.text,
  })));

  const pending = await approved(undefined, channel.id);
  await api(`channels/${channel.id}/archive`, { body: {} });
  const state = await api('state');
  assert.equal(state.brands[0].channels.find(entry => entry.id === channel.id).archived, true);
  assert.ok(!state.drafts.find(draft => draft.id === pending.id).allowedActions.includes('buffer'));
  await act(pending, 'buffer', {}, { status: 403 });
  await api('drafts', { status: 400, body: { ideaId: (await idea()).id, channel: channel.id, text: 'Draft' } });
  assert.equal(requests.length, 3);
});

test('applies both the Bluesky grapheme and UTF-8 byte caps', async t => {
  const { api, idea, act } = await fixture(t);
  const { channel } = await api('channels', { body: { brandId: 'tide', name: 'Fictional Bluesky', network: 'bluesky' } });
  const item = await idea();
  const reviewText = async text => {
    const { draft } = await api('drafts', { status: 201, body: { ideaId: item.id, channel: channel.id, text } });
    return act(draft, 'submit');
  };

  const tooManyGraphemes = await reviewText('x'.repeat(301));
  const graphemeError = await act(tooManyGraphemes, 'approve', {}, { status: 400 });
  assert.match(graphemeError.message, /300 graphemes/);

  const byteLimit = 'é' + '\u0301'.repeat(1499);
  const tooManyBytes = await reviewText(byteLimit + '\u0301');
  const byteError = await act(tooManyBytes, 'approve', {}, { status: 400 });
  assert.match(byteError.message, /3000 bytes/);

  assert.equal((await act(await reviewText(byteLimit), 'approve')).status, 'approved');
  assert.equal((await act(await reviewText('x'.repeat(300)), 'approve')).status, 'approved');
});

test('weighted links determine approval and Buffer eligibility without altering the submitted text', async t => {
  useTestToken(t, 'POSTBOX_BUFFER_LINKS', 'mock-profile');
  const deliveries = [];
  const targets = ['linkedin', 'bluesky'].map(network => ({ id: network, network, name: network }));
  const { api, idea, act } = await fixture(t, async request => {
    deliveries.push(request.text);
    return { status: 'success', id: 'saved' };
  }, async () => targets);
  await api('accounts', { body: {
    id: 'links', name: 'Press desk', provider: 'buffer', plan: 'free', remoteId: 'link-org',
  } });
  await api('accounts/links/discover', { body: {} });
  const item = await idea();
  for (const { network } of targets) {
    const { channel } = await api('channels', { body: {
      brandId: 'tide', name: 'Desk ' + network, network, accountId: 'links', targetId: network, limit: 50,
    } });
    const url = 'https://press.example/travel/guides/north-coast?lang=en';
    const weight = network === 'linkedin' ? 24 : 'press.example'.length + 16;
    const text = 'a'.repeat(49 - weight) + ' ' + url;
    const review = async copy => {
      const { draft } = await api('drafts', { status: 201, body: {
        ideaId: item.id, channel: channel.id, text: copy,
      } });
      return act(draft, 'submit');
    };
    const tooLong = await review('!' + text);
    assert.equal((await act(tooLong, 'approve', {}, { status: 400 })).code, 'channel_limit_exceeded');
    const approved = await act(await review(text), 'approve');
    assert.equal((await act(approved, 'buffer')).status, 'buffer_draft');
    assert.equal(deliveries.at(-1), text);
  }
  assert.equal(deliveries.length, 2);
});

test('publishes a due native draft only after explicit owner confirmation and reconciles uncertainty', async t => {
  useTestToken(t, 'POSTBOX_ENABLE_PUBLISH', '1');
  useTestToken(t, 'POSTBOX_INSTAGRAM_TEST_NATIVE', 'fixture-native-token');
  const target = { id: '12345', name: 'Fictional profile', network: 'instagram' };
  const entered = Promise.withResolvers();
  const complete = Promise.withResolvers();
  const uncertainMessage = 'Meta did not confirm publication. Check the destination before trying again.';
  const rejectedMessage = 'Meta did not accept the publish request. Check the account, permissions and post.';
  const rejectedFallback = 'The provider rejected the post. Check the channel settings and draft.';
  const uncertainFallback = 'The provider did not confirm publication. Check the account before retrying.';
  const outcomes = [
    { status: 'rejected', message: rejectedMessage },
    { status: 'rejected', message: uncertainMessage },
    { status: 'rejected', message: 'Raw error with fixture-native-token' },
    { status: 'rejected', message: { detail: rejectedMessage } },
    { status: 'rejected' },
    { status: 'unknown', message: uncertainMessage },
    { status: 'success', id: 'fixture-post-id' },
  ];
  let calls = 0;
  const { api, idea, act, setTime, dbPath } = await fixture(t, undefined, async () => [target], {
    publish: async request => {
      calls++;
      if (calls === 1) {
        entered.resolve(request);
        return complete.promise;
      }
      return outcomes.shift();
    },
  });

  await api('accounts', { body: {
    id: 'test-native', name: 'Fixture account', provider: 'instagram', remoteId: target.id,
  } });
  await api('accounts/test-native/discover', { body: {} });
  const { channel } = await api('channels', { body: {
    brandId: 'tide', name: 'Fixture destination', network: 'instagram', accountId: 'test-native', targetId: target.id,
  } });
  const item = await idea();
  const body = { ideaId: item.id, channel: channel.id, text: 'A fictional caption' };
  for (const imageUrl of [
    'http://example.com/photo.jpg',
    'https://127.0.0.1/photo.jpg',
    'https://user@example.com/photo.jpg',
    'https://example.com/photo.jpg#preview',
    'https://example.com/photo.jpg#',
  ]) {
    await api('drafts', { status: 400, body: { ...body, imageUrl } });
  }
  const { draft: draftRow } = await api('drafts', { status: 201, body });
  const review = await act(draftRow, 'submit');
  await act(review, 'approve', {}, { status: 400 });
  const imageUrl = 'https://example.com/photo?format=jpg';
  const edited = await act(review, 'edit', { text: body.text, imageUrl });
  assert.equal(edited.status, 'draft');
  assert.equal(edited.imageUrl, imageUrl);
  const ready = await act(await act(edited, 'submit'), 'approve');
  const scheduledAt = '2026-03-09T06:30:00.000Z';
  const originalSlot = await act(ready, 'schedule', { scheduledAt });
  const replacementUrl = 'https://example.com/replacement?format=jpg';
  await act(originalSlot, 'edit', { text: body.text, imageUrl: replacementUrl + '#preview' }, { status: 400 });
  const revised = await act(originalSlot, 'edit', { text: body.text, imageUrl: replacementUrl });
  assert.equal(revised.text, originalSlot.text);
  assert.equal(revised.imageUrl, replacementUrl);
  assert.equal(revised.status, 'draft');
  assert.equal(revised.scheduledAt, null);
  await act(revised, 'publish', { confirm: true }, { status: 403 });
  const revisedReview = await act(revised, 'submit');
  await act(revisedReview, 'publish', { confirm: true }, { status: 403 });
  const reapproved = await act(revisedReview, 'approve');
  assert.ok(reapproved.allowedActions.includes('publish'));
  const slot = await act(reapproved, 'schedule', { scheduledAt });
  await act(slot, 'publish', { confirm: true }, { status: 403 });
  setTime(scheduledAt);
  await act(slot, 'publish', { confirm: true }, { role: 'editor', status: 403 });
  await act(slot, 'publish', { confirm: 'true' }, { status: 400 });
  process.env.POSTBOX_ENABLE_PUBLISH = '0';
  await act(slot, 'publish', { confirm: true }, { status: 403 });
  process.env.POSTBOX_ENABLE_PUBLISH = '1';
  assert.equal(calls, 0);

  const publishDraft = draft => api(`drafts/${draft.id}/publish`, { body: { version: draft.version, confirm: true } });
  const pending = publishDraft(slot);
  try {
    const request = await Promise.race([entered.promise, pending]);
    assert.equal(request.imageUrl, replacementUrl);
    assert.equal(request.draftId, slot.id);
    assert.equal(request.version, slot.version + 1);
    const publishing = (await api('state')).drafts[0];
    assert.equal(publishing.status, 'publishing');
    assert.deepEqual(publishing.allowedActions, []);
    await act(slot, 'publish', { confirm: true }, { status: 409 });

    const observer = new DatabaseSync(dbPath);
    const recoveredPath = join(dbPath, '..', 'native-recovered.sqlite');
    try {
      observer.prepare('VACUUM INTO ?').run(recoveredPath);
    } finally {
      observer.close();
    }
    const recovered = await createApp({ dbPath: recoveredPath, config });
    try {
      const reader = new DatabaseSync(recoveredPath);
      try {
        const row = reader.prepare('SELECT status, version FROM drafts WHERE id = ?').get(slot.id);
        assert.equal(row.status, 'publish_uncertain');
        assert.equal(row.version, publishing.version + 1);
      } finally {
        reader.close();
      }
    } finally {
      await recovered.close();
    }
  } finally {
    complete.resolve({ status: 'uncertain', message: uncertainMessage });
    await pending;
  }

  const { draft: uncertain, message } = await pending;
  assert.equal(message, uncertainMessage);
  assert.equal(uncertain.status, 'publish_uncertain');
  assert.equal((await api('summary')).brands[0].uncertain, 1);
  const restored = await act(uncertain, 'resolve', { found: false });
  assert.equal(restored.status, 'scheduled');
  let retry = restored;
  for (const expected of [rejectedMessage, rejectedFallback, rejectedFallback, rejectedFallback, rejectedFallback]) {
    const response = await publishDraft(retry);
    assert.equal(response.message, expected);
    assert.equal(response.draft.status, 'scheduled');
    retry = response.draft;
  }
  const unknown = await publishDraft(retry);
  assert.equal(unknown.message, uncertainFallback);
  assert.equal(unknown.draft.status, 'publish_uncertain');
  retry = await act(unknown.draft, 'resolve', { found: false });
  const published = await act(retry, 'publish', { confirm: true });
  assert.equal(published.status, 'published');
  assert.equal(published.postId, 'fixture-post-id');
  assert.deepEqual(published.publication, { status: 'sent', url: null, sentAt: published.updatedAt });
  assert.equal(published.bufferId, null);
  assert.deepEqual(published.allowedActions, []);
  assert.equal((await api('summary')).brands[0].uncertain, 0);
  assert.equal((await api('state')).activity[0].action, 'published');
  assert.equal(calls, 8);
});

test('only owners can configure or run inference, which cannot mutate drafts', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'postbox-inference-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let calls = 0;
  const { api, approved, stop, start } = await fixture(t, undefined, undefined, {
    dataDir, admin: { claimed: () => true },
    inferenceFetch: async () => {
      calls++;
      return Response.json({ choices: [{ message: { content: 'A shorter invitation.' } }] });
    },
  });
  const before = await approved();
  const profile = { name: 'Coastal studio', provider: 'openai', apiKey: 'test-only-credential', textModel: 'mock-copy' };
  const saved = await api('inference/save', { body: profile });
  assert.ok(!JSON.stringify(saved).includes(profile.apiKey));
  const { id } = saved.profiles[0];
  await stop();
  await start();
  const state = await api('state');
  assert.deepEqual(state.inference, saved);
  assert.ok(!JSON.stringify(state).includes(profile.apiKey));
  assert.ok(!('inference' in await api('summary')));
  const generation = { id, prompt: 'Shorten', kind: 'text', text: before.text };
  for (const role of ['agent', 'reader', 'editor']) {
    if (role !== 'reader') assert.ok(!('inference' in await api('state', { role })));
    for (const [path, body] of [['save', profile], ['remove', { id }], ['generate', generation]]) {
      await api('inference/' + path, { role, body, status: 403 });
    }
  }
  const oversized = 'a'.repeat(65536);
  await api('inference/save', { body: { ...profile, extra: oversized }, status: 413 });
  await api('inference/generate', { body: { ...generation, kind: 'image', image: oversized }, status: 400 });
  assert.equal(calls, 0);
  assert.deepEqual(await api('inference/generate', { body: generation }), { text: 'A shorter invitation.' });
  assert.equal(calls, 1);
  assert.deepEqual((await api('state')).drafts, state.drafts);
  assert.deepEqual((await api('inference/remove', { body: { id } })).profiles, []);
  await api('inference/generate', { body: generation, status: 404 });
});

test('only local people can report typed browser failures, and 4xx responses stay local', async t => {
  const events = [];
  const { api } = await fixture(t, undefined, undefined, {
    admin: { claimed: () => true, saveBrand() { throw new Error('private'); } },
    reporter: { browser: (...args) => events.push(args), server: (_, status) => events.push(status) },
  });
  const body = { kind: 'rejection' };
  assert.equal((await api('state')).reportBrowserErrors, true);
  assert.equal((await api('state', { role: 'agent' })).reportBrowserErrors, undefined);
  await api('client-errors', { body, role: 'agent', status: 404 });
  await api('client-errors', { body, role: 'reader', status: 403 });
  await api('client-errors', { body, role: 'unknown', status: 401 });
  await api('client-errors', { body: { ...body, message: 'private' }, status: 400 });
  await api('client-errors', { body: { kind: 'error', file: 'private.js', line: 1, column: 1 }, status: 400 });
  await api('client-errors', { body: { message: 'x'.repeat(257) }, status: 413 });
  await api('client-errors', { body, role: 'editor' });
  assert.doesNotMatch(JSON.stringify(await api('brands', { body: {}, status: 500 })), /private/);
  assert.deepEqual(events, [['rejection', []], 500]);
});

test('operations are owner-only and metrics have a separate, explicit scrape token', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'postbox-ops-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const metricsToken = 'test-monitoring-token'.repeat(2);
  const { api, getMetrics } = await fixture(t, undefined, undefined, {
    dataDir, admin: { claimed: () => true }, monitoring: { manual: true, settings: { metricsToken } },
  });
  for (const role of ['agent', 'editor', 'reader']) {
    await api('operations', { role, status: 403 });
    await api('operations', { role, body: { action: 'trace', value: 'off' }, status: 403 });
    await api('operations', { role, body: { action: 'save_posthog', revision: null, region: 'us', token: 'phc_' + 'fake'.repeat(6) }, status: 403 });
  }
  assert.equal((await api('operations')).metrics, true);
  assert.equal((await getMetrics('owner')).status, 401);
  const response = await getMetrics(metricsToken);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /postbox_alerts 2/);
});

test('only new milestones reach the project after explicit opt-in', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'postbox-milestones-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const requests = [];
  const { api, idea, draft, stop, start } = await fixture(t, undefined, undefined, {
    dataDir, admin: { claimed: () => true },
    monitoring: { manual: true, send: async req => { requests.push(req); return true; } },
  });
  const token = 'phc_' + 'synthetic'.repeat(4);
  const saved = await api('operations', { body: { action: 'save_posthog', revision: null, region: 'us', token } });
  assert.ok(!JSON.stringify(saved).includes(token));
  const item = await idea();
  assert.equal(requests.length, 0);
  await api('operations', { body: { action: 'analytics', revision: saved.posthog.revision, value: true } });
  await stop();
  await start();
  await draft(item);
  assert.equal(requests.length, 1);
  assert.equal(JSON.parse(requests[0].body).event, 'draft_created');
  assert.doesNotMatch(requests[0].body, /fictional|tide|threads/);
});

test('manual idea versions are all-or-nothing, independently scoped and durable', async t => {
  const { api, start, stop, approved } = await fixture(t);
  const tide = { brandId: 'tide', angle: 'Sailing times' };
  const fern = { brandId: 'fern', angle: 'Seasonal flowers' };
  const body = { title: 'Island weekend', body: 'A shared trip', variants: [tide, fern] };
  await api('ideas', { body, role: 'editor', status: 404 });
  for (const fields of [{ variants: [] }, { variants: [tide, tide] }, { brandId: 'fern' },
    { source: 'external', externalId: 'event' }, { variants: [tide, { ...fern, angle: 'x'.repeat(1001) }] }]) {
    await api('ideas', { body: { ...body, ...fields }, status: 400 });
  }
  assert.equal((await api('state')).ideas.length, 0);
  const { idea, ideas } = await api('ideas', { body, status: 201 });
  assert.deepEqual(ideas[0], idea);
  assert.ok(idea.groupId);
  assert.equal(ideas[1].groupId, idea.groupId);
  assert.notEqual(ideas[1].id, idea.id);
  await approved(idea);
  await stop();
  await start();
  const scoped = await api('state', { role: 'editor' });
  assert.deepEqual(scoped.ideas, [idea]);
  assert.equal(idea.angle, tide.angle);
  assert.ok(!JSON.stringify(scoped).includes(fern.angle));
  const snapshot = await api('state');
  assert.equal(snapshot.ideas.find(i => i.brandId === 'fern').angle, fern.angle);
  assert.deepEqual(snapshot.drafts.map(d => d.ideaId), [idea.id]);
});

test('saving reviewed variants is owner only, atomic and keeps every result in draft', async t => {
  const { idea, api } = await fixture(t);
  const { id: ideaId } = await idea();
  const first = { channel: 'threads', text: 'A short note', status: 'published' };
  const body = { ideaId, drafts: [first, { channel: 'linkedin', text: 'A longer note' }] };
  for (const role of ['editor', 'agent']) await api('draft-batch', { role, body, status: 403 });
  for (const drafts of [[], [first, first], [first, null], [first, { channel: 'linkedin', text: ' ' }],
    [first, { channel: 'missing', text: 'Not a real destination' }], Array(33).fill(first)]) {
    await api('draft-batch', { body: { ideaId, drafts }, status: 400 });
  }
  const before = await api('state');
  assert.equal(before.drafts.length, 0);
  assert.equal(before.activity.length, 0);
  const { drafts } = await api('draft-batch', { body, status: 201 });
  assert.deepEqual(drafts.map(d => [d.status, d.text]), [['draft', first.text], ['draft', 'A longer note']]);
  assert.equal((await api('state')).activity.length, 2);
});

test('draft batches span only sibling versions and validate destinations per brand', async t => {
  const { api, idea } = await fixture(t);
  const { ideas: [a, b] } = await api('ideas', {
    body: { title: 'Open studios', variants: [{brandId: 'tide'}, {brandId: 'fern'}] }, status: 201,
  });
  const first = { channel: 'linkedin', text: 'A day by the sea' };
  const second = { ...first, ideaId: b.id, text: 'Meet the artists' };
  const unrelated = await idea();
  const other = await idea();
  const batch = (root, last, status) => api('draft-batch', {
    body: { ideaId: root.id, drafts: [first, last] }, status,
  });
  await batch(a, { ...second, ideaId: unrelated.id }, 404);
  await batch(unrelated, { ...second, ideaId: other.id }, 404);
  await batch(a, { ...second, channel: 'missing' }, 400);
  await batch(a, { ...second, ideaId: a.id }, 400);
  const before = await api('state');
  assert.deepEqual(before.drafts, []);
  assert.deepEqual(before.activity, []);
  const { drafts } = await batch(a, second, 201);
  assert.deepEqual(drafts.map(d => [d.ideaId, d.brandId, d.status]), [[a.id, 'tide', 'draft'], [b.id, 'fern', 'draft']]);
  assert.deepEqual((await api('state', { role: 'editor' })).drafts.map(d => d.text), [first.text]);
  const onlySibling = await api('draft-batch', { body: { ideaId: a.id, drafts: [second] }, status: 201 });
  assert.equal(onlySibling.drafts[0].brandId, 'fern');
});

test('manual idea edits persist across brands and restarts without touching scheduled drafts', async t => {
  const { api, scheduled, stop, start, idea } = await fixture(t);
  const { ideas } = await api('ideas', { status: 201, body: {
    title: 'Weekend', variants: [{ brandId: 'tide' }, { brandId: 'fern' }],
  } });
  const [a, b] = ideas;
  const existing = await scheduled(a);
  const path = 'ideas/' + a.id + '/edit';
  const body = { title: 'Sunday studios', body: 'From noon', mainPost: 'See you Sunday.', ideaRevision: null,
    versions: [{ id: a.id, angle: 'Ferries', brandPost: 'Sail on Sunday.' },
      { id: b.id, angle: 'Flowers', brandPost: 'Visit the greenhouse.' }] };
  for (const role of ['agent', 'editor', 'reader']) await api(path, { body, role, status: 403 });
  for (const patch of [{ title: ' ' }, { versions: body.versions.slice(1) },
    { versions: [body.versions[0], body.versions[0]] },
    { versions: [body.versions[0], { ...body.versions[1], angle: 'a'.repeat(1001) }] }]) {
    await api(path, { body: { ...body, ...patch }, status: 400 });
  }
  const batch = { ideaId: a.id, ideaEdit: body, drafts: [{ channel: 'threads', text: 'New copy' }] };
  await api('draft-batch', { body: batch, role: 'editor', status: 403 });
  await api('draft-batch', { body: { ...batch, drafts: [{ channel: 'missing', text: 'Rejected' }] }, status: 400 });
  assert.ok((await api('state')).ideas.every(i => i.title === 'Weekend'));
  const { ideas: saved } = await api(path, { body });
  assert.ok(saved.every(i => i.title === body.title && i.mainPost === body.mainPost && i.ideaRevision));
  await api(path, { body, status: 409 });
  await api('draft-batch', { body: batch, status: 409 });
  const { drafts } = await api('draft-batch', { body: { ...batch, ideaEdit: {
    ...body, ideaRevision: saved[0].ideaRevision, title: 'Updated' } }, status: 201 });
  assert.equal(drafts.length, 1);
  await stop();
  await start();
  const state = await api('state');
  assert.deepEqual(state.drafts.find(d => d.id === existing.id), existing);
  assert.equal(state.drafts.length, 2);
  assert.equal(state.ideas.find(i => i.id === b.id).brandPost, 'Visit the greenhouse.');
  const scoped = await api('state', { role: 'editor' });
  assert.equal(scoped.ideas.length, 1);
  assert.equal(scoped.ideas[0].angle, 'Ferries');
  assert.equal(scoped.ideas[0].title, 'Updated');
  assert.doesNotMatch(JSON.stringify(scoped), /greenhouse|Flowers/);
  const external = await idea({ source: 'feed', externalId: '123' });
  await api('ideas/' + external.id + '/edit', { body, status: 409 });
});

test('adding brands keeps the existing group, idea IDs, brand copy and draft revisions', async t => {
  const local = structuredClone(config);
  local.brands.push({ id: 'studio', name: 'Studio', timezone: 'UTC' });
  const { api, idea, approved } = await fixture(t, undefined, undefined, { config: local });
  const root = await idea({ title: 'Studio weekend', body: 'Open studios', angle: 'Morning walk' });
  const standalone = await idea({ brandId: 'fern', title: root.title, body: root.body, angle: 'Meet the makers' });
  const { ideas: [fern] } = await api('ideas/' + standalone.id + '/edit', { body: {
    ideaRevision: null, title: standalone.title, body: standalone.body, mainPost: '',
    versions: [{ id: standalone.id, angle: standalone.angle, brandPost: 'Meet the printmakers at noon.' }],
  } });
  const drafts = [await approved(root), await approved(fern)];
  const route = 'ideas/' + root.id + '/brands';
  const link = { brandId: 'fern', ideaRevision: null, existing: { id: fern.id, ideaRevision: fern.ideaRevision } };
  await api(route, { body: link, role: 'editor', status: 403 });
  assert.equal((await api(route, { body: { ...link, existing: { id: fern.id, ideaRevision: null } }, status: 409 })).error.code,
    'revision_conflict');
  const linked = await api(route, { body: link });
  assert.equal(linked.addedId, fern.id);
  const [groupRoot, groupFern] = linked.ideas;
  assert.ok(groupRoot.groupId);
  assert.equal(groupRoot.id, root.id);
  assert.equal(groupRoot.angle, root.angle);
  assert.equal(groupFern.id, fern.id);
  assert.equal(groupFern.angle, fern.angle);
  assert.equal(groupFern.brandPost, fern.brandPost);
  assert.equal(groupFern.groupId, groupRoot.groupId);
  assert.equal(groupFern.ideaRevision, groupRoot.ideaRevision);
  const add = { brandId: 'studio', ideaRevision: groupRoot.ideaRevision };
  const mismatch = await idea({ brandId: 'studio', title: root.title, body: 'Different brief' });
  assert.equal((await api(route, { body: { ...add, existing: { id: mismatch.id, ideaRevision: null } }, status: 409 })).error.code,
    'shared_fields_conflict');
  assert.equal((await api(route, { body: { ...add, brandId: 'fern' }, status: 409 })).error.code, 'brand_exists');
  const attempts = await Promise.all(Array.from({ length: 2 }, () => api(route, { body: add, status: [200, 409] })));
  assert.equal(attempts.filter(result => result.addedId).length, 1);
  assert.equal(attempts.find(result => result.error).error.code, 'revision_conflict');

  const state = await api('state');
  const group = state.ideas.filter(item => item.groupId === groupRoot.groupId);
  assert.equal(group.length, 3);
  assert.equal(group.find(item => item.brandId === 'studio').body, root.body);
  assert.equal(state.ideas.find(item => item.id === mismatch.id).groupId, null);
  for (const saved of drafts) {
    const current = state.drafts.find(draft => draft.id === saved.id);
    assert.deepEqual([current.ideaId, current.text, current.status, current.version],
      [saved.ideaId, saved.text, saved.status, saved.version]);
  }
});

test('device brand changes require full idea scope and replay one receipt', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'postbox-brand-device-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const local = structuredClone(config);
  local.brands.push({ id: 'studio', name: 'Studio', timezone: 'UTC' });
  const { api, idea } = await fixture(t, undefined, undefined, { config: local, dataDir: dir });
  const key = (brandIds, permissions) => issueKey(dir, local, { name: 'Fixture', brandIds, permissions, days: null }, '2026-03-08T00:00:00Z').token;
  const editor = key(['tide', 'fern', 'studio'], ['edit_ideas']);
  const creator = key(['tide', 'fern', 'studio'], ['create', 'edit_ideas']);
  const limited = key(['tide', 'studio'], ['create', 'edit_ideas']);
  const root = await idea();
  const fern = await idea({ brandId: 'fern' });
  const route = 'ai/local/add_idea_brand';
  const link = { id: root.id, brandId: 'fern', ideaRevision: null, requestId: 'add-existing', existing: { id: fern.id, ideaRevision: null } };
  await api(route, { role: key(['tide', 'fern'], ['create']), body: link, status: 403 });
  const linked = await api(route, { role: editor, body: link });
  assert.equal(linked.addedId, fern.id);
  const replay = await api(route, { role: editor, body: link });
  assert.deepEqual(replay, { ...linked, duplicate: true });

  const add = { id: root.id, brandId: 'studio', ideaRevision: linked.ideas[0].ideaRevision, requestId: 'add-studio' };
  await api(route, { role: editor, body: add, status: 403 });
  await api(route, { role: limited, body: add, status: 404 });
  const branched = await api(route, { role: creator, body: add });
  assert.equal(branched.ideas.length, 3);
  assert.ok(branched.ideas.every(row => row.groupId === linked.ideas[0].groupId));
  const toggle = 'ai/local/set_idea_brand_enabled';
  const disable = { id: fern.id, enabled: false, ideaRevision: branched.ideas[0].ideaRevision, requestId: 'disable-fern' };
  await api(toggle, { role: limited, body: { ...disable, id: root.id }, status: 404 });
  const disabled = await api(toggle, { role: editor, body: disable });
  assert.equal(disabled.ideas.find(row => row.id === fern.id).brandDisabled, true);
  assert.deepEqual(await api(toggle, { role: editor, body: disable }), { ...disabled, duplicate: true });
  const enable = { ...disable, requestId: 'enable-fern', enabled: true };
  await api(toggle, { role: editor, body: enable, status: 409 });
  const result = await api(toggle, { role: editor, body: { ...enable, ideaRevision: disabled.ideas[0].ideaRevision } });
  assert.equal(result.ideas.find(row => row.id === fern.id).brandDisabled, false);
});

test('disabled brands keep copy and drafts, and disabling refuses outstanding schedules', async t => {
  const { api, idea, draft, approved, scheduled, act, stop, start, dbPath } = await fixture(t);
  const { ideas: [root, sibling] } = await api('ideas', { status: 201, body: {
    title: 'Fictional studio weekend', variants: [{ brandId: 'tide' }, { brandId: 'fern', angle: 'Printmaking' }],
  } });
  const other = await idea({ brandId: 'fern' });
  const pending = await approved(sibling);
  const plan = await scheduled(sibling);
  const route = 'ideas/' + sibling.id + '/brand-state';
  const disable = { ideaRevision: null, enabled: false };
  await api(route, { role: 'editor', body: disable, status: 403 });
  const conflict = await api(route, { body: disable, status: 409 });
  assert.equal(conflict.error.code, 'schedule_conflict');
  const before = await api('state');
  assert.equal(before.ideas.find(item => item.id === sibling.id).brandDisabled, false);
  assert.equal(before.drafts.find(item => item.id === plan.id).scheduledAt, plan.scheduledAt);
  await act(plan, 'archive');
  // Represent an already-queued provider schedule without making a provider call.
  await stop();
  const sqlite = new DatabaseSync(dbPath);
  sqlite.prepare("UPDATE drafts SET status='buffer_queued', publication=? WHERE id=?").run('{"status":"scheduled"}', plan.id);
  sqlite.close();
  await start();
  assert.equal((await api(route, { body: disable, status: 409 })).error.code, 'schedule_conflict');
  await stop();
  const history = new DatabaseSync(dbPath);
  history.prepare('UPDATE drafts SET publication=? WHERE id=?').run('{"status":"sent"}', plan.id);
  history.close();
  await start();

  const disabled = await api(route, { body: disable });
  const version = disabled.ideas.find(item => item.id === sibling.id);
  assert.ok(version.brandDisabled);
  assert.equal(version.angle, 'Printmaking');
  assert.equal(disabled.ideas.find(item => item.id === root.id).groupId, root.groupId);
  const locked = (await api('state')).drafts.find(item => item.id === pending.id);
  assert.equal(locked.status, pending.status);
  assert.equal(locked.version, pending.version);
  assert.equal(locked.text, pending.text);
  assert.deepEqual(locked.allowedActions, ['archive']);
  const rejected = await api('drafts', { body: { ideaId: sibling.id, text: 'Fictional', channel: 'threads' }, status: 409 });
  assert.equal(rejected.error.code, 'idea_brand_disabled');
  await api('draft-batch', { body: { ideaId: root.id, drafts: [
    { channel: 'threads', text: 'Active brand' },
    { ideaId: sibling.id, channel: 'threads', text: 'Disabled brand' },
  ] }, status: 409 });
  await act(pending, 'publish', { confirm: true }, { status: 409 });
  await act(pending, 'buffer', {}, { status: 409 });
  await act(pending, 'schedule', { scheduledAt: '2026-03-10T12:00:00Z' }, { status: 409 });
  assert.equal((await draft(other)).ideaId, other.id);

  const edited = await api('ideas/' + root.id + '/edit', { body: {
    ideaRevision: version.ideaRevision, title: 'Updated shared title', body: '', mainPost: '',
    versions: [{ id: root.id, angle: '', brandPost: '' }],
  } });
  const disabledEdited = edited.ideas.find(item => item.id === sibling.id);
  assert.equal(disabledEdited.angle, 'Printmaking');
  assert.equal(disabledEdited.title, 'Updated shared title');
  await api(route, { body: { ideaRevision: version.ideaRevision, enabled: true }, status: 409 });
  const enabled = await api(route, { body: { ideaRevision: disabledEdited.ideaRevision, enabled: true } });
  assert.equal(enabled.ideas.find(item => item.id === sibling.id).brandDisabled, false);
  assert.equal((await draft(sibling)).ideaId, sibling.id);
  const restored = (await api('state')).drafts.find(item => item.id === pending.id);
  assert.deepEqual(restored.allowedActions, pending.allowedActions);
});
