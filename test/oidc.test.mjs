import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAdmin } from '../admin.mjs';
import { demoBrands, newInstance, provision, validate } from '../config.mjs';
import { createApp } from '../server.mjs';

const issuer = 'https://identity.example.test/application/o/postbox/';
const origin = 'https://posts.example.test';
const group = 'Example Postbox Users';
const email = 'writer@example.test';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');

async function fixture(t) {
  const secret = randomUUID();
  for (const [name, value] of Object.entries({
    POSTBOX_PUBLIC_ORIGIN: origin, POSTBOX_OIDC_ISSUER: issuer, POSTBOX_OIDC_CLIENT_ID: 'postbox',
    POSTBOX_OIDC_CLIENT_SECRET: secret, POSTBOX_OIDC_GROUP: group, POSTBOX_OIDC_DOMAIN: 'example.test',
  })) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  const dir = await mkdtemp(join(tmpdir(), 'postbox-sso-'));
  const config = newInstance(demoBrands);
  const key = provision(config, 'owner', 'owner', []);
  const provider = { sub: 'member', email, email_verified: true, groups: [group] };
  const client = new URL(issuer).origin;
  const now = Math.floor(Date.now() / 1000);
  let clock = Date.now();
  let params;
  const events = [];
  async function oidcFetch(href, options) {
    assert.equal(options.redirect, 'error');
    const url = new URL(href);
    assert.equal(url.origin, client);
    if (url.pathname.endsWith('/.well-known/openid-configuration')) {
      return Response.json({ issuer, authorization_endpoint: client + '/auth', token_endpoint: client + '/token',
        jwks_uri: client + '/keys', userinfo_endpoint: client + '/user' });
    }
    if (url.pathname === '/token') {
      const body = new URLSearchParams(options.body);
      const challenge = createHash('sha256').update(body.get('code_verifier')).digest('base64url');
      assert.equal(challenge, params.get('code_challenge'));
      assert.equal(body.get('redirect_uri'), origin + '/api/v1/auth/oidc/callback');
      assert.equal(body.get('client_secret'), secret);
      const data = encode({ alg: 'RS256', kid: 'one' }) + '.' + encode({
        iss: issuer, sub: provider.sub, aud: 'postbox', iat: now, exp: now + 300,
        nonce: body.get('code') === 'bad-nonce' ? 'stale' : params.get('nonce'),
      });
      const signature = sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url');
      const jwt = data + '.' + (body.get('code') === 'invalid' ? 'invalid' : signature);
      events.push('exchange');
      return Response.json({ id_token: jwt, access_token: randomUUID(), token_type: 'Bearer' });
    }
    if (url.pathname === '/keys') {
      events.push('keys');
      return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'one', use: 'sig' }] });
    }
    if (url.pathname === '/user') {
      events.push('user');
      return Response.json(provider);
    }
    throw new Error('Unexpected identity provider endpoint');
  }
  const app = await createApp({ dbPath: join(dir, 'data.sqlite'), admin: createAdmin({ dir, config }),
    config, authClock: () => clock, oidcFetch });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(async () => {
    await new Promise(resolve => app.server.close(resolve));
    await app.close();
    await rm(dir, { recursive: true });
  });
  async function api(path, headers = {}, body, status = 200) {
    const req = request({ hostname: '127.0.0.1', port: app.server.address().port,
      path: '/api/v1/' + path, method: body ? 'POST' : 'GET',
      headers: { host: new URL(origin).host, origin, 'Content-Type': 'application/json', ...headers } });
    req.end(body ? JSON.stringify(body) : undefined);
    const [response] = await once(req, 'response');
    let raw = '';
    for await (const chunk of response) raw += chunk;
    assert.equal(response.statusCode, status);
    const cookie = response.headers['set-cookie']?.[0];
    const location = response.headers.location;
    const value = raw && JSON.parse(raw);
    if (status === 303) {
      assert.equal(response.headers['referrer-policy'], 'no-referrer');
      return { location, cookie: cookie?.split(';')[0] };
    }
    if (value.sessionId) return { cookie: cookie.split(';')[0], 'x-postbox-session': value.sessionId };
    return value;
  }
  const owner = await api('auth/account', { authorization: 'Bearer ' + key },
    { email: 'owner@example.test', password: 'Long postbox owner phrase for testing' });
  const { team } = await api('team', owner, {
    action: 'saveTeam', role: 'writer', name: 'Authors', brandIds: ['fern'],
  });
  async function start() {
    const r = await api('auth/oidc/login?emdash=draft_123', {}, undefined, 303);
    assert.match(r.cookie, /^__Host-postbox-oidc=/);
    params = new URL(r.location).searchParams;
    assert.equal(params.get('code_challenge_method'), 'S256');
    assert.equal(params.get('redirect_uri'), origin + '/api/v1/auth/oidc/callback');
    return { state: params.get('state'), cookie: r.cookie };
  }
  async function callback({ state, cookie }, code = 'ok') {
    return api('auth/oidc/callback?code=' + code + '&state=' + state, { cookie }, undefined, 303);
  }
  const finish = (proof, status) => api('auth/oidc/finish', { cookie: proof.cookie }, {}, status);
  const invite = (extra = {}, status) => api('team', owner, {
    action: 'invite', email, teamId: team.id, sso: true, ...extra,
  }, status);
  return { api, config, owner, provider, events, start, callback, finish, invite, advance: ms => { clock += ms; } };
}

test('SSO provisions only a verified invited editor, binds the subject and checks revocation', async t => {
  const { api, owner, config, provider, events, start, callback, finish, invite } = await fixture(t);
  assert.equal((await api('setup/status')).oidc, true);
  assert.equal((await callback(await start())).location, '/#sso-error');
  assert.equal(config.users.length, 1);
  await invite({ teamId: undefined, brandIds: ['fern'] }, 400);
  const { code } = await invite({ sso: false });
  const challenge = await start();
  assert.equal((await callback({ ...challenge, state: 'stale' })).location, '/#sso-error');
  const proof = await callback(challenge);
  assert.equal(proof.location, '/?emdash=draft_123#sso');
  assert.deepEqual(events.slice(-3), ['exchange', 'keys', 'user']);
  assert.equal((await callback(challenge)).location, '/#sso-error');
  await api('auth/oidc/finish', { cookie: proof.cookie, origin: 'https://other.example.test' }, {}, 401);
  const session = await finish(proof);
  await finish(proof, 401);
  validate(config);
  assert.deepEqual(config.users[1].login.oidc, { issuer, subject: 'member' });
  assert.equal(config.users[1].login.inviteHash, undefined);
  const state = await api('state', session);
  assert.deepEqual(state.brands.map(b => b.id), ['fern']);
  assert.ok(!state.user.canManageLogin);
  await api('auth/join', {}, { email, code, password: 'Synthetic long test phrase' }, 401);
  await api('auth/account', session, undefined, 401);
  provider.sub = 'different-user';
  assert.equal((await callback(await start())).location, '/#sso-error');
  provider.sub = 'member';
  const next = await callback(await start());
  await api('team', owner, { action: 'revoke', name: config.users[1].name });
  await finish(next, 401);
  await api('state', session, undefined, 401);
  assert.equal((await callback(await start())).location, '/#sso-error');
});

test('SSO requires a trusted subject for unverified emails and fails closed on lost access', async t => {
  const { api, config, provider, start, callback, finish, invite, advance } = await fixture(t);
  await invite({ email: 'member@another.test' }, 400);
  provider.email_verified = false;
  assert.deepEqual(await invite({ subject: 'member' }), { sso: true });
  await invite({ email: 'another@example.test', subject: 'member' }, 400);
  const denied = async () => assert.equal((await callback(await start())).location, '/#sso-error');
  provider.groups = [];
  await denied();
  provider.groups = [group];
  provider.email = 'owner@example.test';
  await denied();
  provider.email = email;
  const session = await finish(await callback(await start()));
  assert.equal((await api('state', session)).user.role, 'editor');
  advance(60 * 60 * 1000);
  await api('state', session, undefined, 401);
  config.requireMfa = true;
  assert.equal((await api('setup/status')).oidc, undefined);
  await invite({ email: 'another@example.test' }, 403);
  await api('auth/oidc/login', {}, undefined, 401);
});

test('rejects invalid OIDC proofs, unverified first claims, and expired transactions', async t => {
  const { provider, start, callback, finish, invite, advance } = await fixture(t);
  await invite();
  for (const code of ['invalid', 'bad-nonce']) assert.equal((await callback(await start(), code)).location, '/#sso-error');
  const expired = await start();
  advance(600001);
  assert.equal((await callback(expired)).location, '/#sso-error');
  provider.email_verified = false;
  assert.equal((await callback(await start())).location, '/#sso-error');
  provider.email_verified = true;
  const proof = await callback(await start());
  advance(60001);
  await finish(proof, 401);
});

test('offline writer assignment is locked, atomic, single brand, and idempotent', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'postbox-assign-'));
  t.after(() => rm(dir, { recursive: true }));
  const config = newInstance(demoBrands);
  provision(config, 'owner', 'owner', []);
  config.teams = [{ id: randomUUID(), name: 'Reviewers', role: 'reviewer', brandIds: ['tide'] }];
  const file = join(dir, 'config.json');
  await writeFile(file, JSON.stringify(config));
  const run = (...args) => execFileSync(process.execPath, ['cli.mjs', 'add-sso-writer', ...args], {
    env: { POSTBOX_DATA: dir, POSTBOX_OIDC_ISSUER: issuer, POSTBOX_OIDC_DOMAIN: 'example.test' },
    stdio: 'pipe', encoding: 'utf8',
  });
  const member = ['tide', email, 'member', 'Writers'];
  const lock = new DatabaseSync(join(dir, 'service.lock'));
  try {
    lock.exec('BEGIN EXCLUSIVE');
    assert.throws(() => run(...member), /Cannot lock data directory/);
  } finally { lock.close(); }
  assert.match(run(...member, '--dry-run'), /No changes saved/);
  assert.throws(() => run('tide', email, 'member', 'Reviewers'), /different role/);
  assert.deepEqual(JSON.parse(await readFile(file)), config);
  assert.match(run(...member), /assigned/);
  const after = await readFile(file, 'utf8');
  const saved = JSON.parse(after);
  validate(saved);
  assert.equal(saved.users[1].teamId, saved.teams[1].id);
  assert.equal(saved.teams[1].role, 'writer');
  assert.deepEqual(saved.users[1].login, { email, oidc: { issuer, subject: 'member' } });
  assert.ok(!(await readdir(dir)).some(file => file.endsWith('.key')));
  assert.match(run(...member), /already assigned/);
  assert.throws(() => run('fern', email, 'member', 'Writers'), /different role or brand scope/);
  assert.throws(() => run('tide', email, 'other', 'Writers'), /different membership/);
  assert.throws(() => run('tide', 'other@example.test', 'member', 'Writers'), /duplicate SSO identity/);
  assert.equal(await readFile(file, 'utf8'), after);
});
