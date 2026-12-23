import { randomUUID } from 'node:crypto';

// The editor link supplies only an article ID. Neither the destination of the
// bearer token nor the receiving brand can be chosen by the browser.
export function createEmDash({ db, now, log, HttpError, request = fetch }) {
  const origin = process.env.POSTBOX_EMDASH_ORIGIN?.trim();
  const brandId = process.env.POSTBOX_EMDASH_BRAND_ID?.trim();
  const token = process.env.POSTBOX_BRIEF_TOKEN?.trim();
  const base = URL.parse(origin);
  if (!token || !brandId || !base || base.protocol !== 'https:' || base.origin !== origin) return;
  const source = 'emdash:' + origin;
  const sql = query => db.prepare(query);

  async function read(id) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
      throw new HttpError(400, 'invalid_input', 'Invalid EmDash article ID.');
    }
    try {
      const response = await request(origin + '/api/postbox/' + id, {
        headers: { Authorization: 'Bearer ' + token },
        redirect: 'error', signal: AbortSignal.timeout(8000), cache: 'no-store',
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error();
      const brief = await response.json();
      const url = URL.parse(brief.url);
      if (brief.id !== id || typeof brief.live !== 'boolean' || typeof brief.title !== 'string' ||
          !brief.title.trim() || typeof brief.summary !== 'string' || !url || url.origin !== origin ||
          url.href !== brief.url || url.username || url.password || url.search || url.hash ||
          !/^\/posts\/[^/]+$/.test(url.pathname) || url.href.length > 1600) throw new Error();
      if (brief.live) {
        // Confirm the actual public route works before releasing any copy.
        const publicPage = await request(url.href, {
          method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(8000), cache: 'no-store',
        });
        if (publicPage.status !== 200) throw new Error();
      }
      return brief;
    } catch {
      throw new HttpError(502, 'blog_unavailable', 'Could not verify the article. Check the EmDash connection and try again.');
    }
  }

  // An editor refresh may overtake a poll while its public HEAD is in flight.
  // Discard the older observation even when the newer check failed.
  const latest = new Map();
  async function sync(id, create = false) {
    const attempt = Symbol();
    latest.set(id, attempt);
    try {
      return await reconcile(id, create, attempt);
    } finally {
      if (latest.get(id) === attempt) latest.delete(id);
    }
  }

  async function reconcile(id, create, attempt) {
    const brief = await read(id);
    return db.transaction(async () => {
      if (latest.get(id) !== attempt) {
        throw new HttpError(409, 'article_changed', 'A newer article check started. Refresh and try again.');
      }
      const existing = await sql('SELECT * FROM ideas WHERE brandId=? AND source=? AND externalId=?')
        .get(brandId, source, id);
      const state = !brief ? 'unavailable' : brief.live ? 'live' : 'draft';
      if (!existing) {
        if (!brief || !create) throw new HttpError(404, 'not_found', 'Share this article from EmDash first.');
        const ideaId = randomUUID();
        const title = brief.title.trim().slice(0, 160);
        const body = [brief.summary.trim().slice(0, 6000), brief.url].filter(Boolean).join('\n\n');
        await sql(`INSERT INTO ideas (id,brandId,title,body,source,externalId,createdAt,mainPost,articleUrl,articleState)
          VALUES (?,?,?,?,?,?,?,?,?,?)`).run(ideaId, brandId, title, body, source, id, now(), title + '\n\n' + body, brief.url, state);
        return { id: ideaId, articleUrl: brief.url, articleState: state };
      }
      if (!existing.articleUrl) throw new HttpError(409, 'source_conflict', 'An unrelated feed already uses this ID.');
      const url = brief?.url ?? existing.articleUrl;
      if (url !== existing.articleUrl || !brief) {
        const at = now();
        const affected = await sql(`UPDATE drafts SET status='draft', scheduledAt=NULL,
          version=version+1, updatedAt=? WHERE ideaId=? AND status IN ('waiting_live','approved','scheduled')
          RETURNING id`).all(at, existing.id);
        for (const row of affected) await log(row.id, 'article_changed', 'System', at);
      }
      // Keep the editor's title, main post and channel copy intact on re-open.
      if (url !== existing.articleUrl || state !== existing.articleState) {
        await sql('UPDATE ideas SET articleUrl=?, articleState=? WHERE id=?').run(url, state, existing.id);
      }
      return { id: existing.id, articleUrl: url, articleState: state };
    });
  }

  return { source, brandId, sync };
}
