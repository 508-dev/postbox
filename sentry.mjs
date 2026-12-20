import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Only send fields constructed here. Never serialize an exception, request or user.
function serverFrames(error) {
  if (!(error instanceof Error) || typeof error.stack !== 'string') return [];
  return error.stack.slice(0, 16384).split('\n').slice(1).flatMap(line => {
    if (!line.startsWith('    at ') || !line.includes('file:///')) return [];
    const match = /\/(admin|buffer|catalog|cli|config|database|federation|grants|inference(?:-adapters)?|native(?:-meta|-social|-policy)?|server|workspace-http|workspaces)\.mjs:(\d{1,6}):(\d{1,6})\)?$/.exec(line);
    return match ? [{ filename: match[1] + '.mjs', lineno: +match[2], colno: +match[3], in_app: true }] : [];
  }).slice(0, 10).reverse();
}

function readDsn(dir, env) {
  if (env.POSTBOX_SENTRY_DSN !== undefined) return env.POSTBOX_SENTRY_DSN.trim();
  try {
    return readFileSync(env.POSTBOX_SENTRY_DSN_FILE || join(dir, 'sentry.dsn'), 'utf8').trim();
  } catch (error) {
    if (error.code === 'ENOENT' && !env.POSTBOX_SENTRY_DSN_FILE) return '';
    throw error;
  }
}

export function createReporter(dir, { env = process.env, send = fetch, now = Date.now } = {}) {
  let endpoint, key;
  try {
    const dsn = readDsn(dir, env);
    if (!dsn) return;
    const url = new URL(dsn);
    const path = /^(\/(?:[a-zA-Z0-9._~-]+\/)*)([1-9]\d*)\/?$/.exec(url.pathname);
    if (url.protocol !== 'https:' || !path || url.password || url.search || url.hash ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(url.username)) throw new Error();
    endpoint = url.origin + path[1] + 'api/' + path[2] + '/envelope/';
    key = url.username;
  } catch {
    console.warn('Sentry disabled. Check the HTTPS DSN or file permissions.');
    return;
  }

  const environment = env.POSTBOX_SENTRY_ENVIRONMENT || 'production';
  const release = env.POSTBOX_SENTRY_RELEASE || env.SOURCE_COMMIT;
  let pending = 0, blockedUntil = 0;
  const recent = [];
  async function report(type, value, frames, platform = 'node') {
    const time = now();
    while (recent.length && recent[0] <= time - 60000) recent.shift();
    if (time < blockedUntil || pending >= 2 || recent.length >= 10) return;
    recent.push(time);
    pending++;
    try {
      const event_id = randomUUID().replaceAll('-', '');
      const timestamp = new Date(time).toISOString();
      const event = {
        event_id, timestamp, platform, level: 'error', logger: 'postbox',
        environment: /^[\w.-]{1,64}$/.test(environment) ? environment : 'production',
        release: release && /^[\w.@+-]{1,120}$/.test(release) ? release : undefined,
        exception: { values: [{ type, value, stacktrace: frames.length ? { frames } : undefined }] },
      };
      const response = await send(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
        headers: {
          'Content-Type': 'application/x-sentry-envelope',
          'X-Sentry-Auth': 'Sentry sentry_version=7, sentry_client=postbox/1.0, sentry_key=' + key,
        },
        body: [JSON.stringify({ event_id, sent_at: timestamp }), '{"type":"event"}', JSON.stringify(event), ''].join('\n'),
      });
      void response.body?.cancel().catch(() => {});
      const limits = response.headers.get('x-sentry-rate-limits');
      if (limits || response.status === 429) {
        const delays = limits?.split(',').map(rule => Number(rule.split(':')[0])) || [Number(response.headers.get('retry-after'))];
        blockedUntil = Math.max(blockedUntil, now() + Math.max(60, ...delays.filter(Number.isFinite)) * 1000);
      }
      if (response.ok) return event_id;
    } catch {
      // Never log transport errors (which may quote credentials), or retry.
    } finally {
      pending--;
    }
  }

  return {
    server(error, status) {
      try {
        const type = error instanceof TypeError ? 'TypeError' : error instanceof ReferenceError ? 'ReferenceError' : 'Error';
        return report(type, 'Postbox HTTP ' + status, serverFrames(error));
      } catch { /* An error with a broken stack getter cannot break the response. */ }
    },
    browser(kind, frames) {
      return report('BrowserError', kind === 'error' ? 'Unhandled browser error' : 'Unhandled promise rejection', frames, 'javascript');
    },
    test: () => report('PostboxTest', 'Synthetic Postbox error reporting check', []),
  };
}
