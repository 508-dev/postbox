import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createAdmin } from '../admin.mjs';
import { demoBrands, newInstance, provision, validate } from '../config.mjs';
import { createApp } from '../server.mjs';
import { ownerSession } from './session.mjs';

async function fixture(t, hooks = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'postbox-teams-'));
  const configFile = join(dir, 'config.json');
  let config = newInstance(demoBrands);
  const bootstrap = provision(config, 'owner', 'owner', []);
  const token = provision(config, 'legacy', 'editor', ['tide']);
  const agent = provision(config, 'automation', 'agent', ['tide']);
  let app, base, owner;
  const stop = async () => {
    await new Promise(resolve => app.server.close(resolve));
    await app.close();
  };
  async function start() {
    if (app) {
      await stop();
      config = JSON.parse(await readFile(configFile, 'utf8'));
      validate(config);
    }
    const admin = createAdmin({ dir, config });
    app = await createApp({ dbPath: join(dir, 'db.sqlite'), config, dataDir: dir, admin, ...hooks });
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    base = 'http://127.0.0.1:' + app.server.address().port;
    owner = await ownerSession(base, owner ? undefined : bootstrap);
  }
  await start();
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  const api = async (path, body, user = owner, expected = 200) => {
    const result = await fetch(base + '/api/v1/' + path, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { ...user, 'content-type': 'application/json' },
    });
    const data = await result.json();
    assert.equal(result.status, expected, path + ' ' + (data.error?.message ?? ''));
    if (data.sessionId) return {
      'x-postbox-session': data.sessionId, cookie: result.headers.get('set-cookie').split(';')[0],
    };
    return data;
  };
  const makeTeam = async (role, brandIds = ['tide'], name = role) =>
    (await api('team', { action: 'saveTeam', role, brandIds, name })).team;
  const invite = async (team, email) => {
    const { code } = await api('team', { action: 'invite', teamId: team.id, email });
    const login = { email, password: 'Fictional postbox test passphrase' };
    const session = await api('auth/join', { ...login, code }, {});
    const { user } = await api('state', undefined, session);
    return { session, name: user.name, signIn: remember => api('auth/login', { ...login, remember }, {}) };
  };
  return { api, makeTeam, invite, restart: start, configFile,
    agent: { Authorization: 'Bearer ' + agent }, legacy: { Authorization: 'Bearer ' + token } };
}

const idea = { brandId: 'tide', title: 'First idea' };
const copy = { channel: 'threads', text: 'First copy' };

test('writers see only their own drafts, activities and ideas, including during batch writes and after restart', async t => {
  const { api, makeTeam, invite, restart, agent, legacy } = await fixture(t);
  const writers = await makeTeam('writer');
  const a = await invite(writers, 'one@example.test');
  const b = await invite(writers, 'two@example.test');
  const { idea: mine } = await api('ideas', idea, a.session, 201);
  const { drafts: [first] } = await api('draft-batch', { ideaId: mine.id, drafts: [copy] }, a.session, 201);
  const { draft: theirs } = await api('drafts', { ideaId: mine.id, ...copy, text: 'Other copy' }, undefined, 201);
  const { idea: other } = await api('ideas', { ...idea, title: 'Other subject' }, b.session, 201);
  await api('ideas', { brandId: 'fern', title: 'Other brand' }, a.session, 404);
  await api('ideas', { ...idea, source: 'guess', externalId: 'other' }, a.session, 400);
  await api('drafts', { ideaId: other.id, ...copy }, a.session, 404);
  await api('draft-batch', { ideaId: other.id, drafts: [copy] }, a.session, 404);
  await api('drafts/' + theirs.id + '/edit', { version: 1, text: 'New' }, a.session, 404);
  await api('drafts/' + first.id + '/submit', { version: 1 }, b.session, 404);
  await api('drafts/' + first.id + '/submit', { version: 1 }, a.session);
  for (const action of ['approve', 'archive', 'schedule', 'buffer', 'queue_live', 'queue_buffer', 'publish']) {
    await api('drafts/' + first.id + '/' + action, { version: 2 }, a.session, 403);
  }
  for (const actor of [a.session, b.session, agent, legacy]) await api('team', undefined, actor, 403);
  for (const path of ['accounts', 'channels', 'brands', 'ai-access', 'inference/generate']) {
    await api(path, {}, a.session, 403);
  }
  assert.equal((await api('state', undefined, legacy)).drafts.length, 2);
  assert.equal((await api('summary', undefined, b.session)).brands[0].review, 0);
  await restart();
  const state = await api('state', undefined, await a.signIn());
  assert.equal(state.user.teamRole, 'writer');
  assert.equal(state.user.canBatch, true);
  assert.equal(state.user.canQueue, false);
  assert.equal(state.user.canManageTeams, false);
  assert.equal(state.accounts, undefined);
  assert.deepEqual(state.ideas.map(v => v.id), [mine.id]);
  assert.deepEqual(state.drafts.map(v => v.id), [first.id]);
  assert.deepEqual(state.activity.map(v => v.draftId), [first.id, first.id]);
  assert.doesNotMatch(JSON.stringify(state), /Other subject|Other copy|@example|createdBy/);
});

test('team promotion preserves identity, invalidates remembered access and limits reviewer actions to selected brands', async t => {
  const { api, makeTeam, invite, restart } = await fixture(t);
  const writers = await makeTeam('writer');
  const reviewers = await makeTeam('reviewer');
  const a = await invite(writers, 'one@example.test');
  const trusted = await a.signIn(true);
  await api('team', { action: 'invite', teamId: writers.id, email: 'sso@example.test', sso: 'true' }, undefined, 400);
  await api('team', { action: 'invite', teamId: writers.id, email: 'sso@example.test', subject: 'unverified' }, undefined, 400);
  await api('team', { action: 'invite', teamId: writers.id, email: 'sso@example.test', sso: true }, undefined, 400);
  const { idea: general } = await api('ideas', idea, undefined, 201);
  const { draft } = await api('drafts', { ideaId: general.id, ...copy }, undefined, 201);
  const path = 'drafts/' + draft.id + '/';
  await api(path + 'submit', { version: 1 });
  await api('team', { action: 'deleteTeam', id: writers.id }, undefined, 409);
  await api('team', { action: 'assign', name: 'owner', teamId: reviewers.id }, undefined, 409);
  await api('team', { action: 'assign', name: a.name, teamId: reviewers.id });
  await api('state', undefined, trusted, 401);
  await api('state', undefined, a.session, 401);
  await restart();
  await api('state', undefined, trusted, 401);
  const session = await a.signIn();
  const state = await api('state', undefined, session);
  assert.equal(state.user.name, a.name);
  assert.equal(state.user.canReview, true);
  assert.equal(state.user.canDeliver, false);
  await api(path + 'approve', { version: 2 }, session);
  await api(path + 'schedule', { version: 3, scheduledAt: '2099-02-01T14:00:00.000Z' }, session);
  for (const action of ['handoff', 'queue_buffer', 'publish', 'buffer']) {
    await api(path + action, { version: 4, confirm: true }, session, 403);
  }
  await api('team', { action: 'saveTeam', ...reviewers, role: 'publisher' });
  await api('state', undefined, session, 401);
  const pub = await a.signIn();
  const published = await api('state', undefined, pub);
  assert.equal(published.user.canQueue, true);
  assert.equal(published.accounts, undefined);
  await api(path + 'handoff', { version: 4 }, pub);
  await api('team', { action: 'saveTeam', ...reviewers, brandIds: ['fern'] });
  await api('state', undefined, pub, 401);
  const newSession = await a.signIn();
  assert.equal((await api('state', undefined, newSession)).drafts.length, 0);
  await api('team', { action: 'revoke', name: a.name });
  await api('state', undefined, newSession, 401);
  assert.deepEqual((await api('team', { action: 'deleteTeam', id: reviewers.id })).teams, [writers]);
});

test('administrator scope and membership require the owner, untrusted invitation fields cannot add permissions', async t => {
  const { api, makeTeam, invite, configFile } = await fixture(t);
  const all = ['tide', 'fern'];
  const admins = await makeTeam('administrator', all);
  const writer = await makeTeam('writer');
  const admin = await invite(admins, 'admin@example.test');
  const a = await invite(writer, 'writer@example.test');
  const save = { action: 'saveTeam', role: 'writer', name: 'Test', brandIds: all };
  for (const extra of [{ role: 'owner' }, { role: 'unknown' }, { name: ' WRITER ' },
    { brandIds: [] }, { brandIds: ['tide', 'tide'] }, { brandIds: ['bad'] }, { role: 'administrator', brandIds: ['tide'] }]) {
    await api('team', { ...save, ...extra }, undefined, 400);
  }
  await api('team', { action: 'invite', teamId: writer.id, email: 'other@example.test', brandIds: all }, undefined, 400);
  await api('team', { action: 'invite', teamId: 'missing', email: 'other@example.test' }, undefined, 400);
  const state = await api('state', undefined, admin.session);
  assert.equal(state.user.canManageIntegrations, true);
  assert.equal(state.user.canManageTeams, true);
  assert.deepEqual(state.accounts, []);
  const team = await api('team', undefined, admin.session);
  assert.doesNotMatch(JSON.stringify(team), /digest|inviteHash|tokenHash|subject/);
  await api('team', save, admin.session);
  await api('team', { action: 'assign', name: a.name, teamId: admins.id }, admin.session, 403);
  await api('team', { action: 'revoke', name: admin.name }, admin.session, 403);
  await api('team', { ...save, role: 'administrator' }, admin.session, 403);
  await api('team', { ...save, id: admins.id }, admin.session, 403);
  for (const path of ['ai-access', 'workspaces', 'operations', 'federation']) {
    await api(path, undefined, admin.session, 403);
  }
  await api('accounts', { id: 'test', provider: 'buffer', remoteId: 'test', name: 'Test', plan: 'free' }, admin.session);
  await api('brands', { name: 'New', timezone: 'UTC' }, admin.session);
  const persisted = JSON.parse(await readFile(configFile, 'utf8'));
  validate(persisted);
  assert.deepEqual(persisted.users.find(u => u.name === admin.name).brandIds, [...all, 'new']);
  assert.deepEqual(persisted.users.find(u => u.name === a.name).brandIds, ['tide']);
  persisted.users.find(u => u.name === a.name).brandIds = all;
  assert.throws(() => validate(persisted), /membership/);
});

test('writers can import only their verified EmDash author brief, independently of submitted author or byline', async t => {
  const origin = 'https://example.test';
  for (const [name, value] of Object.entries({ POSTBOX_EMDASH_ORIGIN: origin,
    POSTBOX_EMDASH_BRAND_ID: 'tide', POSTBOX_BRIEF_TOKEN: crypto.randomUUID() })) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  const brief = { id: 'article', title: 'Title', summary: 'My article', url: origin + '/posts/article', live: false };
  const { api, makeTeam, invite, restart } = await fixture(t, { emdashRequest: async () => Response.json(brief) });
  const writers = await makeTeam('writer');
  const a = await invite(writers, 'author@example.test');
  const b = await invite(writers, 'other@example.test');
  const input = { id: brief.id, authorEmail: 'author@example.test' };
  await api('emdash', input, a.session, 404);
  brief.authorEmail = input.authorEmail;
  await api('emdash', input, b.session, 404);
  const idea = await api('emdash', input);
  assert.equal((await api('emdash', input, a.session)).id, idea.id);
  await api('drafts', { ideaId: idea.id, ...copy }, a.session, 201);
  await api('drafts', { ideaId: idea.id, ...copy }, b.session, 404);
  await restart();
  const first = await api('state', undefined, await a.signIn());
  assert.equal(first.ideas.length, 1);
  assert.equal(first.drafts.length, 1);
  assert.doesNotMatch(JSON.stringify(first), /author@example/);
  assert.equal((await api('state', undefined, await b.signIn())).ideas.length, 0);
  await api('team', { action: 'revoke', name: a.name });
  const replacement = await invite(writers, 'author@example.test');
  assert.equal((await api('state', undefined, replacement.session)).drafts.length, 0);
  await api('emdash', input, replacement.session, 404);

  // A late invitation may open an unowned, unchanged brief. Changing the
  // returned author and title cannot expose an earlier user's original copy.
  brief.id = 'late';
  brief.authorEmail = 'late@example.test';
  const early = await api('emdash', { id: brief.id });
  const late = await invite(writers, brief.authorEmail);
  brief.title = 'Different story';
  await api('emdash', { id: brief.id }, late.session, 404);
  brief.title = 'Title';
  assert.equal((await api('emdash', { id: brief.id }, late.session)).id, early.id);
});

test('publishers can confirm only their brands, including after the article check', async t => {
  function setting(key, value) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const origin = 'https://example.test';
  setting('POSTBOX_ENABLE_BUFFER_QUEUE', '1');
  setting('POSTBOX_EMDASH_ORIGIN', origin);
  setting('POSTBOX_EMDASH_BRAND_ID', 'tide');
  setting('POSTBOX_BRIEF_TOKEN', crypto.randomUUID());
  const article = { id: 'post', title: 'Ferry', summary: 'Short trip', url: origin + '/posts/ferry', live: false };
  const sent = [];
  const check = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let delay = false;
  const { api, makeTeam, invite } = await fixture(t, {
    discover: async () => [{ id: 'travel0', network: 'threads', name: 'Tide' }],
    queueBuffer: async delivery => {
      sent.push(delivery.text);
      return { status: 'queued', id: 'remote', dueAt: '2099-02-01T14:00:00Z' };
    },
    emdashRequest: async () => {
      if (delay) {
        check.resolve();
        await resume.promise;
      }
      return Response.json(article);
    },
  });
  const { account } = await api('accounts', { id: 'travel', name: 'Travel', provider: 'buffer', remoteId: 'travel', plan: 'free' });
  setting(account.env, crypto.randomUUID());
  await api('accounts/travel/discover', {});
  const { channel } = await api('channels', { brandId: 'tide', accountId: 'travel', targetId: 'travel0', network: 'threads', name: 'Tide' });
  const group = await makeTeam('publisher');
  const pub = await invite(group, 'pub@example.test');
  const reviewer = await invite(await makeTeam('reviewer'), 'reviewer@example.test');
  const other = await invite(await makeTeam('publisher', ['fern'], 'Fern'), 'fern@example.test');
  const { idea: ideaRow } = await api('ideas', idea, undefined, 201);
  const input = { ideaId: ideaRow.id, channel: channel.id, text: 'To the island' };
  const { draft } = await api('drafts', input, pub.session, 201);
  const queue = { ...input, version: 1, confirm: true, mentions: [] };
  const path = 'drafts/' + draft.id + '/queue_buffer';
  await api(path, queue, other.session, 404);
  await api(path, queue, reviewer.session, 403);
  await api(path, { ...queue, confirm: false }, pub.session, 400);
  await api('facebook-pages', {}, pub.session, 403);
  assert.deepEqual(sent, []);
  assert.equal((await api(path, queue, pub.session)).draft.status, 'buffer_queued');
  await api(path, queue, pub.session, 409);
  await api('drafts/' + draft.id + '/buffer-status', {}, other.session, 404);
  assert.deepEqual(sent, [input.text]);

  const linked = await api('emdash', { id: article.id }, pub.session);
  const { draft: social } = await api('drafts', { ...input, ideaId: linked.id }, pub.session, 201);
  const release = 'drafts/' + social.id + '/queue_live';
  const approval = { ...queue, ideaId: linked.id, articleUrl: article.url };
  await api(release, approval, reviewer.session, 403);
  await api(release, approval, other.session, 404);
  delay = true;
  const pending = api(release, approval, pub.session, 401);
  await check.promise;
  try {
    await api('team', { action: 'saveTeam', ...group, role: 'writer' });
  } finally {
    resume.resolve();
  }
  await pending;
  assert.equal((await api('state')).drafts.find(d => d.id === social.id).status, 'draft');
  await api('team', { action: 'saveTeam', ...group });
  assert.equal((await api(release, approval, await pub.signIn())).draft.status, 'waiting_live');
  assert.deepEqual(sent, [input.text]);
});

test('text grants follow the invited login, pin models and never grant administration or delivery', async t => {
  let calls = 0;
  const { api, configFile, legacy, agent } = await fixture(t, { inferenceFetch: async () => {
    calls++;
    return Response.json({ choices: [{ message: { content: 'By ferry' } }] });
  } });
  const email = 'invitee@example.test';
  const access = action => execFileSync(process.execPath, ['cli.mjs', 'text-access', email, action],
    { env: { ...process.env, POSTBOX_DATA: dirname(configFile) } });
  const invite = () => api('team', { action: 'invite', email, brandIds: ['tide'] });
  const join = ({ code }) => api('auth/join', { email, code, password: 'An imaginary testing password' }, {});
  const invitation = await invite();
  const profile = { name: 'Studio', provider: 'openai', textModel: 'mock', imageModel: 'pictures' };
  const { profiles: [{ id }] } = await api('inference/save', { ...profile, apiKey: 'fake-key' });
  access('grant');
  const session = await join(invitation);
  const { user, inference, brands } = await api('state', undefined, session);
  assert.deepEqual(brands.map(b => b.id), ['tide']);
  assert.deepEqual(inference, { profiles: [{ id, name: 'Studio', provider: 'openai', textModel: 'mock' }] });
  assert.equal(user.role, 'editor');
  assert.equal(user.canBatch, true);
  const generate = { id, kind: 'text', prompt: 'Travel by water' };
  const run = (actor, expected = 403, body = generate) => api('inference/generate', body, actor, expected);
  assert.deepEqual(await run(session, 200), { text: 'By ferry' });
  for (const actor of [agent, legacy]) await run(actor);
  await run(session, 403, { ...generate, kind: 'image' });
  await api('inference/remove', { id }, session, 403);
  await api('inference/save', { ...profile, id }, session, 403);
  const { idea: mine } = await api('ideas', idea, session, 201);
  const { drafts: [draft] } = await api('draft-batch', { ideaId: mine.id, drafts: [copy] }, session, 201);
  await api('drafts/' + draft.id + '/approve', { version: 1 }, session, 403);
  await api('ideas', { ...idea, brandId: 'fern' }, session, 404);
  const { profiles: [, extra] } = await api('inference/save', { ...profile, name: 'Other', apiKey: 'fake-key' });
  await run(session, 403, { ...generate, id: extra.id });
  await api('inference/save', { ...profile, id, textModel: 'different' });
  await run(session);
  access('grant');
  await run(session, 200);
  access('revoke');
  await run(session);
  assert.equal((await api('state', undefined, session)).inference, undefined);
  access('grant');
  await api('team', { action: 'revoke', name: user.name });
  await run(session, 401);
  await run(await join(await invite()));
  assert.equal(calls, 2);
});
