import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { call, tools, validate } from '../postbox-mcp.mjs';
import { edit, permissions } from '../ai-editor.mjs';

test('stdio initialization, tool contracts and invalid method handling', () => {
  const messages = ['initialize','notifications/initialized','tools/list','unknown'].map((method, i) =>
    JSON.stringify({ jsonrpc: '2.0', id: i === 1 ? undefined : i, method, params: { protocolVersion: '2025-06-18' } }));
  const results = execFileSync(process.execPath, ['postbox-mcp.mjs'], {
    input: messages.join('\n') + '\n', encoding: 'utf8',
  }).trim().split('\n').map(s => JSON.parse(s));
  assert.equal(results[0].result.protocolVersion, '2025-06-18');
  assert.deepEqual(results[1].result.tools, tools);
  assert.deepEqual(tools.map(t => t.name).sort(), Object.keys(permissions).sort());
  assert.equal(results[2].error.code, -32601);
});

test('MCP restricts operations and workspaces and returns links for the selected origin only', async () => {
  const config = () => ({ origin: 'https://writer.example', token: 'fixture' });
  const workspace = 'be200000-0000-4000-8000-000000000001';
  const id = 'bd100000-0000-4000-8000-000000000001';
  const data = await call('get_draft', { workspace, id }, config, async (url, options) => {
    assert.equal(url, 'https://writer.example/api/v1/ai/' + workspace + '/get_draft');
    assert.deepEqual(JSON.parse(options.body), { id });
    assert.equal(options.redirect, 'error');
    return Response.json({ draft: { id } });
  });
  assert.equal(JSON.parse(data.content[0].text).draft.reviewUrl,
    'https://writer.example/#/workspaces/' + workspace + '/drafts/' + id);
  await assert.rejects(call('get_draft', { workspace: '../publish', id }, config));
  await assert.rejects(call('approve', { workspace, id }, config));
});

test('AI preserves confirmed Page tags and declines ambiguous rewrites and protected states', async () => {
  const tagged = { id: 'first', name: 'Harbor', start: 0 };
  const row = { id: 'aa', brandId: 'tide', text: '@Harbor', version: 2, status: 'review',
    pageTags: JSON.stringify([tagged]), channel: 'linkedin' };
  const invoke = text => edit({
    db: {}, catalog: { channels: async () => [{ id: 'linkedin', network: 'linkedin', provider: 'buffer', unit: 'UTF-16 units' }] },
    now: () => '2030-01-01T00:00:00Z', HttpError: class extends Error { constructor(status, code) { super(code); } },
    getDraft: async () => ({ ...row }),
    save: async draft => {
      assert.deepEqual(JSON.parse(draft.pageTags), [{ ...tagged, start: 6 }]);
      assert.equal(draft.status, 'draft');
      return { draft: { version: 3 } };
    },
  }, { brands: [{ id: 'tide' }], aiPermissions: ['edit_review','edit_drafts'] }, 'update_draft', { id: 'aa', text, version: 2 });
  await invoke('Visit @Harbor');
  for (const text of ['Visit elsewhere', 'Harbor', 'Visit @Harbor or @Harbor']) await assert.rejects(invoke(text), /mention_conflict/);
  for (row.status of ['approved','scheduled','waiting_live','published','buffer_queued','buffer_draft','uncertain','archived']) {
    await assert.rejects(invoke('Visit @Harbor'), /ai_forbidden/);
  }
});

test('optional upstream credentials are bound to the device origin, kept separate and never echoed', async () => {
  const origin = 'https://writer.example';
  const token = 'pbai_' + 'a'.repeat(32) + '_' + 'b'.repeat(32) + '_' + 'c'.repeat(43);
  const access = { origin, clientId: 'mock-client', clientSecret: 'mock-only' };
  const config = () => validate({ origin, token, access });
  assert.throws(() => validate({ origin: 'https://other.example', token, access }));
  assert.throws(() => validate({ origin, token, access: { origin } }));
  await assert.rejects(call('list_workspaces', {}, config, async (url, { headers, redirect }) => {
    assert.equal(headers['CF-Access-Client-Id'], access.clientId);
    assert.equal(headers['CF-Access-Client-Secret'], access.clientSecret);
    assert.equal(headers.authorization, 'Bearer ' + token);
    assert.equal(redirect, 'error');
    return Response.json({ response: access.clientSecret });
  }), /Unexpected response/);
});

test('batch destinations use the scoped catalog as the source of channel IDs', async () => {
  const dest = { id: 'facebook_page', provider: 'buffer', network: 'facebook_page', unit: 'UTF-16 units', limit: 5000 };
  const save = channel => edit({
    db: { prepare: () => ({ get: async () => ({ id: 'aa', brandId: 'tide' }) }) },
    catalog: { channels: async () => [dest] },
    HttpError: class extends Error {},
    createDraft: async (user, { drafts }) => ({ drafts }),
  }, { brands: [{ id: 'tide' }] }, 'save_drafts', { ideaId: 'aa', drafts: [{ channel, text: 'Sunrise' }] });
  assert.equal((await save('facebook_page')).drafts[0].usage.count, 7);
  await assert.rejects(save('facebook_group'));
});

test('MCP release proposal returns a review link and cannot authorize activation', async () => {
  const ideaId = 'bd100000-0000-4000-8000-000000000001';
  const config = () => ({ origin: 'https://writer.example', token: 'fixture' });
  const args = { workspace: 'local', requestId: 'store-proposal', ideaId,
    checks: [{ kind: 'contains', url: 'https://writer.example/product', target: 'Available now' }], drafts: [{ id: 'draft', version: 2 }] };
  const result = await call('propose_release_watch', args, config, async (url, options) => {
    assert.equal(url, 'https://writer.example/api/v1/ai/local/propose_release_watch');
    assert.deepEqual({ workspace: 'local', ...JSON.parse(options.body) }, args);
    return Response.json({ watch: { ideaId, status: 'pending' } });
  });
  assert.equal(JSON.parse(result.content[0].text).watch.reviewUrl, 'https://writer.example/#/ideas/' + ideaId);
  await assert.rejects(call('propose_release_watch', { ...args, confirm: true }, config));
  await assert.rejects(call('approve_release_watch', args, config));
});
