import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPageLibrary } from '../facebook-pages.mjs';
import { readBufferPages, sendBufferDraft } from '../buffer.mjs';
import { annotate, occurrences, moveMentions } from '../public/page-mentions.js';

const page = { id: '1234', name: 'Port Vale' };
const other = { id: '9988', name: 'Fern & Fold' };
const destination = { channelId: 'coast', organizationId: 'org', token: 'synthetic-key', network: 'facebook_page' };

test('request just the first 20 draft annotations and keep distinct matching Pages only', async () => {
  const tag = { type: 'mention', content: page.id, text: page.name };
  const edge = (channelId, annotations) => ({ node: { channelId, metadata: { annotations } } });
  let calls = 0;
  const result = await readBufferPages({ ...destination, fetchImpl: async (url, options) => {
    calls++;
    const { query, variables } = JSON.parse(options.body);
    assert.equal(options.redirect, 'error');
    assert.equal(url, 'https://api.buffer.com');
    assert.deepEqual(variables.input, { organizationId: 'org', filter: { channelIds: ['coast'], status: ['draft'] } });
    assert.match(query, /first: 20/);
    assert.equal(query.match(/\btext\b/g).length, 1);
    assert.match(query, /annotations { type content text }/);
    return Response.json({ data: { posts: { edges: [
      edge('wrong', [{ ...tag, content: '1' }]),
      edge('coast', [tag, tag, null, { ...tag, type: 'url', content: '2' }, { ...tag, content: 'https://invalid' }]),
    ] } } });
  } });
  assert.equal(calls, 1);
  assert.deepEqual(result, [page]);
  await assert.rejects(readBufferPages({ ...destination, fetchImpl: async () => Response.json({ errors: [{}] }) }));
});

test('LinkedIn scans and rebuilds only company Page annotations for the confirmed selection', async () => {
  const channel = { ...destination, network: 'linkedin' };
  const tag = { type: 'annotation', content: 'urn:li:organization:1234', text: 'Port Vale',
    url: 'https://www.linkedin.com/company/port-vale/' };
  const pages = await readBufferPages({ ...channel, fetchImpl: async (_, options) => {
    const { query } = JSON.parse(options.body);
    assert.match(query, /LinkedInPostMetadata { annotations { type content text url } }/);
    assert.equal(query.match(/\btext\b/g).length, 1);
    const annotations = [null, { ...tag, content: 'urn:li:person:99' },
      { ...tag, content: 'urn:li:organization:42', url: 'https://example.test/company/port-vale' }, tag];
    return Response.json({ data: { posts: { edges: [{ node: { channelId: channel.channelId, metadata: { annotations } } }] } } });
  } });
  assert.deepEqual(pages, [{ ...page, vanityName: 'port-vale' }]);
  const tagged = annotate('🌊 @Port Vale', pages, [{ ...page, start: 3, vanityName: 'ignored' }], 'linkedin');
  const result = await sendBufferDraft({ ...channel, ...tagged, fetchImpl: async (_, options) => {
    const { variables: { input } } = JSON.parse(options.body);
    assert.equal(input.saveToDraft, true);
    assert.equal(input.text, '🌊 Port Vale');
    assert.deepEqual(input.metadata.linkedin.annotations, [{
      id: '1234', entity: tag.content, start: 3, length: 9, link: 'https://www.linkedin.com/company/port-vale',
      localizedName: 'Port Vale', vanityName: 'port-vale',
    }]);
    return Response.json({ data: { createPost: { __typename: 'PostActionSuccess', post: { id: 'abc' } } } });
  } });
  assert.equal(result.status, 'success');
});

test('only exact selections become draft annotations, adjusting ranges after @ and emoji', async () => {
  const text = '🌊 @Port Vale with @Fern & Fold';
  const choices = [{ ...page, start: 3 }, { ...other, start: 19 }];
  const tagged = annotate(text, [page, other], choices);
  assert.equal(tagged.text, '🌊 Port Vale with Fern & Fold');
  assert.deepEqual(tagged.annotations.map(a => a.indices), [[3, 12], [18, 29]]);
  assert.equal(annotate(text, [page, other], Array(11).fill(choices[0])), null);
  assert.deepEqual(occurrences('Seaport Mall @Portside https://go.test/?id=Port x@Port.com', 'Port'), []);
  const result = await sendBufferDraft({ ...destination, ...tagged, fetchImpl: async (_, options) => {
    const { variables: { input } } = JSON.parse(options.body);
    assert.equal(input.saveToDraft, true);
    assert.equal(input.text, tagged.text);
    assert.deepEqual(input.metadata.facebook.annotations[0], {
      content: page.id, text: page.name, indices: [3, 12], url: 'https://www.facebook.com/1234',
    });
    return Response.json({ data: { createPost: { __typename: 'PostActionSuccess', post: { id: 'abc' } } } });
  } });
  assert.equal(result.status, 'success');
});

test('selected Page tags move with surrounding text, drop when edited, and never jump to another occurrence', () => {
  const tag = { ...page, start: 5 };
  const text = 'Meet @Port Vale today. Visit @Port Vale.';
  assert.deepEqual(moveMentions(text, '🌊 ' + text, [tag]), [{ ...tag, start: 8 }]);
  assert.deepEqual(moveMentions(text, text + ' Now!', [tag]), [tag]);
  assert.deepEqual(moveMentions(text, text.replace('Vale', 'Valley'), [tag]), []);
  assert.deepEqual(moveMentions(text, text.replace('@Port Vale ', ''), [tag]), []);
  assert.deepEqual(moveMentions(text, text.replace('Vale', 'Vales'), [tag]), []);
  assert.deepEqual(moveMentions(text, text.replace(' @', 'x@'), [tag]), []);
});

test('one-time scans persist, optional daily updates coalesce, failures back off and forget wins races', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'page-cache-'));
  t.after(() => rmSync(dir, { recursive: true }));
  let now = Date.now(), calls = 0;
  const day = 86_400_000;
  let deferred;
  const make = () => createPageLibrary({ dir, clock: () => new Date(now), HttpError: Error,
    sources: [{ id: 'local-id', network: 'facebook_page' }],
    lookup: async () => {
      calls++;
      if (calls === 1) return [page];
      if (calls === 2) return [other];
      if (calls === 3) throw Error('private details');
      return new Promise(resolve => { deferred = resolve; });
    } });
  let library = make();
  const call = (mode = 'list', automatic) => library.handle({ channel: 'local-id', mode, automatic }, destination);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  assert.deepEqual((await call()).pages, []);
  assert.equal(calls, 0);
  await Promise.all([call('scan'), call('scan')]);
  assert.equal(statSync(join(dir, 'facebook-pages.json')).mode & 0o777, 0o600);
  now += 3 * day;
  library = make();
  assert.deepEqual((await call()).pages, [page]);
  assert.equal(calls, 1);
  await call('configure', true);
  assert.deepEqual((await call()).pages, [page]);
  await settle();
  now += day - 1;
  assert.deepEqual((await call()).pages, [other, page]);
  assert.equal(calls, 2);
  now++;
  await Promise.all([call(), call()]);
  await settle();
  assert.equal((await call()).failed, true);
  assert.deepEqual((await call()).pages, [other, page]);
  assert.equal(calls, 3);
  library = make();
  assert.equal((await call()).refreshing, false);
  now += day;
  assert.equal((await call()).refreshing, true);
  assert.equal(calls, 4);
  await call('forget');
  deferred([page]);
  await settle();
  assert.deepEqual((await call()).pages, []);
  assert.equal((await call()).automatic, false);
});
