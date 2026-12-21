import test from 'node:test';
import assert from 'node:assert/strict';
import { ctaGuidance, markdownExample } from '../public/social-copy.js';
import { adaptationPrompt, readCopies, suggestBrand } from '../public/adapt.js';

test('Buffer suggestions normalize handles and tolerate one typo only on longer names', () => {
  const brands = [{name: 'Tide Atlas'}, {name: 'Café Pier'}, {name: '灣岸'}];
  for (const name of ['@tide_atlas', 'TideAtals', 'TideAtlaz', 'Tide Atla', 'Tides Atlas']) {
    assert.equal(suggestBrand(name, brands), brands[0]);
  }
  assert.equal(suggestBrand('cafe.pier', brands), brands[1]);
  assert.equal(suggestBrand('灣岸', brands), brands[2]);
  for (const name of ['Tide', 'Tide News', '🌊', '灣案']) assert.equal(suggestBrand(name, brands), undefined);
  assert.equal(suggestBrand('TideAtlas', [...brands, {name: 'Tide-Atlas'}]), undefined);
  assert.equal(suggestBrand('TideAtla', [...brands, {name:'Tide Atlay'}]), undefined);
  assert.equal(suggestBrand('TideAtlas', [...brands, {name: 'Tide Atlay'}]), brands[0]);
});

test('prompts include brand direction and relevant limits without account details', () => {
  const destination = { limit: 300, unit: 'graphemes', maxBytes: 3000, accountName: 'Private', targetName: 'Hidden' };
  const prompt = adaptationPrompt('Tide Atlas', 'For cyclists', [{ network: 'Bluesky', destination, note: 'Keep it warm' }]);
  for (const part of ['Tide Atlas', 'Bluesky', '300 graphemes', '3000 UTF-8 bytes', 'For cyclists', 'Keep it warm']) {
    assert.ok(prompt.includes(part));
  }
  assert.doesNotMatch(prompt, /Private|Hidden/);
  assert.doesNotMatch(adaptationPrompt('Tide Atlas', '', [{ network: 'Email', destination: {} }]), /undefined|angle|max/);
});

test('batched responses match requested slots independently without treating prose as channel drafts', () => {
  assert.deepEqual(readCopies('  Plain text  ', 1), ['Plain text']);
  assert.deepEqual(readCopies('```json\n{"d3":"C","d1":" A ","d4":"extra"}\n```', 3), ['A', null, 'C']);
  assert.deepEqual(readCopies('{"d2":"B","d1":true}', 2), [null, 'B']);
  for (const data of ['prose', 'null', '{"d1":""}', '["a", "b"]', JSON.stringify({d1:'x'.repeat(8001), d2:'x\0'})]) {
    assert.deepEqual(readCopies(data, 2), [null, null]);
  }
});

test('each adaptation gets only its own call to action guidance and override', () => {
  const prompt = adaptationPrompt('Tide Atlas', 'Writing as the founder', [
    { network: 'Custom', destination: { network: 'custom', provider: 'manual', name: 'Private personal Facebook' } },
    { network: 'Facebook Pages', destination: { network: 'facebook_page', provider: 'buffer', name: 'Hidden' } },
    { network: 'LinkedIn', destination: { network: 'linkedin' }, note: 'Ask for feedback instead' },
  ]);
  assert.match(prompt, /d1: Custom.*Personal Facebook profile.*exact Page name/);
  assert.match(prompt, /d2: Facebook Pages.*own Facebook Page.*follow this page/);
  assert.match(prompt, /d2: Facebook Pages.*another Page.*supplied name.*Never tag this Page itself/);
  assert.match(prompt, /d3: LinkedIn.*other company Page.*Never @mention the author/);
  assert.match(prompt, /d3: LinkedIn.*main website URL.*Ask for feedback instead/);
  assert.doesNotMatch(prompt, /Hidden|Private/);
  assert.match(prompt, /"d3":"post copy"/);
  for (const network of ['threads', 'bluesky']) assert.match(ctaGuidance({ network }), /main website URL/);
  assert.equal(ctaGuidance({ network: 'facebook_group' }), '');
  assert.equal(ctaGuidance({ network: 'custom', provider: 'manual', name: 'Work updates' }), '');
});

test('warn about common Markdown with an exact excerpt, leaving plain social copy alone', () => {
  for (const sample of ['**Tide Atlas**', '__Guide__', '*Open now*', '_Open now_', '~~Friday~~', '`code`',
    '[See dates](https://example.org/guide)', '**https://example.org/guide**', '## Weekend', '> Quote', '* Saturday', '```js']) {
    assert.equal(markdownExample('🌊 News\n' + sample + '\n#Travel'), sample);
  }
  for (const plain of ['#Travel #港', '✨ @Port Vale and @sea_breeze_1', '6 * 7 = 42', 'A 5* hotel*',
    'https://example.org/a_b_c?ref=__feed__', 'www.example.org/*gallery*', 'https://site.test/_(guide)',
    '🛳️ Sail on Friday\n- Pier 3\n• Deck 2', 'DEM Flyers', 'sale_price_usd']) {
    assert.equal(markdownExample(plain), '', plain);
  }
});
