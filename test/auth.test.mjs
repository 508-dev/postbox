import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAdmin } from '../admin.mjs';
import { demoBrands, newInstance, provision, validate } from '../config.mjs';
import { createApp } from '../server.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'postbox-auth-'));
  const path = join(dir, 'config.json');
  const config = newInstance(demoBrands);
  const owner = { Authorization: 'Bearer ' + provision(config, 'owner', 'owner', []) };
  const agent = { Authorization: 'Bearer ' + provision(config, 'tools', 'agent', ['fern']) };
  let now = Date.now();
  const admin = createAdmin({ dir, config });
  const app = await createApp({ dbPath: join(dir, 'db.sqlite'), admin, config, clock: () => new Date(now) });
  t.after(async () => {
    await new Promise(resolve => app.server.close(resolve));
    await app.close();
    await rm(dir, { recursive: true });
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const api = async (route, headers = {}, body, status = 200) => {
    const result = await fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1/' + route, {
      headers: { ...headers, 'Content-Type': 'application/json' },
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    });
    assert.equal(result.status, status, route);
    const data = await result.json();
    if (!data.sessionId) return data;
    const cookie = result.headers.get('set-cookie');
    assert.match(cookie, /; HttpOnly; SameSite=Strict/);
    return { cookie: cookie.split(';')[0], 'X-Postbox-Session': data.sessionId };
  };
  return { owner, agent, path, api, advance: ms => { now += ms; } };
}

const login = { email: 'studio@example.test', password: 'A long synthetic test phrase' };
const invite = { action: 'invite', email: login.email, brandIds: ['fern'] };

test('owner adds email, rotates password and invalidates previous sessions without losing recovery', async t => {
  const { owner, agent, path, api, advance } = await fixture(t);
  await api('auth/account', agent, login, 401);
  await api('auth/account', owner, { ...login, password: 'short' }, 400);
  await api('auth/account', owner, login);
  const saved = await readFile(path, 'utf8');
  validate(JSON.parse(saved));
  assert.ok(!saved.includes(login.password));
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const old = await api('auth/login', {}, { ...login, email: login.email.toUpperCase() });
  await api('state', { cookie: old.cookie }, undefined, 401);
  await api('state', { ...old, cookie: '' }, undefined, 401);
  await api('state', { ...old, Authorization: 'Bearer invalid' }, undefined, 401);
  const second = await api('auth/login', {}, login);
  await api('state', { ...old, cookie: second.cookie }, undefined, 401);
  const state = await api('state', old);
  assert.equal(state.user.role, 'owner');
  assert.doesNotMatch(JSON.stringify(state), /studio@example|digest|inviteHash/);
  const next = { ...login, password: 'Another synthetic test phrase' };
  await api('auth/account', old, { ...next, currentPassword: 'incorrect' }, 401);
  const updated = await api('auth/account', old, { ...next, currentPassword: login.password });
  await api('state', old, undefined, 401);
  await api('state', second, undefined, 401);
  await api('auth/login', {}, login, 401);
  await api('auth/logout', updated, {});
  await api('state', updated, undefined, 401);
  const current = await api('auth/login', {}, next);
  advance(12 * 3600000);
  await api('state', current, undefined, 401);
  await api('state', owner);
});

test('invitation is one-use, scoped to one editor and revocable while signed in', async t => {
  const { owner, agent, path, api } = await fixture(t);
  await api('team', agent, invite, 403);
  await api('team', owner, { ...invite, brandIds: ['other'] }, 400);
  const { code } = await api('team', owner, invite);
  assert.ok(!(await readFile(path, 'utf8')).includes(code));
  await api('team', owner, invite, 400);
  await api('auth/join', {}, { ...login, email: 'wrong@example.test', code }, 401);
  await api('auth/login', {}, login, 401);
  const editor = await api('auth/join', {}, { ...login, code, role: 'owner', brandIds: ['tide'] });
  await api('auth/join', {}, { ...login, code }, 401);
  await api('team', editor, undefined, 403);
  await api('brands', editor, {}, 403);
  await api('ideas', editor, { brandId: 'tide', title: 'Other brand' }, 404);
  await api('ideas', editor, { brandId: 'fern', title: 'Local idea' }, 201);
  const state = await api('state', editor);
  assert.equal(state.user.role, 'editor');
  assert.deepEqual(state.brands.map(b => b.id), ['fern']);
  const { members } = await api('team', owner);
  assert.equal(members.length, 1);
  assert.doesNotMatch(JSON.stringify(members), /digest|salt|tokenHash/);
  await api('team', owner, { action: 'revoke', name: 'owner' }, 409);
  await api('team', owner, { action: 'revoke', name: members[0].name });
  await api('state', editor, undefined, 401);
  await api('auth/login', {}, login, 401);
  assert.equal((await api('state', owner)).ideas.length, 1);
});

test('expired invites and excessive guesses fail without revealing account details', async t => {
  const { owner, advance, api } = await fixture(t);
  const { code } = await api('team', owner, invite);
  advance(24 * 3600000);
  const error = await api('auth/join', {}, { ...login, code }, 401);
  for (let i = 0; i < 5; i++) assert.deepEqual(await api('auth/join', {}, { ...login, code: '' }, 401), error);
  await api('auth/login', {}, login, 429);
  advance(300000);
  assert.deepEqual(await api('auth/login', {}, login, 401), error);
});
