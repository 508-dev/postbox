import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { TOTP, Secret } from 'otpauth';
import qr from 'qrcode-generator';
import nodemailer from 'nodemailer';
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse,
  verifyRegistrationResponse } from '@simplewebauthn/server';

const digest = value => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(24).toString('base64url');
const minute = 60000;
export const protectedLogin = login => !!(login?.totp || login?.passkey);

export function smtpMailer(env = process.env) {
  const { POSTBOX_SMTP_HOST: host, POSTBOX_SMTP_FROM: from, POSTBOX_SMTP_USER: user, POSTBOX_SMTP_PASSWORD: pass } = env;
  const port = Number(env.POSTBOX_SMTP_PORT || 587);
  if (!host || !from || !Number.isInteger(port) || port < 1 || port > 65535 || !!user !== !!pass) return null;
  const transport = nodemailer.createTransport({
    host, port, secure: port === 465, requireTLS: true, ...(user && { auth: { user, pass } }),
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
    disableFileAccess: true, disableUrlAccess: true,
  });
  return async (email, code, purpose) => {
    if (purpose === 'invite') {
      await transport.sendMail({ from, to: { address: email, name: '' }, subject: 'Join your team on Postbox',
        text: 'You’ve been invited to edit social posts in Postbox. Open this private link to choose a password using this email address.\n\n' +
          code + '\n\nThe link works once and expires in 24 hours. Do not forward it. If you weren’t expecting an invitation, ignore this email.' });
      return;
    }
    const action = purpose === 'reset' ? 'Reset your Postbox password' : 'Verify your Postbox email';
    await transport.sendMail({ from, to: { address: email, name: '' }, subject: action,
      text: action + '\n\nEnter this code in Postbox within 15 minutes.\n\n' + code +
        '\n\nNever share this code. If you did not request it, ignore this email.' });
  };
}

function authenticator(email, secret) {
  return new TOTP({ issuer: 'Postbox', label: email, secret: secret ? Secret.fromBase32(secret) : new Secret({ size: 20 }) });
}

function validateCode(login, input, now) {
  if (typeof input !== 'string' || !/^\d{6}$/.test(input)) return;
  const otp = authenticator(login.email, login.totp);
  const delta = otp.validate({ token: input, window: 1, timestamp: now });
  const step = Math.floor(now / 30000) + delta;
  if (delta !== null && step > (login.lastStep ?? -1)) return step;
}

export function consumeFactor(login, value, now) {
  if (typeof value !== 'string') return;
  const code = value.trim();
  if (login.totp) {
    const lastStep = validateCode(login, code, now);
    if (lastStep !== undefined) return { ...login, lastStep };
  }
  const key = digest(code);
  if (login.recovery?.includes(key)) return { ...login, recovery: login.recovery.filter(item => item !== key) };
}

export function loginSecurity({ config, now, mailer, invalid, denied, limited, replace, issue, verifyCurrent, throttle, session, admin }) {
  const pending = new Map();
  function remember(id, data, ttl = 5 * minute) {
    for (const [key, value] of pending) if (value.until <= now()) pending.delete(key);
    if (pending.size >= 500) limited();
    pending.set(id, { ...data, until: now() + ttl });
  }
  function take(id, kind, user) {
    const record = pending.get(id);
    if (!record || record.until <= now() || record.kind !== kind || record.user !== user) denied();
    pending.delete(id);
    return record;
  }

  function sendCode(user, kind) {
    if (!mailer || !user?.login?.digest || (kind === 'reset' && !user.login.verified)) return;
    const id = kind + ':' + user.name;
    if (pending.get(id)?.sent > now() - minute) return;
    const code = random();
    remember(id, { kind, user, sent: now(), digest: digest(code) }, 15 * minute);
    // Respond identically regardless of account existence or SMTP delivery time.
    void Promise.resolve().then(() => mailer(user.login.email, code, kind)).catch(() => {
      if (pending.get(id)?.digest === digest(code)) pending.delete(id);
    });
  }
  function checkMail(user, kind, code) {
    if (!user || typeof code !== 'string') denied();
    const id = kind + ':' + user.name;
    if (pending.get(id)?.digest !== digest(code.trim())) denied();
    take(id, kind, user);
  }

  function site(request) {
    let url;
    try { url = new URL(request.headers.origin); } catch { invalid('Open Postbox over HTTPS to use passkeys.'); }
    if (url.host !== request.headers.host || isIP(url.hostname) || url.hostname.startsWith('[') ||
        !(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost'))) {
      invalid('Passkeys require the Postbox HTTPS hostname or localhost.');
    }
    return { origin: url.origin, rpID: url.hostname };
  }

  async function passkeyOptions(request, user) {
    const { origin, rpID } = site(request);
    const options = user ? await generateRegistrationOptions({
      rpID, rpName: 'Postbox', userName: user.login.email, attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    }) : await generateAuthenticationOptions({ rpID, userVerification: 'required' });
    const id = random();
    remember(id, { kind: user ? 'register' : 'authenticate', user, challenge: options.challenge,
      handle: options.user?.id, origin, rpID, selector: request.headers['x-postbox-session'] });
    return { options, id };
  }

  async function passkeyFinish(request, response, body, registering) {
    const record = take(body.id, registering ? 'register' : 'authenticate', registering);
    const { origin, rpID } = site(request);
    if (record.origin !== origin || record.rpID !== rpID || !body.credential?.id) denied();
    const opts = { response: body.credential, expectedOrigin: origin, expectedRPID: rpID,
      expectedChallenge: record.challenge, requireUserVerification: true };
    if (registering) {
      if (record.selector !== request.headers['x-postbox-session']) denied();
      const verified = await verifyRegistrationResponse(opts).catch(denied);
      if (!verified.verified || session(request) !== registering) denied();
      const { id, publicKey, counter } = verified.registrationInfo.credential;
      if (config.users.some(u => u.login?.passkey?.id === id)) invalid('That passkey is already registered.');
      return { ...registering.login, passkey: { id, publicKey: Buffer.from(publicKey).toString('base64url'),
        counter, origin, handle: record.handle } };
    }
    const user = config.users.find(u => u.login?.passkey?.id === body.credential.id);
    const key = user?.login.passkey;
    if (!key || key.origin !== origin || body.credential.response?.userHandle !== key.handle) denied();
    const result = await verifyAuthenticationResponse({ ...opts, credential: {
      id: key.id, publicKey: Buffer.from(key.publicKey, 'base64url'), counter: key.counter,
    } }).catch(denied);
    if (!result.verified) denied();
    const next = replace(user, { ...user.login, passkey: { ...key, counter: result.authenticationInfo.newCounter } }, true);
    return issue(request, response, next, body.remember);
  }

  async function manage(request, response, user, body) {
    if (!user?.login?.digest) denied();
    const login = user.login;
    if (!body) return { totp: !!login.totp, passkey: !!login.passkey, remaining: login.recovery?.length ?? 0,
      emailVerified: !!login.verified, smtp: !!mailer, required: !!config.requireMfa, owner: user.role === 'owner' };
    const { action } = body;
    let updated;
    if (action === 'confirm-totp') {
      throttle('totp:' + user.name);
      const record = take(body.id, 'totp', user);
      if (record.selector !== request.headers['x-postbox-session']) denied();
      updated = { ...login, totp: record.secret };
      delete updated.lastStep;
      const lastStep = validateCode(updated, body.code, now());
      if (lastStep === undefined) invalid('Check the six-digit code and start setup again.');
      updated.lastStep = lastStep;
    } else if (action === 'confirm-passkey') {
      updated = await passkeyFinish(request, response, body, user);
    } else {
      await verifyCurrent(request, body, user);
      if (action === 'verify-email') {
        if (!mailer) invalid('SMTP is unavailable.');
        if (!body.code) { sendCode(user, 'verify'); return { sent: true }; }
        checkMail(user, 'verify', body.code);
        updated = { ...login, verified: true };
      } else if (action === 'totp') {
        const otp = authenticator(login.email);
        const image = qr(0, 'M');
        image.addData(otp.toString());
        image.make();
        const id = random();
        remember(id, { kind: 'totp', user, selector: request.headers['x-postbox-session'], secret: otp.secret.base32 });
        return { id, secret: otp.secret.base32, image: image.createDataURL(5) };
      } else if (action === 'passkey') {
        return passkeyOptions(request, user);
      } else if (action === 'policy') {
        if (user.role !== 'owner' || typeof body.required !== 'boolean' || !protectedLogin(login)) denied();
        admin.saveUsers(config.users, body.required);
        return { ok: true };
      } else if (action === 'sign-out-others' || (action === 'codes' && protectedLogin(login))) {
        updated = { ...login };
      } else if (action === 'remove-totp' || action === 'remove-passkey') {
        updated = { ...login };
        if (action === 'remove-totp') { delete updated.totp; delete updated.lastStep; }
        else delete updated.passkey;
        if (!protectedLogin(updated)) {
          if (config.requireMfa) invalid('Add another sign-in method first. Two-factor protection is required.');
          delete updated.recovery;
        }
      } else invalid('Choose a security action.');
    }
    let codes;
    if (protectedLogin(updated) && (action === 'codes' || !protectedLogin(login))) {
      codes = Array.from({ length: 8 }, () => randomBytes(10).toString('hex'));
      updated.recovery = codes.map(digest);
    }
    if (session(request) !== user) denied();
    return { ...issue(request, response, replace(user, updated)), codes };
  }

  return { manage, checkMail, sendCode, passkeyOptions, passkeyFinish };
}
