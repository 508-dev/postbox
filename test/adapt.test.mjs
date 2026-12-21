import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptationPrompt, suggestBrand } from '../public/adapt.js';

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

test('prompts include the platform, both relevant caps and only the supplied angle', () => {
  const prompt = adaptationPrompt('Bluesky', {
    limit: 300, unit: 'graphemes', maxBytes: 3000, accountName: 'Private', targetName: 'Hidden',
  }, 'For cyclists');
  for (const part of ['Bluesky', '300 graphemes', '3000 UTF-8 bytes', 'For cyclists']) assert.ok(prompt.includes(part));
  assert.doesNotMatch(prompt, /Private|Hidden/);
  assert.doesNotMatch(adaptationPrompt('Email', {}, ''), /undefined|angle|within/);
});
