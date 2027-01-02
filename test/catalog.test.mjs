import { fixtureAdmin, ownerSession } from './session.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAdmin } from '../admin.mjs';
import { demoBrands, newInstance, provision } from '../config.mjs';
import { createApp } from '../server.mjs';

async function fixture(t, admin, discoverFixture, lookupPages, queueBuffer, emdashRequest, checkPublicPage, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'postbox-catalog-'));
  const dbPath = join(dir, 'catalog.sqlite');
  const config = newInstance(demoBrands);
  const owner = provision(config, 'owner', 'owner', []);
  const editor = provision(config, 'editor', 'editor', ['fern']);
  if (typeof admin === 'function') admin = admin({ dir, config });
  const sent = [];
  const discoveredTokens = [];
  const checks = [];
  const getBufferStatus = async ({ bufferId, channelId }) => {
    checks.push({ bufferId, channelId });
    if (checks.length > 1) throw new Error('private upstream message');
    return 'scheduled';
  };
  const discover = async ({ remoteId, provider, token, organizations, reportIssue }) => {
    discoveredTokens.push(token);
    if (discoverFixture) return discoverFixture({ provider, remoteId, organizations, reportIssue });
    if (provider === 'metricool') return [{ id: '42', name: 'Studio', network: null }];
    return Array.from({ length: 4 }, (_, i) => ({
      id: remoteId + i, name: 'Feed ' + i, network: 'threads',
    }));
  };
  const sendBuffer = async options => {
    sent.push(options);
    return { status: 'success', id: 'new-draft' };
  };
  let app, session;
  async function start() {
    if (app) await stop();
    app = await createApp({ dbPath, config, dataDir: dir, lookupPages, queueBuffer, emdashRequest, checkPublicPage, admin: fixtureAdmin(config, admin), discover, sendBuffer, getBufferStatus, ...options });
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    session = await ownerSession('http://127.0.0.1:' + app.server.address().port, session ? undefined : owner);
  }
  async function stop() {
    await new Promise(resolve => app.server.close(resolve));
    await app.close();
  }
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true });
  });
  await start();
  const api = async (path, body, status = 200, key = owner) => {
    const response = await fetch(`http://127.0.0.1:${app.server.address().port}/api/v1/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { ...(key === owner ? session : { Authorization: 'Bearer ' + key }), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, path + ' ' + (data.error?.message ?? ''));
    return data;
  };
  const account = async (id, provider = 'buffer', plan = 'free') => {
    const { account } = await api('accounts', {
      id, name: 'The ' + id, provider, plan, remoteId: provider === 'buffer' ? id : '123',
    });
    const prior = process.env[account.env];
    process.env[account.env] = 'mock-' + id;
    t.after(() => {
      if (prior === undefined) delete process.env[account.env];
      else process.env[account.env] = prior;
    });
    await api('accounts/' + id + '/discover', {});
  };
  return { config, origin: `http://127.0.0.1:${app.server.address().port}`, api, editor, account, dbPath, sent, discoveredTokens, checks, restart: start, pollWatches: () => app.checkWatches(), release: () => app.releaseArticles(), check: () => app.checkPublications() };
}

test('EmDash imports once and releases only the selected, unchanged revisions at a verified public URL', async t => {
  const origin = 'https://example.test';
  const settings = {
    POSTBOX_ENABLE_BUFFER_QUEUE: '1', POSTBOX_EMDASH_ORIGIN: origin,
    POSTBOX_EMDASH_BRAND_ID: 'tide', POSTBOX_BRIEF_TOKEN: crypto.randomUUID(),
  };
  for (const [name, value] of Object.entries(settings)) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  const brief = { id: 'article', title: 'A ferry ride', summary: 'Summer routes', url: origin + '/posts/ferry', live: false };
  let reachable = false;
  let delayHead;
  const queued = [];
  const request = async (url, options) => {
    assert.equal(options.redirect, 'error');
    if (options.method === 'HEAD') {
      assert.equal(url, brief.url);
      assert.equal(options.headers, undefined);
      if (delayHead) await delayHead();
      return new Response(null, { status: reachable ? 200 : 404 });
    }
    assert.equal(url, origin + '/api/postbox/article');
    assert.ok(options.headers.Authorization === 'Bearer ' + settings.POSTBOX_BRIEF_TOKEN);
    return Response.json(brief);
  };
  const { api, account, editor, release, restart } = await fixture(t, undefined, undefined, undefined, async delivery => {
    queued.push(delivery.text);
    return { status: 'uncertain' };
  }, request);
  const input = { id: brief.id, brandId: 'fern', live: true };
  await api('emdash', input, 404, editor);
  await api('emdash', { id: '../other' }, 400);
  const idea = await api('emdash', input);
  await api('ideas', { brandId: 'tide', title: 'Other', source: 'emdash:' + origin, externalId: brief.id }, 400);
  assert.equal((await api('emdash', input)).id, idea.id);
  const state = await api('state');
  assert.equal(state.ideas.length, 1);
  assert.equal(state.ideas[0].mainPost, 'A ferry ride\n\nSummer routes\n\n' + brief.url);
  assert.equal(state.ideas[0].brandId, 'tide');
  assert.ok(!JSON.stringify(state).includes(settings.POSTBOX_BRIEF_TOKEN));
  await account('travel');
  const { channel } = await api('channels', { brandId: 'tide', accountId: 'travel', targetId: 'travel0', network: 'threads', name: 'Tide' });
  const payload = { ideaId: idea.id, channel: channel.id, text: 'Visit ' + brief.url };
  const { draft } = await api('drafts', payload, 201);
  const other = (await api('drafts', payload, 201)).draft;
  const path = 'drafts/' + draft.id + '/';
  const body = { ...payload, version: 1, articleUrl: brief.url, confirm: true, mentions: [] };
  await api(path + 'queue_buffer', body, 409);
  await api(path + 'queue_live', body, 403, editor);
  await api(path + 'queue_live', { ...body, confirm: false }, 400);
  await api(path + 'queue_live', { ...body, articleUrl: 'other' }, 409);
  assert.equal((await api(path + 'queue_live', body)).draft.status, 'waiting_live');
  await api('channels/' + channel.id + '/archive', {}, 409);
  await api('drafts/' + other.id + '/queue_live', body, 409);
  await api(path + 'cancel_release', { version: 2 });
  await api(path + 'queue_live', { ...body, version: 3 });
  await api(path + 'edit', { version: 4, text: 'Ferry ride' });
  assert.equal((await api(path + 'queue_live', { ...body, version: 5 })).draft.status, 'waiting_live');
  await restart();
  await release();
  brief.url = origin + '/posts/summer';
  await release();
  const changed = (await api('state')).drafts.find(row => row.id === draft.id);
  assert.equal(changed.status, 'draft');
  assert.equal(changed.version, 7);
  await api(path + 'queue_live', { ...body, version: 7, articleUrl: brief.url });
  brief.live = true;
  await release();
  assert.deepEqual(queued, []);
  reachable = true;
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  delayHead = () => { started.resolve(); return resume.promise; };
  const delayedRelease = release();
  await started.promise;
  brief.live = false;
  await api('emdash', input);
  resume.resolve();
  await delayedRelease;
  assert.deepEqual(queued, []);
  assert.equal((await api('state')).ideas[0].articleState, 'draft');
  delayHead = undefined;
  brief.live = true;
  await Promise.all([release(), release()]);
  await release();
  await restart();
  await release();
  assert.deepEqual(queued, ['Ferry ride']);
  const released = (await api('state')).drafts;
  assert.equal(released.find(row => row.id === draft.id).status, 'queue_uncertain');
  assert.equal(released.find(row => row.id === other.id).status, 'draft');
});

test('owner manages unlimited named destinations without changing scoped API access', async t => {
  const { api, editor, account } = await fixture(t);
  await api('accounts', {}, 403, editor);
  await api('channels', {}, 403, editor);
  await api('accounts', { id: '../bad' }, 400);
  await account('metrics', 'metricool');
  await api('accounts/metrics/discover', {}, 403, editor);
  const custom = { brandId: 'tide', network: 'custom', limit: 40 };
  for (let i = 0; i < 12; i++) {
    await api('channels', { ...custom, name: 'Newsletter ' + i });
  }
  await api('channels', { ...custom, name: 'Invalid', network: 'unknown' }, 400);
  const { channel } = await api('channels', {
    ...custom, accountId: 'metrics', targetId: '42', name: 'Studio notes',
  });
  assert.equal(channel.provider, 'metricool');
  assert.equal(channel.targetName, 'Studio');
  assert.equal(channel.canBuffer, false);
  const owner = await api('state');
  assert.equal(owner.brands[0].channels.length, 20);
  const scoped = await api('state', undefined, 200, editor);
  assert.equal(scoped.accounts, undefined);
  assert.ok(!JSON.stringify(scoped).includes('Studio notes'));
  const { idea } = await api('ideas', { brandId: 'fern', title: 'Test story' }, 201);
  await api('drafts', { ideaId: idea.id, text: 'Draft', channel: channel.id }, 400, editor);
});

test('Buffer quotas span brands per account, bindings persist and approval gates delivery', async t => {
  const { api, account, sent, restart, checks, editor, discoveredTokens } = await fixture(t);
  await account('first');
  assert.equal((await api('accounts/first/discover', { background: true })).cached, true);
  assert.equal(discoveredTokens.length, 1);
  await account('other-team', 'buffer', 'paid');
  const bind = async (id, i, status = 200) => (await api('channels', {
    brandId: i === 1 ? 'fern' : 'tide', accountId: id, network: 'threads',
    name: id + ' feed ' + i, targetId: id + i,
  }, status)).channel;
  for (let i = 0; i < 3; i++) await bind('first', i);
  await bind('first', 3, 409);
  for (let i = 0; i < 3; i++) await bind('other-team', i);
  const channel = await bind('other-team', 3);
  await api('accounts/other-team/archive', {}, 409);
  await api('channels', { brandId: 'tide', network: 'linkedin', name: 'Wrong service',
    accountId: 'other-team', targetId: 'other-team3' }, 400);
  await restart();
  const state = await api('state');
  assert.deepEqual(state.accounts[0].targets.map(t => t.assigned), [true, true, true, false]);
  assert.deepEqual(state.accounts.map(a => a.count), [3, 4]);
  assert.ok(!JSON.stringify(state).includes('mock-other-team'));
  const { idea } = await api('ideas', { brandId: 'tide', title: 'A harbour' }, 201);
  const post = { ideaId: idea.id, text: '港'.repeat(501), channel: channel.id };
  const { draft } = await api('drafts', post, 201);
  const act = async (item, action, extra = {}, status = 200) =>
    (await api('drafts/' + item.id + '/' + action, { version: item.version, ...extra }, status)).draft;
  const review = await act(draft, 'submit');
  await act(review, 'approve', {}, 400);
  assert.equal(sent.length, 0);
  const edited = await act(review, 'edit', { text: '港'.repeat(498) + '💡' });
  const approved = await act(await act(edited, 'submit'), 'approve');
  assert.equal((await act(approved, 'buffer')).status, 'buffer_draft');
  assert.equal(sent.length, 1);
  assert.ok(sent[0].token === 'mock-other-team');
  assert.equal(sent[0].channelId, 'other-team3');
  assert.equal(sent[0].network, 'threads');
  const statusPath = 'drafts/' + draft.id + '/buffer-status';
  await api(statusPath, {}, 403, editor);
  assert.deepEqual(await api(statusPath, { channelId: 'ignored' }), { status: 'scheduled' });
  assert.deepEqual(checks, [{ channelId: 'other-team3', bufferId: 'new-draft' }]);
  assert.doesNotMatch(JSON.stringify(await api(statusPath, {}, 502)), /private upstream/);
  assert.equal((await api('state')).drafts[0].status, 'buffer_draft');
  await api('channels/' + channel.id + '/archive', {});
  await api('drafts', post, 400);
  const archived = (await api('state')).brands[0].channels.find(c => c.id === channel.id);
  assert.equal(archived.archived, true);
  assert.equal(archived.canBuffer, false);
});

for (const provider of ['buffer', 'metricool']) {
  test(`Postbox account token takes precedence for ${provider} and blank disables the legacy fallback`, async t => {
    const { api, discoveredTokens, sent } = await fixture(t);
    const suffix = provider.toUpperCase() + '_TOKEN_COMPAT';
    const preferred = 'POSTBOX_' + suffix;
    const legacy = 'GROWTH_' + suffix;
    for (const key of [preferred, legacy]) {
      const prior = process.env[key];
      t.after(() => {
        if (prior === undefined) delete process.env[key];
        else process.env[key] = prior;
      });
      delete process.env[key];
    }

    const id = 'token-compat';
    const { account } = await api('accounts', {
      id, name: 'Fixture account', provider, plan: 'free', remoteId: provider === 'buffer' ? 'org-fixture' : '123',
    });
    assert.equal(account.env, preferred);
    assert.equal(account.ready, false);

    const discover = status => api(`accounts/${id}/discover`, {}, status);
    const state = () => api('state');
    process.env[legacy] = '  fixture-old  ';
    await discover(200);
    assert.equal((await state()).accounts[0].ready, true);

    let channel;
    if (provider === 'buffer') {
      ({ channel } = await api('channels', {
        brandId: 'tide', network: 'threads', name: 'Fixture feed', accountId: id, targetId: 'org-fixture0',
      }));
      assert.equal(channel.canBuffer, true);
    }

    process.env[preferred] = '  ';
    await discover(400);
    const disabled = await state();
    assert.equal(disabled.accounts[0].ready, false);
    if (channel) assert.equal(disabled.brands[0].channels.find(item => item.id === channel.id).canBuffer, false);

    process.env[preferred] = '  fixture-new  ';
    await discover(200);
    delete process.env[legacy];
    await discover(200);
    const enabled = await state();
    assert.equal(enabled.accounts[0].ready, true);
    assert.deepEqual(discoveredTokens, ['fixture-old', 'fixture-new', 'fixture-new']);
    if (channel) {
      assert.equal(enabled.brands[0].channels.find(item => item.id === channel.id).canBuffer, true);
      const { idea } = await api('ideas', { brandId: 'tide', title: 'Fixture idea' }, 201);
      let { draft } = await api('drafts', { ideaId: idea.id, channel: channel.id, text: 'Fixture draft' }, 201);
      for (const action of ['submit', 'approve', 'buffer']) {
        ({ draft } = await api(`drafts/${draft.id}/${action}`, { version: draft.version }));
      }
      assert.equal(draft.status, 'buffer_draft');
      assert.equal(sent[0].token, 'fixture-new');
    }
  });
}

test('owner manages file tokens and environment variables take precedence even when blank', async t => {
  const tokens = new Map();
  const admin = {
    claimed: () => true,
    getToken: (provider, id) => tokens.get(`${provider}/${id}`),
    setToken(provider, id, token) {
      const key = `${provider}/${id}`;
      if (token === null) tokens.delete(key);
      else tokens.set(key, token.trim());
    },
  };
  const { api, editor, discoveredTokens } = await fixture(t, admin);
  const id = 'file-token-fixture';
  const endpoint = `accounts/${id}/token`;
  const { account } = await api('accounts', {
    id, name: 'Fixture account', provider: 'buffer', plan: 'free', remoteId: 'fixture-org',
  });
  const legacy = account.env.replace(/^POSTBOX_/, 'GROWTH_');
  for (const key of [account.env, legacy]) {
    const previous = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const accountState = async () => (await api('state')).accounts.find(item => item.id === id);
  assert.equal((await accountState()).tokenSource, null);
  await api(endpoint, { token: 'fixture-file' }, 403, editor);
  await api(endpoint, { token: 42 }, 400);
  assert.deepEqual(await api(endpoint, { token: ' fixture-file ' }), { ok: true });
  assert.equal((await accountState()).tokenSource, 'file');
  assert.equal((await accountState()).ready, true);
  assert.ok(!JSON.stringify(await accountState()).includes('fixture-file'));
  await api(`accounts/${id}/discover`, {});

  process.env[legacy] = ' fixture-legacy ';
  assert.equal((await accountState()).tokenSource, 'env');
  await api(endpoint, { token: null }, 409);
  await api(`accounts/${id}/discover`, {});
  process.env[account.env] = '';
  const disabled = await accountState();
  assert.equal(disabled.tokenSource, 'env');
  assert.equal(disabled.ready, false);
  await api(endpoint, { token: 'fixture-replace' }, 409);
  await api(`accounts/${id}/discover`, {}, 400);
  assert.deepEqual(discoveredTokens, ['fixture-file', 'fixture-legacy']);

  delete process.env[account.env];
  delete process.env[legacy];
  assert.equal((await accountState()).tokenSource, 'file');
  await api(endpoint, { token: null });
  assert.equal((await accountState()).tokenSource, null);
  await api(endpoint, { token: 'fixture-file' });
  const { channel } = await api('channels', {
    brandId: 'tide', name: 'Fixture destination', network: 'threads', accountId: id, targetId: 'fixture-org0',
  });
  process.env[account.env] = 'fixture-override';
  await api(`accounts/${id}/archive`, {}, 403, editor);
  await api(`accounts/${id}/archive`, {}, 409);
  assert.equal(tokens.get(`buffer/${id}`), 'fixture-file');
  assert.equal((await accountState()).archived, false);
  await api(`channels/${channel.id}/archive`, {});
  await api(`accounts/${id}/archive`, {});
  assert.equal(tokens.has(`buffer/${id}`), false);
  assert.equal(process.env[account.env], 'fixture-override');
  assert.equal((await accountState()).archived, true);
  await api(endpoint, { token: 'fixture-file' }, 404);
});

test('native destinations require verification, reject duplicate bindings, and stay pinned after DID changes', async t => {
  let did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
  let verified = false;
  for (const name of ['POSTBOX_ENABLE_PUBLISH', 'POSTBOX_BLUESKY_NATIVE_ONE', 'GROWTH_BLUESKY_NATIVE_ONE',
    'POSTBOX_BLUESKY_NATIVE_TWO', 'GROWTH_BLUESKY_NATIVE_TWO']) {
    const previous = process.env[name];
    delete process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const { api, editor } = await fixture(t, createAdmin, ({ provider }) =>
    verified ? [{ id: did, name: 'Fixture feed', network: provider }] : []);
  const setup = (id, remoteId, status = 200) => api('accounts', {
    id, remoteId, name: id, provider: 'bluesky',
  }, status);

  await setup('native-invalid', '@fixture.test', 400);
  await setup('native-one', 'fixture.test');
  await api('accounts/native-one/token', { token: 'fixture-native-token' });
  await api('accounts/native-one/discover', {}, 502);
  const bind = (body, status = 200) => api('channels', {
    brandId: 'tide', name: 'Native fixture', network: 'bluesky', accountId: 'native-one', targetId: did, ...body,
  }, status);
  await bind({}, 400);
  verified = true;
  await api('accounts/native-one/discover', {}, 403, editor);
  await api('accounts/native-one/discover', {});
  await bind({ network: 'threads' }, 400);
  const { channel } = await bind({});
  assert.equal(channel.provider, 'bluesky');
  assert.equal(channel.targetName, 'Fixture feed');
  assert.equal(channel.canBuffer, false);
  assert.equal(channel.canPublish, false);

  process.env.POSTBOX_ENABLE_PUBLISH = '1';
  const channelState = async () => (await api('state')).brands[0].channels.find(item => item.id === channel.id);
  assert.equal((await channelState()).canPublish, true);
  await setup('native-two', 'second.test');
  await api('accounts/native-two/token', { token: 'fixture-second-token' });
  await api('accounts/native-two/discover', {});
  await bind({ brandId: 'fern', accountId: 'native-two' }, 409);
  const state = await api('state');
  assert.equal(state.accounts[1].targets[0].assigned, true);
  assert.ok(!JSON.stringify(state).includes('fixture-native-token'));

  did = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';
  await api('accounts/native-one/discover', {});
  assert.equal((await channelState()).canPublish, false);
  await api(`channels/${channel.id}/archive`, {});
  assert.equal((await channelState()).canPublish, false);
});

test('guided Buffer connection saves credentials only after a successful owner lookup', async t => {
  const { api, editor, discoveredTokens, restart } = await fixture(t, createAdmin, ({ organizations, remoteId }) => {
    if (organizations) return [{ id: 'studio', name: 'Studio' }];
    if (remoteId === 'missing') return [];
    if (remoteId !== 'studio') throw new Error('Provider error');
    return [{ id: 'feed', name: 'Studio notes', network: 'threads' }];
  });
  const key = { token: 'fixture-buffer-api' };
  const details = { ...key, name: 'Studio', remoteId: 'studio', plan: 'free' };
  await api('accounts/buffer-organizations', key, 403, editor);
  await api('accounts/connect-buffer', details, 403, editor);
  assert.equal(discoveredTokens.length, 0);
  assert.deepEqual((await api('accounts/buffer-organizations', key)).organizations, [{ id: 'studio', name: 'Studio' }]);
  await api('accounts/connect-buffer', { ...details, remoteId: 'missing' }, 400);
  await api('accounts/connect-buffer', { ...details, remoteId: 'failed' }, 502);
  assert.equal((await api('state')).accounts.length, 0);
  const { id } = await api('accounts/connect-buffer', details);
  await api('accounts/connect-buffer', details, 409);
  await restart();
  const { accounts } = await api('state');
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].id, id);
  assert.equal(accounts[0].tokenSource, 'file');
  assert.equal(accounts[0].targets[0].id, 'feed');
  assert.ok(!JSON.stringify(accounts).includes(key.token));
  await api('accounts/' + id + '/discover', {});
  assert.ok(discoveredTokens.every(token => token === key.token));
});

test('Buffer expiry reminders follow the key, reject bad dates and stay private', async t => {
  const { api, editor, restart } = await fixture(t, createAdmin);
  const id = 'dated-key';
  await api('accounts', { id, name: 'Desk', provider: 'buffer', plan: 'free', remoteId: 'fixture-org' });
  const route = 'accounts/' + id;
  const date = '2030-06-08';
  await api(route + '/token', { token: 'first-fictional', expiresOn: date });
  const read = async () => (await api('state')).accounts[0].expiresOn;
  await restart();
  assert.equal(await read(), date);
  await api(route + '/expiry', { expiresOn: '2030-02-29' }, 400);
  await api(route + '/expiry', { expiresOn: date }, 403, editor);
  assert.equal(await read(), date);
  await api(route + '/token', { token: 'second-fictional' });
  assert.equal(await read(), undefined);
  await api(route + '/expiry', { expiresOn: date });
  assert.equal(await read(), date);
  await api(route + '/expiry', { expiresOn: null });
  assert.equal(await read(), undefined);
});

test('a refreshed Mastodon limit gates approved Buffer drafts before delivery', async t => {
  let limit = 900;
  const { account, api, sent } = await fixture(t, undefined, () => [
    { id: 'pier', name: 'Pier', network: 'mastodon', limit },
  ]);
  await account('harbour');
  const { channel } = await api('channels', {
    brandId: 'tide', network: 'mastodon', name: 'Pier', accountId: 'harbour', targetId: 'pier', limit: 800,
  });
  assert.equal(channel.limit, 800);
  const { idea } = await api('ideas', { brandId: 'tide', title: 'Harbour' }, 201);
  const { draft } = await api('drafts', { ideaId: idea.id, text: 'a'.repeat(700), channel: channel.id }, 201);
  const act = async (row, action, status) => (await api('drafts/' + row.id + '/' + action, { version: row.version }, status)).draft;
  const approved = await act(await act(draft, 'submit'), 'approve');
  limit = 600;
  await api('accounts/harbour/discover', {});
  await act(approved, 'buffer', 400);
  assert.equal(sent.length, 0);
  limit = 900;
  await api('accounts/harbour/discover', {});
  await act(approved, 'buffer');
  assert.equal(sent[0].limit, 800);
});

test('Buffer warnings survive restart, remain owner-only and clear after rechecking', async t => {
  let reason;
  const { api, editor, account, restart } = await fixture(t, undefined, ({ reportIssue }) => {
    if (!reason) return [{ id: 'east', name: 'East', network: 'facebook_page' }];
    if (reason !== 'unavailable') reportIssue('east', reason);
    return [];
  });
  await account('coast');
  const { channel } = await api('channels', { brandId: 'fern', accountId: 'coast',
    targetId: 'east', network: 'facebook_page', name: 'East' });
  const current = async key => (await api('state', undefined, 200, key)).brands
    .flatMap(b => b.channels).find(c => c.id === channel.id);
  for (reason of ['disconnected', 'locked', 'unavailable']) {
    assert.deepEqual((await api('accounts/coast/discover', {})).targets, []);
    await restart();
    const row = await current();
    assert.equal(row.canBuffer, false);
    assert.equal(row.bufferIssue, reason);
    assert.equal(row.bufferAccountId, 'coast');
    assert.equal((await current(editor)).bufferIssue, undefined);
    assert.equal((await current(editor)).bufferAccountId, undefined);
  }
  reason = null;
  await api('accounts/coast/discover', {});
  assert.equal((await current()).canBuffer, true);
  assert.equal((await current()).bufferIssue, undefined);
});

test('missing Buffer channels allow owner-only cached Page selection until reconnected', async t => {
  let online = true, scans = 0;
  const page = { name: 'East Pier', id: '124' };
  const { api, editor, account, sent } = await fixture(t, undefined, () =>
    online ? [{ network: 'facebook_page', id: 'east', name: 'East' }] : [], async () => {
    scans++;
    return [page];
  });
  await account('east');
  const { channel } = await api('channels', { brandId: 'fern', accountId: 'east',
    targetId: 'east', network: 'facebook_page', name: 'East' });
  const body = { brandId: 'fern', channel: channel.id, mode: 'list' };
  await api('facebook-pages', { ...body, mode: 'scan' });
  online = false;
  await api('accounts/east/discover', {});
  await api('facebook-pages', body, 403, editor);
  await api('facebook-pages', { ...body, brandId: 'tide' }, 400);
  await api('linkedin-pages', body, 400);
  await api('facebook-pages', { ...body, mode: 'scan' }, 400);
  assert.deepEqual(await api('facebook-pages', body), { offline: true, pages: [page] });
  const { idea } = await api('ideas', { brandId: 'fern', title: 'Visit' }, 201);
  const mentions = [{ ...page, start: 0 }];
  let { draft } = await api('drafts', { ideaId: idea.id, channel: channel.id, text: '@East Pier', mentions }, 201);
  assert.deepEqual(draft.mentions, mentions);
  const path = 'drafts/' + draft.id + '/';
  for (const action of ['submit', 'approve']) draft = (await api(path + action, { version: draft.version })).draft;
  assert.ok(!draft.allowedActions.includes('buffer'));
  await api(path + 'buffer', { version: draft.version, mentions }, 403);
  assert.equal(scans, 1);
  assert.equal(sent.length, 0);
  online = true;
  await api('accounts/east/discover', {});
  assert.equal((await api('facebook-pages', body)).offline, undefined);
  await api('channels/' + channel.id + '/archive', {});
  await api('facebook-pages', body, 400);
});

test('owners reuse saved Pages across brands and accounts with separate networks and channel-local scans', async t => {
  const scans = [];
  const page = { id: '123', name: 'Pier Gallery' };
  const company = { id: '123', name: 'Tide Studio', vanityName: 'tide-studio' };
  const { api, sent, account, editor, restart } = await fixture(t, undefined, ({ remoteId }) =>
    ['facebook_page', 'linkedin'].map(network => ({ network, name: network, id: remoteId + network })),
    async ({ network, channelId }) => {
      scans.push(channelId);
      return network === 'linkedin' ? [company] : [page];
    });
  async function bind(accountId, brandId, network) {
    const { channel } = await api('channels', { brandId, accountId, network,
      name: accountId + network, targetId: accountId + network });
    const body = { channel: channel.id, brandId };
    const path = network === 'linkedin' ? 'linkedin-pages' : 'facebook-pages';
    const lookup = (mode = 'list', automatic) => api(path, { ...body, mode, automatic });
    return { lookup, body, path };
  }
  await account('north');
  await account('south');
  const pairs = [];
  for (const network of ['facebook_page', 'linkedin']) {
    const source = await bind('north', 'tide', network);
    const dest = await bind('south', 'fern', network);
    const expected = network === 'linkedin' ? company : page;
    const foreign = network === 'linkedin' ? page : company;
    await source.lookup('scan');
    await source.lookup('configure', true);
    await restart();
    const result = await dest.lookup();
    assert.deepEqual(result.pages, [expected]);
    assert.equal(result.checked, null);
    assert.equal(result.automatic, false);
    await api(dest.path, { ...dest.body, mode: 'list' }, 403, editor);
    const { idea } = await api('ideas', { brandId: 'fern', title: 'New show' }, 201);
    const save = ({ id, name }, status) => api('drafts', { ideaId: idea.id, channel: dest.body.channel,
      text: '@' + name, mentions: [{ id, name, start: 0 }] }, status);
    await save(foreign, 400);
    let { draft } = await save(expected, 201);
    assert.equal(draft.mentions[0].name, expected.name);
    const path = 'drafts/' + draft.id + '/';
    for (const action of ['submit', 'approve']) draft = (await api(path + action, { version: draft.version })).draft;
    await api(path + 'buffer', { version: draft.version, mentions: draft.mentions });
    const payload = sent.at(-1);
    assert.equal(payload.channelId, 'south' + network);
    assert.equal(payload.token, 'mock-south');
    assert.equal(payload.annotations[0].text, expected.name);
    assert.equal(payload.annotations[0].vanityName, expected.vanityName);
    assert.deepEqual((await dest.lookup('scan')).pages, [expected]);
    pairs.push({ source, dest, expected });
  }
  for (const { source, dest, expected } of pairs) {
    assert.deepEqual((await source.lookup()).pages, [expected]);
    assert.deepEqual((await source.lookup('forget')).pages, [expected]);
    await api('channels/' + dest.body.channel + '/archive', {});
    assert.deepEqual((await source.lookup()).pages, []);
  }
  assert.deepEqual(scans, ['northfacebook_page', 'southfacebook_page', 'northlinkedin', 'southlinkedin']);
});

test('Page lookup stays owner-only and handoff rechecks saved tags before reserving', async t => {
  let scans = 0;
  const page = { name: 'Port Vale', id: '123' };
  const { api, sent, editor, account, restart } = await fixture(t, undefined, () =>
    ['east', 'west'].map(id => ({ network: 'facebook_page', id, name: id })), async destination => {
    scans++;
    assert.equal(destination.channelId, 'east');
    assert.equal(destination.organizationId, 'coast');
    assert.equal(destination.token, 'mock-coast');
    return [page];
  });
  await account('coast');
  const bind = async name => (await api('channels', { brandId: 'fern', accountId: 'coast',
    targetId: name, network: 'facebook_page', name })).channel.id;
  const channel = await bind('east');
  const body = { brandId: 'fern', channel, mode: 'scan' };
  await api('facebook-pages', body, 403, editor);
  await api('facebook-pages', { ...body, brandId: 'tide' }, 400);
  await api('facebook-pages', { ...body, channel: 'facebook_page' }, 400);
  assert.equal(scans, 0);
  assert.deepEqual((await api('facebook-pages', body)).pages, [page]);
  await restart();
  assert.deepEqual((await api('facebook-pages', { ...body, mode: 'list' })).pages, [page]);
  assert.deepEqual((await api('facebook-pages', { ...body, channel: await bind('west'), mode: 'list' })).pages, [page]);
  assert.equal(scans, 1);
  const { idea } = await api('ideas', { brandId: 'fern', title: 'Open studios' }, 201);
  const text = 'Meet @Port Vale';
  const mentions = [{ ...page, start: 5 }];
  await api('drafts', { ideaId: idea.id, channel, text, mentions }, 403, editor);
  await api('drafts', { ideaId: idea.id, channel, text, mentions: [{ ...mentions[0], start: 2 }] }, 400);
  const { drafts: [picked] } = await api('draft-batch', {
    ideaId: idea.id, drafts: [{ channel, text, mentions: [{ ...mentions[0], extra: 'discard' }] }],
  }, 201);
  await restart();
  const snapshot = async key => (await api('state', undefined, 200, key)).drafts.find(d => d.id === picked.id);
  assert.deepEqual((await snapshot()).mentions, mentions);
  assert.equal((await snapshot(editor)).mentions, undefined);
  assert.equal((await snapshot(editor)).pageTags, undefined);
  const edit = 'drafts/' + picked.id + '/edit';
  const amended = await api(edit, { version: 1, text: text + ' today.', mentions });
  assert.deepEqual(amended.draft.mentions, mentions);
  await api(edit, { version: 1, text: 'Stale edit' }, 409);
  assert.deepEqual((await snapshot()).mentions, mentions);
  await api(edit, { version: 2, text: 'No tag' });
  assert.equal((await snapshot()).mentions, undefined);
  let { draft } = await api('drafts', { ideaId: idea.id, channel, text }, 201);
  const path = 'drafts/' + draft.id + '/';
  for (const step of ['submit', 'approve']) draft = (await api(path + step, { version: draft.version })).draft;
  const choice = { ...page, start: 5 };
  for (const mentions of [[{ ...choice, id: '999' }], [{ ...choice, start: 6 }], [choice, choice]]) {
    await api(path + 'buffer', { version: draft.version, mentions }, 400);
  }
  assert.equal(sent.length, 0);
  const saved = await api(path + 'buffer', { version: draft.version, mentions: [choice] });
  assert.equal(saved.draft.text, text);
  assert.equal(sent[0].text, 'Meet Port Vale');
  assert.deepEqual(sent[0].annotations[0].indices, [5, 14]);
});

test('public Buffer queue requires owner, opt-in, saved tags, exact version and confirmation', async t => {
  const old = process.env.POSTBOX_ENABLE_BUFFER_QUEUE;
  t.after(() => {
    if (old === undefined) delete process.env.POSTBOX_ENABLE_BUFFER_QUEUE;
    else process.env.POSTBOX_ENABLE_BUFFER_QUEUE = old;
  });
  const page = { name: 'Port Vale', id: '812' };
  const calls = [];
  const { api, editor, account, sent, restart } = await fixture(t, undefined, () =>
    [{ id: 'east', network: 'facebook_page', name: 'East' }], async () => [page], async request => {
    calls.push(request);
    return { status: 'queued', id: 'scheduled-1', dueAt: '2030-01-01T20:00:00.000Z' };
  });
  await account('coast');
  const { channel } = await api('channels', { brandId: 'fern', accountId: 'coast', targetId: 'east', network: 'facebook_page', name: 'East' });
  await api('facebook-pages', { brandId: 'fern', channel: channel.id, mode: 'scan' });
  const { idea } = await api('ideas', { brandId: 'fern', title: 'Harbour visit' }, 201);
  const mentions = [{ ...page, start: 5 }];
  const create = async () => (await api('drafts', { ideaId: idea.id, channel: channel.id, text: 'Meet @Port Vale', mentions }, 201)).draft;
  const draft = await create();
  const other = await create();
  const path = 'drafts/' + draft.id + '/queue_buffer';
  const body = { ideaId: idea.id, channel: channel.id, version: 1, confirm: true, mentions };
  delete process.env.POSTBOX_ENABLE_BUFFER_QUEUE;
  await api(path, body, 403);
  process.env.POSTBOX_ENABLE_BUFFER_QUEUE = '1';
  await api(path, body, 403, editor);
  await api(path, { ...body, version: 2 }, 409);
  for (const changes of [{ confirm: 'true' }, { ideaId: 'other' }, { channel: 'other' }, { mentions: [] }]) {
    await api(path, { ...body, ...changes }, 400);
  }
  assert.equal(calls.length, 0);
  const { draft: queued } = await api(path, { ...body, text: 'Ignore this' });
  assert.equal(queued.status, 'buffer_queued');
  assert.equal(queued.scheduledAt, '2030-01-01T20:00:00.000Z');
  assert.equal(queued.bufferId, 'scheduled-1');
  assert.deepEqual(queued.allowedActions, []);
  await api(path, body, 409);
  await api('drafts/' + other.id + '/queue_buffer', body, 409);
  assert.equal(calls.length, 1);
  assert.equal(sent.length, 0);
  assert.equal(calls[0].text, 'Meet Port Vale');
  assert.equal(calls[0].annotations[0].content, page.id);
  await restart();
  const state = await api('state');
  assert.equal(state.drafts.find(d => d.id === draft.id).status, 'buffer_queued');
  assert.deepEqual(state.activity.filter(a => a.draftId === draft.id).map(a => a.action),
    ['buffer_queued', 'queue_buffer', 'approve', 'create']);
});

test('Buffer queue reserves before I/O, stops duplicates, recovers interruption and separates unscheduled outcomes', async t => {
  const old = process.env.POSTBOX_ENABLE_BUFFER_QUEUE;
  t.after(() => {
    if (old === undefined) delete process.env.POSTBOX_ENABLE_BUFFER_QUEUE;
    else process.env.POSTBOX_ENABLE_BUFFER_QUEUE = old;
  });
  process.env.POSTBOX_ENABLE_BUFFER_QUEUE = '1';
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let attempts = 0;
  const { api, account, editor, dbPath, restart } = await fixture(t, undefined, undefined, undefined, async () => {
    attempts++;
    if (attempts === 1) {
      started.resolve();
      return finish.promise;
    }
    if (attempts === 2) return { status: 'rejected' };
    return { status: 'draft', id: 'needs-approval' };
  });
  await account('river');
  const { channel } = await api('channels', { brandId: 'fern', accountId: 'river', targetId: 'river1', network: 'threads', name: 'River' });
  const { idea } = await api('ideas', { brandId: 'fern', title: 'Open day' }, 201);
  const create = async text => (await api('drafts', { ideaId: idea.id, channel: channel.id, text }, 201)).draft;
  const post = await create('East pier');
  const duplicate = await create('Other version');
  const body = { ideaId: idea.id, channel: channel.id, version: 1, confirm: true, mentions: [] };
  const path = 'drafts/' + post.id + '/';
  const request = api(path + 'queue_buffer', body);
  await started.promise;
  const current = async () => (await api('state')).drafts.find(d => d.id === post.id);
  try {
    assert.equal((await current()).status, 'queueing');
    await api('channels/' + channel.id + '/archive', {}, 409);
    await api(path + 'queue_buffer', body, 409);
    await api('drafts/' + duplicate.id + '/queue_buffer', body, 409);
  } finally { finish.resolve({ status: 'uncertain' }); }
  assert.equal((await request).draft.status, 'queue_uncertain');
  assert.equal(attempts, 1);
  const resolve = { version: 3, found: false };
  await api(path + 'resolve', resolve, 403, editor);
  assert.equal((await api(path + 'resolve', resolve)).draft.status, 'approved');
  assert.equal((await api(path + 'queue_buffer', { ...body, version: 4 })).draft.status, 'approved');
  assert.equal((await api(path + 'queue_buffer', { ...body, version: 6 })).draft.status, 'buffer_draft');
  assert.equal(attempts, 3);
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare("UPDATE drafts SET status='queueing',bufferId=NULL WHERE id=?").run(post.id);
  } finally { db.close(); }
  await restart();
  const recovered = await current();
  assert.equal(recovered.status, 'queue_uncertain');
  assert.deepEqual(recovered.allowedActions, ['resolve']);
  assert.equal((await api(path + 'resolve', { version: recovered.version, found: true })).draft.status, 'buffer_queued');
  assert.equal(attempts, 3);
});

test('editor cannot see or modify the mention directory, X is manual only', async t => {
  const { api, editor, account } = await fixture(t);
  assert.ok(!Object.hasOwn(await api('state', undefined, 200, editor), 'mentionHandles'));
  await api('mentions', { entry: { name: 'Studio', twitter: 'studio' } }, 403, editor);
  await account('coast');
  const destination = { brandId: 'fern', name: 'X', network: 'twitter' };
  await api('channels', { ...destination, accountId: 'coast' }, 400);
  const { channel } = await api('channels', destination);
  assert.equal(channel.provider, 'manual');
  assert.equal(channel.canBuffer, false);
});

test('manual page releases only approved channels, survives restarts and invalidates stale approvals on edits', async t => {
  const old = process.env.POSTBOX_ENABLE_BUFFER_QUEUE;
  process.env.POSTBOX_ENABLE_BUFFER_QUEUE = '1';
  t.after(() => {
    if (old == null) delete process.env.POSTBOX_ENABLE_BUFFER_QUEUE;
    else process.env.POSTBOX_ENABLE_BUFFER_QUEUE = old;
  });
  let status = 'draft', hold;
  const sent = [], checks = [];
  const { api, account, editor, restart, release } = await fixture(t, createAdmin, undefined, undefined, async message => {
    sent.push(message.text);
    return { status: 'queued', id: 'queued', dueAt: '2035-07-01T13:00:00Z' };
  }, undefined, async url => {
    checks.push(url.href);
    if (hold) {
      const current = hold;
      hold = null;
      current.enter.resolve();
      await current.resume.promise;
      return 'live';
    }
    return status;
  });
  const origin = 'https://travel.example.org';
  const sites = { sites: [origin] };
  await api('public-sites', sites, 403, editor);
  await api('public-sites', { sites: ['http://insecure.example.org'] }, 400);
  await api('public-sites', sites);
  await account('coast');
  const { channel } = await api('channels', { brandId: 'tide', accountId: 'coast', targetId: 'coast0', network: 'threads', name: 'Tide' });
  const { ideas } = await api('ideas', { variants: [{ brandId: 'tide' }, { brandId: 'fern' }], title: 'Summer routes' }, 201);
  const id = ideas[0].id, path = 'ideas/' + id + '/page';
  const next = articleUrl => ({ previousUrl: null, ideaRevision: null, articleUrl });
  const first = origin + '/summer', second = origin + '/fall';
  await api(path, next(first), 403, editor);
  await api('ideas/' + id + '/check-page', {}, 403, editor);
  for (const url of ['https://elsewhere.example.org/a', origin + '/a?preview=true', origin + '/a#private',
    'https://person@travel.example.org/', 'https://127.0.0.1/page', origin + '.evil.org/page']) {
    await api(path, next(url), 400);
  }
  assert.deepEqual(checks, []);
  const payload = { ideaId: id, channel: channel.id, text: 'Summer guide' };
  const { draft } = await api('drafts', payload, 201);
  const other = (await api('drafts', { ...payload, text: 'Second version' }, 201)).draft;
  const route = 'drafts/' + draft.id + '/';
  const approve = { ideaId: id, channel: channel.id, version: 1, confirm: true, mentions: [] };
  const find = async () => (await api('state')).drafts.find(d => d.id === draft.id);
  const idea = async () => (await api('state')).ideas.find(i => i.id === id);
  const change = async articleUrl => {
    const current = await idea();
    return api(path, { previousUrl: current.articleUrl ?? null, ideaRevision: current.ideaRevision, articleUrl });
  };
  assert.equal((await api(path, next(first))).articleState, 'draft');
  assert.ok((await api('state')).ideas.every(i => i.articleUrl === first));
  await api(path, next(second), 409);
  await api(route + 'queue_buffer', approve, 409);
  const wait = { ...approve, version: (await find()).version, articleUrl: first };
  await api(route + 'queue_live', wait, 403, editor);
  await api(route + 'queue_live', { ...wait, confirm: false }, 400);
  await api(route + 'queue_live', wait);
  await api('drafts/' + other.id + '/queue_live', wait, 409);
  await api('public-sites', { sites: [] }, 409);
  await restart();
  status = 'unavailable';
  await release();
  assert.equal((await find()).status, 'waiting_live');
  assert.equal((await idea()).articleState, 'unavailable');
  status = 'draft';
  const delayed = hold = { enter: Promise.withResolvers(), resume: Promise.withResolvers() };
  const pending = release();
  await delayed.enter.promise;
  await change(second);
  delayed.resume.resolve();
  await pending;
  assert.equal((await find()).status, 'draft');
  assert.equal((await idea()).articleUrl, second);
  assert.deepEqual(sent, []);
  await api(route + 'queue_live', { ...wait, version: (await find()).version }, 409);
  await api(route + 'queue_live', { ...wait, version: (await find()).version, articleUrl: second });
  await change(null);
  assert.equal((await find()).status, 'draft');
  assert.equal((await idea()).articleUrl, undefined);
  await change(first);
  await api(route + 'queue_live', { ...wait, version: (await find()).version });
  await release();
  assert.deepEqual(sent, []);
  status = 'live';
  await Promise.all([release(), release()]);
  await release();
  assert.deepEqual(sent, ['Summer guide']);
  assert.equal((await find()).status, 'buffer_queued');
  assert.equal((await idea()).articleState, 'live');
  await change(second);
  assert.equal((await find()).status, 'buffer_queued');
  const otherVersion = (await api('state')).drafts.find(d => d.id === other.id).version;
  await api('drafts/' + other.id + '/queue_buffer', { ...wait, version: otherVersion, articleUrl: second }, 409);
  assert.equal(sent.length, 1);
  await api('public-sites', { sites: [] });
  assert.equal((await idea()).articleState, 'unavailable');
  const before = checks.length;
  await api('ideas/' + id + '/check-page', {}, 400);
  assert.equal(checks.length, before);
  await change(null);
  assert.equal((await idea()).articleUrl, undefined);
});

test('authenticated EmDash wakeups target one entry and race safely with fallback polling', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const secret = crypto.randomUUID();
  const origin = 'https://blog.example.test';
  const settings = { POSTBOX_ENABLE_BUFFER_QUEUE: '1', POSTBOX_EMDASH_ORIGIN: origin,
    POSTBOX_EMDASH_BRAND_ID: 'tide', POSTBOX_BRIEF_TOKEN: crypto.randomUUID(),
    POSTBOX_EMDASH_WEBHOOK_TOKEN: secret };
  for (const [name, value] of Object.entries(settings)) {
    const prior = process.env[name];
    process.env[name] = value;
    t.after(() => { if (prior === undefined) delete process.env[name]; else process.env[name] = prior; });
  }
  const checked = [], sent = [], live = new Set();
  let visible = false, delay, fail = false;
  const app = await fixture(t, undefined, undefined, undefined, async ({ text }) => {
    sent.push(text);
    if (text === 'pier') throw new Error('Simulated lost reply');
    return { status: 'queued', id: 'test-' + text, dueAt: '2031-05-01T20:00:00Z' };
  }, async (url, options) => {
    const id = url.split('/').at(-1);
    if (options.method === 'HEAD') {
      assert.equal(options.headers, undefined);
      return new Response(null, { status: visible ? 200 : 404 });
    }
    checked.push(id);
    if (fail) return new Response(null, { status: 503 });
    const brief = { id, live: live.has(id), title: id, summary: '', url: origin + '/posts/' + id };
    if (delay && id === 'ferry') await delay();
    return Response.json(brief);
  });
  const { api, release } = app;
  const hook = 'emdash/published';
  await api(hook, { id: 'pier' }, 401);
  await api(hook, { id: 'pier' }, 401, settings.POSTBOX_BRIEF_TOKEN);
  await api('state', undefined, 401, secret);
  await api(hook, { id: 'bad/url' }, 400, secret);
  await api(hook, { id: 'pier', live: true }, 400, secret);
  await api(hook, { id: 'x'.repeat(1024) }, 413, secret);
  delete process.env.POSTBOX_EMDASH_WEBHOOK_TOKEN;
  await api(hook, { id: 'pier' }, 404, secret);
  process.env.POSTBOX_EMDASH_WEBHOOK_TOKEN = settings.POSTBOX_BRIEF_TOKEN;
  await api(hook, { id: 'pier' }, 404, secret);
  process.env.POSTBOX_EMDASH_WEBHOOK_TOKEN = secret;
  const notify = id => api(hook, { id }, 202, secret);
  await notify('unknown');
  await app.account('coast');
  assert.deepEqual(checked, []);
  const { channel } = await api('channels', { brandId: 'tide', accountId: 'coast', targetId: 'coast0', network: 'threads', name: 'News' });
  for (const id of ['pier', 'ferry', 'missed', 'unapproved']) {
    const idea = await api('emdash', { id });
    const { draft } = await api('drafts', { ideaId: idea.id, channel: channel.id, text: id }, 201);
    if (id !== 'unapproved') await api('drafts/' + draft.id + '/queue_live', {
      version: 1, ideaId: idea.id, channel: channel.id, articleUrl: idea.articleUrl, confirm: true, mentions: [],
    });
  }
  const status = async text => (await api('state')).drafts.find(d => d.text === text).status;
  const until = async condition => {
    for (let i = 0; i < 100; i++) {
      if (await condition()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('Release worker did not finish');
  };
  checked.length = 0;
  live.add('pier');
  fail = true;
  await notify('unapproved');
  await notify('pier');
  await until(() => checked.length === 1);
  fail = false;
  await notify('pier');
  await until(() => checked.length === 2);
  assert.equal(await status('pier'), 'waiting_live');
  assert.deepEqual(sent, []);
  visible = true;
  await Promise.all([notify('pier'), notify('pier')]);
  await until(async () => await status('pier') === 'queue_uncertain');
  assert.ok(checked.every(id => id === 'pier'));
  assert.deepEqual(sent, ['pier']);

  // The poll read an unpublished brief just before the event. The event
  // must return while that read is blocked, then recheck after it finishes.
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  delay = () => { started.resolve(); return resume.promise; };
  const poll = release();
  await started.promise;
  live.add('ferry');
  try {
    await Promise.all([notify('ferry'), notify('ferry')]);
  } finally { resume.resolve(); }
  await poll;
  assert.equal(await status('ferry'), 'buffer_queued');
  live.add('missed');
  await Promise.all([notify('pier'), notify('ferry')]);
  t.mock.timers.tick(59_999);
  assert.equal(await status('missed'), 'waiting_live');
  t.mock.timers.tick(1);
  await until(async () => await status('missed') === 'buffer_queued');
  await release();
  assert.equal(await status('pier'), 'queue_uncertain');
  assert.equal(await status('unapproved'), 'draft');
  assert.deepEqual(sent, ['pier', 'ferry', 'missed']);
});

test('publication tracking checks only due queue IDs, coalesces checks and retries just the EmDash receipt', async t => {
  const origin = 'https://blog.example.test';
  const settings = { POSTBOX_EMDASH_ORIGIN: origin, POSTBOX_EMDASH_BRAND_ID: 'tide', POSTBOX_ENABLE_BUFFER_QUEUE: '1',
    POSTBOX_TRACK_BUFFER: '1', POSTBOX_BRIEF_TOKEN: crypto.randomUUID(), POSTBOX_EMDASH_RESULTS_TOKEN: crypto.randomUUID(),
    POSTBOX_EMDASH_RESULTS_URL: origin + '/api/results' };
  for (const [key, value] of Object.entries(settings)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  let time = Date.parse('2031-05-01T19:59:00Z');
  const checks = [], sends = [], events = [];
  const url = 'https://www.facebook.com/permalink.php?story_fbid=456&id=123';
  const app = await fixture(t, undefined, () => [{ id: 'coast0', network: 'facebook_page', name: 'News' }], undefined, async ({ text }) => {
    sends.push(text);
    return { status: 'queued', id: 'post-' + sends.length, dueAt: '2031-05-01T20:00:00Z' };
  }, async (_, options) => options.method === 'HEAD' ? new Response(null) :
    Response.json({ id: 'ferry', live: true, title: 'Ferry', summary: '', url: origin + '/posts/ferry' }), undefined, {
    clock: () => new Date(time),
    getBufferStatus: async ({ bufferId, channelId }) => {
      checks.push({ bufferId, channelId });
      if (checks.length === 1) throw new Error('private upstream error');
      return { status: 'sent', externalLink: url + '&tracking=private#fragment', sentAt: '2031-05-01T20:00:20Z' };
    },
    publicationRequest: async (endpoint, options) => {
      const event = JSON.parse(options.body);
      events.push({ event, endpoint, key: options.headers['Idempotency-Key'], redirect: options.redirect,
        authorized: options.headers.Authorization === 'Bearer ' + settings.POSTBOX_EMDASH_RESULTS_TOKEN });
      return new Response(null, { status: events.length === 1 ? 503 : 202 });
    },
  });
  const { api, account, check } = app;
  await account('coast');
  const { channel } = await api('channels', { brandId: 'tide', accountId: 'coast', targetId: 'coast0', network: 'facebook_page', name: 'News' });
  const idea = await api('emdash', { id: 'ferry' });
  const { draft } = await api('drafts', { ideaId: idea.id, channel: channel.id, text: 'Private draft' }, 201);
  const path = 'drafts/' + draft.id + '/queue_buffer';
  const body = { ideaId: idea.id, channel: channel.id, version: 1, confirm: true, mentions: [] };
  body.articleUrl = idea.articleUrl;
  await api(path, body);
  await check();
  assert.equal(checks.length, 0);
  time += 60000;
  await Promise.all([check(), check()]);
  await check();
  assert.deepEqual(checks, [{ bufferId: 'post-1', channelId: 'coast0' }]);
  assert.equal(events.length, 0);
  time += 60000;
  await app.restart();
  await check();
  const state = await api('state');
  const row = state.drafts.find(d => d.id === draft.id);
  assert.equal(row.status, 'buffer_queued');
  assert.deepEqual(row.publication, { status: 'sent', url, sentAt: '2031-05-01T20:00:20.000Z' });
  assert.doesNotMatch(JSON.stringify(state), /api\/results|publicationNotifyAt|publicationCheckAt|private upstream|tracking=private/);
  assert.equal(events.length, 1);
  const eventId = events[0].key;
  assert.ok(eventId);
  assert.deepEqual(events[0], { event: { eventId, id: 'ferry', network: 'facebook_page', sentAt: row.publication.sentAt, url },
    endpoint: settings.POSTBOX_EMDASH_RESULTS_URL, key: eventId, authorized: true, redirect: 'error' });
  await app.restart();
  time += 60000;
  await check();
  time += 600000;
  await check();
  assert.deepEqual(events, [events[0], events[0]]);
  assert.equal(checks.length, 2);
  await api(path, body, 409);
  assert.deepEqual(sends, ['Private draft']);
});

const storeUrls = [
  'https://chromewebstore.google.com/detail/atlas/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa?hl=en',
  'https://addons.mozilla.org/api/v5/addons/addon/atlas@example.test/',
];

async function storeDesk(t, { onRead, queue, page } = {}) {
  const old = process.env.POSTBOX_ENABLE_BUFFER_QUEUE;
  process.env.POSTBOX_ENABLE_BUFFER_QUEUE = '1';
  t.after(() => {
    if (old === undefined) delete process.env.POSTBOX_ENABLE_BUFFER_QUEUE;
    else process.env.POSTBOX_ENABLE_BUFFER_QUEUE = old;
  });
  let time = Date.now();
  const calls = [], reads = [];
  const desk = await fixture(t, ({ config, dir }) => createAdmin({ config, dir }), undefined, undefined, async payload => {
    calls.push(payload);
    return queue?.() ?? { status: 'queued', id: 'post-' + calls.length, dueAt: '2032-01-01T20:00:00.000Z' };
  }, undefined, page ?? (async url => {
    reads.push(url.href);
    const version = await onRead?.(url.href) ?? '0.0.13';
    return { body: url.href === storeUrls[0] ? '<dt>Version</dt><dd>' + version + '</dd>' :
      JSON.stringify({ current_version: { version } }) };
  }), { clock: () => new Date(time) });
  const { account, api } = desk;
  if (!page) await api('public-sites', { sites: [], watchPresets: ['chrome','firefox'] });
  await account('coast');
  const { idea } = await api('ideas', { brandId: 'tide', title: 'New atlas' }, 201);
  const drafts = [];
  for (const i of [0, 1]) {
    const { channel } = await api('channels', { brandId: 'tide', accountId: 'coast', targetId: 'coast' + i, network: 'threads', name: 'Feed ' + i });
    const { draft } = await api('drafts', { ideaId: idea.id, channel: channel.id, text: 'Discover Atlas ' + i }, 201);
    drafts.push({ id: draft.id, version: draft.version });
  }
  const path = 'ideas/' + idea.id + '/watch/';
  const body = { checks: storeUrls.map(url => ({ url, kind: 'preset', target: '0.0.13' })), drafts };
  const approve = id => api(path + 'approve', { id, confirm: true, drafts });
  const propose = async () => (await api(path + 'propose', body)).watch.id;
  const read = async () => (await api('state')).ideas.find(i => i.id === idea.id).watch;
  return { ...desk, advance: ms => time += ms, path, body, idea, drafts, propose, approve, read, calls, reads };
}

test('store watch requires scoped proposal, separate human approval, exact versions and one hourly check after restart', async t => {
  let firefox = '0.0.12';
  const { api, path, body, idea, drafts, approve, read, calls, reads, pollWatches, restart, advance } =
    await storeDesk(t, { onRead: url => url === storeUrls[1] ? firefox : undefined });
  const issue = async (name, permissions, brand = 'tide') =>
    (await api('ai-access', { action: 'issue', name, brandIds: [brand], permissions, days: 30 })).token;
  const args = { ...body, ideaId: idea.id, requestId: 'release-atlas' };
  const proposal = 'ai/local/propose_release_watch';
  await api(proposal, args, 403, await issue('Missing read', ['create']));
  await api(proposal, args, 403, await issue('Missing create', ['read']));
  await api(proposal, args, 404, await issue('Other brand', ['read', 'create'], 'fern'));
  const key = await issue('Writing desk', ['read', 'create']);
  const { watch } = await api(proposal, args, 200, key);
  assert.equal(watch.status, 'pending');
  const { id } = watch;
  assert.equal((await api(proposal, args, 200, key)).watch.id, id);
  await api(proposal, { ...args, requestId: 'new-proposal' }, 409, key);
  await api(path + 'approve', { id, confirm: true, drafts }, 401, key);
  await api(path + 'approve', { id, confirm: true, drafts: drafts.slice(0,1) }, 409);
  await pollWatches();
  assert.equal(reads.length, 0);
  assert.equal((await api(path + 'check', { id })).matches, false);
  await approve(id);
  await api('public-sites', { sites: [], watchPresets: ['chrome'] }, 409);
  const { channel } = (await read()).drafts[0];
  await api('drafts/' + drafts[0].id + '/queue_buffer',
    { ideaId: idea.id, channel, confirm: true, version: drafts[0].version, mentions: [] }, 409);
  await Promise.all([pollWatches(), pollWatches()]);
  assert.equal((await read()).status, 'approved');
  assert.equal(reads.length, 4);
  firefox = '0.0.13';
  await restart();
  advance(3599999);
  await pollWatches();
  assert.equal(reads.length, 4);
  assert.equal(calls.length, 0);
  advance(1);
  await Promise.all([pollWatches(), pollWatches()]);
  const saved = (await api('ai/local/get_release_watch', { ideaId: idea.id }, 200, key)).watch;
  assert.equal(saved.status, 'processed');
  assert.equal(saved.approver, undefined);
  assert.equal(saved.claimed.length, 2);
  advance(3600000);
  await pollWatches();
  assert.equal(calls.length, 2);
  assert.equal(reads.length, 6);
  assert.ok((await api('state')).drafts.every(d => d.status === 'buffer_queued'));
});

test('store watch cancellation and edits during a check invalidate the entire release', async t => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const { api, path, approve, propose, drafts, read, calls, pollWatches } = await storeDesk(t, {
    onRead: () => { started.resolve(); return finish.promise; },
  });
  const cancelled = await propose();
  await approve(cancelled);
  await api(path + 'cancel', { id: cancelled });
  await pollWatches();
  assert.equal((await read()).status, 'cancelled');
  const id = await propose();
  await approve(id);
  const running = pollWatches();
  await started.promise;
  try {
    await api('drafts/' + drafts[1].id + '/edit', { version: 1, text: 'New revision' });
  } finally { finish.resolve(); }
  await running;
  assert.equal((await read()).status, 'invalidated');
  await api(path + 'approve', { id, confirm: true, drafts }, 409);
  assert.equal(calls.length, 0);
});

test('store watch never retries ambiguous delivery or assumes a transport error means live', async t => {
  let failed = true;
  const { approve, propose, read, pollWatches, calls, advance, api } = await storeDesk(t, {
    onRead: () => { if (failed) throw new Error('offline'); },
    queue: () => ({ status: 'uncertain' }),
  });
  await approve(await propose());
  await pollWatches();
  assert.equal(calls.length, 0);
  assert.equal((await read()).matches, false);
  failed = false;
  for (let i = 0; i < 3; i++) { advance(3600000); await pollWatches(); }
  assert.equal(calls.length, 2);
  assert.ok((await api('state')).drafts.every(d => d.status === 'queue_uncertain'));
});

test('page and element watch checks require a supported site and check again after approval', async t => {
  const origin = 'https://atlas.example.org';
  let value = 'Available now';
  const { api, path, drafts, calls, approve, pollWatches, advance, read } = await storeDesk(t, {
    page: async (url, { format }) => {
      assert.equal(url.origin, origin);
      if (format === 'json') return { body: '{"release":{"ready":true}}' };
      return format ? { body: '<div id="release">' + value + '</div>' } : 'live';
    },
  });
  const url = origin + '/release';
  const element = { kind: 'element', url, field: 'release', target: '  Available    now  ' };
  const input = { checks: [element, { kind: 'json', url: url + '.json', field: 'release.ready', target: 'true' }], drafts };
  await api(path + 'propose', input, 400);
  await api('public-sites', { sites: [origin], watchPresets: ['unknown'] }, 400);
  await api('public-sites', { sites: [origin] });
  await api(path + 'propose', { checks: [{ url: storeUrls[0], kind: 'preset', target: '0.0.13' }], drafts }, 400);
  for (const bad of [{ field: 'script()' }, { kind: 'script' }, { url: origin + '?u=secret' }, { url: storeUrls[0] }]) {
    await api(path + 'propose', { checks: [{ ...element, ...bad }], drafts }, 400);
  }
  const first = (await api(path + 'propose', { drafts, checks: [{ kind: 'page', url }] })).watch;
  assert.equal((await api(path + 'check', { id: first.id })).matches, true);
  await api(path + 'cancel', { id: first.id });
  const { token } = await api('ai-access', {
    action: 'issue', name: 'Release writer', brandIds: ['tide'], permissions: ['read', 'create'], days: 30,
  });
  const ideaId = path.split('/')[1];
  const { watch: { id } } = await api('ai/local/propose_release_watch',
    { ...input, ideaId, requestId: 'release-preview' }, 200, token);
  assert.equal((await api(path + 'check', { id })).matches, true);
  assert.equal(calls.length, 0);
  await approve(id);
  await api('public-sites', { sites: [] }, 409);
  value = 'Available later';
  await pollWatches();
  assert.equal(calls.length, 0);
  assert.equal((await read()).matches, false);
  advance(3600000);
  const result = await api('ai/local/get_release_watch', { ideaId }, 200, token);
  assert.deepEqual(result.watch.results, [{ matches: false }, { matches: true }]);
  value = 'Available\n now';
  await pollWatches();
  assert.equal(calls.length, 2);
});

test('store watch stops on idea edits or lost publishing rights and respects the queue switch', async t => {
  const { config, api, path, propose, approve, read, pollWatches, calls, reads, idea, drafts } = await storeDesk(t);
  const id = await propose();
  process.env.POSTBOX_ENABLE_BUFFER_QUEUE = '0';
  await api(path + 'approve', { id, confirm: true, drafts }, 409);
  process.env.POSTBOX_ENABLE_BUFFER_QUEUE = '1';
  await approve(id);
  await api('ideas/' + idea.id + '/edit', {
    title: 'Updated extension launch', ideaRevision: idea.ideaRevision, body: '', mainPost: '',
    versions: [{ id: idea.id, angle: '', brandPost: '' }],
  });
  assert.equal((await read()).status, 'invalidated');
  await approve(await propose());
  const owner = config.users.find(u => u.role === 'owner');
  const login = owner.login;
  delete owner.login;
  try { await pollWatches(); } finally { owner.login = login; }
  assert.equal((await read()).status, 'invalidated');
  assert.equal(reads.length, 0);
  assert.equal(calls.length, 0);
});
