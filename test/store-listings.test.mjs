import test from 'node:test';
import assert from 'node:assert/strict';
import { checkListings, listings } from '../store-listings.mjs';

const chrome = 'https://chromewebstore.google.com/detail/mooflights/egnidmmimlldnapcakhoabcggfjnpioi?hl=en';
const firefox = 'https://addons.mozilla.org/api/v5/addons/addon/extension@mooflights.com/';
const html = (value, status = 200) => new Response(value, { headers: { 'Content-Type': 'text/html' }, status });

test('store URLs are constrained to a single listing per supported host', () => {
  assert.equal(listings([chrome.split('?')[0]])[0].url, chrome);
  assert.equal(listings([firefox])[0].url, firefox);
  assert.equal(listings(['https://addons.mozilla.org/en-US/firefox/addon/mooflights/'])[0].url,
    'https://addons.mozilla.org/api/v5/addons/addon/mooflights/');
  for (const list of [[], [chrome, chrome], [firefox, firefox], ['http://localhost/'], [chrome + '&url=foo'],
    [chrome.replace('.com/', '.com@private.example/')], [firefox + '../admin'], [firefox + '#x'],
    [firefox.replace('extension', '%2e%2e')], [chrome.replace('https:', 'http:')]]) {
    assert.equal(listings(list), undefined);
  }
});

test('store checks compare only adjacent Version and current_version.version as exact strings', async () => {
  const run = (markup, body) => checkListings([chrome, firefox], '0.0.13', async (url, init) => {
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.authorization, undefined);
    return url === chrome ? html(markup) : new Response(body, { headers: { 'Content-Type': 'application/json' } });
  });
  const good = '<dl><dt><span>Version</span></dt> <dd>0.0.13</dd></dl>';
  const json = '{"current_version":{"version":"0.0.13"}}';
  assert.equal((await run(good, json)).matches, true);
  assert.equal((await run('<div><div>Version</div>0.0.13</div>', json)).matches, true);
  for (const markup of [good + good, '<span>Version</span>', '<script>Version</script>0.0.13',
    '<div>0.0.13</div>', '<dt>Version</dt><dd>Other</dd><dd>0.0.13</dd>', good.replace('13', '130')]) {
    assert.equal((await run(markup, json)).matches, false);
  }
  for (const body of ['{}', 'bad', '{"version":"0.0.13"}', '{"current_version":{"version":13}}',
    '{"current_version":{"version":"0.0.12","version":"0.0.13"}}',
    '{"current_version":null,"current_version":{"version":"0.0.13"}}', json.replace('13','14')]) {
    assert.equal((await run(good, body)).matches, false);
  }
  for (const response of [html(good, 302), html(good, 503), new Response(good), html(good + ' '.repeat(2097152))]) {
    assert.equal((await checkListings([chrome], '0.0.13', async () => response)).matches, false);
  }
});
