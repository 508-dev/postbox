import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReporter } from '../sentry.mjs';

const env = { POSTBOX_SENTRY_DSN: 'https://fixture@errors.invalid:8443/prefix/123', SOURCE_COMMIT: 'abcd1234' };

test('reporting is off by default, HTTPS only and explicitly blank overrides file configuration', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'postbox-report-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  assert.equal(createReporter(dir, { env: {} }), undefined);
  writeFileSync(join(dir, 'sentry.dsn'), env.POSTBOX_SENTRY_DSN + '\n');
  assert.ok(createReporter(dir, { env: {} }));
  const warning = t.mock.method(console, 'warn', () => {});
  for (const dsn of ['', 'http://fixture@errors.invalid/1', 'https://fixture:private@errors.invalid/2',
    'https://fixture@errors.invalid/1?private', 'https://errors.invalid/1', 'invalid']) {
    assert.equal(createReporter(dir, { env: { POSTBOX_SENTRY_DSN: dsn } }), undefined);
  }
  assert.equal(warning.mock.callCount(), 5);
  assert.doesNotMatch(JSON.stringify(warning.mock.calls.map(c => c.arguments)), /fixture|private/);
});

test('envelopes omit input, raw exceptions, keys, function names and filesystem paths', async () => {
  const requests = [];
  const reporter = createReporter('.', { env, send: async (url, options) => {
    requests.push({ url, ...options });
    return new Response('{}');
  } });
  const error = new TypeError('private draft');
  error.stack = 'private draft\n    at secret (file:///private/server.mjs:10:3)\n    at file:///private/private.mjs:1:1';
  const id = await reporter.server(error, 500);
  assert.match(id, /^[a-f0-9]{32}$/);
  const [request] = requests;
  assert.equal(request.url, 'https://errors.invalid:8443/prefix/api/123/envelope/');
  assert.equal(request.redirect, 'error');
  assert.ok(request.signal instanceof AbortSignal);
  assert.match(request.headers['X-Sentry-Auth'], /sentry_key=fixture/);
  assert.doesNotMatch(request.body, /fixture|private|secret|draft/);
  const [header, item, event] = request.body.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(header.event_id, id);
  assert.equal(item.type, 'event');
  assert.equal(event.event_id, id);
  assert.equal(event.release, env.SOURCE_COMMIT);
  assert.equal(event.exception.values[0].type, 'TypeError');
  assert.deepEqual(event.exception.values[0].stacktrace.frames, [{ filename: 'server.mjs', lineno: 10, colno: 3, in_app: true }]);
  await reporter.browser('rejection', []);
  assert.equal(JSON.parse(requests[1].body.split('\n')[2]).platform, 'javascript');
});

test('transport failures are isolated, concurrent reports bounded and server limits respected', async () => {
  let time = 0, calls = 0;
  const reporter = createReporter('.', { env, now: () => time, send: async () => {
    calls++;
    if (calls === 1) throw new Error('private');
    if (calls === 2) return new Response(null, { status: 429, headers: { 'Retry-After': '120' } });
    return new Response(null);
  } });
  assert.deepEqual(await Promise.all([reporter.test(), reporter.test(), reporter.test()]), [undefined, undefined, undefined]);
  time = 119999;
  assert.equal(await reporter.test(), undefined);
  assert.equal(calls, 2);
  time++;
  for (let i = 0; i < 11; i++) await reporter.test();
  assert.equal(calls, 12);
});
