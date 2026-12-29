import { randomUUID } from 'node:crypto';

const retryMinutes = [1, 5, 15, 60, 180, 360, 720];
const later = (at, minutes) => new Date(Date.parse(at) + minutes * 60_000).toISOString();
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
  ? new Date(value).toISOString() : null;

function publicLink(value, token) {
  if (typeof value !== 'string' || value.length > 2048 || (token && value.includes(token))) return null;
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) return null;
  // Never request links. Retain only the identifiers needed by Facebook's
  // query-based permalinks, never tracking parameters or fragments.
  const link = new URL(url.origin + url.pathname);
  if (/(^|\.)facebook\.com$/.test(url.hostname)) {
    const keys = {
      '/permalink.php': ['story_fbid', 'id'], '/story.php': ['story_fbid', 'id'],
      '/photo.php': ['fbid'], '/photo/': ['fbid'], '/watch/': ['v'],
    }[url.pathname];
    for (const key of keys ?? []) {
      const values = url.searchParams.getAll(key);
      if (values.length !== 1 || !/^(?:pfbid)?[a-zA-Z0-9_-]{1,256}$/.test(values[0]) ||
          (token && values[0].includes(token))) return null;
      link.searchParams.set(key, values[0]);
    }
  }
  return link.href;
}

function directLink(provider, id, url, token) {
  if (provider === 'mastodon') return publicLink(url, token);
  if (provider === 'linkedin' && /^urn:li:(share|ugcPost):\d+$/.test(id)) return 'https://www.linkedin.com/feed/update/' + id + '/';
  if (provider === 'facebook_page' && /^\d+_\d+$/.test(id)) return 'https://www.facebook.com/' + id.replace('_', '/posts/');
  const match = /^at:\/\/(did:(?:plc|web):[A-Za-z0-9._:%-]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9_~:-]+)$/.exec(id);
  return provider === 'bluesky' && match ? 'https://bsky.app/profile/' + encodeURIComponent(match[1]) + '/post/' + match[2] : null;
}

function callbackConfig(emdash) {
  const url = URL.parse(process.env.POSTBOX_EMDASH_RESULTS_URL?.trim());
  const token = process.env.POSTBOX_EMDASH_RESULTS_TOKEN?.trim();
  if (!token || [process.env.POSTBOX_BRIEF_TOKEN?.trim(), process.env.POSTBOX_EMDASH_WEBHOOK_TOKEN?.trim()].includes(token) ||
      !url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      emdash?.source !== 'emdash:' + url.origin || url.pathname === '/') return;
  return { endpoint: url.href, token };
}

export function publicationView(json) {
  if (!json) return;
  const { status, sentAt, url } = JSON.parse(json);
  return status && { status, sentAt, url };
}

// Handoffs stay terminal even if a later status lookup fails. This worker
// has no write adapter for Buffer or the social networks.
export function createPublications({ db, catalog, now, log, emdash, getBufferStatus, request = fetch }) {
  const sql = query => db.prepare(query);
  const callback = callbackConfig(emdash);
  const track = process.env.POSTBOX_TRACK_BUFFER !== '0';
  const jobs = new Map();
  let running;

  async function sent(row, network, sentAt, url) {
    const result = { status: 'sent', sentAt, url };
    if (callback) {
      const idea = await sql('SELECT externalId FROM ideas WHERE id=? AND brandId=? AND source=?')
        .get(row.ideaId, emdash.brandId, emdash.source);
      if (idea && /^[a-zA-Z0-9_-]{1,128}$/.test(idea.externalId ?? '')) {
        result.notification = { endpoint: callback.endpoint, failures: 0,
          event: { eventId: randomUUID(), id: idea.externalId, network, sentAt, url } };
      }
    }
    return result;
  }

  async function store(id, result, next = null) {
    await sql('UPDATE drafts SET publication=?, publicationCheckAt=?, publicationNotifyAt=? WHERE id=?')
      .run(JSON.stringify(result), next, result.notification ? now() : null, id);
  }

  async function direct(row, delivery, outcome) {
    const { provider, token } = delivery;
    await store(row.id, await sent(row, provider, now(), directLink(provider, outcome.id, outcome.url, token)));
  }

  async function queued(row) {
    if (track) await sql('UPDATE drafts SET publicationCheckAt=? WHERE id=?').run(row.scheduledAt, row.id);
  }

  async function lookup(row, destination, automatic) {
    let reply;
    try {
      destination ??= await catalog.delivery(row.brandId, row.channel);
      if (!destination) throw new Error();
      const data = await getBufferStatus({ ...destination, bufferId: row.bufferId });
      reply = typeof data === 'string' ? { status: data } : data;
    } catch {
      reply = { status: 'unavailable' };
    }
    const { status } = reply;
    if (row.status !== 'buffer_queued') return status;
    await db.transaction(async () => {
      const fresh = await sql("SELECT * FROM drafts WHERE id=? AND status='buffer_queued' AND bufferId=? AND channel=?")
        .get(row.id, row.bufferId, row.channel);
      if (!fresh) return;
      const previous = JSON.parse(fresh.publication ?? '{}');
      if (previous.status === 'sent') {
        // Some networks only supply the permalink later. An explicit recheck
        // may fill it in, but cannot undo publication or enqueue a new event.
        const url = status === 'sent' && publicLink(reply.externalLink, destination.token);
        if (!previous.url && url) {
          previous.url = url;
          await sql('UPDATE drafts SET publication=?, version=version+1, updatedAt=? WHERE id=?')
            .run(JSON.stringify(previous), now(), row.id);
        }
        return;
      }
      const at = now();
      const due = timestamp(reply.dueAt);
      let next = null;
      let result = { status, sentAt: null, url: null };
      if (status === 'sent') {
        result = await sent(fresh, destination.network, timestamp(reply.sentAt), publicLink(reply.externalLink, destination.token));
      } else if (track && fresh.publicationCheckAt && ['scheduled', 'sending', 'unavailable'].includes(status)) {
        const count = previous.attempts ?? 0;
        if (!automatic) {
          // A manual refresh can report progress without spending a scheduled retry.
          next = fresh.publicationCheckAt;
          result.attempts = count;
        } else if (due && due > at && status === 'scheduled') next = due;
        else if (count < retryMinutes.length) {
          next = later(at, retryMinutes[count]);
          result.attempts = count + 1;
        } else result.status = 'unconfirmed';
      }
      await store(fresh.id, result, next);
      if (previous.status !== result.status) {
        await sql('UPDATE drafts SET version=version+1, updatedAt=? WHERE id=?').run(at, fresh.id);
        await log(fresh.id, 'buffer_status_' + result.status, 'system', at);
      }
    });
    return status;
  }

  function check(row, destination, automatic = false) {
    if (!jobs.has(row.id)) jobs.set(row.id, lookup(row, destination, automatic).finally(() => jobs.delete(row.id)));
    return jobs.get(row.id);
  }

  async function notify(row) {
    const result = JSON.parse(row.publication);
    const item = result.notification;
    if (!item || item.endpoint !== callback.endpoint) {
      await sql('UPDATE drafts SET publicationNotifyAt=NULL WHERE id=?').run(row.id);
      return;
    }
    let status;
    try {
      const response = await request(callback.endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + callback.token,
          'Idempotency-Key': item.event.eventId },
        body: JSON.stringify(item.event),
      });
      status = response.status;
      void response.body?.cancel().catch(() => {});
    } catch { /* A lost reply may have been delivered. Keep the event ID. */ }
    const ok = status >= 200 && status < 300;
    const delay = retryMinutes[item.failures++];
    const retry = (!status || status === 429 || status >= 500) && delay;
    if (!retry) delete result.notification;
    await db.transaction(async () => {
      const fresh = await sql('SELECT publication FROM drafts WHERE id=?').get(row.id);
      result.url = JSON.parse(fresh.publication).url;
      await sql('UPDATE drafts SET publication=?, publicationNotifyAt=? WHERE id=?')
        .run(JSON.stringify(result), retry ? later(now(), delay) : null, row.id);
      if (!retry) await log(row.id, ok ? 'publication_notified' : 'publication_notify_failed', 'system', now());
    });
  }

  async function tick() {
    if (track) {
      const due = await sql(`SELECT d.id,d.channel,d.status,d.bufferId,i.brandId FROM drafts d JOIN ideas i ON d.ideaId=i.id
        WHERE d.status='buffer_queued' AND d.publicationCheckAt<=? ORDER BY d.publicationCheckAt LIMIT 5`).all(now());
      for (const row of due) await check(row, undefined, true);
    }
    if (callback) {
      const events = await sql('SELECT id,publication FROM drafts WHERE publicationNotifyAt<=? ORDER BY publicationNotifyAt LIMIT 5').all(now());
      for (const event of events) await notify(event);
    }
  }

  function run() {
    return running ??= tick().finally(() => { running = null; });
  }
  return { queued, direct, check, run, close: () => running };
}
