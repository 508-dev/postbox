import { Readable } from 'node:stream';
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { pageStatus, siteOrigin } from '../public-pages.mjs';

const url = new URL('https://travel.example.org/summer');
const address = { address: '93.184.216.34', family: 4 };

test('only exact HTTPS site origins and exclusively public DNS answers can be used', async () => {
  assert.equal(siteOrigin('https://Travel.example.org/'), url.origin);
  for (const origin of ['https://127.0.0.1', 'https://[::1]', 'https://localhost', 'https://app.internal',
    'https://*.example.org', 'https://user@site.org', url.href, url.origin + ':8080', url.origin + '?query']) {
    assert.throws(() => siteOrigin(origin));
  }
  let requests = 0;
  for (const ip of ['127.0.0.1','100.65.0.1','169.254.169.254','10.1.2.3','::1','::ffff:10.0.0.1','fc00::1','fe80::1']) {
    const lookup = async () => [address, { address: ip, family: ip.includes(':') ? 6 : 4 }];
    assert.equal(await pageStatus(url, { lookup, request() { requests++; } }), 'unavailable');
  }
  assert.equal(requests, 0);
});

test('public HEAD pins the validated answer, rejects redirects and requires HTML', async () => {
  let calls = 0, lookups = 0;
  for (const [statusCode, type, expected] of [[404,'text/html','draft'], [200,'text/html; charset=UTF-8','live'],
    [200,'application/json','unavailable'], [302,'text/html','unavailable'], [503,'text/html','unavailable']]) {
    const result = await pageStatus(url, {
      lookup: async () => { lookups++; return [address]; },
      request(target, options, done) {
        calls++;
        assert.equal(target.href, url.href);
        assert.equal(options.method, 'HEAD');
        assert.equal(options.agent, false);
        assert.deepEqual(Object.keys(options.headers), ['Accept', 'Cache-Control']);
        options.lookup(target.hostname, { all: true }, (err, list) => assert.deepEqual(list, [address]));
        const req = new EventEmitter();
        req.end = () => done({ statusCode, headers: { 'content-type': type, location: 'https://localhost/' }, destroy() {} });
        return req;
      },
    });
    assert.equal(result, expected);
  }
  assert.equal(calls, 5);
  assert.equal(lookups, 5);
});

test('DNS failures and stalled lookups leave release paused without opening a connection', async () => {
  let requests = 0;
  const request = () => { requests++; };
  const stalled = () => new Promise(resolve => setTimeout(() => resolve([address]), 30));
  assert.equal(await pageStatus(url, { lookup: stalled, request, timeout: 5 }), 'unavailable');
  assert.equal(await pageStatus(url, { lookup: async () => { throw new Error(); }, request }), 'unavailable');
  assert.equal(requests, 0);
});

test('element watches require one unique text value in bounded static HTML on the pinned host', async () => {
  const run = (html, statusCode = 200) => pageStatus(url, {
    elementId: 'release', lookup: async () => [address],
    request(target, options, done) {
      assert.equal(target.hostname, url.hostname);
      assert.equal(options.method, 'GET');
      options.lookup(target.hostname, { all: true }, (err, list) => assert.deepEqual(list, [address]));
      const req = new EventEmitter();
      req.end = () => done(Object.assign(Readable.from([Buffer.from(html)]), { statusCode, headers: { 'content-type': 'text/html' } }));
      return req;
    },
  });
  const markup = '<span id="release"> <b>Available</b> today </span>';
  assert.deepEqual(await run(markup), { value: 'Available today' });
  assert.deepEqual(await run(markup + markup), { value: null });
  assert.deepEqual(await run('<span id="other">Available today</span>'), { value: null });
  assert.equal(await run(markup, 302), 'unavailable');
  assert.equal(await run('<script id="release">Available today</script>'), 'unavailable');
  assert.equal(await run(markup + 'x'.repeat(1048576)), 'unavailable');
});
