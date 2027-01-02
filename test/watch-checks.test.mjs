import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRelease } from '../watch-checks.mjs';
import { normalizeChecks, endpointFor } from '../public/watch-rules.js';

const chrome = 'https://chromewebstore.google.com/detail/mooflights/egnidmmimlldnapcakhoabcggfjnpioi?hl=en';
const firefox = 'https://addons.mozilla.org/api/v5/addons/addon/extension@mooflights.com/';
const origin = 'https://atlas.example.org';
const config = { publicSites: [origin], watchPresets: ['chrome','firefox','github','npm'] };
const preset = url => ({ kind: 'preset', url, target: '0.0.13' });
const rules = (...values) => normalizeChecks(values, config);

test('optional presets recognize only their own strict paths and canonicalize listing links', () => {
  assert.throws(() => normalizeChecks([preset(chrome)], {}));
  assert.equal(rules(preset(chrome.split('?')[0] + '/'))[0].url, chrome);
  assert.equal(rules(preset(firefox))[0].url, firefox);
  assert.equal(rules(preset('https://addons.mozilla.org/en-US/firefox/addon/mooflights/'))[0].url,
    'https://addons.mozilla.org/api/v5/addons/addon/mooflights/');
  for (const url of ['http://localhost/', chrome + '&url=foo', chrome.replace('mooflights/', ''),
    'https://chromewebstore.google.com@private.example/', firefox + '../admin', firefox + '#x',
    'https://addons.mozilla.org/api/v5/addons/addon/%2e%2e/', 'https://github.com/a/../releases',
    'https://www.npmjs.com/package/../../private', 'https://atlas.example.org']) {
    assert.throws(() => rules(preset(url)));
  }
  assert.throws(() => rules(preset(chrome), preset(chrome)));
  assert.throws(() => rules(preset(chrome), { ...preset(firefox), target: '0.0.14' }));
});

test('GitHub and npm presets pin fixed API paths and require the exact tag or latest version', async () => {
  const checks = rules(preset('https://github.com/example/atlas/releases'), preset('https://www.npmjs.com/package/@atlas/maps'));
  assert.deepEqual(checks.map(endpointFor), ['https://api.github.com/repos/example/atlas/releases/latest',
    'https://registry.npmjs.org/@atlas%2Fmaps']);
  const run = tag => checkRelease(checks, async url => ({ body: JSON.stringify(url.hostname === 'api.github.com' ?
    { tag_name: tag } : { 'dist-tags': { latest: '0.0.13' } }) }));
  assert.equal((await run('0.0.13')).matches, true);
  assert.equal((await run('v0.0.13')).matches, false);
});

test('extension checks compare only adjacent Version and current_version.version as exact strings', async () => {
  const run = (markup, body) => checkRelease(rules(preset(chrome), preset(firefox)),
    async url => ({ body: url.href === chrome ? markup : body }));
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
});

test('generic conditions share one read and ignore scripts, styles and non-body text', async () => {
  const url = origin + '/news';
  const checks = rules({ url, kind: 'contains', target: 'Doors open' },
    { url, kind: 'element', field: '#release', target: '  Available  today ' });
  const run = body => checkRelease(checks, async () => ({ body }));
  const markup = '<span id="release"> <b>Available</b>\n today </span>';
  let reads = 0;
  const result = await checkRelease(checks, async () => { reads++; return { body: markup + '<p>Doors open</p>' }; });
  assert.equal(result.matches, true);
  assert.equal(reads, 1);
  for (const body of [markup + markup + 'Doors open', 'Doors open', markup + '<script>Doors open</script>',
    '<title>Doors open</title>' + markup, markup + '<style>Doors open</style>', markup + 'doors open']) {
    assert.equal((await run(body)).matches, false);
  }
});

test('JSON conditions use own scalar fields and hold on missing or ambiguous data', async () => {
  const rule = { kind: 'json', url: origin + '/api', field: 'release.open', target: 'true' };
  const run = body => checkRelease(rules(rule), async () => ({ body }));
  assert.equal((await run('{"release":{"open":true}}')).matches, true);
  for (const body of ['{"release":{"open":false}}','{"release":{"open":["true"]}}',
    '{"release":{"open":false,"open":true}}', '{}', '<html>offline</html>']) {
    assert.equal((await run(body)).matches, false);
  }
  assert.equal((await checkRelease(rules({ ...rule, target: '1' }), async () =>
    ({ body: '{"release":{"open":1.0000000000000000000001}}' }))).matches, false);
  for (const field of ['$.foo', 'release[0]', 'foo()', 'release..version']) assert.throws(() => rules({ ...rule, field }));
  assert.throws(() => rules({ ...rule, script: 'true' }));
});
