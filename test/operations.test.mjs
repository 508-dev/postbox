import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOperations } from '../operations.mjs';
import { analyticsRequest, deliver, notification, traceRequest } from '../telemetry.mjs';
import { createInference } from '../inference.mjs';

const url = 'https://example.invalid/receive';
class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; }
}
function setup(t, settings = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'postbox-health-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  let time = Date.parse('2030-01-12T00:00:00Z');
  const sent = [];
  const rows = { brands: [{ id: 'a', name: 'Private brand' }], accounts: [], drafts: [] };
  const options = { dir, HttpError, settings, clock: () => new Date(time), collect: async () => rows,
    send: async request => { sent.push(request); return true; } };
  return { dir, rows, options, sent, advance: ms => { time += ms; } };
}

test('alert lifecycle survives restarts and avoids duplicate or premature recovery messages', async t => {
  const { dir, rows, options, sent, advance } = setup(t, { notifications: [{ type: 'webhook', url }] });
  rows.drafts.push({ id: 'd', brandId: 'a', status: 'publish_uncertain', expiresAt: '2028-08-01' });
  const ops = createOperations(options);
  const [issue] = (await ops.handle()).incidents;
  assert.equal(issue.code, 'uncertain');
  await ops.handle({ ...issue, action: 'acknowledge' });
  assert.equal(ops.outstanding(), 0);
  assert.equal(statSync(join(dir, 'alerts.json')).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(join(dir, 'alerts.json'), 'utf8'), /Private/);
  const again = createOperations(options);
  assert.equal((await again.handle()).incidents[0].acknowledged, true);
  assert.equal(sent.length, 1);
  await again.handle({ ...issue, action: 'snooze' });
  advance(3600001);
  await again.handle();
  assert.equal(again.outstanding(), 1);
  assert.equal(sent.length, 2);
  await assert.rejects(again.handle({ ...issue, action: 'resume' }), { status: 409 });
  const unavailable = createOperations({ ...options, collect: () => { throw Error(); } });
  assert.equal((await unavailable.handle()).database, false);
  assert.equal(sent.length, 3);
  rows.drafts.length = 0;
  await createOperations(options).handle();
  assert.equal(sent.length, 5);
  assert.match(sent[4].body, /Resolved/);
  assert.doesNotMatch(JSON.stringify(sent), /Private|draftId/);
});

test('monitors deadlines, credential readiness, failures, backup age and scoped remote results', async t => {
  const { rows, options, sent, advance } = setup(t, { monitorLinks: true, backupHours: 24, expires: { f: '2030-01-13' } });
  rows.accounts.push({ id: 'f', provider: 'buffer', name: 'Desk', plan: 'free', count: 3, ready: true },
    { id: 'g', ready: false }, { id: 'h', ready: false, archived: true });
  rows.brands[0].empty = true;
  rows.drafts.push({ id: 'a', status: 'scheduled', brandId: 'a', scheduledAt: '2030-01-11' },
    { id: 'b', status: 'approved', brandId: 'a', action: 'access_denied' },
    { id: 'c', status: 'approved', brandId: 'a', action: 'buffer_rejected' });
  const ops = createOperations({ ...options, peers: async () => [
    { id: 'w', name: 'Workspace', drafts: [{ status: 'uncertain', text: 'secret' }] }, { id: 'z', name: 'Offline' },
  ] });
  ops.discovery('f', false);
  for (let i = 0; i < 3; i++) ops.generation({ success: false });
  const result = await ops.handle();
  assert.deepEqual(result.incidents.map(i => i.code).sort(), [
    'overdue','denied','rejected','credentials','expiry','capacity','discovery','backup','empty','assistant','uncertain','workspace',
  ].sort());
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  ops.discovery('f', true);
  advance(900001);
  assert.ok(!(await ops.handle()).incidents.some(a => ['assistant','discovery'].includes(a.code)));
  assert.deepEqual(sent, []);
});

test('exports metadata-only OTLP for inference and supports multiple destination protocols', async t => {
  const settings = { trace: 'langfuse', traces: { langfuse: { url, publicKey: 'public', secretKey: 'sensitive' }, otlp: { url } } };
  const { options, dir, sent } = setup(t, settings);
  const ops = createOperations(options);
  const service = createInference({ dir, HttpError, observe: ops.generation, fetchImpl: async () => Response.json({
    choices: [{ message: { content: 'private output' } }], usage: { prompt_tokens: 5, completion_tokens: 7, private: 'ignored' },
  }) });
  const { id } = service.save({ name: 'Team', provider: 'openai', apiKey: 'key-not-for-export', textModel: 'model-1' }).profiles[0];
  assert.equal((await service.generate({ kind: 'text', id, prompt: 'private prompt' })).text, 'private output');
  assert.equal(sent.length, 1);
  const bytes = Buffer.from(sent[0].body).toString('utf8');
  assert.match(bytes, /gen_ai.usage.input_tokens/);
  assert.match(bytes, /model-1/);
  assert.doesNotMatch(bytes, /private|ignored|key-not-for-export|sensitive/);
  assert.equal(sent[0].headers['Content-Type'], 'application/x-protobuf');
  assert.equal((await ops.handle()).tokens, 12);
  assert.doesNotMatch(JSON.stringify(await ops.handle()), /sensitive|example.invalid/);
  await ops.handle({ action: 'trace', value: 'off' });
  await ops.test();
  assert.equal(sent.length, 1);
  const data = { start: 1, end: 2, provider: 'test', operation: 'chat', model: 'model' };
  assert.equal(traceRequest('langsmith', { url, apiKey: 'demo' }, data).headers['x-api-key'], 'demo');
  assert.ok(!traceRequest('otlp', { url }, data).auth);
  await assert.rejects(deliver({ url: 'http://example.invalid' }));
});

test('analytics and outbound notifications restrict fields and contain delivery failures', async t => {
  const target = { token: 'test', url };
  assert.equal(analyticsRequest(target, 'raw draft text'), undefined);
  assert.equal(JSON.parse(analyticsRequest(target, 'approved').body).properties.$process_person_profile, false);
  for (const type of ['slack','discord','webhook','email','gotify','ntfy']) {
    const result = notification({ ...target, type }, 'check');
    assert.match(result.body, /check/);
    assert.doesNotMatch(result.body, /test/);
  }
  const { dir, options } = setup(t, { posthog: target });
  const ops = createOperations({ ...options, send() { throw Error('secret'); } });
  ops.milestone('approved');
  assert.equal((await ops.handle()).incidents[0].code, 'outbound');
  writeFileSync(join(dir, 'alerts.json'), '{');
  const broken = createOperations(options);
  assert.equal((await broken.handle()).incidents[0].code, 'storage');
  await assert.rejects(broken.handle({ action: 'analytics', value: true }), { status: 503 });
  assert.equal(readFileSync(join(dir, 'alerts.json'), 'utf8'), '{');
});

test('adding operator settings after bootstrap works and failed checks withhold the heartbeat', async t => {
  const { options, sent } = setup(t);
  await createOperations(options).tick();
  assert.equal(sent.length, 0);
  options.settings = { heartbeat: url, traces: { otlp: { url } }, trace: 'otlp' };
  const enabled = createOperations(options);
  await enabled.tick();
  assert.deepEqual(sent, [{ url, method: 'GET' }]);
  assert.equal((await enabled.handle()).preferences.trace, 'otlp');
  await enabled.handle({ action: 'trace', value: 'off' });
  const degraded = createOperations({ ...options, collect: async () => { throw Error(); } });
  await degraded.tick();
  assert.equal((await degraded.handle()).preferences.trace, 'off');
  assert.equal(sent.length, 1);
});

test('Cloud setup is write-only, opt-in and bound to the saved project across restarts', async t => {
  const { options, dir, sent } = setup(t);
  let ops = createOperations(options);
  const token = 'phc_' + 'synthetic'.repeat(4);
  const path = join(dir, 'posthog.json');
  const save = { action: 'save_posthog', region: 'eu', token, revision: null };
  for (const invalid of [{ region: 'https://other.invalid' }, { region: ['us'] }, { token: 'phx_' + token }, { token: '' }]) {
    await assert.rejects(ops.handle({ ...save, ...invalid }), { status: 400 });
  }
  const result = await ops.handle({ ...save, value: true });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(result.preferences.analytics, false);
  assert.equal(result.posthog.region, 'eu');
  assert.ok(!JSON.stringify(result).includes(token));
  ops.milestone('approved');
  assert.deepEqual(sent, []);
  const enable = { action: 'analytics', value: true, revision: result.posthog.revision };
  const active = await ops.handle(enable);
  ops = createOperations(options);
  ops.milestone('approved');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://eu.i.posthog.com/i/v0/e/');
  const event = JSON.parse(sent[0].body);
  assert.equal(event.api_key, token);
  assert.ok(event.distinct_id);
  assert.equal(event.event, 'approved');
  assert.deepEqual(Object.keys(event.properties).sort(), ['$geoip_disable', '$process_person_profile']);
  const changed = await ops.handle({ ...save, region: 'us', revision: active.posthog.revision });
  await assert.rejects(ops.handle(enable), { status: 409 });
  ops.milestone('scheduled');
  assert.equal(sent.length, 1);
  const again = await ops.handle({ ...enable, revision: changed.posthog.revision });
  ops.milestone('approved');
  assert.equal(sent[1].url, 'https://us.i.posthog.com/i/v0/e/');
  assert.notEqual(JSON.parse(sent[1].body).distinct_id, event.distinct_id);
  const disabled = await ops.handle({ ...enable, value: false, revision: again.posthog.revision });
  assert.equal((await createOperations(options).handle()).preferences.analytics, false);
  const gone = await ops.handle({ action: 'remove_posthog', revision: disabled.posthog.revision });
  assert.equal(gone.analyticsConfigured, false);
  assert.equal(existsSync(path), false);
  assert.ok(!readFileSync(join(dir, 'alerts.json'), 'utf8').includes(token));
  ops.milestone('approved');
  assert.equal(sent.length, 2);
});

test('operator project takes precedence and a storage failure cannot turn on tracking', async t => {
  const { options, dir, sent } = setup(t);
  const save = { action: 'save_posthog', region: 'us', token: 'phc_' + 'sample'.repeat(6), revision: null };
  const managed = createOperations({ ...options, settings: { posthog: { url, token: 'operator' } } });
  assert.deepEqual((await managed.handle()).posthog, { managed: true });
  await assert.rejects(managed.handle(save), { status: 409 });
  await managed.handle({ action: 'analytics', value: false });
  managed.milestone('approved');
  const ops = createOperations(options);
  const data = await ops.handle(save);
  const file = join(dir, 'posthog.json');
  rmSync(file);
  mkdirSync(file);
  await assert.rejects(ops.handle({ action: 'analytics', value: true, revision: data.posthog.revision }), { status: 503 });
  ops.milestone('approved');
  const broken = createOperations(options);
  assert.ok((await broken.handle()).incidents.some(i => i.code === 'storage'));
  await assert.rejects(broken.handle(save), { status: 503 });
  assert.deepEqual(sent, []);
});

test('unavailable peers retain prior alerts and acknowledgements until recovery is verified', async t => {
  const { options, advance, sent } = setup(t, { monitorLinks: true, notifications: [{ type: 'webhook', url }] });
  const link = { id: 'link-1', name: 'Shared desk', drafts: [
    { status: 'publish_uncertain' }, { due: true, scheduledAt: '2030-01-10' },
  ] };
  options.peers = async () => [link];
  const ops = createOperations(options);
  const [first] = (await ops.handle()).incidents;
  await ops.handle({ action: 'acknowledge', key: first.key, since: first.since });
  delete link.drafts;
  advance(300001);
  for (const restart of [false, true]) {
    const service = restart ? createOperations(options) : ops;
    const issues = (await service.handle()).incidents;
    assert.deepEqual(issues.map(i => i.code).sort(), ['overdue', 'uncertain', 'workspace']);
    assert.equal(issues.find(i => i.code === 'uncertain').acknowledged, true);
    assert.equal(issues.filter(i => i.stale).length, 2);
    assert.ok(!sent.some(r => r.body.includes('Resolved')));
  }
  assert.equal(sent.length, 3);
  link.drafts = [];
  advance(300001);
  assert.equal((await ops.handle()).incidents.length, 0);
  assert.equal(sent.filter(r => r.body.includes('Resolved')).length, 3);
});
