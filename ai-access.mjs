import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writePrivate } from './admin.mjs';
import { workspaceRequest } from './workspace-http.mjs';
import { edit, permissions, writes } from './ai-editor.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const pattern = /^pbai_([a-f0-9]{32})_([a-f0-9]{32})_[a-zA-Z0-9_-]{43}$/;
const fingerprint = instance => hash(instance).slice(0, 32);
function expiration(at, days) {
  if (days === null) return null;
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('Invalid expiry.');
  return new Date(Date.parse(at) + days * 86400000).toISOString();
}
const scopes = ['catalog', 'read', 'create', 'edit_ideas', 'edit_drafts', 'edit_review'];
const unique = (values, allowed) => Array.isArray(values) && values.length > 0 &&
  new Set(values).size === values.length && values.every(value => allowed.includes(value));

// Store one file per credential. Only outbound credentials need to be recoverable.
// The offline provisioning helper uses the same validation as the owner's UI.
export function issueKey(dir, config, input, at, links = []) {
  const { name, brandIds, permissions: rights, days, workspace, remoteToken } = input;
  if (typeof name !== 'string' || !name.trim() || name.length > 48 || /\p{Cc}/u.test(name) ||
      !unique(brandIds, config.brands.map(b => b.id)) || !unique(rights, scopes)) throw new Error('Invalid credential.');
  const id = randomBytes(16).toString('hex');
  const token = 'pbai_' + fingerprint(config.instanceId) + '_' + id + '_' + randomBytes(32).toString('base64url');
  const record = {
    id, instanceId: config.instanceId, name: name.trim(), brandIds, permissions: rights,
    createdAt: at, expiresAt: expiration(at, days), digest: hash(token),
  };
  if (workspace || remoteToken) {
    const link = links.find(l => l.id === workspace);
    if (!link || typeof remoteToken !== 'string' || remoteToken.match(pattern)?.[1] !== fingerprint(link.instanceId)) {
      throw new Error('Invalid workspace key.');
    }
    record.remote = { id: link.id, origin: link.origin, instanceId: link.instanceId, name: link.name, token: remoteToken };
  }
  mkdirSync(join(dir, 'ai-keys'), { mode: 0o700, recursive: true });
  writePrivate(join(dir, 'ai-keys', id + '.json'), JSON.stringify(record));
  return { id, token };
}

export function createWritingAccess(options) {
  const { dir, config, db, now, workspaces, request = workspaceRequest, HttpError } = options;
  const folder = join(dir, 'ai-keys');
  const sql = query => db.prepare(query);
  const denied = () => new HttpError(403, 'ai_forbidden', 'This key cannot perform that action.');
  const invalid = () => new HttpError(400, 'invalid_key', 'Check the name, brands, permissions, expiry and workspace key.');
  function read(id) {
    if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) throw denied();
    try {
      const key = JSON.parse(readFileSync(join(folder, id + '.json'), 'utf8'));
      if (key.id !== id || key.instanceId !== config.instanceId || !unique(key.permissions, scopes) ||
          !Array.isArray(key.brandIds) || (key.expiresAt !== null && !Number.isFinite(Date.parse(key.expiresAt)))) throw denied();
      return key;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new HttpError(503, 'ai_storage', 'Check the AI credential store.');
    }
  }

  function authorize(token) {
    const match = typeof token === 'string' && token.match(pattern);
    const key = match && read(match[2]);
    if (!key || key.revokedAt || key.digest !== hash(token) || (key.expiresAt !== null && key.expiresAt <= now())) {
      throw new HttpError(401, 'ai_unauthorized', 'Missing, expired or revoked Postbox key.');
    }
    return key;
  }

  async function list() {
    let names;
    try { names = readdirSync(folder); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      names = [];
    }
    const keys = [];
    for (const name of names.filter(n => /^[a-f0-9]{32}\.json$/.test(n))) {
      const key = read(name.slice(0, -5));
      const { id, name: label, brandIds, permissions, createdAt, expiresAt, revokedAt, remote } = key;
      const history = await sql('SELECT action, at, workspace FROM ai_events WHERE credential=? ORDER BY at DESC,rowid DESC LIMIT 20').all(id);
      keys.push({ id, name: label, brandIds, permissions, createdAt, expiresAt, revokedAt,
        workspace: remote?.name, lastUsed: history[0]?.at, history });
    }
    return { keys: keys.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
  }

  async function manage(user, body) {
    if (body.action === 'renew') {
      const key = read(body.id);
      const at = now();
      if (!key || key.revokedAt || key.expiresAt === null || key.expiresAt <= at) throw denied();
      if (![365, null].includes(body.days)) throw invalid();
      key.expiresAt = expiration(at, body.days);
      writePrivate(join(folder, key.id + '.json'), JSON.stringify(key));
      return { expiresAt: key.expiresAt };
    }
    if (body.action === 'check') {
      const key = read(body.id);
      if (!key || key.revokedAt || !connected(key)) throw denied();
      const { remote } = key;
      const fail = () => new HttpError(502, 'ai_check', 'Unable to verify the connected key. Check it on the other workspace.');
      const reply = await request({ dir, origin: remote.origin, token: remote.token,
        path: '/api/v1/ai/local/list_workspaces', body: { restrict: key.permissions } }).catch(() => { throw fail(); });
      if (reply.status !== 200 || reply.body?.instanceId !== remote.instanceId) throw fail();
      const date = reply.body.expiresAt;
      if (date === null) return { expiresAt: null };
      if (typeof date !== 'string' || !Number.isFinite(Date.parse(date))) throw fail();
      return { expiresAt: new Date(date).toISOString() };
    }
    if (body.action === 'revoke') {
      const key = read(body.id);
      if (!key) throw denied();
      key.revokedAt ??= now();
      delete key.digest;
      delete key.remote;
      writePrivate(join(folder, key.id + '.json'), JSON.stringify(key));
      return { revoked: true };
    }
    if (body.action !== 'issue') throw invalid();
    const links = body.workspace ? workspaces.info(user).links : [];
    try { return issueKey(dir, config, body, now(), links); } catch (error) {
      if (error.code) throw error;
      throw invalid();
    }
  }

  // A removed or re-paired human link must never inherit the old machine grant.
  function connected(key) {
    const remote = key.remote;
    if (!remote) return false;
    return workspaces.connected(remote);
  }

  async function record(key, workspace, action, nonce = null, digest = null, result = null) {
    await sql('INSERT INTO ai_events(id,credential,workspace,action,at,nonce,digest,result) VALUES(?,?,?,?,?,?,?,?)')
      .run(randomUUID(), key.id, workspace, action, now(), nonce, digest, result);
    if (!nonce) await sql(`DELETE FROM ai_events WHERE credential=? AND nonce IS NULL AND id NOT IN
      (SELECT id FROM ai_events WHERE credential=? AND nonce IS NULL ORDER BY at DESC,rowid DESC LIMIT 100)`).run(key.id, key.id);
  }

  async function run(token, route, input) {
    const key = authorize(token);
    const [workspace, action, ...extra] = route.split('/');
    if (extra.length || !Object.hasOwn(permissions, action)) throw denied();
    const { restrict, ...args } = input;
    const rights = restrict === undefined ? key.permissions :
      key.permissions.filter(p => Array.isArray(restrict) && restrict.includes(p));
    if (!rights.length || !permissions[action].some(p => rights.includes(p))) throw denied();
    if (workspace !== 'local') {
      if (!workspace || restrict !== undefined || action === 'list_workspaces' ||
          workspace !== key.remote?.id || !connected(key)) throw denied();
      const remote = key.remote;
      const fail = () => new HttpError(502, 'ai_unconfirmed',
        'Workspace did not confirm the request. Check it before retrying with the same requestId.');
      const reply = await request({ dir, origin: remote.origin, token: remote.token,
        path: '/api/v1/ai/local/' + action, body: { ...args, restrict: rights } }).catch(() => { throw fail(); });
      authorize(token);
      if (!connected(key) || JSON.stringify(reply.body ?? {}).includes(remote.token)) throw fail();
      if (reply.status === 403 || reply.status === 401) throw denied();
      if ([400,404,409].includes(reply.status)) {
        const code = reply.body?.error?.code;
        const reason = {
          revision_conflict: 'Refresh before editing this draft or idea.',
          mention_conflict: 'Review the Page tags in Postbox before editing.',
          schedule_conflict: 'Resolve scheduled posts, outstanding deliveries or approved release watches in the source workspace. Schedules are unchanged.',
          idea_brand_disabled: 'Re-enable this brand in the source workspace.',
          duplicate_request: 'Use a new requestId for a different change.',
        };
        throw new HttpError(reply.status, Object.hasOwn(reason, code) ? code : 'ai_remote_error',
          Object.hasOwn(reason, code) ? reason[code] : 'Check the selected workspace, permissions, content and version.');
      }
      if (reply.status !== 200 || reply.body?.instanceId !== remote.instanceId) throw fail();
      await record(key, workspace, action);
      return reply.body;
    }

    return db.transaction(async () => {
      authorize(token);
      const output = { instanceId: config.instanceId };
      if (action === 'list_workspaces') {
        output.expiresAt = key.expiresAt;
        output.workspaces = [{ id: 'local', name: 'Local workspace' }];
        if (!restrict && connected(key)) output.workspaces.push({ id: key.remote.id, name: key.remote.name });
      } else {
        const nonce = writes.has(action) ? args.requestId : null;
        let digest = null;
        if (writes.has(action)) {
          if (typeof nonce !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(nonce)) {
            throw new HttpError(400, 'missing_id', 'Supply a stable requestId of 8–100 letters, numbers, dashes or underscores.');
          }
          digest = hash(JSON.stringify([action, args]));
          const previous = await sql("SELECT digest,result FROM ai_events WHERE credential=? AND workspace='local' AND nonce=?").get(key.id, nonce);
          if (previous) {
            if (previous.digest !== digest) throw new HttpError(409, 'duplicate_request', 'Use a new requestId for a different change.');
            return { ...output, ...JSON.parse(previous.result), duplicate: true };
          }
        }
        const user = { role: 'agent', name: 'AI · ' + key.name + ' · ' + key.id.slice(0, 8),
          brands: config.brands.filter(b => key.brandIds.includes(b.id)), aiPermissions: rights };
        Object.assign(output, await edit(options, user, action, args));
        if (nonce) await record(key, workspace, action, nonce, digest, JSON.stringify(output));
      }
      if (!writes.has(action)) await record(key, workspace, action);
      authorize(token);
      return output;
    });
  }
  return { list, manage, run, authorize };
}
