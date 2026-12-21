import { TOTP, Secret } from 'otpauth';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAdmin } from '../admin.mjs';
import { demoBrands, newInstance, provision, validate } from '../config.mjs';
import { createApp } from '../server.mjs';

async function fixture(t, mailDelivery) {
  const dir = await mkdtemp(join(tmpdir(), 'postbox-auth-'));
  const path = join(dir, 'config.json');
  let config = newInstance(demoBrands);
  const owner = { Authorization: 'Bearer ' + provision(config, 'owner', 'owner', []) };
  const agent = { Authorization: 'Bearer ' + provision(config, 'tools', 'agent', ['fern']) };
  let now = Date.now();
  const makeAdmin = () => createAdmin({ dir, config });
  const mail = [];
  const start = () => createApp({ mailer: mailDelivery === undefined ? async (email, code, kind) => mail.push({ email, code, kind }) : mailDelivery, dbPath: join(dir, 'db.sqlite'), admin: makeAdmin(), config, clock: () => new Date(now) });
  let app = await start();
  async function restart() {
    await new Promise(resolve => app.server.close(resolve));
    await app.close();
    config = JSON.parse(await readFile(path, 'utf8'));
    validate(config);
    app = await start();
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
  }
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
    if (data.remembered) assert.match(cookie, /; Max-Age=\d+$/);
    else assert.doesNotMatch(cookie, /Max-Age/);
    return Object.defineProperty({ cookie: cookie.split(';')[0], 'X-Postbox-Session': data.sessionId }, 'codes', { value: data.codes });
  };
  return { restart, owner, agent, path, api, mail, origin: 'http://127.0.0.1:' + app.server.address().port, time: () => now, advance: ms => { now += ms; } };
}

const login = { email: 'studio@example.test', password: 'A long synthetic test phrase' };
const invite = { action: 'invite', email: login.email, brandIds: ['fern'] };

test('owner adds email, rotates password and invalidates previous sessions and permanently retires the owner token', async t => {
  const { owner, agent, path, api, advance } = await fixture(t);
  await api('auth/account', agent, login, 401);
  await api('auth/account', owner, { ...login, password: 'short' }, 400);
  await api('state', owner, undefined, 401);
  await api('team', owner, undefined, 401);
  await api('auth/account', owner, login);
  await api('auth/account', owner, login, 401);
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
  await api('state', owner, undefined, 401);
});

test('trusted sign-in survives a restart with both parts, expires absolutely and is revocable', async t => {
  const { api, owner, path, advance, restart } = await fixture(t);
  const trusted = { ...login, remember: true };
  const initial = await api('auth/account', owner, trusted);
  const first = await api('auth/login', {}, trusted);
  const other = await api('auth/login', {}, trusted);
  const file = await readFile(path, 'utf8');
  assert.equal(JSON.parse(file).users[0].login.devices.length, 2);
  assert.ok(!file.includes(first.cookie.split('=')[1]) && !file.includes(first['X-Postbox-Session']));
  await restart();
  await api('state', initial, undefined, 401);
  await api('state', { ...first, cookie: other.cookie }, undefined, 401);
  await api('state', { cookie: first.cookie }, undefined, 401);
  await api('state', { ...first, cookie: '' }, undefined, 401);
  await api('state', first);
  await api('auth/logout', first, {});
  await restart();
  await api('state', first, undefined, 401);
  advance(30 * 86400000 - 1);
  await api('state', other);
  advance(1);
  await api('state', other, undefined, 401);
  const device = await api('auth/login', {}, trusted);
  const here = await api('auth/login', {}, login);
  const current = await api('auth/security', here, { action: 'sign-out-others', currentPassword: login.password });
  await api('state', current);
  await api('state', device, undefined, 401);
  await restart();
  await api('state', device, undefined, 401);
});

test('operator cap applies to existing sessions, zero disables persistence, password changes revoke all devices', async t => {
  const before = process.env.POSTBOX_REMEMBER_DAYS;
  t.after(() => {
    if (before === undefined) delete process.env.POSTBOX_REMEMBER_DAYS;
    else process.env.POSTBOX_REMEMBER_DAYS = before;
  });
  const { api, owner, advance, restart } = await fixture(t);
  await api('auth/account', owner, login);
  const trusted = { ...login, remember: true };
  const first = await api('auth/login', {}, trusted);
  process.env.POSTBOX_REMEMBER_DAYS = '2';
  await restart();
  assert.equal((await api('setup/status')).rememberDays, 2);
  advance(86400000);
  await api('state', first);
  advance(86400000);
  await api('state', first, undefined, 401);
  process.env.POSTBOX_REMEMBER_DAYS = '30';
  await restart();
  await api('state', first, undefined, 401);
  const second = await api('auth/login', {}, trusted);
  const next = { ...trusted, password: 'Another synthetic test phrase' };
  await api('auth/account', second, { ...next, currentPassword: login.password });
  await restart();
  await api('state', second, undefined, 401);
  process.env.POSTBOX_REMEMBER_DAYS = '0';
  await restart();
  assert.equal((await api('setup/status')).rememberDays, 0);
  const short = await api('auth/login', {}, next);
  await restart();
  await api('state', short, undefined, 401);
});

test('invitation is one-use, scoped to one editor and revocable while signed in', async t => {
  const { owner: key, agent, path, api } = await fixture(t);
  const owner = await api('auth/account', key, { ...login, email: 'owner@example.test' });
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
  const { owner: key, advance, api } = await fixture(t);
  const owner = await api('auth/account', key, { ...login, email: 'owner@example.test' });
  const { code } = await api('team', owner, invite);
  advance(24 * 3600000);
  const error = await api('auth/join', {}, { ...login, code }, 401);
  for (let i = 0; i < 5; i++) assert.deepEqual(await api('auth/join', {}, { ...login, code: '' }, 401), error);
  await api('auth/login', {}, login, 429);
  advance(300000);
  assert.deepEqual(await api('auth/login', {}, login, 401), error);
});

test('authenticator enrollment, one-use recovery and required enrollment keep sessions and integrations separate', async t => {
  const { api, path, time, advance, owner, agent } = await fixture(t);
  const session = await api('auth/account', owner, login);
  const currentPassword = login.password;
  const challenge = await api('auth/security', session, { action: 'totp', currentPassword });
  assert.match(challenge.image, /^data:image\/gif;base64,/);
  const otp = new TOTP({ secret: Secret.fromBase32(challenge.secret) });
  const factor = () => otp.generate({ timestamp: time() });
  const enrolled = await api('auth/security', session, { action: 'confirm-totp', id: challenge.id, code: factor() });
  assert.equal(enrolled.codes.length, 8);
  await api('state', session, undefined, 401);
  assert.deepEqual(await api('auth/login', {}, login), { factorRequired: true });
  await api('auth/login', {}, { ...login, factor: factor() }, 401);
  advance(30000);
  const signed = await api('auth/login', {}, { ...login, factor: factor(), remember: true });
  await api('auth/login', {}, { ...login, factor: factor() }, 401);
  const recovery = { ...login, factor: enrolled.codes[0] };
  await api('auth/login', {}, recovery);
  await api('auth/login', {}, recovery, 401);
  assert.equal((await api('auth/security', signed)).remaining, 7);
  const email = 'editor@example.test';
  const { code } = await api('team', signed, { ...invite, email });
  const editor = await api('auth/join', {}, { ...login, code, email });
  await api('auth/security', signed, { action: 'policy', required: true, currentPassword });
  await api('state', editor, undefined, 403);
  assert.equal((await api('auth/security', editor)).required, true);
  await api('auth/security', signed, { action: 'remove-totp', currentPassword }, 400);
  await api('state', agent);
  const saved = await readFile(path, 'utf8');
  validate(JSON.parse(saved));
  assert.ok(!saved.includes(enrolled.codes[1]));
  await api('auth/security', signed, { action: 'policy', required: false, currentPassword });
  await api('state', editor);
  await api('auth/security', signed, { action: 'remove-totp', currentPassword });
  await api('state', await api('auth/login', {}, login));
});

test('only verified email can reset a password, invalidating sessions and retaining two-factor protection', async t => {
  const { api, mail, owner, time, advance } = await fixture(t);
  const session = await api('auth/account', owner, login);
  const { email, password: currentPassword } = login;
  const forgot = () => api('auth/forgot', {}, { email });
  assert.deepEqual(await forgot(), await api('auth/forgot', {}, { email: 'absent@example.test' }));
  assert.equal(mail.length, 0);
  const verify = { action: 'verify-email', currentPassword };
  await api('auth/security', session, verify);
  assert.equal(mail[0].kind, 'verify');
  const verified = await api('auth/security', session, { ...verify, code: mail[0].code });
  const setup = await api('auth/security', verified, { action: 'totp', currentPassword });
  const otp = new TOTP({ secret: Secret.fromBase32(setup.secret) });
  const old = await api('auth/security', verified, { action: 'confirm-totp', id: setup.id, code: otp.generate({ timestamp: time() }) });
  await forgot();
  await forgot();
  assert.equal(mail.length, 2);
  assert.equal(mail[1].kind, 'reset');
  advance(15 * 60000);
  const next = { email, password: 'Replaced synthetic test phrase' };
  await api('auth/reset', {}, { ...next, code: mail[1].code }, 401);
  await forgot();
  const reset = { ...next, code: mail[2].code };
  await api('auth/reset', {}, reset);
  await api('auth/reset', {}, reset, 401);
  await api('state', old, undefined, 401);
  await api('auth/login', {}, login, 401);
  assert.equal((await api('auth/login', {}, next)).factorRequired, true);
  await api('state', await api('auth/login', {}, { ...next, factor: old.codes[0] }));
});

test('invitation email requires a matching origin and explicit owner request', async t => {
  const { api, owner, mail, origin, path } = await fixture(t);
  const session = await api('auth/account', owner, { ...login, email: 'owner@example.test' });
  const request = { ...invite, sendEmail: true };
  for (const value of ['https://wrong.example', origin + '/path', 'null']) {
    await api('team', { ...session, Origin: value }, request, 400);
  }
  await api('team', session, { ...request, sendEmail: 'true' }, 400);
  assert.equal(mail.length, 0);
  const result = await api('team', { ...session, Origin: origin }, request);
  assert.ok(result.emailed);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].kind, 'invite');
  assert.equal(mail[0].email, invite.email);
  assert.ok(mail[0].code === origin + '/#invite=' + result.code);
  assert.ok(!(await readFile(path, 'utf8')).includes(result.code));
  await api('auth/join', {}, { ...login, code: result.code });
  await api('auth/join', {}, { ...login, code: result.code }, 401);
});

test('an SMTP failure leaves the original invitation usable and a disabled mailer supports copy only', async t => {
  for (const delivery of [null, async () => { throw new Error('private SMTP error'); }]) {
    const { api, owner, origin } = await fixture(t, delivery);
    const session = await api('auth/account', owner, { ...login, email: 'owner@example.test' });
    const result = await api('team', { ...session, Origin: origin }, { ...invite, sendEmail: true }, delivery ? 200 : 400);
    assert.ok(!JSON.stringify(result).includes('private SMTP error'));
    if (delivery) assert.equal(result.emailed, false);
    else assert.equal((await api('team', session)).members.length, 0);
    const { code } = delivery ? result : await api('team', session, invite);
    await api('auth/join', {}, { ...login, code });
  }
});
