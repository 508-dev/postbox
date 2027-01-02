import { validPresets } from './public/watch-rules.js';
import { siteOrigin } from './public-pages.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { validateTeams } from './teams.mjs';

export const demoBrands = [
  { id: 'tide', name: 'Tide Atlas', timezone: 'America/Los_Angeles' },
  { id: 'fern', name: 'Fern & Fold', timezone: 'Europe/London' },
];

export function newInstance(brands) {
  return { instanceId: randomUUID(), brands, users: [] };
}

export function provision(config, name, role, brandIds) {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  config.users.push({ name, role, brandIds, tokenHash });
  validate(config);
  return token;
}

// The offline command grants a single brand's Writer role. It cannot change
// an existing account, expand a team, or provision an API credential.
export function ssoWriter(config, { brandId, email, subject, teamName }) {
  const { POSTBOX_OIDC_ISSUER: issuer, POSTBOX_OIDC_DOMAIN: domain } = process.env;
  if (config.requireMfa || !issuer || !domain || !validEmail(email) || !email.endsWith('@' + domain) ||
      !subject.trim() || subject !== subject.trim() || teamName !== teamName.trim()) {
    throw new Error('Check the local MFA policy, SSO issuer, email domain, team name and exact subject.');
  }
  const teams = config.teams ?? [];
  const existing = teams.find(t => t.name === teamName);
  if (existing && (existing.role !== 'writer' || existing.brandIds.length !== 1 || existing.brandIds[0] !== brandId)) {
    throw new Error('The named team has a different role or brand scope.');
  }
  const account = config.users.find(user => user.login?.email === email);
  if (account) {
    if (existing && account.teamId === existing.id && account.login.oidc?.issuer === issuer &&
        account.login.oidc.subject === subject) return config;
    throw new Error('The email already has a different membership or sign-in method.');
  }
  const team = existing ?? { id: randomUUID(), name: teamName, role: 'writer', brandIds: [brandId] };
  const user = { name: 'editor-' + randomBytes(8).toString('hex'), role: 'editor',
    brandIds: [brandId], teamId: team.id, tokenHash: randomBytes(32).toString('hex'),
    login: { email, oidc: { issuer, subject } } };
  const next = { ...config, teams: existing ? teams : [...teams, team], users: [...config.users, user] };
  validate(next);
  return next;
}

const label = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 80 && !value.includes('\0');
export const isInstanceId = label;
export const validEmail = value => typeof value === 'string' && value.length <= 254 &&
  !/[<>,:;]/.test(value) && value === value.toLowerCase() && /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+\.[^\s@\p{Cc}]+$/u.test(value);

export function validate(config) {
  const check = (valid, message) => {
    if (!valid) throw new Error(message);
  };
  const slug = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(value);
  check(isInstanceId(config?.instanceId), 'Missing instance ID');
  if (config.watchPresets !== undefined) check(validPresets(config.watchPresets), 'Invalid watch presets');
  if (config.publicSites !== undefined) {
    check(Array.isArray(config.publicSites) && config.publicSites.length <= 32 &&
      config.publicSites.every(origin => siteOrigin(origin) === origin), 'Invalid public sites');
  }
  if (config.mentionHandles !== undefined) {
    check(Array.isArray(config.mentionHandles), 'Invalid saved mentions');
    const used = new Set();
    for (const entry of config.mentionHandles) {
      check(label(entry?.name) && !/[\p{Cc}@]/u.test(entry.name) && /[\p{L}\p{N}]/u.test(entry.name),
        'Enter a display name without @.');
      const name = entry.name.normalize('NFKC').toLowerCase().trim();
      check(!used.has(name), 'This name already has saved handles.');
      used.add(name);
      const { bluesky, threads, twitter } = entry;
      check([bluesky, threads, twitter].every(v => typeof v === 'string') && (bluesky || threads || twitter),
        'Add at least one handle.');
      check(!bluesky || (bluesky.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/i.test(bluesky) &&
        !bluesky.endsWith('-') && !/[\r\n]/.test(bluesky)), 'Enter a full Bluesky handle, such as studio.bsky.social.');
      check(!threads || (/^[A-Za-z0-9._]{1,30}$/.test(threads) && !/(^\.|\.$|\.\.)/.test(threads)), 'Enter a Threads username.');
      check(!twitter || /^[A-Za-z0-9_]{1,15}$/.test(twitter), 'Enter an X username of up to 15 letters, numbers or underscores.');
    }
  }
  check(config.requireMfa === undefined || typeof config.requireMfa === 'boolean', 'Invalid sign-in policy');
  check(Array.isArray(config.brands), 'Invalid brands list');
  const ids = new Set();
  const channels = new Set();
  for (const brand of config.brands) {
    check(slug(brand.id) && !ids.has(brand.id) && label(brand.name), 'Invalid or duplicate brand');
    check(brand.overview === undefined || typeof brand.overview === 'boolean', 'Invalid overview flag');
    ids.add(brand.id);
    check(label(brand.timezone), 'Missing brand timezone');
    try {
      new Intl.DateTimeFormat('en', { timeZone: brand.timezone });
    } catch {
      throw new Error('Invalid brand timezone');
    }
    if (brand.buffer !== undefined) {
      check(brand.buffer && typeof brand.buffer === 'object' && !Array.isArray(brand.buffer), 'Invalid Buffer mapping');
      for (const [channel, target] of Object.entries(brand.buffer)) {
        check(['linkedin', 'threads'].includes(channel) && label(target) && !channels.has(target),
          'Invalid or duplicate Buffer target');
        channels.add(target);
      }
    }
  }
  check(Array.isArray(config.users) && config.users.filter(u => u.role === 'owner').length === 1,
    'Configure exactly one owner');
  const names = new Set();
  const emails = new Set();
  const identities = new Set();
  const hashes = new Set();
  for (const user of config.users) {
    check(slug(user.name) && !names.has(user.name), 'Use a unique lowercase user slug');
    check(typeof user.tokenHash === 'string' && /^[a-f0-9]{64}$/.test(user.tokenHash)
      && !hashes.has(user.tokenHash), 'Invalid or duplicate user token hash');
    check(['owner', 'editor', 'agent', 'reader'].includes(user.role), 'Unknown role');
    check(Array.isArray(user.brandIds) && (user.role === 'owner' || user.brandIds.length)
      && user.brandIds.every(id => ids.has(id)), 'Invalid brand scope');
    if (user.login !== undefined) {
      const login = user.login;
      check(['editor', 'owner'].includes(user.role) && validEmail(login?.email) && !emails.has(login.email),
        'Invalid or duplicate sign-in email');
      const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
      if (login.oidc !== undefined) {
        const binding = login.oidc;
        check(user.role === 'editor' && !!user.teamId && binding && typeof binding === 'object' && !Array.isArray(binding)
          && Object.entries(login).every(([key, value]) => value === undefined || ['email', 'oidc'].includes(key)),
          'Invalid SSO login');
        // Empty until this preassigned user first returns from the provider.
        if (Object.keys(binding).length) {
          const { issuer, subject } = binding;
          const url = typeof issuer === 'string' && URL.parse(issuer);
          const id = JSON.stringify([issuer, subject]);
          check(url?.protocol === 'https:' && url.href === issuer && !url.username && !url.password && !url.search && !url.hash
            && typeof subject === 'string' && subject.length > 0 && subject.length <= 255
            && !identities.has(id), 'Invalid or duplicate SSO identity');
          identities.add(id);
        }
      } else {
        check(login.inviteHash !== undefined
          ? user.role === 'editor' && digest(login.inviteHash) && Number.isSafeInteger(login.expiresAt) && !login.digest
          : digest(login.digest) && digest(login.salt), 'Invalid sign-in credentials');
      }
      check(login.verified === undefined || typeof login.verified === 'boolean', 'Invalid email verification');
      check(login.totp === undefined || (typeof login.totp === 'string' && /^[A-Z2-7]{32}$/.test(login.totp)
        && Number.isSafeInteger(login.lastStep)), 'Invalid authenticator');
      check(login.devices === undefined || (digest(login.digest) && Array.isArray(login.devices)
        && login.devices.length <= 10 && login.devices.every(device => digest(device?.digest)
          && Number.isSafeInteger(device.created) && Number.isSafeInteger(device.until)
          && device.until > device.created && device.until - device.created <= 30 * 86400000)), 'Invalid remembered devices');
      const key = login.passkey;
      const encoded = value => typeof value === 'string' && /^[a-zA-Z0-9_-]+$/.test(value);
      check(key === undefined || (encoded(key?.id) && encoded(key.handle) && encoded(key.publicKey)
        && Number.isSafeInteger(key.counter) && typeof key.origin === 'string'), 'Invalid passkey');
      check(login.recovery === undefined || ((!!login.totp || !!key) && Array.isArray(login.recovery)
        && login.recovery.every(digest)), 'Invalid recovery codes');
      emails.add(login.email);
    }
    names.add(user.name);
    hashes.add(user.tokenHash);
  }
  validateTeams(config);
}
