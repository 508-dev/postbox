import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../database.mjs';
import { createPublications, publicationView } from '../publications.mjs';

async function fixture(t) {
  const db = await openDatabase({ dbPath: ':memory:', instanceId: 'fixture' });
  t.after(() => db.close());
  let time = Date.parse('2030-01-01T00:00:00Z');
  const now = () => new Date(time).toISOString();
  const advance = minutes => { time += minutes * 60_000; };
  const sql = query => db.prepare(query);
  await sql("INSERT INTO ideas (id, brandId, title, createdAt) VALUES ('idea','studio','Print walk',?)").run(now());
  const row = { id: 'item', ideaId: 'idea', brandId: 'studio', channel: 'pier', status: 'buffer_queued',
    bufferId: 'post', scheduledAt: now() };
  await sql(`INSERT INTO drafts (id,ideaId,channel,status,bufferId,scheduledAt,updatedAt,text,version)
    VALUES ('item','idea','pier','buffer_queued','post',?,?,'Private',1)`).run(now(), now());
  const read = () => sql('SELECT * FROM drafts WHERE id=?').get('item');
  const requests = [];
  const worker = getBufferStatus => createPublications({ db, now, log: async () => {}, getBufferStatus,
    catalog: { delivery: async () => ({ channelId: 'pier', network: 'threads', token: 'fixture-key' }) },
    emdash: { brandId: 'studio', source: 'emdash:https://studio.example' },
    request: async url => { requests.push(url); return new Response(null, { status: 204 }); },
  });
  return { worker, advance, read, row, requests };
}

test('a moved slot defers polling and repeated delays exhaust the budget without reopening the queue', async t => {
  const { worker, read, advance, row } = await fixture(t);
  let calls = 0;
  const app = worker(async () => ++calls === 1
    ? { status: 'scheduled', dueAt: '2030-01-02T00:00:00Z' } : { status: 'sending' });
  await app.queued(row);
  await app.run();
  advance(60);
  await app.run();
  assert.equal(calls, 1);
  for (let count = 0; count < 12; count++) {
    advance(1440);
    await app.run();
  }
  const draft = await read();
  assert.equal(calls, 9);
  assert.equal(draft.status, 'buffer_queued');
  assert.equal(draft.publicationCheckAt, null);
  assert.equal(publicationView(draft.publication).status, 'unconfirmed');
});

test('manual checks neither consume nor reset automatic retries', async t => {
  const { worker, read, advance, row } = await fixture(t);
  let status = 'sending';
  const app = worker(async () => {
    if (status === 'unavailable') throw new Error('temporary outage');
    return { status };
  });
  await app.queued(row);
  await app.run();
  const first = await read();
  assert.equal(JSON.parse(first.publication).attempts, 1);
  for (status of ['unavailable', ...Array(8).fill('sending'), 'scheduled']) {
    await app.check(row);
    const refreshed = await read();
    assert.equal(publicationView(refreshed.publication).status, status);
    assert.equal(JSON.parse(refreshed.publication).attempts, 1);
    assert.equal(refreshed.publicationCheckAt, first.publicationCheckAt);
  }
  advance(1);
  await app.run();
  assert.equal(JSON.parse((await read()).publication).attempts, 2);
  advance(5);
  status = 'sent';
  await app.run();
  const published = await read();
  assert.equal(publicationView(published.publication).status, 'sent');
  assert.equal(published.publicationCheckAt, null);
});

test('manual status can add a late permalink without leaking credentials or regressing sent posts', async t => {
  const { worker, read, row, requests } = await fixture(t);
  let result = { status: 'sent', externalLink: 'https://fixture-key@social.example/post' };
  const app = worker(async () => result);
  await app.check(row);
  for (const externalLink of ['javascript:alert(1)', 'https://social.example/fixture-key', 'http://social.example/post',
    'https://www.facebook.com/permalink.php?story_fbid=456', 'https://m.facebook.com/story.php?story_fbid=456&id=1&id=2']) {
    result = { status: 'sent', externalLink };
    await app.check(row);
    assert.equal(publicationView((await read()).publication).url, null);
  }
  const url = 'https://social.example/post';
  result = { status: 'sent', externalLink: url };
  await app.check(row);
  result = { status: 'error' };
  await app.check(row);
  await app.run();
  assert.deepEqual(publicationView((await read()).publication), { status: 'sent', sentAt: null, url });
  assert.deepEqual(requests, []);
});

test('direct results provide known permalinks and never send ordinary ideas to EmDash', async t => {
  const { worker, read, row, requests } = await fixture(t);
  const app = worker(() => assert.fail('Unexpected lookup'));
  await app.direct(row, { provider: 'bluesky' }, { id: 'at://did:plc:example/app.bsky.feed.post/123' });
  assert.equal(publicationView((await read()).publication).url, 'https://bsky.app/profile/did%3Aplc%3Aexample/post/123');
  await app.run();
  assert.deepEqual(requests, []);
});
