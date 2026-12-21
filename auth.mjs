import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { validEmail } from './config.mjs';

const derive = promisify(scrypt);
const hash = value => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const salt = () => randomBytes(32).toString('hex');
const normalize = email => typeof email === 'string' ? email.trim().toLowerCase() : '';
const minute = 60000;
const lifetime = 12 * 60 * minute;
const cookieName = request => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(request.headers.host ?? '')
  ? 'postbox-local' : '__Host-postbox';

export function createLogins({ config, admin, HttpError, now = Date.now }) {
  const sessions = new Map();
  // Sign each random tab selector with a key that never leaves this process.
  // A valid signature still needs a live, unrevoked entry in the session map.
  const signingKey = randomBytes(32);
  const signature = id => createHmac('sha256', signingKey).update(id).digest('base64url');
  const attempts = new Map();
  const dummy = { salt: salt(), digest: salt() };
  let active = 0;
  function invalid(message) { throw new HttpError(400, 'invalid_input', message); }
  function denied() { throw new HttpError(401, 'login_failed', 'Check your email and password or invitation code.'); }
  function changed() { throw new HttpError(409, 'login_changed', 'Access changed. Reopen the panel and try again.'); }
  function limited() { throw new HttpError(429, 'try_later', 'Too many attempts. Try again in a few minutes.'); }

  function throttle(email) {
    const at = now();
    for (const [key, item] of attempts) if (item.until <= at) attempts.delete(key);
    for (const [key, limit, duration] of [['*', 40, minute], [email, 6, 5 * minute]]) {
      const bucket = attempts.get(key) ?? { count: 0, until: at + duration };
      if (bucket.count >= limit) limited();
      bucket.count++;
      attempts.set(key, bucket);
    }
  }

  async function key(password, hexSalt) {
    if (active >= 2) limited();
    active++;
    try {
      return await derive(password, Buffer.from(hexSalt, 'hex'), 32, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 });
    } finally { active--; }
  }

  async function verify(password, login) {
    const record = login?.digest ? login : dummy;
    const result = await key(password, record.salt);
    if (!timingSafeEqual(result, Buffer.from(record.digest, 'hex')) || record === dummy) denied();
  }

  async function credentials(email, password) {
    if (!validEmail(email)) invalid('Enter a valid email address.');
    if (typeof password !== 'string' || [...password].length < 15 || password.length > 256 || !password.trim()) {
      invalid('Use a password of 15 to 256 characters.');
    }
    const nonce = salt();
    return { email, salt: nonce, digest: (await key(password, nonce)).toString('hex') };
  }

  function revoke(user) {
    for (const [id, session] of sessions) if (session.user === user) sessions.delete(id);
  }

  function replace(user, login) {
    if (!config.users.includes(user)) changed();
    if (config.users.some(other => other !== user && other.login?.email === login.email)) {
      invalid('That email is already in use.');
    }
    const next = { ...user, login };
    admin.saveUsers(config.users.map(existing => existing === user ? next : existing));
    revoke(user);
    return next;
  }

  function cookie(request, response, value) {
    const name = cookieName(request);
    response.setHeader('Set-Cookie', name + '=' + value + '; Path=/; HttpOnly; SameSite=Strict' +
      (name.startsWith('__Host-') ? '; Secure' : '') + (value ? '' : '; Max-Age=0'));
  }

  function issue(request, response, user) {
    const id = randomUUID();
    const at = now();
    for (const [key, item] of sessions) if (item.until <= at) sessions.delete(key);
    const existing = [...sessions].filter(([, item]) => item.user === user);
    if (existing.length >= 10) sessions.delete(existing[0][0]);
    sessions.set(id, { user, until: at + lifetime });
    cookie(request, response, signature(id));
    return { sessionId: id };
  }

  // A tab needs both its session selector and the server-issued HttpOnly cookie.
  function session(request) {
    const id = request.headers['x-postbox-session'];
    const entry = sessions.get(id);
    if (!entry || entry.until <= now() || !config.users.includes(entry.user)) return;
    const prefix = cookieName(request) + '=';
    const raw = request.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(prefix));
    if (!raw) return;
    const actual = Buffer.from(raw.slice(prefix.length));
    const expected = Buffer.from(signature(id));
    if (actual.length === expected.length && timingSafeEqual(actual, expected)) return entry.user;
  }

  async function signIn(request, response, body, joining) {
    const email = normalize(body.email);
    throttle(email);
    if (!validEmail(email) || typeof body.password !== 'string' || body.password.length > 256) denied();
    let user = config.users.find(candidate => candidate.login?.email === email);
    if (joining) {
      const invite = user?.login;
      if (!invite?.inviteHash || invite.expiresAt <= now() || typeof body.code !== 'string' ||
          hash(body.code.trim()) !== invite.inviteHash) denied();
      const record = await credentials(email, body.password);
      if (invite.expiresAt <= now() || !config.users.includes(user)) denied();
      user = replace(user, record);
    } else {
      await verify(body.password, user?.login);
      if (!config.users.includes(user)) denied();
    }
    attempts.delete(email);
    return issue(request, response, user);
  }

  const list = () => ({ members: config.users.filter(user => user.role === 'editor' && user.login)
    .map(({ name, brandIds, login }) => ({ name, brandIds, email: login.email, expiresAt: login.expiresAt })) });

  function team(body) {
    if (!body) return list();
    if (body.action === 'revoke') {
      const member = config.users.find(u => u.role === 'editor' && u.login && u.name === body.name);
      if (!member) changed();
      admin.saveUsers(config.users.filter(u => u !== member));
      revoke(member);
      return list();
    }
    const email = normalize(body.email);
    const brands = body.brandIds;
    if (body.action !== 'invite' || !validEmail(email)) invalid('Enter a valid email address.');
    if (config.users.some(u => u.login?.email === email)) invalid('That email is already in use.');
    if (!Array.isArray(brands) || !brands.length || new Set(brands).size !== brands.length ||
        !brands.every(id => config.brands.some(brand => brand.id === id))) invalid('Choose at least one valid brand.');
    const code = secret();
    const expiresAt = now() + 24 * 60 * minute;
    // A distinct audit name survives email reuse. No usable permanent API token is issued.
    const name = 'editor-' + randomBytes(8).toString('hex');
    admin.saveUsers([...config.users, { name, role: 'editor', brandIds: brands, tokenHash: hash(secret()),
      login: { email, inviteHash: hash(code), expiresAt } }]);
    return { code, expiresAt };
  }

  async function account(request, response, body, identity) {
    const user = config.users.find(candidate => candidate.tokenHash === identity.tokenHash);
    if (!user || (user.role !== 'owner' && !(user.role === 'editor' && user.login))) denied();
    if (!body) return { email: user.login?.email, owner: user.role === 'owner' };
    const email = user.role === 'owner' ? normalize(body.email) : user.login.email;
    if (!request.headers.authorization) {
      throttle(user.login.email);
      if (typeof body.currentPassword !== 'string' || body.currentPassword.length > 256) denied();
      await verify(body.currentPassword, user.login);
    }
    const login = await credentials(email, body.password);
    if (!request.headers.authorization && session(request) !== user) denied();
    const saved = replace(user, login);
    attempts.delete(email);
    return request.headers.authorization ? { ok: true } : issue(request, response, saved);
  }

  function logout(request, response) {
    if (session(request)) {
      sessions.delete(request.headers['x-postbox-session']);
      cookie(request, response, '');
    }
    return { ok: true };
  }

  return { account, team, signIn, session, logout };
}
