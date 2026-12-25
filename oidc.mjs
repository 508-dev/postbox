import * as oidc from 'openid-client';
import { validEmail } from './config.mjs';

const cookie = '__Host-postbox-oidc';
const callback = '/api/v1/auth/oidc/callback';

function cookieValue(request) {
  const pairs = request.headers.cookie?.split(';').map(value => value.trim()) ?? [];
  return pairs.find(pair => pair.startsWith(cookie + '='))?.slice(cookie.length + 1);
}

function setCookie(response, value, seconds) {
  response.setHeader('Set-Cookie', cookie + '=' + value +
    '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + seconds);
}

function redirectTo(response, location) {
  response.writeHead(303, { Location: location, 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
  response.end();
}

export function createOidc({ config, now, denied, limited, issue, replace, request = fetch }) {
  const { POSTBOX_PUBLIC_ORIGIN: origin, POSTBOX_OIDC_ISSUER: issuer, POSTBOX_OIDC_CLIENT_ID: clientId,
    POSTBOX_OIDC_CLIENT_SECRET: secret, POSTBOX_OIDC_DOMAIN: domain, POSTBOX_OIDC_GROUP: group } = process.env;
  if (!issuer || !clientId || !secret || !origin || !group || !domain) return;
  const site = URL.parse(origin);
  const provider = URL.parse(issuer);
  if (site?.protocol !== 'https:' || site.origin !== origin || provider?.protocol !== 'https:' ||
      provider.username || provider.password || provider.hash || provider.search || provider.href !== issuer ||
      !validEmail('member@' + domain) || !group.trim()) return;

  // Authentik serves discovery, signing keys, authorization, tokens, and UserInfo
  // from the same origin. Never forward a client secret or bearer to another host.
  async function fetchProvider(url, options) {
    if (new URL(url).origin !== provider.origin) denied();
    return request(url, { ...options, redirect: 'error' });
  }

  const pending = new Map();
  function remember(record, response, ttl) {
    if (pending.size >= 500) limited();
    const id = oidc.randomState();
    pending.set(id, { ...record, until: now() + ttl * 1000 });
    setCookie(response, id, ttl);
  }

  const allows = email => !config.requireMfa && validEmail(email) && email.endsWith('@' + domain);
  function authorizedUser(identity) {
    const { subject, email, verified } = identity;
    const user = config.users.find(candidate => candidate.login?.email === email);
    if (!allows(email) || user?.role !== 'editor' || !user.brandIds.length) denied();
    const binding = user.login.oidc;
    if (binding?.subject) {
      if (binding.issuer !== issuer || binding.subject !== subject) denied();
    } else {
      // Only a verified identity can claim a live invitation or an unbound
      // preassignment. Never link a password account or a different subject.
      if (!verified || !user.teamId || (!binding && !(user.login.inviteHash && user.login.expiresAt > now()))) denied();
      if (config.users.some(u => u.login?.oidc?.issuer === issuer && u.login.oidc.subject === subject)) denied();
    }
    return user;
  }

  async function start(url, response) {
    const client = await oidc.discovery(provider, clientId, secret, undefined,
      { timeout: 8, [oidc.customFetch]: fetchProvider, execute: [oidc.enableNonRepudiationChecks] });
    if (client.serverMetadata().issuer !== issuer) denied();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const verifier = oidc.randomPKCECodeVerifier();
    const destination = oidc.buildAuthorizationUrl(client, {
      redirect_uri: origin + callback, scope: 'openid email profile', state, nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
    });
    if (destination.origin !== provider.origin) denied();
    const article = url.searchParams.get('emdash');
    const target = article && /^[a-zA-Z0-9_-]{1,128}$/.test(article) ? '/?emdash=' + article : '/';
    remember({ client, state, nonce, verifier, target }, response, 600);
    redirectTo(response, destination.href);
  }

  async function complete(url, request, response) {
    const key = cookieValue(request);
    const attempt = pending.get(key);
    if (!attempt?.state || attempt.state !== url.searchParams.get('state')) denied();
    pending.delete(key);
    const { client, state, nonce, verifier, target } = attempt;
    const tokens = await oidc.authorizationCodeGrant(client, url, {
      expectedState: state, expectedNonce: nonce, pkceCodeVerifier: verifier, idTokenExpected: true,
    });
    const subject = tokens.claims()?.sub;
    if (typeof subject !== 'string' || !subject.trim() || subject.length > 255) denied();
    const claims = await oidc.fetchUserInfo(client, tokens.access_token, subject);
    if (typeof claims.email !== 'string' || !Array.isArray(claims.groups) || !claims.groups.includes(group)) denied();
    const identity = { email: claims.email.toLowerCase(), subject, verified: claims.email_verified === true };
    const user = authorizedUser(identity);
    // Postbox uses a session selector plus an HttpOnly cookie. Exchange a
    // short-lived proof on the same origin so neither part ever enters a URL.
    remember({ user, identity }, response, 60);
    redirectTo(response, target + '#sso');
  }

  async function redirect(request, response) {
    try {
      if (request.headers.host !== site.host || config.requireMfa) denied();
      const at = now();
      for (const [key, item] of pending) if (item.until <= at) pending.delete(key);
      const url = new URL(request.url, site);
      if (url.origin !== origin) denied();
      if (url.pathname === callback) return await complete(url, request, response);
      if (pending.size >= 500) limited();
      if (url.pathname === '/api/v1/auth/oidc/login') return await start(url, response);
      denied();
    } catch {
      // Provider errors can contain confidential response bodies or codes.
      redirectTo(response, '/#sso-error');
    }
  }

  function finish(request, response) {
    if (request.headers.host !== site.host || request.headers.origin !== origin) denied();
    const key = cookieValue(request);
    const proof = pending.get(key);
    if (!proof?.user || proof.until <= now()) denied();
    pending.delete(key);
    let user = authorizedUser(proof.identity);
    if (proof.user !== user) denied();
    if (!user.login.oidc?.subject) {
      user = replace(user, { email: proof.identity.email, oidc: { issuer, subject: proof.identity.subject } });
    }
    const session = issue(request, response, user);
    response.appendHeader('Set-Cookie', cookie + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
    return session;
  }

  return { issuer, allows, redirect, finish };
}
