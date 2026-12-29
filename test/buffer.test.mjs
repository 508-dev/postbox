import assert from 'node:assert/strict';
import test from 'node:test';
import { queueBufferPost, readBufferStatus, countText, discoverTargets, networks, sendBufferDraft } from '../buffer.mjs';

const input = {
  token: 'fictional-test-token',
  channelId: 'fictional-channel',
  network: 'threads',
  text: 'Field notes from a moonlit garden.\n"Watch the moths."',
};
const success = { data: { createPost: { __typename: 'PostActionSuccess', post: { id: 'draft-1' } } } };

test('sends one text-only draft mutation with an empty assets list, approval disabled, and no redirects', async () => {
  const requests = [];
  const outcome = await sendBufferDraft({
    ...input,
    fetchImpl: async (...args) => {
      requests.push(args);
      return Response.json(success);
    },
  });
  assert.deepEqual(outcome, { status: 'success', id: 'draft-1' });
  assert.equal(requests.length, 1);
  const [[url, request]] = requests;
  assert.equal(url, 'https://api.buffer.com');
  assert.equal(request.method, 'POST');
  assert.equal(request.redirect, 'error');
  assert.equal(request.headers.Authorization, `Bearer ${input.token}`);
  assert.equal(request.headers['Content-Type'], 'application/json');
  const { query, variables } = JSON.parse(request.body);
  assert.match(query, /\$input: CreatePostInput!/);
  assert.match(query, /createPost\(input: \$input\)/);
  assert.ok(!query.includes(input.channelId) && !query.includes(input.text));
  assert.deepEqual(variables, { input: {
    channelId: input.channelId,
    text: input.text,
    schedulingType: 'automatic',
    mode: 'addToQueue',
    saveToDraft: true,
    assets: [],
    needsApproval: false,
  } });
});

const outcomes = [
  ['HTTP 401', 'rejected', () => new Response(input.token, { status: 401 })],
  ['HTTP 403', 'rejected', () => new Response(input.token, { status: 403 })],
  ['HTTP 307', 'uncertain', () => Response.redirect('https://example.invalid')],
  ['HTTP 429', 'uncertain', () => new Response(null, { status: 429 })],
  ['HTTP 503', 'uncertain', () => new Response(null, { status: 503 })],
  ['network failure', 'uncertain', () => { throw new Error(input.token); }],
  ['malformed JSON', 'uncertain', () => new Response(input.token)],
  ['missing result', 'uncertain', () => Response.json({ data: {} })],
  ['missing ID', 'uncertain', () => Response.json({ data: { createPost: { __typename: 'PostActionSuccess', post: {} } } })],
  ['reflected token as ID', 'uncertain', () => Response.json({
    data: { createPost: { __typename: 'PostActionSuccess', post: { id: input.token } } },
  })],
  ['GraphQL errors alongside data', 'uncertain', () => Response.json({
    ...success, errors: [{ message: input.token }],
  })],
  ['top-level GraphQL validation code', 'uncertain', () => Response.json({
    errors: [{ message: input.token, extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } }],
  })],
  ['typed ambiguous error', 'uncertain', () => Response.json({
    data: { createPost: { __typename: 'UnexpectedError', message: input.token } },
  })],
  ['typed mutation error', 'rejected', () => Response.json({
    data: { createPost: { __typename: 'InvalidInputError', message: input.token } },
  })],
];

for (const [label, status, respond] of outcomes) {
  test(label, async () => {
    let calls = 0;
    const outcome = await sendBufferDraft({
      ...input,
      fetchImpl: async () => {
        calls += 1;
        return respond();
      },
    });
    assert.equal(calls, 1);
    assert.equal(outcome.status, status);
    assert.ok(outcome.message);
    assert.ok(!outcome.message.includes(input.token));
  });
}

for (const phase of ['fetch', 'body']) {
  test(`times out stalled ${phase} and aborts the request`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let signal;
    const pending = new Promise(() => {});
    const outcome = sendBufferDraft({
      ...input,
      fetchImpl: async (_url, request) => {
        signal = request.signal;
        return phase === 'fetch' ? pending : { status: 200, json: () => pending };
      },
    });
    await Promise.resolve();
    t.mock.timers.tick(10_000);
    assert.equal((await outcome).status, 'uncertain');
    assert.equal(signal.aborted, true);
  });
}

test('counts raw text as UTF-8 bytes, Unicode code points, or graphemes', () => {
  const text = ' e\u0301👩‍💻\r\n';
  assert.equal(countText(text, 'bytes'), 17);
  assert.equal(countText(text, 'characters'), 8);
  assert.equal(countText(text, 'graphemes'), 4);
  assert.deepEqual(networks.map(({ id, limit, unit, buffer }) => [id, limit, unit, buffer]), [
    ['instagram', 2200, 'characters', false],
    ['threads', 500, 'bytes', true],
    ['facebook_page', 5000, 'UTF-16 units', true],
    ['linkedin', 3000, 'UTF-16 units', true],
    ['facebook_group', 5000, 'UTF-16 units', false],
    ['reddit', null, 'characters', false],
    ['email', null, 'characters', false],
    ['bluesky', 300, 'graphemes', true],
    ['twitter', 280, 'characters', false],
    ['mastodon', 500, 'characters', true],
    ['custom', null, 'characters', false],
  ]);
});

for (const network of ['facebook_page', 'bluesky', 'linkedin', 'mastodon']) {
  test(`sends a text-only ${network} draft`, async () => {
    const result = await sendBufferDraft({
      ...input, network,
      fetchImpl: async (_url, request) => {
        const { input: post } = JSON.parse(request.body).variables;
        assert.equal(post.saveToDraft, true);
        assert.deepEqual(post.metadata, network === 'facebook_page'
          ? { facebook: { type: 'post', annotations: [] } }
          : undefined);
        assert.deepEqual(post.assets, []);
        return Response.json(success);
      },
    });
    assert.equal(result.status, 'success');
  });
}

test('rejects manual, unknown, and missing networks before fetching', async () => {
  for (const network of ['instagram', 'facebook_group', 'reddit', 'email', 'custom', 'twitter', undefined]) {
    const result = await sendBufferDraft({ ...input, network, fetchImpl: () => assert.fail('Unexpected fetch') });
    assert.equal(result.status, 'rejected');
  }
});

test('rejects over-limit Buffer text before fetching and permits the exact limit', async () => {
  for (const [network, text] of [
    ['threads', 'é'.repeat(500)],
    ['mastodon', '💡'.repeat(250)],
    ['linkedin', '💡'.repeat(1500)],
    ['facebook_page', '💡'.repeat(2500)],
    ['bluesky', '👩‍💻' + 'a'.repeat(299)],
  ]) {
    const fetchImpl = async () => Response.json(success);
    const atLimit = await sendBufferDraft({ ...input, network, text, fetchImpl });
    assert.equal(atLimit.status, 'success');
    const overLimit = await sendBufferDraft({
      ...input, network, text: text + ' ', fetchImpl: () => assert.fail('Unexpected fetch'),
    });
    assert.equal(overLimit.status, 'rejected');
  }
});

test('Bluesky accepts exactly 3000 UTF-8 bytes and rejects 3001 bytes below the grapheme cap', async () => {
  const text = '👩‍💻'.repeat(272) + 'é'.repeat(4);
  assert.equal(networks.find(network => network.id === 'bluesky').maxBytes, 3000);
  assert.equal(countText(text, 'bytes'), 3000);
  assert.ok(countText(text + 'a', 'graphemes') < 300);
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return Response.json(success);
  };
  assert.equal((await sendBufferDraft({ ...input, network: 'bluesky', text, fetchImpl })).status, 'success');
  assert.deepEqual(await sendBufferDraft({ ...input, network: 'bluesky', text: text + 'a', fetchImpl }), {
    status: 'rejected', message: 'Draft text exceeds the network byte limit.',
  });
  assert.equal(calls, 1);
});

test('discovers connected, unlocked, supported Buffer channels only', async () => {
  function channel(id, service, extra = {}) {
    return { id, name: id, service, isLocked: false, isDisconnected: false, ...extra };
  }
  const result = await discoverTargets({
    provider: 'buffer', token: input.token, remoteId: 'org-fixture',
    fetchImpl: async (url, request) => {
      assert.equal(url, 'https://api.buffer.com');
      assert.equal(request.method, 'POST');
      assert.equal(request.redirect, 'error');
      assert.equal(request.headers.Authorization, `Bearer ${input.token}`);
      const { query, variables } = JSON.parse(request.body);
      assert.match(query, /channels\(input: \$input\)/);
      assert.match(query, /metadata .*MastodonMetadata .*maxCharacters/);
      assert.deepEqual(variables, { input: { organizationId: 'org-fixture', filter: { isLocked: false } } });
      return Response.json({ data: { channels: [
        channel('pond', 'facebook', { type: 'page', displayName: ' Moonlit Pond ' }),
        channel('garden', 'threads', { displayName: ' \t ', name: ' garden ' }),
        channel('forest', 'bluesky'),
        channel('harbor', 'mastodon', { metadata: { maxCharacters: 1024 } }),
        channel('default', 'mastodon'),
        channel('studio', 'linkedin'),
        channel('group', 'facebook', { type: 'group' }),
        channel('profile', 'facebook', { type: 'profile' }),
        channel('locked', 'linkedin', { isLocked: true }),
        channel('disconnected', 'threads', { isDisconnected: true }),
        channel('manual', 'instagram'),
        channel('unsupported', 'twitter'),
      ] } });
    },
  });
  assert.deepEqual(result, [
    { id: 'pond', name: 'Moonlit Pond', network: 'facebook_page' },
    { id: 'garden', name: 'garden', network: 'threads' },
    { id: 'forest', name: 'forest', network: 'bluesky' },
    { id: 'harbor', name: 'harbor', network: 'mastodon', limit: 1024 },
    { id: 'default', name: 'default', network: 'mastodon' },
    { id: 'studio', name: 'studio', network: 'linkedin' },
  ]);
});

test('refresh distinguishes locked and disconnected channels without offering either for assignment', async () => {
  const issues = new Map();
  const targets = await discoverTargets({
    provider: 'buffer', token: input.token, remoteId: 'org-fixture',
    reportIssue: (id, reason) => issues.set(id, reason),
    fetchImpl: async (_, request) => {
      assert.deepEqual(JSON.parse(request.body).variables.input, { organizationId: 'org-fixture' });
      return Response.json({ data: { channels: [
        { id: 'one', isLocked: true, isDisconnected: false },
        { id: 'two', isLocked: false, isDisconnected: true },
        { id: 'three', isLocked: false, isDisconnected: false, name: 'Harbour', service: 'threads' },
      ] } });
    },
  });
  assert.deepEqual([...issues], [['one', 'locked'], ['two', 'disconnected']]);
  assert.deepEqual(targets.map(t => t.id), ['three']);
});

test('discovers Metricool brands via a read-only request and normalizes IDs', async () => {
  const targets = await discoverTargets({
    provider: 'metricool', token: input.token, remoteId: '123',
    fetchImpl: async (url, request) => {
      assert.equal(url, 'https://app.metricool.com/api/admin/simpleProfiles?userId=123');
      assert.equal(request.method, 'GET');
      assert.equal(request.redirect, 'error');
      assert.deepEqual(request.headers, { 'X-Mc-Auth': input.token });
      assert.equal(request.body, undefined);
      return Response.json([
        { blogId: 42, label: ' Paper Garden ' },
        { id: '43', label: ' \t ', name: ' Lantern Trail ' },
        { id: '44', label: '  ', name: '  ' },
      ]);
    },
  });
  assert.deepEqual(targets, [
    { id: '42', name: 'Paper Garden', network: null },
    { id: '43', name: 'Lantern Trail', network: null },
    { id: '44', name: 'Brand 44', network: null },
  ]);
});

test('discovery sanitizes redirects, HTTP failures, partial GraphQL results, and malformed bodies', async () => {
  for (const response of [
    () => Response.redirect('https://example.invalid'),
    () => new Response(input.token, { status: 403 }),
    () => Response.json({ data: { channels: [] }, errors: [{ message: input.token }] }),
    () => new Response(input.token),
    () => { throw new Error(input.token); },
  ]) {
    await assert.rejects(discoverTargets({
      provider: 'buffer', token: input.token, remoteId: 'org-fixture', fetchImpl: response,
    }), { message: 'Provider did not return a valid destination list.' });
  }
});

test('discovery times out even while reading the response body', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let signal;
  const result = discoverTargets({
    provider: 'metricool', token: input.token, remoteId: '123',
    fetchImpl: async (_url, request) => {
      signal = request.signal;
      return { status: 200, json: () => new Promise(() => {}) };
    },
  });
  await Promise.resolve();
  t.mock.timers.tick(10_000);
  await assert.rejects(result, { message: 'Provider did not return a valid destination list.' });
  assert.equal(signal.aborted, true);
});

test('weighted links affect preflight while the original draft text is sent', async () => {
  const text = '💡'.repeat(1487) + ' https://example.invalid/' + 'a'.repeat(200) + '.';
  let calls = 0;
  const fetchImpl = async (_url, request) => {
    calls += 1;
    assert.equal(JSON.parse(request.body).variables.input.text, text);
    return Response.json(success);
  };
  assert.equal((await sendBufferDraft({ ...input, network: 'linkedin', text, fetchImpl })).status, 'success');
  assert.equal((await sendBufferDraft({
    ...input, network: 'linkedin', text: text + ' ', fetchImpl,
  })).status, 'rejected');
  assert.equal(calls, 1);
});

test('Buffer organization discovery selects only names and IDs and rejects incomplete replies', async () => {
  const lookup = payload => discoverTargets({ provider: 'buffer', token: 'fictional-buffer', organizations: true,
    fetchImpl: async (url, request) => {
      assert.equal(url, 'https://api.buffer.com');
      assert.equal(request.redirect, 'error');
      assert.match(JSON.parse(request.body).query, /account \{ organizations \{ id name \} \}/);
      return Response.json(payload);
    } });
  const data = { account: { organizations: [{ id: 'bay', name: ' Bay Club ', extra: 'private' }] } };
  assert.deepEqual(await lookup({ data }), [{ id: 'bay', name: 'Bay Club' }]);
  await assert.rejects(lookup({ data, errors: [{ message: 'partial' }] }));
  await assert.rejects(lookup({ data: { account: null } }));
});

test('Buffer status is a single read bound to both saved identifiers', async () => {
  const post = { channelId: input.channelId, id: 'draft-1', status: 'scheduled' };
  const check = reply => readBufferStatus({ ...input, bufferId: post.id, fetchImpl: async (url, init) => {
    const body = JSON.parse(init.body);
    assert.match(body.query, /^query PostStatus/);
    assert.deepEqual(body.variables, { input: { id: post.id } });
    assert.equal(init.redirect, 'error');
    return Response.json(reply);
  } });
  assert.equal((await check({ data: { post } })).status, 'scheduled');
  const sent = { status: 'sent', sentAt: '2030-05-11T12:00:00Z', externalLink: 'https://bsky.app/profile/example.test/post/abc', dueAt: null };
  assert.deepEqual(await check({ data: { post: { ...post, ...sent } } }), sent);
  for (const change of [{ id: 'other' }, { status: 'unknown' }, { channelId: 'other' }]) {
    await assert.rejects(check({ data: { post: { ...post, ...change } } }));
  }
  await assert.rejects(check({ errors: [{ message: 'denied' }] }));
});

test('Mastodon Buffer drafts weight links and remote mentions against the instance limit', async () => {
  const text = 'A'.repeat(500) + ' @port@social.example https://island.example/a-long-link';
  const options = { ...input, network: 'mastodon', text, limit: 530 };
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls++;
    assert.equal(JSON.parse(init.body).variables.input.text, text);
    return Response.json(success);
  };
  assert.equal((await sendBufferDraft({ ...options, fetchImpl })).status, 'success');
  assert.equal((await sendBufferDraft({ ...options, fetchImpl, limit: 529 })).status, 'rejected');
  assert.equal(calls, 1);
});

test('queue requests use automatic next slots and require proof of the returned channel and schedule', async () => {
  const post = { id: 'queued-1', status: 'scheduled', schedulingType: 'automatic', channelId: input.channelId,
    dueAt: '2030-05-01T01:00:00Z' };
  for (const [override, status] of [[{}, 'queued'], [{ channelId: 'wrong' }, 'uncertain'],
    [{ status: 'needs_approval' }, 'draft'], [{ status: 'draft' }, 'draft'],
    [{ schedulingType: 'notification' }, 'uncertain'], [{ dueAt: null }, 'uncertain'], [{ status: 'error' }, 'uncertain']]) {
    let calls = 0;
    const result = await queueBufferPost({ ...input, fetchImpl: async (_, opts) => {
      calls++;
      const { query, variables } = JSON.parse(opts.body);
      assert.match(query, /channelId status dueAt schedulingType/);
      assert.equal(variables.input.saveToDraft, false);
      assert.equal(variables.input.mode, 'addToQueue');
      assert.equal(variables.input.schedulingType, 'automatic');
      assert.equal(variables.input.needsApproval, false);
      assert.equal(opts.redirect, 'error');
      return Response.json({ data: { createPost: { __typename: 'PostActionSuccess', post: { ...post, ...override } } } });
    } });
    assert.equal(calls, 1);
    assert.equal(result.status, status);
    if (status === 'queued') assert.equal(result.dueAt, '2030-05-01T01:00:00.000Z');
  }
});
