import { randomUUID } from 'node:crypto';
import dns from 'node:dns/promises';
import https from 'node:https';
import { normalizeOrigin, publicAddress } from './workspace-http.mjs';

export function siteOrigin(input) {
  const origin = normalizeOrigin(input);
  if (new URL(origin).port) throw new Error('Use HTTPS on the default port.');
  return origin;
}

// Check the exact public route. No credentials, redirects, proxy or pooled
// connections. Pin all validated answers while retaining the TLS hostname.
export async function pageStatus(url, { lookup = dns.lookup, request = https.request, timeout = 8000 } = {}) {
  const signal = AbortSignal.timeout(timeout);
  const aborted = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  try {
    const addresses = await Promise.race([lookup(url.hostname, { all: true }), aborted]);
    if (!addresses.length || !addresses.every(publicAddress)) return 'unavailable';
    const response = new Promise((resolve, reject) => {
      const req = request(url, {
        method: 'HEAD', agent: false, signal, maxHeaderSize: 16384,
        headers: { Accept: 'text/html', 'Cache-Control': 'no-cache' },
        lookup(host, options, callback) {
          if (host !== url.hostname) return callback(new Error('Unexpected host'));
          if (options.all) return callback(null, addresses);
          callback(null, addresses[0].address, addresses[0].family);
        },
      }, res => {
        res.destroy();
        if (res.statusCode === 404) return resolve('draft');
        const html = /^text\/html(?:\s*;|$)/i.test(res.headers['content-type'] ?? '');
        resolve(res.statusCode === 200 && html ? 'live' : 'unavailable');
      });
      req.on('error', reject);
      req.end();
    });
    return await Promise.race([response, aborted]);
  } catch {
    return 'unavailable';
  }
}

export function createPublicPages({ db, config, now, log, HttpError, check = pageStatus, brandFor }) {
  const sql = query => db.prepare(query);
  const conflict = () => { throw new HttpError(409, 'article_changed', 'The page or idea changed. Reopen the idea and review again.'); };
  const allowed = url => config.publicSites?.includes(url.origin);
  function parse(value) {
    const url = typeof value === 'string' && URL.parse(value);
    if (!url || !/^https:\/\/[^/@?#]+(?:\/|$)/i.test(value) || /[\\?#\s\p{Cc}]/u.test(value) ||
        url.href.length > 1600 || url.username || url.password || !allowed(url)) {
      throw new HttpError(400, 'invalid_input', 'Use a public HTTPS URL on a supported site, without credentials, query or fragment.');
    }
    siteOrigin(url.origin);
    return url;
  }

  async function sites(user, body, admin) {
    let origins;
    try {
      if (!Array.isArray(body.sites) || body.sites.length > 32) throw new Error();
      origins = [...new Set(body.sites.map(siteOrigin))];
    } catch {
      throw new HttpError(400, 'invalid_input', 'Enter up to 32 exact HTTPS sites with no paths or custom ports.');
    }
    return db.transaction(async () => {
      const waiting = await sql(`SELECT DISTINCT i.articleUrl FROM ideas i JOIN drafts d ON d.ideaId=i.id
        WHERE i.source IS NULL AND d.status='waiting_live'`).all();
      if (waiting.some(row => !origins.includes(new URL(row.articleUrl).origin))) {
        throw new HttpError(409, 'waiting_live', 'Cancel posts waiting on this site or change their link before removing it.');
      }
      user.assertActive?.();
      admin.savePublicSites(origins);
      return { sites: origins };
    });
  }

  const latest = new Map();
  async function sync(idea, actor, edit) {
    if (!idea || idea.source !== null) conflict();
    const key = idea.groupId ?? idea.id;
    const previous = idea.articleUrl;
    if (edit && (edit.ideaRevision !== idea.ideaRevision || edit.previousUrl !== previous)) conflict();
    const url = edit?.articleUrl === null ? null : parse(edit ? edit.articleUrl : previous);
    const articleUrl = url?.href ?? null;
    const changed = articleUrl !== previous;
    if (latest.get(key)?.changed) conflict();
    const attempt = { changed };
    latest.set(key, attempt);
    try {
      const articleState = url ? await check(url) : null;
      return await db.transaction(async () => {
        const versions = idea.groupId
          ? await sql('SELECT * FROM ideas WHERE groupId=?').all(key)
          : [await sql('SELECT * FROM ideas WHERE id=?').get(key)];
        if (latest.get(key) !== attempt || (url && !allowed(url)) || !versions.length) conflict();
        const revision = changed ? randomUUID() : idea.ideaRevision;
        for (const row of versions) {
          if (!row || row.source !== null || row.articleUrl !== previous || row.ideaRevision !== idea.ideaRevision) conflict();
          if (edit) brandFor(actor, row.brandId);
          if (changed) {
            if (await sql(`SELECT 1 FROM drafts WHERE ideaId=? AND status IN
              ('sending','uncertain','publishing','publish_uncertain','queueing','queue_uncertain')`).get(row.id)) {
              throw new HttpError(409, 'delivery_pending', 'Finish or reconcile outstanding deliveries before changing this URL.');
            }
            const at = now();
            const affected = await sql(`UPDATE drafts SET status='draft', scheduledAt=NULL, version=version+1, updatedAt=?
              WHERE ideaId=? AND status IN ('waiting_live','approved','scheduled','review','draft') RETURNING id`).all(at, row.id);
            for (const draft of affected) await log(draft.id, 'article_changed', actor.name, at);
          }
          if (changed || articleState !== row.articleState) {
            await sql('UPDATE ideas SET articleUrl=?, articleState=?, ideaRevision=? WHERE id=?')
              .run(articleUrl, articleState, revision, row.id);
          }
        }
        actor.assertActive?.();
        return { id: idea.id, articleUrl, articleState };
      });
    } finally {
      if (latest.get(key) === attempt) latest.delete(key);
    }
  }
  return { sync, sites };
}
