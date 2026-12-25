import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { loginSecurity, protectedLogin, consumeFactor, smtpMailer } from './login-security.mjs';
import { passwordProblem } from './public/password.js';
import { validEmail } from './config.mjs';
import { createOidc } from './oidc.mjs';

const derive = promisify(scrypt);
const hash = value => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const salt = () => randomBytes(32).toString('hex');
const normalize = email => typeof email === 'string' ? email.trim().toLowerCase() : '';
const minute = 60000;
const lifetime = 12 * 60 * minute;
const cookieName = request => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(request.headers.host ?? '')
  ? 'postbox-local' : '__Host-postbox';

export function createLogins({ config, admin, HttpError, mailer = smtpMailer(), now = Date.now, oidcFetch }) {
  const sessions = new Map();
  const day = 24 * 60 * minute;
  const setting = process.env.POSTBOX_REMEMBER_DAYS ?? '30';
  const rememberDays = /^(?:[0-9]|[12][0-9]|30)$/.test(setting) ? Number(setting) : 0;
  // The process key only mints proofs. Restart recovery compares the combined
  // digest and requires both the original selector and its HttpOnly signature.
  const signingKey = randomBytes(32);
  const signature = id => createHmac('sha256', signingKey).update(id).digest('base64url');
  // Only hashes of the two parts ever reach disk. Apply the
  // current operator limit even when loading an older, longer-lived session.
  const started = now();
  let trimmed = false;
  const users = config.users.map(user => {
    const saved = user.login?.devices;
    if (!saved?.length) return user;
    const devices = saved.map(({ digest, created, until }) =>
      ({ digest, created, until: Math.min(until, created + rememberDays * day) }))
      .filter(({ created, until }) => created <= started && started < until);
    if (devices.length !== saved.length || devices.some((device, i) => device.until !== saved[i].until)) {
      trimmed = true;
      user = { ...user, login: { ...user.login, devices } };
    }
    for (const { digest, created, until } of devices) sessions.set(digest, { user, until, created });
    return user;
  });
  // Persist shorter lifetimes so relaxing policy later cannot revive a revoked login.
  if (trimmed) admin.saveUsers(users);
  const attempts = new Map();
  const dummy = { salt: salt(), digest: salt() };
  let active = 0;
  function invalid(message) { throw new HttpError(400, 'invalid_input', message); }
  function denied() { throw new HttpError(401, 'login_failed', 'Check your sign-in details and try again.'); }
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
    const problem = passwordProblem(password);
    if (problem) invalid(problem);
    const nonce = salt();
    return { email, salt: nonce, digest: (await key(password, nonce)).toString('hex') };
  }

  function revoke(user) {
    for (const [id, session] of sessions) if (session.user === user) sessions.delete(id);
  }

  function replace(user, login, preserveSessions = false) {
    if (!config.users.includes(user)) changed();
    if (config.users.some(other => other !== user && other.login?.email === login.email)) {
      invalid('That email is already in use.');
    }
    if (!preserveSessions) login = { ...login, devices: undefined };
    // Burn setup credentials in the same atomic write as the first login.
    const next = { ...user, login, tokenHash: user.login ? user.tokenHash : hash(secret()) };
    admin.saveUsers(config.users.map(existing => existing === user ? next : existing));
    if (preserveSessions) {
      for (const entry of sessions.values()) if (entry.user === user) entry.user = next;
    } else revoke(user);
    return next;
  }

  function cookie(request, response, value, days = 0) {
    const name = cookieName(request);
    response.setHeader('Set-Cookie', name + '=' + value + '; Path=/; HttpOnly; SameSite=Strict' +
      (name.startsWith('__Host-') ? '; Secure' : '') + (days || !value ? '; Max-Age=' + days * 86400 : ''));
  }

  function saveDevices(user, entries) {
    const devices = entries.filter(([, entry]) => entry.created !== undefined)
      .map(([digest, { created, until }]) => ({ digest, created, until }));
    return replace(user, { ...user.login, devices }, true);
  }

  function issue(request, response, user, remember = false) {
    const id = randomUUID();
    const proof = signature(id);
    const at = now();
    const enroll = !!config.requireMfa && !protectedLogin(user.login);
    const days = remember === true && !enroll ? rememberDays : 0;
    const duration = user.login.oidc ? 60 * minute : lifetime;
    const entry = { user, until: at + (days ? days * day : duration), created: days ? at : undefined };
    const key = hash(id + ':' + proof);
    for (const [digest, item] of sessions) if (item.until <= at) sessions.delete(digest);
    const existing = [...sessions].filter(([, item]) => item.user === user);
    const evicted = existing.length >= 10 ? existing.shift() : null;
    if (days || evicted?.[1].created !== undefined) {
      entry.user = saveDevices(user, [...existing, [key, entry]]);
    }
    if (evicted) sessions.delete(evicted[0]);
    sessions.set(key, entry);
    cookie(request, response, proof, days);
    return { sessionId: id, enroll, remembered: !!days, passkey: !!user.login.passkey };
  }

  function sessionKey(request) {
    const id = request.headers['x-postbox-session'];
    if (!id || id.length !== 36) return;
    const prefix = cookieName(request) + '=';
    const raw = request.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(prefix));
    if (raw) return hash(id + ':' + raw.slice(prefix.length));
  }

  function session(request) {
    const entry = sessions.get(sessionKey(request));
    if (entry && entry.until > now() && config.users.includes(entry.user)) return entry.user;
  }

  async function signIn(request, response, body, joining) {
    const email = normalize(body.email);
    throttle(email);
    if (!validEmail(email) || typeof body.password !== 'string' || [...body.password].length > 256) denied();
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
      if (protectedLogin(user.login)) {
        if (!body.factor) return { factorRequired: true, ...(user.login.passkey && {
          passkey: true, totp: !!user.login.totp,
        }) };
        const login = consumeFactor(user.login, body.factor, now());
        if (!login) denied();
        user = replace(user, login, true);
      }
    }
    attempts.delete(email);
    return issue(request, response, user, !joining && body.remember === true);
  }

  const list = () => ({ members: config.users.filter(user => user.role === 'editor' && user.login)
    .map(({ name, brandIds, teamId, login }) => ({ name, brandIds, teamId, email: login.email,
      expiresAt: login.expiresAt, ...(login.oidc && { sso: true }) })) });

  const oidc = createOidc({ config, issue, replace, now, denied, limited, request: oidcFetch });

  async function team(body, request) {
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
    if (body.sendEmail !== undefined && typeof body.sendEmail !== 'boolean') invalid('Choose how to share the invitation.');
    if (body.sso !== undefined && typeof body.sso !== 'boolean') invalid('Choose a sign-in method.');
    if (body.subject !== undefined && (!body.sso || typeof body.subject !== 'string' ||
      !body.subject.trim() || body.subject !== body.subject.trim() || body.subject.length > 255)) {
      invalid('Enter the exact subject from the identity provider.');
    }
    // A distinct audit name survives email reuse. No usable permanent API token is issued.
    const member = { name: 'editor-' + randomBytes(8).toString('hex'), role: 'editor',
      brandIds: brands, teamId: body.teamId, tokenHash: hash(secret()) };
    if (body.sso) {
      if (!body.teamId) invalid('Choose a team for SSO sign-in.');
      if (!oidc?.allows(email) || body.sendEmail) invalid('Check the SSO domain and sign-in policy. SSO access does not use email invitations.');
      const binding = body.subject ? { issuer: oidc.issuer, subject: body.subject } : {};
      if (body.subject && config.users.some(u => u.login?.oidc?.issuer === binding.issuer &&
        u.login.oidc.subject === binding.subject)) invalid('This SSO identity is already in use.');
      admin.saveUsers([...config.users, { ...member, login: { email, oidc: binding } }]);
      return { sso: true };
    }
    let origin;
    if (body.sendEmail) {
      if (!mailer) invalid('Email delivery is unavailable. Create a link to share privately.');
      // Only use the owner's same-origin browser request, never a submitted URL or forwarded host.
      const url = URL.parse(request.headers.origin);
      if (!url || url.origin !== request.headers.origin || url.host !== request.headers.host ||
          !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
        invalid('Open Postbox over HTTPS to email an invitation.');
      }
      origin = url.origin;
      throttle('invite:' + email);
    }
    const code = secret();
    const expiresAt = now() + 24 * 60 * minute;
    admin.saveUsers([...config.users, { ...member,
      login: { email, inviteHash: hash(code), expiresAt } }]);
    const result = { code, expiresAt };
    if (body.sendEmail) {
      try {
        await mailer(email, origin + '/#invite=' + code, 'invite');
        result.emailed = true;
      } catch {
        // Keep the same usable link when SMTP delivery cannot be confirmed.
        result.emailed = false;
      }
    }
    return result;
  }

  async function verifyCurrent(request, body, user) {
    if (!user.login?.digest || session(request) !== user) denied();
    throttle('current:' + user.name);
    if (typeof body.currentPassword !== 'string' || [...body.currentPassword].length > 256) denied();
    await verify(body.currentPassword, user.login);
    if (session(request) !== user) denied();
    attempts.delete('current:' + user.name);
  }

  const security = loginSecurity({ config, now, mailer, invalid, denied, limited, replace, issue,
    verifyCurrent, throttle, session, admin });

  async function account(request, response, body, identity) {
    const user = config.users.find(candidate => candidate.tokenHash === identity.tokenHash);
    if (!user || user.login?.oidc || (user.role !== 'owner' && !(user.role === 'editor' && user.login))) denied();
    if (!body) return { email: user.login?.email, owner: user.role === 'owner' };
    const email = user.role === 'owner' ? normalize(body.email) : user.login.email;
    if (request.headers.authorization) {
      if (user.role !== 'owner' || user.login) denied();
    } else await verifyCurrent(request, body, user);
    const login = await credentials(email, body.password);
    if (!request.headers.authorization && session(request) !== user) denied();
    const saved = replace(user, { ...user.login, ...login, verified: user.login?.email === email && !!user.login.verified });
    attempts.delete(email);
    return issue(request, response, saved);
  }

  async function publicAction(request, response, action, body) {
    if (action === 'logout') return logout(request, response);
    if (action === 'login' || action === 'join') return signIn(request, response, body, action === 'join');
    if (action === 'passkey-options' || action === 'passkey-login') {
      throttle('public:' + action + ':' + Math.floor(now() / minute));
      return action === 'passkey-options' ? security.passkeyOptions(request) : security.passkeyFinish(request, response, body);
    }
    const email = normalize(body.email);
    throttle('mail:' + email);
    const user = config.users.find(candidate => candidate.login?.email === email);
    if (action === 'forgot') {
      security.sendCode(user, 'reset');
      return { ok: true };
    }
    if (action === 'reset') {
      const problem = passwordProblem(body.password);
      if (problem) invalid(problem);
      security.checkMail(user, 'reset', body.code);
      replace(user, { ...user.login, ...await credentials(email, body.password) });
      return { ok: true };
    }
    denied();
  }

  function logout(request, response) {
    const user = session(request);
    if (user) {
      const key = sessionKey(request);
      if (sessions.get(key).created !== undefined) {
        saveDevices(user, [...sessions].filter(([digest, entry]) => digest !== key && entry.user === user && entry.until > now()));
      }
      sessions.delete(key);
      cookie(request, response, '');
    }
    return { ok: true };
  }

  return { account, team, publicAction, session, manage: security.manage, rememberDays, smtp: !!mailer,
    revoke, get oidc() { return config.requireMfa ? undefined : oidc; } };
}
