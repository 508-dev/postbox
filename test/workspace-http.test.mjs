import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import https from 'node:https';
import { Readable } from 'node:stream';
import test from 'node:test';
import { normalizeOrigin, workspaceRequest } from '../workspace-http.mjs';

const origin = 'https://studio.example';
const path = '/api/v1/state';
const publicAnswer = { address: '8.8.8.8', family: 4 };

function mockRequest(t, { status = 200, headers = {}, chunks = [Buffer.from('{"ok":true}')] } = {}) {
  const request = new EventEmitter();
  request.end = t.mock.fn();
  request.destroy = t.mock.fn();
  const mock = t.mock.method(https, 'request', (_url, _options, callback) => {
    const response = Readable.from(chunks);
    response.statusCode = status;
    response.headers = headers;
    queueMicrotask(() => callback(response));
    return request;
  });
  return { mock, request };
}

test('normalizes strict HTTPS DNS origins', () => {
  assert.equal(normalizeOrigin('HTTPS://STUDIO.EXAMPLE:443/'), origin);
  assert.equal(normalizeOrigin('https://studio.example:8443/'), origin + ':8443');
  for (const invalid of [
    null, 'https://localhost', 'https://foo.local', 'https://127.0.0.1',
    'https://0x7f.1', 'https://[::1]', 'https://studio.example.',
    'https://studio.example:', 'https://studio.example:0', 'https://studio.example:65536',
    'http://studio.example', ' https://studio.example', origin + '\n',
    origin + '//', origin + '/foo', origin + '/.', origin + '?', origin + '#',
    'https://@studio.example', 'https://user:pass@studio.example',
    'https://studio%2eexample', 'https://-studio.example', 'https://studio..example',
    'https://studio.example\\other.example',
  ]) {
    assert.throws(() => normalizeOrigin(invalid), { message: 'Workspace request failed.' });
  }
});

test('pins public DNS while preserving TLS and returns JSON for application errors', async t => {
  const lookup = t.mock.method(dns, 'lookup', async () => [publicAnswer]);
  const { mock, request } = mockRequest(t, { status: 403 });
  assert.deepEqual(await workspaceRequest({ origin, path, body: { idea: 'sample' }, token: 'sample-token' }),
    { status: 403, body: { ok: true } });

  assert.deepEqual(lookup.mock.calls[0].arguments, ['studio.example', { all: true }]);
  const [url, options] = mock.mock.calls[0].arguments;
  assert.equal(url.hostname, 'studio.example');
  assert.equal(options.path, path);
  assert.equal(options.servername, 'studio.example');
  assert.equal(options.agent, false);
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(options.method, 'POST');
  assert.equal(options.headers.Authorization, 'Bearer sample-token');
  assert.equal(options.headers['Content-Type'], 'application/json');
  assert.equal(options.headers['Content-Length'], 17);
  assert.equal(request.end.mock.calls[0].arguments[0].toString(), '{"idea":"sample"}');
  options.lookup(url.hostname, {}, (error, address, family) => {
    assert.ifError(error);
    assert.equal(address, publicAnswer.address);
    assert.equal(family, publicAnswer.family);
  });
});

test('supplies both address families to Node when IPv6 is listed first', async t => {
  const answers = [{ address: '2606:4700::1111', family: 6 }, publicAnswer];
  const lookup = t.mock.method(dns, 'lookup', async () => answers);
  const { mock } = mockRequest(t);

  assert.deepEqual(await workspaceRequest({ origin, path }), { status: 200, body: { ok: true } });
  assert.equal(mock.mock.callCount(), 1);
  const [url, options] = mock.mock.calls[0].arguments;
  const pinned = await new Promise((resolve, reject) => {
    options.lookup(url.hostname, { all: true }, (error, addresses) => {
      if (error) reject(error);
      else resolve(addresses);
    });
  });
  assert.deepEqual(pinned, answers);
  assert.equal(lookup.mock.callCount(), 1);
});

test('rejects mixed DNS answers before making a request', async t => {
  const lookup = t.mock.method(dns, 'lookup');
  const request = t.mock.method(https, 'request');
  for (const [family, address] of [
    [4, '0.1.2.3'], [4, '10.0.0.1'], [4, '100.64.0.1'], [4, '127.0.0.1'],
    [4, '169.254.169.254'], [4, '172.31.0.1'], [4, '192.168.1.1'],
    [4, '192.0.2.1'], [4, '198.19.1.1'], [4, '239.1.1.1'], [4, '255.255.255.255'],
    [6, '::1'], [6, '::ffff:8.8.8.8'], [6, '64:ff9b::808:808'], [6, 'fe80::1'],
    [6, 'fc00::1'], [6, 'ff02::1'], [6, '2001:db8::1'], [6, '2002::1'],
    [6, '3fff::1'], [6, '8.8.8.8'],
  ]) {
    lookup.mock.mockImplementation(async () => [publicAnswer, { address, family }]);
    await assert.rejects(workspaceRequest({ origin, path }), { message: 'Workspace request failed.' });
  }
  assert.equal(request.mock.callCount(), 0);
});

test('rejects redirects, oversized responses and invalid JSON without retry', async t => {
  t.mock.method(dns, 'lookup', async () => [publicAnswer]);
  for (const options of [
    { status: 302, headers: { location: 'https://another.example' } },
    { headers: { 'content-length': '8388609' } },
    { chunks: [Buffer.alloc(8 * 1024 * 1024), Buffer.from('x')] },
    { chunks: [Buffer.from('upstream internal error')] },
  ]) {
    const { mock, request } = mockRequest(t, options);
    await assert.rejects(workspaceRequest({ origin, path }), { message: 'Workspace request failed.' });
    assert.equal(mock.mock.callCount(), 1);
    assert.equal(mock.mock.calls[0].arguments[1].method, 'GET');
    assert.equal(request.end.mock.calls[0].arguments[0], undefined);
    assert.equal(request.destroy.mock.callCount(), 1);
    mock.mock.restore();
  }
});

test('the read and mutation deadlines include DNS and prevent a late request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const lookup = t.mock.method(dns, 'lookup');
  const request = t.mock.method(https, 'request');
  for (const [body, deadline] of [[undefined, 8_000], [{}, 90_000]]) {
    let answer;
    lookup.mock.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    const operation = workspaceRequest({ origin, path, body });
    t.mock.timers.tick(deadline);
    await assert.rejects(operation, { message: 'Workspace request failed.' });
    answer([publicAnswer]);
    await Promise.resolve();
  }
  assert.equal(request.mock.callCount(), 0);
});

test('rejects unsafe paths and tokens before DNS', async t => {
  const lookup = t.mock.method(dns, 'lookup');
  for (const options of [
    { path: '//studio.example/api/v1/state' }, { path: '/api/v1/../state' },
    { path: '/api/v1/state?debug' }, { path: '/api/v1/state\n' },
    { token: 'sample\r\nheader' },
  ]) {
    await assert.rejects(workspaceRequest({ origin, path, ...options }), { message: 'Workspace request failed.' });
  }
  assert.equal(lookup.mock.callCount(), 0);
});

test('service credentials are origin-bound, rotated live, and separate from grant authorization', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'workspace-access-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'workspace-access.json');
  const pair = { clientId: 'test-client.access', clientSecret: 'synthetic-service-secret' };
  const save = () => writeFile(file, JSON.stringify({ [origin]: pair }), { mode: 0o600 });
  t.mock.method(dns, 'lookup', async () => [publicAnswer]);
  const { mock } = mockRequest(t);
  await save();
  for (const stage of ['inspect', 'redeem']) {
    await workspaceRequest({ origin, dir, path: '/api/v1/workspaces/' + stage, body: { code: 'fixture' } });
    const { headers } = mock.mock.calls.at(-1).arguments[1];
    assert.equal(headers['CF-Access-Client-Id'], pair.clientId);
    assert.equal(headers['CF-Access-Client-Secret'], pair.clientSecret);
    assert.ok(!headers.Authorization);
  }
  pair.clientSecret = 'rotated-fixture';
  await save();
  await workspaceRequest({ origin: origin + ':443/', dir, path, token: 'fixture-grant' });
  const { headers } = mock.mock.calls.at(-1).arguments[1];
  assert.equal(headers.Authorization, 'Bearer fixture-grant');
  assert.equal(headers['CF-Access-Client-Secret'], pair.clientSecret);
  for (const other of [origin + ':444', origin + '.example', 'https://other.example']) {
    await workspaceRequest({ origin: other, dir, path });
    assert.deepEqual(mock.mock.calls.at(-1).arguments[1].headers, { Accept: 'application/json' });
  }
  mock.mock.restore();
  const echo = mockRequest(t, { status: 403,
    chunks: [Buffer.from(JSON.stringify({ error: { message: pair.clientSecret } }))] });
  const failed = () => assert.rejects(workspaceRequest({ origin, dir, path }), { message: 'Workspace request failed.' });
  await failed();
  for (const invalid of ['{', 'null', JSON.stringify({ [origin]: { ...pair, clientId: 'bad\r\nheader' } }),
    JSON.stringify({ [origin + '/path']: pair })]) {
    await writeFile(file, invalid);
    await failed();
  }
  assert.equal(echo.mock.mock.callCount(), 1);
});
