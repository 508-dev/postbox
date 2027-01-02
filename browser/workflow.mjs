import { setTextAccess } from '../inference.mjs';
import { call as mcpCall } from '../postbox-mcp.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { demoBrands, newInstance, provision } from '../config.mjs';
import { seedDemo } from '../demo.mjs';
import { createApp } from '../server.mjs';
import { createAdmin, issueSetupCode } from '../admin.mjs';
import { discoverNative, publishNative } from '../native.mjs';

let fixtureNumber = 0;
const ownerEmail = 'owner@example.test';
const ownerPassword = 'fictional long test phrase';

function selectedIdeaBrands(page) {
  return page.locator('.idea-choice input:checked').evaluateAll(checked => checked.map(input => input.value));
}

async function desk(t, { mailer = null, passkey, lookupPages, getBufferStatus, monitoring, reporter, unclaimed = false, workspaceRequest, emdashRequest, checkPublicPage, sendBuffer, queueBuffer, discover, publish, inferenceFetch = () => assert.fail("Unexpected inference call"), separate = false, timers = false, brands = demoBrands } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'postbox-browser-'));
  const config = newInstance(unclaimed ? [] : structuredClone(brands));
  if (separate) config.brands[0].overview = false;
  if (sendBuffer && !discover) config.brands[0].buffer = { threads: 'test-channel' };
  const token = !unclaimed && provision(config, 'owner', 'owner', []);
  const reader = !unclaimed && provision(config, 'peer', 'reader', ['tide']);
  const editor = !unclaimed && provision(config, 'robin', 'editor', ['tide']);
  const dbPath = join(dir, 'test.sqlite');
  const databaseUrl = process.env.POSTBOX_BROWSER_CLUSTER
    ? new URL('/browser_' + ++fixtureNumber, process.env.POSTBOX_BROWSER_CLUSTER).href : undefined;
  const now = new Date('2030-06-03T17:00:00Z');
  if (!unclaimed) await seedDemo({ config, dbPath, databaseUrl, token, now });
  const admin = createAdmin({ dir, config });
  const app = await createApp({ config, admin, lookupPages, getBufferStatus, authClock: Date.now, mailer, monitoring, reporter, dataDir: dir, workspaceRequest, emdashRequest, checkPublicPage, inferenceFetch, dbPath, databaseUrl, sendBuffer, queueBuffer, discover, publish, clock: () => now });
  let browser;
  t.after(async () => {
    await browser?.close();
    await new Promise(resolve => app.server.close(resolve));
    await app.close();
    await rm(dir, { recursive: true });
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1024 },
    locale: 'en-US', timezoneId: 'Asia/Tokyo',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();
  if (timers) await page.clock.install({ time: now });
  else await page.clock.setFixedTime(now);
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const capture = async name => {
    if (process.env.POSTBOX_CAPTURE?.split(',').includes(name) || (process.env.POSTBOX_SCREENSHOTS ?? process.env.GROWTH_SCREENSHOTS) === '1') {
      await page.screenshot({ path: 'docs/images/' + name + '.png', animations: 'disabled', fullPage: name === 'reminders' });
    }
  };
  await page.goto((passkey ? 'http://localhost:' : 'http://127.0.0.1:') + app.server.address().port);
  assert.equal(await page.title(), 'Postbox · Social calendar');
  assert.equal((await page.innerText('.wordmark')).trim(), 'Postbox');
  assert.equal(await page.getAttribute('link[rel="icon"]', 'href'), '/postbox.svg');
  assert.ok(await page.locator('.wordmark img').evaluate(img => img.naturalWidth > 0));
  t.after(() => assert.deepEqual(errors, []));
  if (unclaimed) return { page, capture, code: issueSetupCode(dir, config.instanceId) };
  await page.click('#use-setup');
  await page.fill('#setup-token', token);
  await page.fill('#setup-email', ownerEmail);
  await page.fill('#setup-password', ownerPassword);
  await page.fill('#setup-confirm', ownerPassword);
  await page.click('#setup-finish');
  await page.waitForSelector('#queue .card');
  return { page, now, checkPublications: app.checkPublications, capture, token, reader, editor, dir };
}

test('claim with a code alone, create the owner login and add a first brand without an ID', async t => {
  const { page, code, capture } = await desk(t, { unclaimed: true });
  await page.fill('#setup-code', code);
  const claim = page.waitForRequest('**/api/v1/setup');
  await page.click('#setup-form button');
  assert.deepEqual(Object.keys((await claim).postDataJSON()), ['code']);
  await page.waitForSelector('#setup-email');
  assert.ok(await page.isHidden('#setup-token'));
  await page.fill('#setup-email', ownerEmail);
  await page.fill('#setup-password', 'short');
  await page.fill('#setup-confirm', 'mismatch');
  assert.match(await page.innerText('#setup-password-hint'), /10 more/);
  assert.match(await page.innerText('#setup-confirm-hint'), /do not match/);
  await capture('password-feedback');
  await page.fill('#setup-password', ownerPassword);
  await page.fill('#setup-confirm', ownerPassword);
  assert.match(await page.innerText('#setup-confirm-hint'), /Passwords match/);
  await page.click('#setup-finish');
  await page.waitForSelector('#setup-skip');
  assert.ok(!(await page.inputValue('#setup-token')));
  await page.fill('#settings-brand-name', '123');
  await page.fill('#settings-brand-timezone', 'Invalid/Zone');
  await page.click('#drawer-form button.primary');
  await page.getByText('Invalid brand timezone').waitFor();
  await page.fill('#settings-brand-timezone', 'Asia/Taipei');
  await page.click('#drawer-form button.primary');
  await page.waitForSelector('#new-idea:enabled');
  assert.equal(await page.inputValue('#brand-filter'), 'brand-123');
  await page.click('#new-idea');
  assert.deepEqual(await selectedIdeaBrands(page), ['brand-123']);
  await page.fill('#idea-title', 'Opening weekend');
  await page.click('.idea-footer button');
  await page.waitForSelector('#main-post');
  assert.equal((await page.locator('#drawer').boundingBox()).width, 1440);
  assert.equal(await page.isVisible('#main-post-tidy'), false);
  assert.equal(await page.locator('.brand-posts, #generate-brand-posts, #brand-post-0').count(), 0);
  await page.click('.writing-guidance summary');
  await page.fill('#post-angle-0', 'A neighbourhood welcome.');
  await page.fill('#main-post', 'Join us for opening weekend.');
  await page.click('#save-idea');
  await page.getByText('Idea saved', { exact: true }).waitFor();
  assert.ok(await page.isHidden('#save-variants'));
  await page.click('#close-drawer');
  await page.locator('#ideas .card').first().click();
  assert.equal(await page.inputValue('#main-post'), 'Join us for opening weekend.');
  await page.fill('#post-angle-0', 'Welcome the neighbours.');
  await page.fill('#main-post', 'Come meet our team this Saturday.');
  const dialogs = [];
  page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await page.getByText('Choose channels', { exact: true }).click();
  await page.waitForSelector('#add-destination');
  await capture('choose-channels');
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#main-post'), 'Come meet our team this Saturday.');
  await page.getByText('Choose channels', { exact: true }).click();
  await page.click('#add-destination');
  assert.equal(await page.inputValue('#destination-brand'), 'brand-123');
  await page.fill('#destination-name', 'Community updates');
  await page.selectOption('#destination-network', 'threads');
  await page.click('#drawer-form button.primary');
  await page.waitForSelector('#add-destination');
  await page.getByRole('button', { name: 'Back to post' }).click();
  assert.equal(await page.inputValue('#variant-0'), 'Come meet our team this Saturday.');
  assert.equal(await page.inputValue('#post-angle-0'), 'Welcome the neighbours.');
  assert.equal(await page.inputValue('#main-post'), 'Come meet our team this Saturday.');
  assert.deepEqual(dialogs, []);
  await capture('channels-return');
  await page.click('#close-drawer');
  assert.deepEqual(dialogs, ['Discard unsaved changes?']);
});

test('owner sees only the remote brands permitted by the peer reader', async t => {
  // Local brands are visible in the invitation form. Give the two instances
  // different labels so the assertions below identify only remote records.
  const home = await desk(t, { brands: [
    { ...demoBrands[0], name: 'River House' }, { ...demoBrands[1], name: 'West Pier' },
  ] });
  const peer = await desk(t);
  const file = join(home.dir, 'peers.json');
  const previous = process.env.POSTBOX_PEERS_FILE;
  t.after(() => {
    if (previous === undefined) delete process.env.POSTBOX_PEERS_FILE;
    else process.env.POSTBOX_PEERS_FILE = previous;
  });
  process.env.POSTBOX_PEERS_FILE = file;
  const origin = peer.page.url();
  await writeFile(file, JSON.stringify([
    { name: 'Harbour studio', origin, token: peer.reader },
    { name: 'Mountain studio', origin, token: home.reader },
  ]), { mode: 0o600 });
  const { page, capture } = home;
  await page.click('#settings');
  await page.click('#federation');
  await page.getByText(/Summary unavailable/).waitFor();
  const panel = await page.innerText('#drawer-object');
  assert.match(panel, /West Pier/);
  assert.match(panel, /Tide Atlas/);
  assert.doesNotMatch(panel, /Fern & Fold/);
  assert.ok(!panel.includes(peer.reader));
  await page.getByText(/Summary unavailable/).scrollIntoViewIfNeeded();
  await capture('federation');
});

test('owner plans, approves and hands off a manual idea in the browser', async t => {
  const { page, capture } = await desk(t);
  assert.equal(await page.innerText('#week-title'), 'Weekly planner');
  await page.click('.wordmark');
  await capture('week');
  await page.click('#agenda .gap');
  assert.deepEqual(await selectedIdeaBrands(page), ['fern']);
  await page.click('#close-drawer');
  await page.click('#reminders .due-reminder');
  assert.match(await page.locator(':focus').innerText(), /Fare alert/);
  await page.selectOption('#brand-filter', 'tide');
  assert.equal(await page.locator('#queue .card').count(), 4);
  await page.click('#new-idea');
  assert.deepEqual(await selectedIdeaBrands(page), ['tide']);
  await page.fill('#idea-title', 'Islands by night');
  await page.fill('#idea-body', 'Interview the crew of the last ferry.');
  await page.click('#drawer-form button.primary');
  await page.click('#single-draft');
  await page.selectOption('#draft-channel', await page.locator('#draft-channel option').filter({ hasText: 'Studio updates' }).first().getAttribute('value'));
  const copy = 'Meet the crew who keep the islands connected long after sunset.';
  await page.fill('#draft-text', copy);
  await page.click('#drawer-form button.primary');
  const act = async (name, input) => {
    await page.click('[data-action="' + name + '"]');
    if (input) await input();
    await page.click('#drawer-form button.primary');
    await page.locator('#drawer-form button.primary').waitFor({ state: 'detached' });
    assert.equal(await page.textContent('#drawer-error'), '');
  };
  await act('submit');
  await act('approve');
  await act('schedule', () => page.fill('#scheduled-at', '2030-06-06T19:30'));
  await page.getByRole('button', { name: 'Copy draft' }).click();
  await page.getByText('Copied', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), copy);
  await act('handoff');
  await page.locator('#drawer').getByText('Handed off', { exact: true }).waitFor();
  await page.click('.history summary');
  await capture('handoff');
  await page.click('#close-drawer');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('#refresh');
  await page.locator('#queue').getByText('Handed off', { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await capture('mobile');
  await page.click('#sign-out');
  assert.equal(await page.inputValue('#token'), '');
  await capture('signin');
  assert.equal(await page.textContent('#queue'), '');
});

test('an uncertain Buffer draft stays actionable after its fare expires', async t => {
  const previous = process.env.BUFFER_TOKEN;
  process.env.BUFFER_TOKEN = 'fictional-test-token';
  t.after(() => {
    if (previous === undefined) delete process.env.BUFFER_TOKEN;
    else process.env.BUFFER_TOKEN = previous;
  });
  let attempts = 0;
  const message = 'Check Buffer before retrying.';
  const { page, now, capture } = await desk(t, { sendBuffer: async () => {
    attempts++;
    return { status: 'uncertain', message };
  } });
  await page.selectOption('#brand-filter', 'tide');
  await page.locator('#queue .card').first().click();
  assert.match(await page.innerText('#drawer-object'), /expires/i);
  await page.click('[data-action="buffer"]');
  await page.click('#drawer-form button.primary');
  await page.getByText(message, { exact: true }).waitFor();
  await page.click('#close-drawer');
  assert.equal(await page.locator('#agenda .day').first().locator('.gap').count(), 0);
  now.setUTCHours(now.getUTCHours() + 16);
  await page.click('#refresh');
  await page.locator('#queue .card').first().getByText('Expired').waitFor();
  assert.match(await page.innerText('#reminders'), /reconcil|buffer/i);
  await page.locator('#queue .card').first().click();
  await page.click('[data-action="resolve"]');
  await page.selectOption('#buffer-found', 'yes');
  await capture('reconcile');
  await page.click('#drawer-form button.primary');
  await page.locator('#drawer').getByText('Buffer draft', { exact: true }).waitFor();
  assert.equal(attempts, 1);
});

test('overview excludes busy brands until deliberately selected', async t => {
  const { page, capture, token } = await desk(t, { separate: true });
  const filter = page.locator('#brand-filter');
  const queue = page.locator('#queue .card');
  assert.equal(await filter.inputValue(), '@overview');
  assert.equal(await queue.count(), 3);
  for (const id of ['agenda', 'ideas', 'queue']) {
    assert.doesNotMatch(await page.innerText('#' + id), /Tide Atlas|Fare alert/);
  }
  assert.equal(await page.locator('#reminders').isVisible(), false);
  await page.click('#week-title');
  await capture('overview');
  await page.click('#new-idea');
  assert.deepEqual(await selectedIdeaBrands(page), ['fern']);
  await page.click('#close-drawer');
  await filter.selectOption('tide');
  assert.equal(await queue.count(), 4);
  assert.match(await page.innerText('#reminders'), /due for handoff/);
  await Promise.all([page.waitForResponse('**/api/v1/state'), page.click('#refresh')]);
  await page.waitForLoadState('networkidle');
  assert.equal(await filter.inputValue(), 'tide');
  await capture('separate');
  await filter.selectOption('@overview');
  await page.click('#view-all-brands');
  assert.equal(await filter.inputValue(), '@all');
  assert.equal(await queue.count(), 7);
  await Promise.all([page.waitForResponse('**/auth/logout'), page.click('#sign-out')]);
  await page.fill('#email', ownerEmail);
  await page.fill('#password', ownerPassword);
  await page.click('#email-form button');
  await page.waitForSelector('#queue .card, #signin-error:not(:empty)');
  assert.equal(await page.innerText('#signin-error'), '');
  assert.equal(await filter.inputValue(), '@overview');
});

test('configure accounts and hand an approved draft to the chosen Buffer channel', async t => {
  const env = 'POSTBOX_BUFFER_HARBOUR';
  const previous = process.env[env];
  process.env[env] = 'mock-harbour';
  t.after(() => {
    if (previous === undefined) delete process.env[env];
    else process.env[env] = previous;
  });
  const sent = [];
  const { page, capture } = await desk(t, {
    getBufferStatus: async ({ bufferId, channelId }) => {
      assert.equal(bufferId, 'example-581');
      assert.equal(channelId, 'bay');
      return 'scheduled';
    },
    discover: async ({ provider, remoteId, token }) => {
      if (provider === 'metricool') {
        if (token !== 'fixture-' + remoteId) throw new Error('Wrong profile');
        return [{ id: remoteId + '0', name: remoteId === '123' ? 'Print shop' : 'Harbour walks', network: null }];
      }
      if (remoteId !== 'org-harbour') throw new Error('Unavailable');
      return [{ id: 'bay', name: '@tideatlas', network: 'threads' }];
    },
    sendBuffer: async input => {
      sent.push(input);
      return { status: 'success', id: 'example-581' };
    },
  });
  await page.click('#manage-channels');
  const confirm = () => page.click('#drawer-form button.primary');
  async function add(provider, id, name, remoteId) {
    await page.click('#add-account');
    if (provider === 'buffer') await page.click('#buffer-manual');
    else await page.selectOption('#account-provider', provider);
    await page.click('.account-fields > summary');
    await page.fill('#account-id', id);
    await page.fill('#account-name', name);
    await page.fill('#account-remote-id', remoteId);
    const variable = 'POSTBOX_' + provider.toUpperCase() + '_' + id.toUpperCase();
    assert.ok((await page.innerText('#account-env-guide')).includes(variable));
    await confirm();
    await page.waitForSelector('#add-account');
    assert.ok(await page.isVisible('[data-connection="' + id + '"]'));
  }
  await add('buffer', 'harbour', 'Harbour desk', 'org-harbour');
  for (const [id, name, remoteId, brand] of [
    ['print', 'Print studio', '123', 'fern'], ['walks', 'Walking tours', '456', 'tide'],
  ]) {
    await add('metricool', id, name, remoteId);
    await page.click('[data-connection="' + id + '"]');
    await page.click('[data-account-token="' + id + '"]');
    await page.fill('#provider-token', 'fixture-' + remoteId);
    await confirm();
    await page.getByText('Server token saved.').waitFor();
    await page.click('[data-discover-account="' + id + '"]');
    await page.locator('#drawer-object .notice').filter({ hasText: /Discovered/ }).waitFor();
    await page.click('#add-destination');
    await page.selectOption('#destination-brand', brand);
    await page.fill('#destination-name', name + ' posts');
    await page.selectOption('#destination-network', 'linkedin');
    await page.selectOption('#destination-account', id);
    assert.deepEqual(await page.locator('#destination-target option').evaluateAll(
      options => options.map(option => option.value)), ['', remoteId + '0']);
    await page.selectOption('#destination-target', remoteId + '0');
    await page.getByText(/Manual handoff only\./).first().waitFor();
    if (brand === 'tide') await capture('metricool');
    await confirm();
    await page.waitForSelector('#add-destination');
  }
  const other = 'POSTBOX_BUFFER_ISLANDS';
  const previousOther = process.env[other];
  process.env[other] = 'mock-islands';
  t.after(() => {
    if (previousOther === undefined) delete process.env[other];
    else process.env[other] = previousOther;
  });
  await add('buffer', 'islands', 'Island desk', 'org-islands');
  await page.click('[data-discover-account="islands"]');
  await page.locator('#drawer-error').filter({ hasText: /Discovery failed/ }).waitFor();
  await page.waitForFunction(() => {
    const { top, bottom } = document.getElementById('drawer-error').getBoundingClientRect();
    return top >= 0 && bottom <= innerHeight;
  });
  await page.click('[data-discover-account="harbour"]');
  await page.locator('#drawer-object .notice').filter({ hasText: /Discovered/ }).waitFor();
  await page.click('#add-destination');
  await page.fill('#destination-name', 'Ferry updates');
  await page.selectOption('#destination-network', 'threads');
  await page.selectOption('#destination-account', 'harbour');
  await page.selectOption('#destination-target', 'bay');
  await confirm();
  await page.waitForSelector('#add-destination');
  await page.locator('#drawer').evaluate(element => { element.scrollTop = 0; });
  await capture('accounts');
  await page.click('#close-drawer');
  await page.locator('#ideas .card').filter({ hasText: 'Fare alert' }).click();
  await page.click('#single-draft');
  assert.match(await page.innerText('#draft-channel'), /Walking tours posts.*Metricool manual.*Harbour walks/);
  assert.doesNotMatch(await page.innerText('#draft-channel'), /Print studio posts/);
  const option = page.locator('#draft-channel option').filter({ hasText: 'Ferry updates' });
  await page.selectOption('#draft-channel', await option.getAttribute('value'));
  await page.fill('#draft-text', `Northbay for the weekend? The midweek ferry is back at $84 round trip. ⛴️

Take the early boat for a whole day on the coast. From the pier, follow the blue trail past the old lighthouse to the sheltered beach. Pack a picnic and leave time for a stop at the market on the way back.

The fare covers a passenger ticket in both directions. Check seats, departure dates and the last return sailing before you book. Fares may change as the boat fills up.

Bookmark this route for your next coastal getaway.`);
  assert.match(await page.innerText('#draft-text-count'), /1 over the limit/);
  await confirm();
  const act = async action => {
    await page.click('[data-action="' + action + '"]');
    await confirm();
    await page.locator('#drawer-form button.primary').waitFor({ state: 'detached' });
  };
  await act('submit');
  assert.equal(await page.isDisabled('[data-action="approve"]'), true);
  await capture('limit');
  await page.click('[data-action="edit"]');
  const marked = '**Northbay ferry** · midweek fares are back. Check seats before booking.';
  await page.fill('#edit-text', marked);
  const warning = page.locator('#drawer-form .format-warning');
  assert.equal(await warning.locator('code').innerText(), '**Northbay ferry**');
  await capture('markdown-editor');
  await confirm();
  await act('submit');
  await act('approve');
  await page.click('[data-action="buffer"]');
  assert.match(await warning.innerText(), /Markdown may show up as typed/);
  assert.equal(sent.length, 0);
  await page.locator('#drawer-form button.primary').scrollIntoViewIfNeeded();
  await capture('markdown-buffer');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#drawer-form button.primary').scrollIntoViewIfNeeded();
  await capture('markdown-mobile');
  await warning.getByText('Edit draft copy').click();
  assert.equal(await page.inputValue('#edit-text'), marked);
  await page.fill('#edit-text', marked.replaceAll('**', ''));
  assert.ok(await warning.isHidden());
  await page.setViewportSize({ width: 1440, height: 1024 });
  await confirm();
  await act('submit');
  await act('approve');
  await page.click('[data-action="buffer"]');
  assert.ok(await warning.isHidden());
  await capture('buffer');
  await confirm();
  await page.getByText(/Buffer draft ID.*example-581/).waitFor();
  await capture('saved');
  await page.getByText('Check Buffer status').click();
  await page.getByText(/In Buffer now · scheduled/).waitFor();
  await capture('buffer-status');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, marked.replaceAll('**', ''));
  assert.equal(sent[0].channelId, 'bay');
  assert.equal(sent[0].network, 'threads');
});

test('the composer counts links per destination and preserves the original copy', async t => {
  const { page, capture } = await desk(t);
  await page.click('#manage-channels');
  await page.click('#add-destination');
  await page.fill('#destination-name', 'Coast journal');
  await page.selectOption('#destination-network', 'bluesky');
  await page.click('#drawer-form button.primary');
  await page.waitForSelector('#add-destination');
  await page.click('#close-drawer');
  await page.locator('#ideas .card').filter({ hasText: 'Port Vale' }).click();

  const intro = 'A weekend on foot in Port Vale. Follow the blue trail from the pier to the old lighthouse.\n\nRead the guide at ';
  const url = 'https://tide.example/guides/port-vale/lighthouse-walk?season=summer&route=coastal';
  await page.click('#single-draft');
  await page.selectOption('#draft-channel', await page.locator('#draft-channel option').filter({ hasText: 'Studio updates' }).first().getAttribute('value'));
  await page.fill('#draft-text', intro + url);
  await page.click('#drawer-form .copy-usage summary');
  const counter = page.locator('#drawer-form .copy-usage details p');
  assert.ok((await counter.innerText()).startsWith((intro.length + 24) + ' / 3000'));
  assert.match(await counter.innerText(), /24 units/);
  await capture('linkedin-links');
  const bluesky = page.locator('#draft-channel option').filter({ hasText: 'Coast journal' });
  await page.selectOption('#draft-channel', await bluesky.getAttribute('value'));
  const expected = intro.length + 'tide.example'.length + 16;
  assert.ok((await counter.innerText()).startsWith(expected + ' / 300'));
  assert.match(await counter.innerText(), /host plus up to 16 more graphemes/);
  await capture('bluesky-links');
  await page.click('#drawer-form button.primary');
  await page.click('[data-action="edit"]');
  assert.equal(await page.inputValue('#edit-text'), intro + url);
  assert.ok((await page.innerText('#edit-text-count')).startsWith(String(300 - expected)));
});

test('a focused queue card survives the reminder refresh as priorities change', async t => {
  const { page, now, capture } = await desk(t, { timers: true });
  await page.locator('#reminders .due-reminder').press('Enter');
  const focused = page.locator(':focus');
  assert.equal(await page.locator('#queue .card').count(), 1);
  await page.click('#clear-queue-filter');
  await page.locator('#queue .card').first().focus();
  const key = await focused.getAttribute('data-focus-key');
  assert.match(key, /^draft:/);
  now.setUTCHours(now.getUTCHours() + 24);
  await Promise.all([page.waitForResponse('**/api/v1/state'), page.clock.fastForward(60_000)]);
  await page.locator('#queue .card').first().filter({ hasText: 'Bookbinding open house' }).waitFor();
  assert.equal(await focused.getAttribute('data-focus-key'), key);
  assert.match(await focused.innerText(), /Expired/);
  await capture('reminders');
});

test('owner verifies six direct destinations and confirms posts through mocked provider APIs', { timeout: 90000 }, async t => {
  for (const [key, value] of Object.entries({ POSTBOX_ENABLE_PUBLISH: '1', POSTBOX_MASTODON_HOSTS: 'social.example' })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const did = 'did:plc:harbour';
  const providers = [
    ['instagram', '101', 'Harbour photos'],
    ['threads', '102', 'Trip notes'],
    ['facebook_page', '103', 'Tide Atlas Page'],
    ['linkedin', 'author-1', 'Studio lead'],
    ['bluesky', 'ferry.example', 'Ferry watch'],
    ['mastodon', '104@social.example', 'Coastal news'],
  ];
  const writes = [];
  const jpeg = 'https://images.example/pier-at-sunset.jpg';
  const discovery = {
    instagram: { user_id: '101', username: 'tideatlas' },
    facebook_page: { id: '103', category: 'Travel', name: 'Tide Atlas' },
    threads: { id: '102', username: 'tideatlas' },
    linkedin: { sub: 'author-1', name: 'Robin West' },
    bluesky: { did, handle: 'ferry.example', accessJwt: 'mock-session' },
    mastodon: { id: '104', display_name: 'Coastal news' },
  };
  // Exercise the shipping adapters with only the HTTP transport replaced.
  const transport = provider => async (input, init) => {
    const path = new URL(input).pathname;
    if (/\/(me|userinfo|verify_credentials|com.atproto.server.createSession)$/.test(path)) {
      return Response.json(discovery[provider]);
    }
    if (/\/(media|threads)$/.test(path)) {
      if (provider === 'instagram') assert.equal(init.body.get('image_url'), jpeg);
      return Response.json({ id: '501' });
    }
    if (path.endsWith('/501')) return Response.json({ id: '501', status: 'FINISHED', status_code: 'FINISHED' });
    writes.push(provider);
    if (provider === 'linkedin') return new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:855' } });
    if (provider === 'bluesky') return Response.json({ uri: 'at://' + did + '/app.bsky.feed.post/abc' });
    if (provider === 'threads') return new Response(null, { status: 503 });
    return Response.json({ id: provider === 'facebook_page' ? '103_855' : '855' });
  };
  const { page, capture, editor } = await desk(t, {
    discover: input => discoverNative({ ...input, fetchImpl: transport(input.provider) }),
    publish: input => publishNative({ ...input, fetchImpl: transport(input.provider) }),
  });
  const externalRequests = [];
  const origin = new URL(page.url()).origin;
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    externalRequests.push(route.request().resourceType());
    return route.abort();
  });
  const confirm = () => page.click('#drawer-form button.primary');
  const act = async action => {
    await page.click('[data-action="' + action + '"]');
    await confirm();
    await page.locator('#drawer-form button.primary').waitFor({ state: 'detached' });
  };
  await page.click('#manage-channels');
  for (const [provider, remoteId, name] of providers) {
    const id = 'direct-' + provider.replace('_', '-');
    await page.click('#add-account');
    if (provider === 'buffer') await page.click('#buffer-manual');
    else await page.selectOption('#account-provider', provider);
    await page.click('.account-fields > summary');
    await page.fill('#account-id', id);
    await page.fill('#account-name', name);
    await page.fill('#account-remote-id', remoteId);
    if (provider === 'instagram') {
      await page.click('.account-fields > summary');
      await capture('direct-account');
    }
    await confirm();
    await page.click('[data-connection="' + id + '"]');
    await page.click('[data-account-token="' + id + '"]');
    await page.fill('#provider-token', 'fictional-' + id);
    await confirm();
    await page.getByText('Server token saved.').waitFor();
    await page.click('[data-discover-account="' + id + '"]');
    await page.locator('#drawer-object .notice').filter({ hasText: /Discovered|verified/i }).waitFor();
    await page.click('#add-destination');
    await page.selectOption('#destination-brand', 'tide');
    await page.fill('#destination-name', name + ' posts');
    await page.selectOption('#destination-network', provider);
    await page.selectOption('#destination-account', id);
    await page.selectOption('#destination-target', provider === 'bluesky' ? did : remoteId);
    if (provider === 'bluesky') await capture('direct-destination');
    await confirm();
    await page.waitForSelector('#add-destination');
  }
  await page.click('#close-drawer');
  for (const [provider, , name] of providers) {
    await page.locator('#ideas .card').filter({ hasText: 'Fare alert' }).click();
    await page.click('#single-draft');
    const option = page.locator('#draft-channel option').filter({ hasText: name + ' posts' });
    await page.selectOption('#draft-channel', await option.getAttribute('value'));
    assert.match(await page.innerText('#channel-guidance'), /final caption or post text/);
    await page.fill('#draft-text', 'Sunset on the pier. Catch the last sailing from Northbay this Friday.');
    if (provider === 'instagram') {
      await page.fill('#draft-image-url', jpeg);
      await capture('direct-instagram');
    }
    await confirm();
    await act('submit');
    await act('approve');
    await page.click('[data-action="publish"]');
    await page.waitForSelector('#publish-confirm');
    assert.ok(!(await page.isChecked('#publish-confirm')));
    assert.ok(await page.isDisabled('#drawer-form button.primary'));
    assert.match(await page.innerText('#drawer-form'), /Tide Atlas/);
    assert.ok((await page.innerText('#drawer-form')).includes(name));
    assert.ok(!writes.includes(provider));
    if (provider === 'instagram') {
      await capture('direct-confirm');
      await page.setViewportSize({ width: 390, height: 844 });
      assert.ok(await page.locator('#drawer').evaluate(el => el.scrollWidth <= el.clientWidth));
      await page.locator('.publish-preview').scrollIntoViewIfNeeded();
      await page.locator('#drawer-form button.primary').scrollIntoViewIfNeeded();
      await capture('direct-mobile');
      await page.setViewportSize({ width: 1440, height: 1024 });
    }
    await page.check('#publish-confirm');
    await confirm();
    if (provider === 'threads') {
      await page.click('[data-action="resolve"]');
      await page.selectOption('#publish-found', 'yes');
      await capture('direct-resolve');
      await confirm();
    } else {
      await page.getByText(/Published post ID/).waitFor();
    }
    await page.locator('#drawer').getByText('Published', { exact: true }).waitFor();
    if (provider === 'bluesky') {
      assert.equal(await page.getAttribute('.view-post-link', 'href'), 'https://bsky.app/profile/' + encodeURIComponent(did) + '/post/abc');
    }
    if (provider === 'instagram') await capture('direct-published');
    await page.click('#close-drawer');
  }
  assert.deepEqual(writes, providers.map(([id]) => id));
  await page.click('#new-idea');
  await page.check('.idea-choice input[value="tide"]');
  await page.uncheck('.idea-choice input[value="fern"]');
  await page.fill('#idea-title', 'Meet the ferry crew');
  await confirm();
  await page.click('#single-draft');
  const notes = page.locator('#draft-channel option').filter({ hasText: 'Trip notes posts' });
  await page.selectOption('#draft-channel', await notes.getAttribute('value'));
  await page.fill('#draft-text', 'Meet the crew behind the first morning sailing.');
  await confirm();
  await act('submit');
  await act('approve');
  await page.click('[data-action="schedule"]');
  await page.fill('#scheduled-at', '2030-06-05T12:00');
  await confirm();
  await page.locator('#drawer-form button.primary').waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-action="publish"]').count(), 0);
  await page.click('#close-drawer');
  await page.click('#sign-out');
  await page.click('#use-token');
  await page.fill('#token', editor);
  await page.click('#signin-form button');
  for (const enabled of ['1', '0']) {
    process.env.POSTBOX_ENABLE_PUBLISH = enabled;
    await page.waitForSelector('#queue .card');
    const loaded = page.waitForResponse(response => response.url().endsWith('/api/v1/state'));
    await page.click('#refresh');
    await loaded;
    await page.locator('#queue .card').filter({ hasText: 'Meet the ferry crew' }).click();
    assert.doesNotMatch(await page.innerText('#drawer'), /POSTBOX_ENABLE_PUBLISH|Publish becomes available/);
    assert.equal(await page.locator('[data-action="publish"]').count(), 0);
    await page.click('#close-drawer');
  }
  assert.deepEqual(externalRequests, []);
});

test('plan from a future gap, protect unsaved work and schedule in the brand timezone', async t => {
  const { page, capture, token } = await desk(t);
  await page.setViewportSize({ width: 390, height: 844 });
  const click = selector => page.click(selector);
  const confirm = () => click('#drawer-form button.primary');
  const action = name => click('[data-action="' + name + '"]');
  await click('#week-prev');
  assert.equal(await page.locator('#agenda .gap').count(), 0);
  await click('#week-today');
  await click('#week-next');
  await click('[data-focus-key="gap:2030-06-14:tide"]');
  assert.deepEqual(await selectedIdeaBrands(page), ['tide']);
  await page.fill('#idea-title', 'Night boats return');
  await confirm();
  await page.click('#single-draft');
  await page.selectOption('#draft-channel', await page.locator('#draft-channel option').filter({ hasText: 'Studio updates' }).first().getAttribute('value'));
  const copy = 'The night ferry returns on Friday. Meet us at the north pier.';
  await page.fill('#draft-text', copy);
  const dismiss = async trigger => {
    const dialog = page.waitForEvent('dialog').then(async prompt => {
      assert.equal(prompt.type(), 'confirm');
      await prompt.dismiss();
    });
    await Promise.all([dialog, trigger()]);
  };
  await dismiss(() => page.keyboard.press('Escape'));
  assert.equal(await page.inputValue('#draft-text'), copy);
  await confirm();
  await action('submit');
  await confirm();
  await action('edit');
  await page.fill('#edit-text', copy + ' Bring a jacket.');
  await dismiss(() => action('approve'));
  await dismiss(() => click('#close-drawer'));
  assert.match(await page.inputValue('#edit-text'), /jacket/);
  await confirm();
  await action('submit');
  await confirm();
  await action('approve');
  await confirm();
  await action('schedule');
  assert.match(await page.inputValue('#scheduled-at'), /^2030-06-14T/);
  await page.fill('#scheduled-at', '2031-03-09T02:30');
  await confirm();
  assert.ok(await page.isVisible('#scheduled-at'));
  await page.fill('#scheduled-at', '2030-11-03T01:30');
  await page.waitForSelector('#scheduled-at-occurrence');
  await page.fill('#scheduled-at', '2030-06-14T18:30');
  assert.match(await page.innerText('#scheduled-at-preview'), /01:30/);
  await capture('schedule-local');
  await confirm();
  await page.locator('#drawer-form button.primary').waitFor({ state: 'detached' });
  await click('#close-drawer');
  await page.locator('#agenda .slot').filter({ hasText: 'Night boats return' }).waitFor();
  assert.ok(await page.locator('#queue .queue-snippet').filter({ hasText: 'jacket' }).count());
  const res = await page.request.get(new URL(page.url()).origin + '/api/v1/state', { headers: {
    'X-Postbox-Session': await page.evaluate(() => sessionStorage.getItem('postbox-session')),
  } });
  const saved = (await res.json()).drafts.find(draft => draft.text.includes('jacket'));
  assert.equal(saved.scheduledAt, '2030-06-15T01:30:00.000Z');
  assert.equal(saved.scheduledDate, '2030-06-14');
});

// Draw a small deterministic stand-in for an image model's response.
function coastFixture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 480;
  const ctx = canvas.getContext('2d');
  const sky = ctx.createLinearGradient(0, 0, 0, 280);
  sky.addColorStop(0, '#ea7358');
  sky.addColorStop(1, '#ffdd96');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 480, 480);
  ctx.fillStyle = '#fff5cc';
  ctx.beginPath();
  ctx.arc(160, 201, 77, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#417e83';
  ctx.fillRect(0, 265, 480, 215);
  for (let i = 0; i < 45; i++) {
    ctx.fillStyle = i % 2 ? '#ffe2a2' : '#f0a06d';
    ctx.fillRect(86 + i * 57 % 118, 266 + i * 4, 22 + i % 7 * 5, 2);
  }
  for (const [color, path] of [
    ['#28546a', 'M0 206 L90 240 L134 271 L0 281 Z'],
    ['#132f41', 'M480 204 L367 225 L308 277 L245 312 L480 379 Z'],
    ['#0c2537', 'M0 320 L103 368 L177 430 L254 480 H0 Z'],
    ['#fff1d4', 'M345 131 H371 L380 252 H337 Z'],
    ['#c55236', 'M342 174 H374 L376 202 H340 Z M333 127 L358 104 L382 127 Z'],
    ['#132f41', 'M333 127 H383 V136 H333 Z M354 148 h8 v13 h-8 Z M352 228 h12 v24 h-12 Z'],
  ]) {
    ctx.fillStyle = color;
    ctx.fill(new Path2D(path));
  }
  return canvas.toDataURL();
}

test('owner configures optional inference, previews text and edits a generated image with mocked requests', async t => {
  const previous = process.env.POSTBOX_INFERENCE_GATEWAYS;
  process.env.POSTBOX_INFERENCE_GATEWAYS = 'https://models.example/openai/v1/';
  t.after(() => {
    if (previous === undefined) delete process.env.POSTBOX_INFERENCE_GATEWAYS;
    else process.env.POSTBOX_INFERENCE_GATEWAYS = previous;
  });
  const requests = [];
  const release = Promise.withResolvers();
  let image;
  const copy = 'Bring a pair of walking shoes. The path from Port Vale pier to the lighthouse is open for the weekend.';
  const revised = 'Walk the coast from Port Vale pier to the lighthouse this weekend.';
  const { page, capture, editor } = await desk(t, {
    inferenceFetch: async (url, options) => {
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
      const body = JSON.parse(options.body);
      requests.push(body);
      if (requests.length === 2) await release.promise;
      const message = body.modalities ? { images: [{ image_url: { url: image } }] }
        : { content: requests.length === 1 ? copy : revised };
      return Response.json({ choices: [{ message }] });
    },
  });
  image = await page.evaluate(coastFixture);
  const click = selector => page.click(selector);
  const keepEditing = async () => {
    const warning = page.waitForEvent('dialog').then(dialog => dialog.dismiss());
    await Promise.all([warning, page.keyboard.press('Escape')]);
    assert.ok(await page.isVisible('#drawer'));
  };
  const run = async () => {
    await Promise.all([page.waitForResponse('**/inference/generate'), click('#assistant-run')]);
    await page.waitForSelector('#assistant-panel:not([aria-busy])');
  };
  await click('#settings');
  await page.getByRole('button', { name: 'Writing & images', exact: true }).click();
  await page.waitForSelector('#inference-add');
  await capture('writing-settings');
  await click('#inference-add');
  await page.fill('#inference-name', 'Studio models');
  await keepEditing();
  assert.equal(await page.inputValue('#inference-name'), 'Studio models');
  await page.fill('#inference-key', 'discard-me');
  await page.selectOption('#inference-provider', 'openrouter');
  assert.equal(await page.inputValue('#inference-key'), '');
  await page.locator('#inference-save').scrollIntoViewIfNeeded();
  await capture('assistant-setup');
  await page.fill('#inference-key', 'synthetic-browser-credential');
  await click('#inference-save');
  await page.waitForSelector('[data-inference-edit]');
  await click('[data-inference-edit]');
  assert.equal(await page.inputValue('#inference-key'), '');
  await click('#inference-cancel');
  await click('#close-drawer');
  assert.equal(requests.length, 0);
  const headers = { 'X-Postbox-Session': await page.evaluate(() => sessionStorage.getItem('postbox-session')) };
  const manual = await page.request.post(new URL(page.url()).origin + '/api/v1/channels', { headers,
    data: { name: 'Personal Facebook', brandId: 'tide', network: 'custom' } });
  assert.ok(manual.ok());
  await page.click('#refresh');
  await page.locator('#ideas .card').filter({ hasText: 'Port Vale' }).click();
  await page.click('#single-draft');
  await page.selectOption('#draft-channel', await page.locator('#draft-channel option').filter({ hasText: 'Studio updates' }).first().getAttribute('value'));
  await click('#assistant-panel > summary');
  assert.match(await page.inputValue('#assistant-prompt'), /Posting as .*main website URL/s);
  await page.getByRole('button', { name: 'Add a call to action' }).click();
  await page.locator('#assistant-run').scrollIntoViewIfNeeded();
  await capture('channel-cta');
  const originalChannel = await page.inputValue('#draft-channel');
  await page.selectOption('#draft-channel', (await manual.json()).channel.id);
  assert.match(await page.inputValue('#assistant-prompt'), /Personal Facebook profile.*exact Page name.*End with a clear call to action/s);
  assert.doesNotMatch(await page.inputValue('#assistant-prompt'), /main website URL/);
  await page.selectOption('#draft-channel', originalChannel);
  assert.equal(requests.length, 0);
  await page.fill('#assistant-prompt', 'Invite readers to walk the coastal path from Port Vale pier to the lighthouse.');
  await run();
  assert.equal(await page.inputValue('#draft-text'), '');
  assert.equal(await page.innerText('#assistant-copy-preview'), copy);
  assert.ok(!JSON.stringify(requests).includes('Reader guide'));
  await capture('assistant-copy');
  await page.fill('#draft-text', 'My own version');
  assert.ok(await page.isDisabled('#assistant-apply'));
  await page.selectOption('#assistant-operation', 'edit-text');
  await page.fill('#assistant-prompt', 'Make this invitation shorter.');
  const request = page.waitForRequest('**/inference/generate');
  const running = run();
  await request;
  try {
    await keepEditing();
    await click('#drawer-form button.primary');
    assert.match(await page.innerText('#assistant-status'), /Wait for the assistant/);
  } finally {
    release.resolve();
    await running;
  }
  assert.ok(JSON.stringify(requests[1]).includes('My own version'));
  await click('#assistant-apply');
  assert.equal(await page.inputValue('#draft-text'), revised);
  assert.match(await page.innerText('#draft-text-count'), new RegExp(String(3000 - revised.length)));
  assert.equal(await page.locator('#queue .card').count(), 7);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.selectOption('#assistant-operation', 'generate-image');
  await page.fill('#assistant-prompt', 'A lighthouse above the bay at sunset, in the style of a vintage travel poster.');
  await run();
  await page.locator('#assistant-image-preview').evaluate(element => element.decode());
  assert.ok(await page.locator('#drawer').evaluate(el => el.scrollWidth <= el.clientWidth));
  await capture('assistant-image');
  const warning = page.waitForEvent('dialog').then(async dialog => {
    assert.match(dialog.message(), /download/i);
    await dialog.dismiss();
  });
  await Promise.all([warning, click('#drawer-form button.primary')]);
  assert.ok(await page.isVisible('#assistant-download'));
  await page.selectOption('#assistant-operation', 'edit-image');
  await page.selectOption('#assistant-image-source', 'last');
  await page.fill('#assistant-prompt', 'Warm up the sky.');
  const original = image;
  // A high-entropy PNG exercises downloads too large to use as navigable data URLs.
  image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1024;
    const ctx = canvas.getContext('2d');
    const pixels = ctx.createImageData(1024, 1024);
    for (let i = 0; i < pixels.data.length; i += 65536) {
      crypto.getRandomValues(pixels.data.subarray(i, i + 65536));
    }
    ctx.putImageData(pixels, 0, 0);
    return canvas.toDataURL();
  });
  assert.ok(image.length > 2 * 1024 * 1024);
  await run();
  assert.equal(requests[3].messages[0].content[1].image_url.url, original);
  await page.selectOption('#assistant-operation', 'edit-text');
  assert.match(await page.getAttribute('#assistant-download', 'href'), /^blob:/);
  const [download] = await Promise.all([page.waitForEvent('download'), click('#assistant-download')]);
  assert.equal(download.suggestedFilename(), 'postbox-image.png');
  assert.ok((await readFile(await download.path())).equals(Buffer.from(image.split(',')[1], 'base64')));
  await click('#drawer-form button.primary');
  await click('[data-action="edit"]');
  assert.equal(await page.inputValue('#edit-text'), revised);
  assert.equal(await page.inputValue('#assistant-operation'), 'edit-text');
  await click('#close-drawer');
  await click('#settings');
  await page.getByRole('button', { name: 'Writing & images', exact: true }).click();
  await click('[data-inference-remove]');
  await click('#inference-confirm-remove');
  await page.locator('[data-inference-remove]').waitFor({ state: 'detached' });
  await click('#inference-add');
  await page.selectOption('#inference-provider', 'litellm');
  assert.equal(await page.inputValue('#inference-gateway'), 'https://models.example/openai/v1');
  await page.fill('#inference-name', 'Studio gateway');
  await page.fill('#inference-key', 'test-gateway-key');
  await page.fill('#inference-image-model', 'studio-illustrator');
  await page.check('#inference-inline');
  await click('#inference-save');
  await click('[data-inference-edit]');
  assert.ok(await page.isChecked('#inference-inline'));
  await page.check('#inference-clear-key');
  await page.locator('#inference-save').scrollIntoViewIfNeeded();
  await capture('assistant-gateway');
  const [save] = await Promise.all([page.waitForRequest('**/inference/save'), click('#inference-save')]);
  assert.equal(save.postDataJSON().apiKey, '');
  await page.waitForSelector('#inference-add:enabled');
  await click('#close-drawer');
  await click('#sign-out');
  await page.click('#use-token');
  await page.fill('#token', editor);
  await click('#signin-form button');
  await page.locator('#ideas .card').first().click();
  assert.equal(await page.locator('#assistant-panel').count(), 0);
  assert.equal(requests.length, 4);
});

test('pair workspaces, schedule across a shared brand slug, revoke and unlink', { timeout: 90000 }, async t => {
  const source = await desk(t);
  const origin = 'https://studio.example';
  let offline = false;
  const calls = [];
  const hub = await desk(t, {
    async inferenceFetch(url, options) {
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
      calls.push(JSON.parse(options.body).messages.at(-1).content);
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        d1: 'Explore the harbour at dusk. Our last sailing leaves the old pier at eight. Bring a jacket for the ride home.',
        d2: 'Sunset ferry tonight! Last crossing from the old pier at 8 pm. Pack a jacket.',
      }) } }] });
    },
    async workspaceRequest({ origin: target, path, body, token }) {
      if (offline) throw new Error('Offline fixture');
      assert.ok(!path.includes('inference'));
      assert.doesNotMatch(JSON.stringify(body || {}), /synthetic-profile|Home writing/);
      assert.equal(target, origin);
      const response = await fetch(new URL(path, source.page.url()), {
        method: body ? 'POST' : 'GET',
        headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: 'Bearer ' + token }) },
        body: JSON.stringify(body), redirect: 'error',
      });
      return { status: response.status, body: await response.json() };
    },
  });
  const settings = async page => {
    await page.click('#settings');
    await page.click('#federation');
    await page.waitForSelector('#workspace-settings fieldset:enabled');
  };
  const { page, capture } = hub;
  async function post(target, route, body) {
    const headers = { 'X-Postbox-Session': await target.evaluate(() => sessionStorage.getItem('postbox-session')) };
    const response = await target.request.post(new URL(target.url()).origin + '/api/v1/' + route, { headers, data: body });
    assert.ok(response.ok(), 'Failed fixture setup for ' + route);
  }
  await post(page, 'inference/save', { provider: 'openrouter', name: 'Home writing', textModel: 'fixture/writer', apiKey: 'synthetic-profile' });
  await post(source.page, 'channels', { brandId: 'tide', network: 'threads', name: 'Harbour news' });
  await settings(source.page);
  const invite = source.page.locator('#workspace-invite-form');
  await invite.locator('[name=name]').fill('Alex via River House');
  for (const id of ['tide', 'draft', 'review', 'deliver']) await invite.locator('[value=' + id + ']').check();
  await invite.locator('[type=submit]').scrollIntoViewIfNeeded();
  await source.capture('workspaces-invite');
  await invite.locator('[type=submit]').click();
  const code = source.page.locator('[data-workspace-code]');
  await code.waitFor();
  await settings(page);
  const connect = page.locator('#workspace-connect-form');
  await connect.locator('[name=name]').fill('Harbour Studio');
  await connect.locator('[name=origin]').fill(origin);
  await connect.locator('[name=code]').fill(await code.textContent());
  await invite.getByRole('button', { name: 'Hide code' }).click();
  const mutations = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/workspaces/')) {
      mutations.push(new URL(request.url()).pathname.split('/').at(-1));
    }
  });
  const failState = (times = 1) => page.route('**/api/v1/state', route => route.fulfill({
    status: 503, json: { error: { message: 'Planner temporarily unavailable.' } },
  }), { times });
  const retry = page.getByRole('button', { name: 'Retry loading' });
  const feedback = page.locator('#workspace-settings .workspace-feedback');
  await failState(2);
  await connect.locator('[type=submit]').click();
  await page.waitForSelector('[data-workspace-unlink]:enabled');
  await retry.waitFor();
  assert.match(await feedback.innerText(), /Workspace connected.*Refresh failed/);
  await page.locator('#drawer').evaluate(node => { node.scrollTop = 0; });
  await capture('workspaces-retry');
  await retry.click();
  await feedback.filter({ hasText: 'Planner temporarily unavailable' }).waitFor();
  assert.ok(await retry.isVisible());
  await retry.click();
  await retry.waitFor({ state: 'hidden' });
  assert.deepEqual(mutations, ['connect']);
  await page.click('#close-drawer');
  await page.waitForSelector('#workspace-filter:enabled');

  const file = join(hub.dir, 'workspaces.json');
  const saved = await readFile(file);
  await writeFile(file, '{');
  await page.click('#refresh');
  await page.locator('#workspace-view-status').filter({ hasText: 'Workspace storage is unavailable' }).waitFor();
  assert.ok(await page.isHidden('#workspace-filter'));
  await capture('workspaces-storage');
  await page.locator('#queue .card').first().click();
  await page.waitForSelector('#drawer[open]');
  await page.click('#close-drawer');
  await writeFile(file, saved);
  await page.click('#refresh');
  await page.waitForSelector('#workspace-filter:enabled');
  assert.ok(await page.isHidden('#workspace-view-status'));

  async function select(label) {
    await page.selectOption('#workspace-filter', { label });
    await page.waitForSelector('#workspace-filter:enabled');
    assert.equal(await page.innerText('#workspace-filter option:checked'), label);
  }
  await select('Harbour Studio');
  assert.equal(await page.innerText('#brand-filter'), 'Tide Atlas');
  assert.equal(await page.locator('#settings, #manage-channels').filter({ visible: true }).count(), 0);
  assert.equal(await page.locator('#queue .card').count(), 4);
  const title = 'Sunset crossings resume';
  await page.click('#new-idea');
  assert.equal(await page.innerText('#drawer-workspace'), 'Harbour Studio · ' + origin);
  await page.fill('#idea-title', title);
  await page.fill('#angle-tide', 'Make the sunset crossing sound inviting for visitors.');
  await page.click('#drawer-form button.primary');
  await page.waitForSelector('#main-post');
  assert.equal(await page.innerText('#drawer-workspace'), 'Harbour Studio · ' + origin);
  assert.match(await page.innerText('#adapt-profile'), /Home writing/);
  assert.equal(await page.locator('.adapt-card').count(), 2);
  await page.fill('#main-post', 'The sunset ferry is back. Last sailing at 8 pm from the old pier. Bring a jacket.');
  assert.equal(calls.length, 0);
  await page.click('#adapt-preview');
  await page.waitForSelector('#save-variants:enabled');
  assert.equal(calls.length, 1);
  assert.match(calls[0], /sunset crossing/);
  assert.match(calls[0], /Threads/);
  assert.match(await page.inputValue('#variant-1'), /Pack a jacket/);
  await capture('remote-compose');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.adapt-card').last().evaluate(el => el.scrollIntoView({ block: 'center' }));
  assert.ok(await page.locator('#drawer').evaluate(el => el.scrollWidth <= el.clientWidth));
  await capture('remote-compose-mobile');
  await page.setViewportSize({ width: 1440, height: 1024 });
  await page.getByRole('switch', { name: /Include Tide Atlas.*Threads/ }).uncheck();
  await page.route('**/workspaces/*/state', route => route.fulfill({ status: 502, json: { error: { message: 'Temporary outage' } } }), { times: 1 });
  await page.click('#save-variants');
  await page.getByText(/skipped drafts are still here/).waitFor();
  assert.match(await page.inputValue('#variant-1'), /Pack a jacket/);
  await page.getByRole('switch', { name: /Include Tide Atlas.*Threads/ }).check();
  await page.click('#save-variants');
  const scheduledCard = () => page.locator('#queue .card').filter({ hasText: title }).filter({ hasText: 'LinkedIn' });
  await scheduledCard().click();
  assert.equal(mutations.filter(name => name === 'draft-batch').length, 2);
  for (const action of ['submit', 'approve', 'schedule']) {
    await page.click('[data-action=' + action + ']');
    if (action === 'schedule') await page.fill('#scheduled-at', '2030-06-06T18:30');
    await page.click('#drawer-form button.primary');
    await page.locator('#drawer-form button.primary').waitFor({ state: 'detached' });
  }
  await page.locator('[data-action=handoff]').waitFor();
  assert.equal(await page.locator('[data-action=archive]').count(), 0);
  await page.click('.history summary');
  assert.match(await page.innerText('.history'), /Alex via River House/);
  await capture('workspaces-scheduled');
  await page.click('#close-drawer');

  // The receipt is authoritative even if the source rolls back before the next read.
  await page.click('#new-idea');
  await page.fill('#idea-title', 'Weekend service update');
  await page.click('#drawer-form button.primary');
  await page.fill('#main-post', 'Extra crossings on Saturday.');
  await page.fill('#variant-0', 'We added a Saturday crossing.');
  await page.fill('#variant-1', 'Catch an extra ferry this Saturday!');
  await page.fill('#adjust-1', 'Mention the new stop.');
  await page.getByRole('switch', { name: /Include Tide Atlas.*Threads/ }).uncheck();
  await page.route('**/workspaces/*/state', async route => {
    const response = await route.fetch();
    const json = await response.json();
    delete json.user.canBatch;
    await route.fulfill({ response, json });
  }, { times: 1 });
  await page.click('#save-variants');
  await page.getByText(/Saved 1 draft.*no longer supports batch saves/).waitFor();
  assert.match(await page.locator('.adapt-card').first().innerText(), /Saved/);
  assert.equal(await page.locator('#drawer-form form').count(), 0);
  assert.equal(await page.getByLabel('Draft copy').last().inputValue(), 'Catch an extra ferry this Saturday!');
  assert.equal(await page.getByLabel('Generation note').inputValue(), 'Mention the new stop.');
  await capture('remote-recovery');
  const discard = page.waitForEvent('dialog').then(dialog => dialog.dismiss());
  await page.keyboard.press('Escape');
  await discard;
  assert.ok(await page.isVisible('#drawer[open]'));
  page.once('dialog', dialog => dialog.accept());
  await page.click('#close-drawer');
  await page.locator('#drawer-form .adapt').waitFor({ state: 'detached' });
  assert.equal(mutations.filter(name => name === 'draft-batch').length, 3);
  await select('All workspaces');
  assert.equal(await page.locator('#brand-filter option').filter({ hasText: 'Tide Atlas' }).count(), 2);
  assert.ok(await page.isDisabled('#new-idea'));
  const remoteCard = scheduledCard();
  await remoteCard.waitFor();
  await capture('workspaces');
  for (const [target, result] of [['#queue .card', '#drawer[open]'], ['#agenda .gap', '#idea-title']]) {
    await failState();
    await page.click('#refresh');
    await page.locator('#workspace-view-status').filter({ hasText: 'last local snapshot' }).waitFor();
    assert.equal(await remoteCard.count(), 0);
    if (target === '#queue .card') await capture('workspaces-fallback');
    await page.locator(target).first().click();
    await page.waitForSelector(result);
    assert.equal(await page.innerText('#workspace-filter option:checked'), 'Local workspace');
    if (target === '#queue .card') await capture('workspaces-recovered');
    await page.click('#close-drawer');
    await select('All workspaces');
    await remoteCard.waitFor();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await capture('workspaces-mobile');
  await remoteCard.click();
  await page.locator('[data-action=handoff]').waitFor();
  assert.equal(await page.innerText('#workspace-filter option:checked'), 'Harbour Studio');
  await page.click('[data-action=handoff]');
  offline = true;
  await page.click('#drawer-form button.primary');
  await page.locator('#workspace-message').filter({ hasText: 'before trying again' }).waitFor();
  assert.equal(await page.locator('#queue .card').count(), 0);
  offline = false;
  await select('Local workspace');
  assert.ok(!(await page.innerText('#queue')).includes(title));
  await source.page.click('#close-drawer');
  await source.page.click('#refresh');
  await source.page.locator('#queue .card').filter({ hasText: title }).nth(1).waitFor();
  await settings(source.page);
  await source.page.click('[data-workspace-revoke]');
  await source.page.click('[data-workspace-confirm]');
  await source.page.locator('[data-workspace-revoke]').waitFor({ state: 'detached' });
  await select('All workspaces');
  assert.match(await page.innerText('#workspace-view-status'), /Harbour Studio/);
  assert.match(await page.innerText('#workspace-view-status'), /Access lost/);
  assert.ok(!(await page.innerText('#queue')).includes(title));
  assert.ok(await page.locator('#queue .card').count() > 0);
  await select('Local workspace');
  await settings(page);
  await page.click('[data-workspace-unlink]');
  await failState();
  await page.click('[data-workspace-confirm]');
  await retry.waitFor();
  assert.match(await feedback.innerText(), /Refresh failed/);
  await retry.click();
  await retry.waitFor({ state: 'hidden' });
  await page.locator('#workspace-filter').waitFor({ state: 'hidden' });
  assert.deepEqual(mutations.filter(name => name === 'unlink'), ['unlink']);
});

test('the signed-in browser sends only local script coordinates and throttles repeats', async t => {
  const events = [];
  const { page } = await desk(t, { reporter: { browser: (...args) => events.push(args) } });
  const sent = page.waitForResponse('**/api/v1/client-errors');
  await page.evaluate(() => {
    for (const origin of ['https://other.invalid', location.origin, location.origin]) {
      window.dispatchEvent(new ErrorEvent('error', {
        message: 'private draft', filename: origin + '/app.js?private', lineno: 12, colno: 5,
      }));
    }
  });
  const response = await sent;
  assert.equal(response.status(), 200);
  assert.deepEqual(response.request().postDataJSON(), { kind: 'error', file: 'app.js', line: 12, column: 5 });
  assert.deepEqual(events, [['error', [{ filename: 'app.js', lineno: 12, colno: 5, in_app: true }]]]);
});

test('owner can triage, snooze and resume alerts and choose a trace destination', async t => {
  const { page, capture } = await desk(t, { monitoring: {
    manual: true, settings: { traces: { langfuse: { url: 'https://trace.invalid/' } }, backupHours: 24 },
    send: async () => assert.fail('No outbound call expected'),
  } });
  await page.click('#system-health');
  await page.waitForSelector('.incident.critical');
  await capture('system-health');
  await page.locator('.incident.critical').first().getByText('Acknowledge').click();
  await page.locator('.health-panel details summary').click();
  await page.locator('.incident.quiet').getByText('Resume').click();
  await page.locator('.incident.critical').first().getByText('Snooze 1h').click();
  await page.locator('.health-panel details summary').click();
  await page.getByText(/Snoozed until/).waitFor();
  const saved = page.waitForResponse('**/api/v1/operations');
  await page.selectOption('#trace-destination', 'langfuse');
  await saved;
  await page.click('#close-drawer');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('#system-health');
  await page.waitForSelector('#trace-destination');
  assert.equal(await page.inputValue('#trace-destination'), 'langfuse');
  await page.locator('#trace-destination').scrollIntoViewIfNeeded();
  await capture('system-health-mobile');
});

test('owner sets up PostHog separately from enabling analytics', async t => {
  const sent = [];
  const { page, capture } = await desk(t, { monitoring: {
    manual: true, send: async request => { sent.push(request); return true; },
  } });
  const select = name => page.getByRole('button', { name, exact: true }).click();
  const key = 'phc_' + 'fixture'.repeat(5);
  await page.click('#settings');
  await select('PostHog');
  await page.selectOption('#posthog-region', 'eu');
  await page.fill('#posthog-token', key);
  page.once('dialog', dialog => dialog.dismiss());
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#posthog-token'), key);
  await capture('posthog-setup');
  await select('Save project');
  await page.getByText('Project saved. Tracking is off.').waitFor();
  assert.equal(await page.locator('#posthog-token').count(), 0);
  assert.equal(await page.innerText('#posthog-toggle'), 'Turn on tracking');
  await page.setViewportSize({ width: 390, height: 844 });
  await capture('posthog-saved');
  await page.click('#close-drawer');
  await page.click('#system-health');
  await select('Manage PostHog');
  await select('Turn on tracking');
  await page.getByText('Tracking turned on for future events.').waitFor();
  await select('Replace project');
  assert.equal(await page.inputValue('#posthog-token'), '');
  await page.selectOption('#posthog-region', 'us');
  await page.fill('#posthog-token', key + 'new');
  await select('Save replacement');
  await page.getByText('PostHog Cloud · US').waitFor();
  assert.equal(await page.innerText('#posthog-toggle'), 'Turn on tracking');
  page.once('dialog', dialog => dialog.accept());
  await select('Remove project');
  await page.getByText('Project removed. Tracking is off.').waitFor();
  assert.equal(await page.inputValue('#posthog-token'), '');
  assert.deepEqual(sent, []);
});

test('brand picker, backdrop and guided Buffer connection keep the chosen brand', async t => {
  const { page, capture } = await desk(t, { discover: async ({ organizations, token, remoteId }) => {
    if (token !== 'fictional-buffer') throw new Error('Incorrect key');
    if (organizations) return [{ id: 'studio', name: 'Pine Studio' }, { id: 'bay', name: 'Bay Club' }];
    if (remoteId !== 'bay') throw new Error('Incorrect organization');
    return [{ id: 'bay-thread', name: 'Bay weekend', network: 'threads' },
      { id: 'bay-linked', name: 'Bay Club', network: 'linkedin' },
      { id: 'bay-blue', name: '@bay_club', network: 'bluesky' }];
  } });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const submit = () => page.click('#drawer-form button.primary');
  await page.click('#manage-channels');
  await page.click('#add-account');
  await page.waitForSelector('#buffer-key');
  assert.equal(await page.locator('#account-remote-id').count(), 0);
  await page.click('#close-drawer');
  await page.click('#settings');
  await capture('settings');
  await page.mouse.click(20, 200);
  assert.ok(await page.isHidden('#drawer'));
  await page.selectOption('#brand-filter', '@add-brand');
  await page.fill('#settings-brand-name', 'Bay Club');
  page.once('dialog', dialog => dialog.dismiss());
  await page.mouse.click(20, 200);
  assert.equal(await page.inputValue('#settings-brand-name'), 'Bay Club');
  await submit();
  await page.waitForSelector('#drawer', { state: 'hidden' });
  assert.equal(await page.inputValue('#brand-filter'), 'bay-club');
  await page.click('#settings');
  await page.click('[data-edit-brand="bay-club"]');
  await capture('edit-brand');
  await click('Provider guides & FAQs');
  await capture('provider-guide');
  await click('Connect Buffer');
  await capture('buffer-connect');
  await page.fill('#buffer-key', 'fictional-buffer');
  await submit();
  await page.selectOption('#buffer-organization', 'bay');
  assert.equal(await page.inputValue('#buffer-name'), 'Bay Club');
  assert.ok(await page.isHidden('#buffer-name'));
  await page.fill('#buffer-expiry', '2030-06-08');
  await capture('buffer-expiry');
  await submit();
  const assign = id => page.locator('[data-assign-target="' + id + '"]');
  await assign('bay-thread').waitFor();
  const chooser = page.getByLabel('Brand for Threads · Bay weekend');
  assert.equal(await chooser.inputValue(), 'bay-club');
  await assign('bay-thread').click();
  await page.getByText('Threads assigned to Bay Club.').waitFor();
  await page.getByText(/3 available in Buffer · 1 of 3/).waitFor();
  assert.doesNotMatch(await page.innerText('#drawer-object'), /Instagram · Manual|Reddit · Manual/);
  assert.ok(await page.isHidden('[data-account-token]'));
  await capture('channel-assignment');
  await page.setViewportSize({ width: 390, height: 844 });
  await capture('channel-assignment-mobile');
  assert.ok(await page.evaluate(() => document.querySelector('#drawer').scrollWidth <= document.querySelector('#drawer').clientWidth));
  await page.click('#close-drawer');
  await page.click('#manage-channels');
  const suggested = page.getByLabel('Brand for LinkedIn · Bay Club');
  assert.equal(await suggested.inputValue(), 'bay-club');
  await page.getByText('Suggested match').first().scrollIntoViewIfNeeded();
  await page.setViewportSize({ width: 1440, height: 1024 });
  await suggested.scrollIntoViewIfNeeded();
  await capture('brand-suggestion');
  await suggested.selectOption('tide');
  assert.ok(await suggested.locator('..').locator('.match-hint').isHidden());
  await assign('bay-linked').click();
  await page.getByText('LinkedIn assigned to Tide Atlas.').waitFor();
  await assign('bay-blue').click();
  await page.getByText('Bluesky assigned to Bay Club.').waitFor();
  await page.getByText(/3 available in Buffer · 3 of 3/).waitFor();
  await page.getByLabel('Archive destination Bay weekend').click();
  await submit();
  await assign('bay-thread').waitFor();
  await page.click('[data-connection]');
  assert.equal(await page.inputValue('#connection-expiry'), '2030-06-08');
  await capture('connection-settings');
  await page.click('#close-drawer');
  await page.click('#new-idea');
  await page.fill('#idea-title', 'Bay Club weekend');
  await submit();
  await page.click('#single-draft');
  await page.waitForSelector('#draft-channel');
  assert.equal(await page.locator('#draft-channel option').count(), 1);
  assert.match(await page.innerText('#draft-channel'), /Bluesky/);
});

test('team owner assigns an SSO writer and later promotes the same member', async t => {
  const settings = { POSTBOX_OIDC_ISSUER: 'https://identity.example.test/application/o/postbox/',
    POSTBOX_PUBLIC_ORIGIN: 'https://postbox.example.test', POSTBOX_OIDC_CLIENT_ID: 'test-client',
    POSTBOX_OIDC_CLIENT_SECRET: crypto.randomUUID(), POSTBOX_OIDC_DOMAIN: 'example.test',
    POSTBOX_OIDC_GROUP: 'Postbox' };
  for (const [key, value] of Object.entries(settings)) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  }
  const { page, capture } = await desk(t);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.click('#settings');
  await click('Team');
  for (const [role, name] of [['writer', 'Writers'], ['reviewer', 'Review desk']]) {
    await click('New team');
    await page.fill('#team-name', name);
    await page.selectOption('#team-role', role);
    await page.check('#drawer-form input[value="tide"]');
    await click('Create team');
    await page.getByText(name + ' created.', { exact: true }).waitFor();
  }
  await click('Invite editor');
  await page.fill('#invite-email', 'alex@example.test');
  await page.check('#invite-sso');
  await page.fill('#invite-subject', 'example-subject');
  await click('Grant SSO access');
  await page.getByText('alex@example.test', { exact: true }).waitFor();
  assert.match(await page.innerText('.team-member'), /SSO · Writers/);
  await capture('team-writers');
  await click('Change team');
  await page.selectOption('#access-team', { label: 'Review desk' });
  await click('Save access');
  await page.getByText('alex@example.test moved to Review desk.').waitFor();
  assert.match(await page.innerText('.team-member'), /SSO · Review desk/);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.locator('#drawer').evaluate(el => el.scrollWidth <= el.clientWidth));
  await capture('team-move');
  await page.click('#close-drawer');
  await Promise.all([page.waitForResponse('**/auth/logout'), page.click('#sign-out')]);
  const base = new URL(page.url()).origin;
  await page.goto(base + '/?emdash=example-article#sso-error');
  await page.waitForSelector('#use-sso');
  await page.getByText(/Authentik sign-in did not finish/).waitFor();
  assert.equal(new URL(page.url()).hash, '');
  await page.reload();
  await page.waitForSelector('#use-sso');
  await capture('authentik-login');
  await page.route('**/auth/oidc/login*', route => route.fulfill({ status: 200, body: 'Test provider' }));
  const login = page.waitForRequest('**/auth/oidc/login*');
  await click('Sign in with Authentik');
  assert.equal(new URL((await login).url()).search, '?emdash=example-article');
});

test('email sign-in and invited editors share only chosen brands', async t => {
  const { page, capture } = await desk(t);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const submit = () => page.click('#drawer-form button.primary');
  const owner = 'owner@example.test';
  const editor = 'edit@example.test';
  const password = 'fictional long test phrase';
  await page.click('#settings');
  await click('Email & password');
  await page.fill('#login-email', owner);
  await page.fill('#login-current', ownerPassword);
  await page.fill('#login-new', password);
  await page.fill('#login-confirm', password);
  await submit();
  await page.waitForSelector('#drawer', { state: 'hidden' });
  await page.click('#settings');
  await click('Team');
  await click('Invite editor');
  await page.fill('#invite-email', editor);
  await page.check('#drawer-form input[value="tide"]');
  await capture('invite-editor');
  await submit();
  await click('Copy invitation link');
  await page.getByText('Invitation link copied.').waitFor();
  const url = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(url.startsWith(new URL(page.url()).origin + '/#invite='));
  assert.ok(!url.includes(editor));
  await page.getByRole('button', { name: 'Open email draft' }).waitFor();
  await capture('invitation-link');
  await page.click('#close-drawer');
  await Promise.all([page.waitForResponse('**/auth/logout'), page.click('#sign-out')]);
  await page.reload();
  await page.waitForSelector('#use-token');
  assert.equal(await page.locator('#use-invite').count(), 0);
  assert.doesNotMatch(await page.innerText('#signin'), /invitation|join team/i);
  await page.setViewportSize({ width: 390, height: 844 });
  await capture('signin');
  await page.goto(new URL('/#invite=invalid', url).href);
  await page.getByText(/invitation link is incomplete/).waitFor();
  assert.ok(await page.isHidden('#join-guide'));
  await page.goto(url);
  await page.waitForSelector('#join-guide');
  assert.ok(!new URL(page.url()).hash);
  assert.ok(await page.isHidden('#reset-code'));
  await page.fill('#email', editor);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await capture('join-team');
  await page.setViewportSize({ width: 1440, height: 1024 });
  await page.fill('#password', password);
  await page.fill('#password-confirm', password);
  await page.click('#email-form button');
  await page.waitForSelector('#queue .card');
  await page.reload();
  await page.waitForSelector('#queue .card');
  assert.equal(await page.innerText('#brand-filter'), 'Tide Atlas');
  assert.ok(await page.isHidden('#manage-channels'));
  assert.equal(await page.innerText('#identity'), 'Editor');
  await capture('editor-view');
  await Promise.all([page.waitForResponse('**/auth/logout'), page.click('#sign-out')]);
  await page.goto(url);
  await page.waitForSelector('#join-guide');
  await page.fill('#email', editor);
  await page.fill('#password', password);
  await page.fill('#password-confirm', password);
  await page.click('#email-form button');
  await page.getByText(/link expired or was already used/).waitFor();
  await click('Back to sign in');
  assert.ok(await page.isHidden('#password-confirm'));
  await page.fill('#email', owner);
  await page.fill('#password', password);
  await page.click('#email-form button');
  await page.click('#settings');
  await click('Team');
  await page.getByText(editor).waitFor();
  page.once('dialog', dialog => dialog.accept());
  await click('Revoke access');
  await page.getByText(editor).waitFor({ state: 'detached' });
});

test('an emailed invitation opens directly, keeps the code out of requests and leaves password recovery separate', async t => {
  const mail = [];
  const { page, capture } = await desk(t, { mailer: async (email, link, kind) => mail.push({ email, link, kind }) });
  const editor = 'island@example.test';
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.click('#settings');
  await click('Team');
  await click('Invite editor');
  await page.fill('#invite-email', editor);
  await page.check('#drawer-form input[value="fern"]');
  await page.check('#invite-send-email');
  await capture('invite-email');
  await click('Send invitation');
  await page.getByText('Invitation sent to ' + editor + '.').waitFor();
  assert.equal(mail.length, 1);
  const { link, kind } = mail[0];
  assert.equal(kind, 'invite');
  assert.ok(link.startsWith(new URL(page.url()).origin + '/#invite='));
  await page.click('#close-drawer');
  await Promise.all([page.waitForResponse('**/auth/logout'), page.click('#sign-out')]);
  await click('Forgot password?');
  await page.fill('#email', editor);
  await click('Request reset code');
  await page.waitForSelector('#reset-code');
  await page.goto('about:blank');
  let leaked = false;
  const secret = link.split('=')[1];
  page.on('request', req => { if (req.url().includes(secret) || req.headers().referer?.includes(secret)) leaked = true; });
  await page.goto(link);
  await page.waitForSelector('#join-guide');
  assert.equal(new URL(page.url()).hash, '');
  assert.ok(await page.isHidden('#reset-code'));
  await page.fill('#email', editor);
  await page.fill('#password', ownerPassword);
  await page.fill('#password-confirm', ownerPassword);
  await click('Join team');
  await page.waitForSelector('#queue .card');
  assert.equal(await page.innerText('#brand-filter'), 'Fern & Fold');
  assert.equal(leaked, false);
});

test('owner adds a passkey, signs out and verifies with a resident credential', async t => {
  const { page, capture } = await desk(t, { passkey: true });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } });
  await page.click('#secure-account');
  await page.click('[data-security=passkey]');
  await page.fill('#security-password', ownerPassword);
  await page.click('#security-body form button.primary');
  await page.waitForSelector('.recovery-list');
  const code = (await page.innerText('.recovery-list')).split('\n')[0];
  await page.getByText('I saved my codes').click();
  await page.waitForSelector('[data-security=policy]');
  await page.locator('[data-security=sign-out-others]').evaluate(button => button.scrollIntoView({ block: 'center' }));
  await capture('account-security');
  await page.click('[data-security=sign-out-others]');
  await page.fill('#security-password', ownerPassword);
  await page.click('#security-body form button.primary');
  await page.getByText('Security settings saved.').waitFor();
  await page.click('#security-close');
  await page.waitForSelector('#security-nudge', { state: 'hidden' });
  await Promise.all([page.waitForResponse('**/auth/logout'), page.click('#sign-out')]);
  await page.reload();
  await page.waitForSelector('#use-passkey.primary');
  assert.ok(await page.isHidden('#email-form'));
  assert.ok(!await page.isChecked('#remember-device'));
  await page.check('#remember-device');
  await capture('passkey-first');
  await page.setViewportSize({ width: 390, height: 844 });
  await capture('passkey-mobile');
  await page.click('#use-passkey');
  await page.waitForSelector('#queue .card');
  assert.ok(await page.isHidden('#security-nudge'));
  const other = await page.context().newPage();
  other.setDefaultTimeout(8000);
  await other.goto(page.url());
  await other.waitForSelector('#queue .card');
  await Promise.all([other.waitForResponse('**/auth/logout'), other.click('#sign-out')]);
  await page.waitForSelector('#use-passkey.primary');
  await other.close();
  await page.click('#use-email');
  await capture('passkey-email');
  await page.fill('#email', ownerEmail);
  await page.fill('#password', ownerPassword);
  await page.click('#email-form button');
  await page.waitForSelector('#use-code');
  assert.ok(await page.isHidden('#factor'));
  assert.ok(await page.isVisible('#use-passkey.primary'));
  await capture('passkey-fallback');
  await page.click('#use-code');
  await page.fill('#factor', code);
  await page.click('#email-form button');
  await page.waitForSelector('#queue .card');
  assert.ok(await page.evaluate(() => localStorage.getItem('postbox-device') === null));
});

test('a single brief branches into separate brand angles and drafts', async t => {
  const { page, capture } = await desk(t);
  const title = 'The island maker weekend';
  await page.selectOption('#brand-filter', 'tide');
  await page.click('#new-idea');
  assert.ok((await page.locator('#drawer').boundingBox()).width > 1100);
  await page.uncheck('.idea-choice input[value="tide"]');
  assert.ok(await page.isDisabled('.idea-footer button'));
  await page.fill('#idea-title', title);
  await page.fill('#idea-body', 'On 14 June, the first ferry arrives just before the waterfront studios open.\n\nVisitors can meet the printmakers, try a botanical ink workshop and take the last boat home.');
  await page.check('.idea-choice input[value="tide"]');
  await page.check('.idea-choice input[value="fern"]');
  await page.fill('#angle-tide', 'Plan a day trip around the ferry timetable. Include the walk from the pier.');
  await page.fill('#angle-fern', 'Introduce the artists behind the inks and invite readers to the workshop.');
  await page.locator('#idea-title').focus();
  await capture('idea-desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.locator('#drawer').evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.locator('#drawer').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await capture('idea-mobile');
  await page.click('.idea-footer button');
  await page.click('#single-draft');
  await page.waitForSelector('#draft-channel');
  assert.match(await page.innerText('.idea-angle'), /day trip/);
  await page.fill('#draft-text', 'Take the first ferry on 14 June.');
  const fern = page.locator('.idea-versions button').filter({ hasText: 'Fern' });
  page.once('dialog', dialog => dialog.dismiss());
  await fern.click();
  assert.match(await page.inputValue('#draft-text'), /first ferry/);
  page.once('dialog', dialog => dialog.accept());
  await fern.click();
  assert.equal(await page.inputValue('#draft-text'), '');
  assert.match(await page.innerText('.idea-angle'), /artists/);
  await page.setViewportSize({ width: 1440, height: 1024 });
  await page.fill('#draft-text', 'Meet our printmakers on 14 June and mix your own botanical inks.');
  assert.equal(await page.inputValue('#brand-filter'), 'fern');
  await capture('idea-variants');
  const created = page.waitForResponse('**/api/v1/drafts');
  await page.click('#drawer-form button.primary');
  assert.equal((await (await created).json()).draft.brandId, 'fern');
  await page.waitForSelector('[data-action="submit"]');
  await page.click('#close-drawer');
  await page.selectOption('#brand-filter', '@all');
  const card = page.locator('#ideas .card').filter({ hasText: title });
  assert.equal(await card.count(), 1);
  assert.equal(await card.locator('.brand-identity').count(), 2);
  await page.selectOption('#brand-filter', 'tide');
  assert.equal(await card.locator('.brand-identity').count(), 1);
  await card.click();
  await page.click('#single-draft');
  assert.match(await page.innerText('.idea-angle'), /day trip/);
});

test('Buffer Mastodon discovery, brand assignment, instance limits and draft handoff', async t => {
  let delivery;
  const { page, capture } = await desk(t, {
    discover: async ({ organizations }) => organizations ? [{ id: 'bay', name: 'Bay Club' }] :
      [{ id: 'pier', name: '@pier@social.example', network: 'mastodon', limit: 750 }],
    sendBuffer: async ({ channelId, network, limit, text }) => {
      delivery = { channelId, network, limit, text };
      return { status: 'success', id: 'example-pier' };
    },
  });
  const submit = () => page.click('#drawer-form button.primary');
  await page.click('#manage-channels');
  await page.click('#add-account');
  await page.fill('#buffer-key', 'fictional-mastodon-key');
  await submit();
  await page.waitForSelector('#buffer-organization');
  await submit();
  await page.getByLabel('Brand for Mastodon · @pier@social.example').selectOption('tide');
  await page.click('[data-assign-target="pier"]');
  await page.getByText('Mastodon assigned to Tide Atlas.').waitFor();
  const archive = page.getByLabel('Archive destination @pier@social.example');
  assert.ok(await archive.evaluate(button => button.clientHeight < 48));
  await capture('mastodon-assigned');
  await page.click('#close-drawer');
  await page.locator('#ideas .card').filter({ hasText: 'Port Vale' }).click();
  await page.click('#single-draft');
  const option = page.locator('#draft-channel option').filter({ hasText: 'Mastodon' });
  await page.selectOption('#draft-channel', await option.getAttribute('value'));
  const text = 'Walk the cliffs with @pier@social.example this Saturday. Meet at the lighthouse at 9.\n\nRoute and ferry times https://island.example/port-vale/walk';
  await page.fill('#draft-text', text);
  await page.click('.copy-usage summary');
  assert.match(await page.innerText('.copy-usage'), /750 UTF-16 units/);
  assert.match(await page.innerText('#channel-guidance'), /Buffer drafts/);
  await capture('mastodon-buffer');
  const literal = text + '\n\n**Weather permitting**';
  await page.fill('#draft-text', literal);
  await submit();
  for (const name of ['submit', 'approve', 'buffer']) {
    await page.click('[data-action="' + name + '"]');
    if (name === 'buffer') assert.match(await page.innerText('#drawer-form button.primary'), /Send as written/);
    await submit();
    await page.locator('#drawer-form button.primary').waitFor({ state: 'detached' });
  }
  await page.getByText(/Buffer draft ID.*example-pier/).waitFor();
  assert.deepEqual(delivery, { channelId: 'pier', network: 'mastodon', limit: 750, text: literal });
});

test('one main post, scoped brand generation, skipped edits and per-channel revisions', async t => {
  const requests = [];
  const main = 'On 14 June the Port Vale waterfront studios open at 10 am. Take the first ferry and walk from the pier.';
  const first = 'Plan a car-free day in Port Vale on 14 June. Take the first ferry, then walk to the waterfront studios for their 10 am opening.';
  const second = 'Ferry in, wander the studios, sail home. Port Vale opens its waterfront workshops at 10 am on 14 June.';
  const third = 'Save 14 June for Port Vale. First ferry, short walk, open studios at 10 am.';
  const workshop = 'Meet the printmakers on the waterfront. Join us at the Port Vale studios from 10 am on 14 June.';
  const { page, capture } = await desk(t, { inferenceFetch: async (url, options) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
    const prompt = JSON.parse(options.body).messages.find(m => m.role === 'user').content;
    requests.push(prompt);
    const copies = [JSON.stringify({ d1: first, d2: second, d3: third }), workshop,
      JSON.stringify({ d1: 'A day trip by ferry. Port Vale studios open at 10 am on 14 June.' }),
      'Walk the waterfront this Saturday. The studios open at 10 am.', 'Share the pier with a friend.'];
    const content = copies[requests.length - 1];
    return Response.json({ choices: [{ message: { content } }] });
  } });
  const headers = { 'X-Postbox-Session': await page.evaluate(() => sessionStorage.getItem('postbox-session')) };
  const api = new URL(page.url()).origin + '/api/v1/';
  const snapshot = async () => (await page.request.get(api + 'state', { headers })).json();
  for (const network of ['threads', 'bluesky']) {
    const response = await page.request.post(api + 'channels', { headers, data: {
      network, brandId: 'tide', name: network === 'threads' ? 'Weekend tips' : 'Island updates',
    } });
    assert.ok(response.ok(), await response.text());
  }
  await page.selectOption('#brand-filter', 'tide');
  await page.click('#new-idea');
  await page.fill('#idea-title', 'Port Vale open studios');
  await page.fill('#idea-body', main);
  await page.fill('#angle-tide', 'Plan a car-free day trip for first-time visitors.');
  await page.check('.idea-choice input[value=fern]');
  await page.fill('#angle-fern', 'Introduce the printmakers behind the botanical inks.');
  await page.click('.idea-footer button');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.waitForSelector('#main-post');
  assert.equal((await page.locator('#drawer').boundingBox()).width, 1440);
  await capture('shared-setup');
  await click('Use idea brief');
  await page.fill('#variant-1', 'Custom copy');
  await page.fill('#main-post', 'Revised');
  assert.equal(await page.inputValue('#variant-0'), 'Revised');
  assert.equal(await page.inputValue('#variant-1'), 'Custom copy');
  await page.fill('#main-post', main);
  assert.equal(await page.inputValue('#variant-0'), main);
  assert.equal(requests.length, 0);
  page.once('dialog', dialog => dialog.accept());
  await page.locator('.adapt-card').nth(1).getByText('Copy main post').click();
  await click('Set up writing & images');
  await page.click('#inference-add');
  await page.fill('#inference-name', 'Travel writing');
  await page.selectOption('#inference-provider', 'openrouter');
  await page.fill('#inference-key', 'synthetic-profile');
  await page.click('#inference-save');
  await page.waitForSelector('[data-inference-edit]');
  await click('Back to main post');
  assert.equal(await page.inputValue('#main-post'), main);
  assert.equal(await page.inputValue('#variant-3'), main);
  assert.equal(await page.innerText('#adapt-preview'), 'Adapt for 4 channels');
  assert.equal(await page.getByText('Copy of main post').count(), 4);
  await page.fill('#main-post', 'Test automatic updates');
  await page.locator('#main-post').blur();
  assert.equal(await page.inputValue('#variant-0'), 'Test automatic updates');
  assert.equal(requests.length, 0);
  await page.fill('#main-post', main);
  await page.locator('#main-post').blur();
  await capture('shared-compose');
  const initial = (await snapshot()).drafts.length;
  const confirm = () => page.once('dialog', dialog => dialog.accept());
  const idle = () => page.waitForSelector('.adapt[data-busy=false]');
  await page.click('#adapt-preview');
  await idle();
  assert.equal(requests.length, 2);
  assert.ok(requests.every(p => p.includes(main)));
  assert.match(requests[0], /car-free day trip/);
  assert.doesNotMatch(requests[0], /botanical inks|Fern & Fold/);
  assert.match(requests[0], /LinkedIn.*3000.*main website URL/);
  assert.match(requests[0], /Threads.*500.*main website URL/);
  assert.match(requests[0], /Bluesky.*300 graphemes.*3000 UTF-8.*main website URL/);
  assert.match(requests[1], /botanical inks/);
  assert.doesNotMatch(requests[1], /car-free day trip|Bluesky|Threads/);
  assert.equal((await snapshot()).drafts.length, initial);
  assert.equal(await page.inputValue('#variant-3'), workshop);
  await page.locator('.adapt-strip').last().getByText('LinkedIn').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'variant-3');
  await page.locator('#main-post').focus();
  await page.locator('#drawer').evaluate(el => { el.scrollTop = 0; });
  await page.locator('#main-post').blur();
  await capture('shared-review');
  const tide = page.locator('[data-brand="tide"].adapt-brand');
  const toggle = tide.getByRole('switch', { name: /Threads/ });
  await page.fill('#variant-1', 'An unfinished thought for the weekend');
  await page.getByRole('switch', { name: /Select Tide Atlas.*Threads/ }).uncheck();
  assert.equal(await toggle.isChecked(), false);
  await page.fill('#post-angle-0', 'Focus on the ferry crossing.');
  await page.locator('#drawer').evaluate(el => { el.scrollTop = 0; });
  assert.equal(await page.locator('.adapt-card .outdated').count(), 2);
  assert.match(await page.innerText('.adapt-footer'), /1 skipped/);
  await page.locator('#post-angle-0').blur();
  await capture('shared-skipped');
  confirm();
  await page.click('[data-regenerate-brand=tide]');
  await idle();
  assert.equal(requests.length, 3);
  assert.match(requests[2], /Focus on the ferry/);
  assert.doesNotMatch(requests[2], /Threads|botanical inks|unfinished thought/);
  assert.equal(await page.inputValue('#variant-3'), workshop);
  assert.equal(await page.inputValue('#variant-2'), third);
  const blue = tide.locator('.adapt-card').nth(2);
  await blue.getByText('Retry this request').waitFor();
  await page.getByRole('button', { name: 'Retry 1 failed channel' }).waitFor();
  await page.fill('#adjust-2', 'Emphasize the walk');
  confirm();
  await blue.getByText('Regenerate with note').click();
  await idle();
  assert.match(requests[3], /Emphasize the walk/);
  assert.doesNotMatch(requests[3], /LinkedIn|Threads/);
  assert.match(await page.inputValue('#variant-2'), /Walk the waterfront/);
  await blue.getByText('Undo generation').click();
  assert.equal(await page.inputValue('#variant-2'), third);
  await toggle.check();
  assert.equal(await page.inputValue('#variant-1'), 'An unfinished thought for the weekend');
  const thread = tide.locator('.adapt-card').nth(1);
  await page.fill('#adjust-1', 'Invite a friend');
  await page.press('#adjust-1', 'Enter');
  await page.locator('#adjust-1').blur();
  assert.equal(requests.length, 4);
  confirm();
  await thread.getByText('Regenerate with note', { exact: true }).click();
  await idle();
  assert.equal(requests.length, 5);
  assert.match(requests[4], /Invite a friend/);
  assert.doesNotMatch(requests[4], /LinkedIn|Bluesky|Emphasize the walk/);
  assert.equal(await page.inputValue('#variant-2'), third);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.locator('#drawer').evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.locator('.adapt-picker').evaluate(el => el.scrollIntoView({ block: 'center' }));
  await capture('shared-picker');
  await thread.evaluate(el => el.scrollIntoView({block:'center'}));
  await capture('shared-mobile');
  await thread.getByRole('button', { name: /Clear note/ }).click();
  assert.equal(await page.inputValue('#adjust-1'), '');
  page.once('dialog', dialog => dialog.dismiss());
  await page.keyboard.press('Escape');
  await toggle.uncheck();
  await page.selectOption('#adapt-profile', '');
  await page.route('**/api/v1/state', route => route.fulfill({ status: 503, json: { error: { message: 'Offline' } } }), { times: 1 });
  await click('Save 3 drafts');
  await page.getByText(/skipped drafts are still here/).waitFor();
  assert.equal(await page.inputValue('#adapt-profile'), '');
  assert.equal(await page.isVisible('#adapt-preview'), false);
  await capture('shared-retained');
  const saved = (await snapshot()).drafts;
  assert.equal(saved.length, initial + 3);
  assert.ok(saved.some(d => d.text === workshop && d.brandId === 'fern' && d.status === 'draft'));
  assert.ok(saved.some(d => d.text === third && d.brandId === 'tide' && d.status === 'draft'));
  await toggle.check();
  assert.equal(await page.inputValue('#variant-1'), 'Share the pier with a friend.');
  await click('Save 1 draft');
  await page.waitForSelector('#drawer', { state: 'hidden' });
  assert.equal((await snapshot()).drafts.length, initial + 4);
  assert.equal(requests.length, 5);
  await page.locator('#ideas .card').filter({ hasText:'Port Vale open studios' }).first().click();
  await page.click('#single-draft');
  await page.click('#assistant-panel > summary');
  assert.match(await page.inputValue('#assistant-prompt'), /Focus on the ferry crossing/);
  await page.click('#close-drawer');
  // The dialog's asynchronous close handler clears the URL. Let it finish before deep-linking.
  await page.waitForFunction(() => !location.hash && !document.getElementById('drawer').open);
  // Only the second brand changes while the first brand's composer is open.
  const snapshotForPoll = await snapshot();
  const sibling = snapshotForPoll.drafts.find(d => d.brandId === 'fern' && d.text === workshop);
  sibling.status = 'queueing';
  await page.route('**/api/v1/state', route => route.fulfill({ json: snapshotForPoll }));
  const primary = snapshotForPoll.drafts.find(d => d.brandId === 'tide' && d.text === third);
  // Load the fixture once. A hash navigation just before reload can race the current editor.
  await page.evaluate(id => history.replaceState(null, '', '#/ideas/' + id), primary.ideaId);
  await page.reload();
  await page.waitForSelector('.adapt-card:has-text("Queueing in Buffer")');
  sibling.status = 'buffer_queued';
  sibling.version++;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForSelector('.adapt-card:has-text("Queued in Buffer")');
  await page.unroute('**/api/v1/state');
});

test('eight channels show progress, retry only failures and revise a single result', async t => {
  const calls = [];
  const second = Promise.withResolvers();
  const pier = 'Walk down to the pier for the first ferry to Port Vale this Saturday.';
  const revised = 'Start Saturday on the water. Take the first ferry to Port Vale.';
  const { page, capture } = await desk(t, { inferenceFetch: async (url, options) => {
    const prompt = JSON.parse(options.body).messages.at(-1).content;
    calls.push(prompt);
    const index = calls.length;
    if (index === 2) await second.promise;
    if (index === 3) return new Response('private upstream details', { status: 503 });
    const content = [
      JSON.stringify({ d1: pier, d2: 'First ferry, fresh prints. Meet us at the pier on Saturday.', d3: 'Take the scenic route to the print studios this weekend.' }),
      JSON.stringify({ d1: 'Doors open at 10 am.', d3: 'A day on the waterfront.' }),
      null, 'Print studios open at 10 am.', revised, 'First ferry to Port Vale this Saturday.',
    ][index - 1];
    return Response.json({ choices: [{ message: { content } }] });
  } });
  const headers = { 'X-Postbox-Session': await page.evaluate(() => sessionStorage.getItem('postbox-session')) };
  const add = async (path, data) => {
    const res = await page.request.post(new URL(page.url()).origin + '/api/v1/' + path, { headers, data });
    assert.ok(res.ok(), await res.text());
  };
  await add('inference/save', { provider: 'openrouter', name: 'Studio writing', textModel: 'fixture/writer', apiKey: 'synthetic' });
  for (const network of ['threads', 'bluesky', 'instagram', 'facebook_page', 'mastodon', 'email', 'reddit']) {
    await add('channels', { network, brandId: 'tide', name: 'Waterfront weekends · ' + network.replace('_page', '') });
  }
  await page.reload();
  await page.selectOption('#brand-filter', 'tide');
  await page.click('#new-idea');
  await page.fill('#idea-title', 'A day in Port Vale');
  await page.click('.idea-footer button');
  await page.fill('#main-post', 'Take the first ferry to Port Vale this Saturday. The studios open at 10 am.');
  assert.doesNotMatch(await page.innerText('.adapt-lead'), /openrouter\.ai|Charges may apply|request per brand/);
  const cards = page.locator('.adapt-card');
  assert.equal(await cards.count(), 8);
  const idle = () => page.waitForSelector('.adapt[data-busy=false]');
  try {
    await page.click('#adapt-preview');
    await page.getByText(/3 of 8 ready/).waitFor();
    assert.equal(await page.inputValue('#variant-0'), pier);
    assert.equal(await page.locator('.adapt-card .generation-state').allTextContents().then(items => items.join(',')),
      'Ready,Ready,Ready,Writing…,Writing…,Writing…,Waiting,Waiting');
    await cards.nth(0).evaluate(el => el.scrollIntoView({ block: 'start' }));
    await page.locator('#drawer').evaluate(el => { el.scrollTop -= 100; });
    await capture('writing-progress');
  } finally {
    second.resolve();
  }
  await idle();
  assert.equal(calls.length, 3);
  await page.getByRole('button', { name: 'Retry 3 failed channels' }).waitFor();
  assert.match(await cards.nth(4).innerText(), /omitted this draft/);
  assert.match(await cards.nth(6).innerText(), /HTTP 503/);
  assert.doesNotMatch(await page.innerText('#drawer'), /private upstream/);
  await cards.nth(6).locator('.generation-error summary').click();
  assert.match(await cards.nth(6).innerText(), /fixture\/writer/);
  await cards.nth(6).evaluate(el => el.scrollIntoView({ block: 'center' }));
  await capture('writing-errors');
  await page.fill('#variant-6', 'My own email');
  await cards.nth(7).getByRole('switch').uncheck();
  await page.getByRole('button', { name: 'Retry 1 failed channel' }).click();
  await idle();
  assert.equal(calls.length, 4);
  assert.equal(await page.inputValue('#variant-6'), 'My own email');
  assert.equal(await page.inputValue('#variant-7'), '');
  assert.equal(await page.inputValue('#variant-0'), pier);
  assert.equal(await page.inputValue('#variant-4'), 'Print studios open at 10 am.');
  await cards.first().getByRole('button', { name: 'Revise…' }).click();
  const review = page.locator('.rewrite-review[open]');
  const send = async message => {
    await page.fill('#revision-feedback', message);
    await review.getByRole('button', { name: 'Revise with feedback' }).click();
    await review.getByRole('button', { name: 'Use suggestion' }).waitFor();
  };
  await send('Lead with a morning on the water.');
  assert.ok(calls[4].includes(pier));
  assert.match(calls[4], /morning on the water/);
  assert.doesNotMatch(calls[4], /My own email|fresh prints/);
  assert.equal(await page.inputValue('#variant-0'), pier);
  await capture('writing-feedback');
  await send('Shorter please.');
  assert.ok(calls[5].includes(revised));
  assert.doesNotMatch(calls[5], /morning on the water/);
  await review.getByRole('button', { name: 'Use suggestion' }).click();
  await idle();
  assert.equal(await page.inputValue('#variant-0'), 'First ferry to Port Vale this Saturday.');
  await cards.first().getByText('Undo generation').click();
  assert.equal(await page.inputValue('#variant-0'), pier);
  assert.equal(calls.length, 6);

  const ideaUrl = page.url();
  assert.match(ideaUrl, /#\/ideas\/[\da-f-]{36}$/);
  await cards.last().getByRole('switch').check();
  await cards.last().scrollIntoViewIfNeeded();
  assert.equal(await page.innerText('#save-variants'), 'Save 7 drafts');
  await capture('partial-save');
  await page.click('#save-variants');
  await page.waitForSelector('.adapt-card.is-saved #variant-0');
  assert.equal(await page.inputValue('#variant-0'), pier);
  assert.equal(await page.isDisabled('#save-variants'), true);
  assert.equal(await page.isEditable('#variant-7'), true);
  await page.addInitScript(() => {
    window.sawLogin = false;
    new MutationObserver(() => {
      if (document.querySelector('#signin:not([hidden])')) window.sawLogin = true;
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  });
  await page.reload();
  await page.waitForSelector('.adapt-card.is-saved #variant-0');
  assert.equal(await page.evaluate(() => window.sawLogin), false);
  assert.equal(await page.inputValue('#variant-0'), pier);
  assert.equal(await page.inputValue('#variant-6'), 'My own email');
  await cards.first().evaluate(el => el.scrollIntoView({ block: 'center' }));
  await capture('saved-idea');
  await cards.first().locator('.saved-draft-link').click();
  assert.match(page.url(), /#\/drafts\/[\da-f-]{36}$/);
  await page.reload();
  await page.click('[data-action="edit"]');
  assert.equal(await page.inputValue('#edit-text'), pier);
  await page.goBack();
  await page.waitForSelector('.adapt-card.is-saved #variant-0');
  assert.equal(page.url(), ideaUrl);
  await page.fill('#variant-7', 'Last one');
  assert.equal(await page.innerText('#save-variants'), 'Save 1 draft');
  await page.click('#save-variants');
  await page.waitForSelector('#drawer', { state: 'hidden' });
  await page.goto(ideaUrl);
  await page.waitForSelector('.adapt-card.is-saved #variant-7');
  assert.equal(await cards.locator('.saved-draft-link').count(), 8);
  await page.fill('#variant-0', 'Morning ferry');
  await page.fill('#variant-1', 'Weekend ferry');
  assert.equal(await page.innerText('#save-variants'), 'Update 2 drafts');
  await page.click('#save-variants');
  await page.getByText('2 drafts updated', { exact: true }).waitFor();
  await page.reload();
  assert.equal(await page.inputValue('#variant-0'), 'Morning ferry');
  assert.equal(await page.inputValue('#variant-1'), 'Weekend ferry');
  assert.equal(await cards.locator('.saved-draft-link').count(), 8);
  await cards.first().getByText('Create another draft').click();
  assert.equal(await page.isEditable('#variant-0'), true);
  assert.equal(await page.innerText('#save-variants'), 'Save 1 draft');
});

test('preview a rewrite of a brief or shared main post before applying it', async t => {
  const prompts = [];
  const title = 'The last ferry home';
  const rough = 'last ferry from Port Vale now 8 pm on Saturdays. bring a jacket';
  const brief = 'Saturday’s last ferry leaves Port Vale at 8 pm. Remind passengers to bring a jacket.';
  const main = 'Stay for sunset in Port Vale. The last ferry now leaves at 8 pm on Saturdays. Bring a jacket for the ride home.';
  const fresh = 'Want to stay for sunset? Catch the last ferry out of Port Vale at 8 pm on Saturdays. Pack a jacket for the crossing.';
  const { page, capture } = await desk(t, { inferenceFetch: async (url, options) => {
    const request = JSON.parse(options.body);
    prompts.push(request.messages.at(-1).content);
    const content = [brief, brief, main, fresh, fresh][prompts.length - 1];
    if (!content) return new Response(null, { status: 503 });
    return Response.json({ choices: [{ message: { content } }] });
  } });
  const headers = { 'X-Postbox-Session': await page.evaluate(() => sessionStorage.getItem('postbox-session')) };
  const api = new URL(page.url()).origin + '/api/v1/';
  const saved = async () => (await (await page.request.get(api + 'state', { headers })).json()).ideas.find(i => i.title === title);
  for (const name of ['Studio', 'Travel writing']) {
    assert.ok((await page.request.post(api + 'inference/save', { headers, data: {
      provider: 'openrouter', name, textModel: 'fixture/writer', apiKey: 'synthetic-profile',
    } })).ok());
  }
  await page.reload();
  await page.selectOption('#brand-filter', 'tide');
  await page.click('#new-idea');
  await page.selectOption('#idea-profile', { label: 'Travel writing · fixture/writer' });
  const profile = await page.inputValue('#idea-profile');
  assert.ok(await page.isDisabled('#idea-body-tidy'));
  await page.fill('#idea-title', title);
  await page.fill('#idea-body', rough);
  await page.check('.idea-choice input[value=fern]');
  await page.fill('#angle-tide', 'Keep the focus on the sunset.');
  assert.equal(prompts.length, 0);
  await capture('rewrite-idea');
  const review = page.locator('.rewrite-review[open]');
  const use = () => review.getByRole('button', { name: 'Use suggestion' }).click();
  await page.click('#idea-body-tidy');
  await review.getByRole('button', { name: 'Use suggestion' }).waitFor();
  assert.ok(await page.isDisabled('.idea-footer button'));
  assert.equal(await page.inputValue('#idea-body'), rough);
  assert.match(prompts[0], /Tidy the idea brief.*planning notes/s);
  assert.ok(prompts[0].includes(rough));
  await use();
  await page.click('.idea-footer button');
  await page.waitForSelector('#main-post');
  assert.equal(await page.inputValue('#adapt-profile'), profile);
  assert.equal((await saved()).body, brief);
  const height = () => page.locator('#main-post').evaluate(el => el.clientHeight);
  const initialHeight = await height();
  assert.ok(initialHeight >= 190);
  await page.fill('#main-post', 'Sailing notes\n'.repeat(19));
  assert.ok(await height() > initialHeight);
  await page.fill('#main-post', '');
  await page.click('.original-idea summary');
  await page.click('#edit-idea-brief-generate');
  await review.getByRole('button', { name: 'Use suggestion' }).waitFor();
  await page.keyboard.press('Escape');
  await page.waitForSelector('.adapt-lead:not([inert])');
  await page.click('.original-idea summary');
  await page.click('#main-post-generate');
  await use();
  await page.waitForSelector('.adapt-lead:not([inert])');
  assert.ok(prompts[2].includes(brief));
  assert.equal(await page.inputValue('#main-post'), main);
  await page.fill('#variant-0', 'My independent edit');
  await page.fill('#brand-post-0', 'My brand version');
  await page.locator('#drawer').evaluate(el => { el.scrollTop = 0; });
  await capture('rewrite-main');
  await page.click('#main-post-generate');
  await review.getByRole('button', { name: 'Use suggestion' }).waitFor();
  assert.match(prompts[3], /fresh shared main post/);
  assert.ok(prompts[3].includes(main));
  assert.ok(!prompts[3].includes(brief));
  assert.ok(await page.isDisabled('#save-idea'));
  assert.ok(!(await saved()).mainPost);
  await capture('rewrite-preview');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await review.evaluate(el => el.scrollWidth <= el.clientWidth));
  await capture('rewrite-mobile');
  await review.getByRole('button', { name: 'Keep original' }).click();
  await page.waitForSelector('.adapt-lead:not([inert])');
  assert.equal(await page.inputValue('#main-post'), main);
  await page.click('#main-post-tidy');
  await use();
  await page.waitForSelector('.adapt-lead:not([inert])');
  assert.match(prompts[4], /Tidy the shared main post/);
  assert.equal(await page.inputValue('#main-post'), fresh);
  assert.equal(await page.inputValue('#brand-post-0'), 'My brand version');
  assert.equal(await page.inputValue('#variant-0'), 'My independent edit');
  await page.click('#main-post-generate');
  await review.getByText(/HTTP 503/).waitFor();
  await review.getByRole('button', { name: 'Keep original' }).click();
  await page.waitForSelector('.adapt-lead:not([inert])');
  assert.equal(await page.inputValue('#main-post'), fresh);
  assert.equal(prompts.length, 6);
  for (const p of prompts) assert.doesNotMatch(p, /focus on the sunset|My independent edit|My brand version/);
  await page.click('#save-idea');
  await page.getByText('Idea saved', { exact: true }).waitFor();
  assert.equal((await saved()).mainPost, fresh);
});

test('edit a shared idea and generate a separate editable main post for each brand', async t => {
  const prompts = [];
  const ferry = 'Spend Saturday by the water. Take the ferry to Port Vale and walk from the pier to the print studios, open from 10 am.';
  const flowers = 'Our printmakers are opening their doors on Saturday. Join us in Port Vale at 10 am to see how flowers become ink.';
  const { page, capture } = await desk(t, { inferenceFetch: async (url, options) => {
    const prompt = JSON.parse(options.body).messages.at(-1).content;
    prompts.push(prompt);
    if (prompts.length === 3) return new Response(null, { status: 503 });
    const content = [ferry, flowers, null, 'Sail to Port Vale.', 'Come see our prints.'][prompts.length - 1];
    return Response.json({ choices: [{ message: { content } }] });
  } });
  const api = new URL(page.url()).origin + '/api/v1/';
  const headers = { 'X-Postbox-Session': await page.evaluate(() => sessionStorage.getItem('postbox-session')) };
  const response = await page.request.post(api + 'inference/save', { headers, data: {
    provider: 'openrouter', name: 'Studio writing', textModel: 'fixture/writer', apiKey: 'synthetic-profile',
  } });
  assert.ok(response.ok());
  await page.selectOption('#brand-filter', 'tide');
  await page.click('#new-idea');
  await page.fill('#idea-title', 'First idea');
  await page.check('.idea-choice input[value=fern]');
  await page.click('.idea-footer button');
  await page.click('.original-idea summary');
  const title = 'Saturday at the Port Vale print studios';
  await page.fill('#edit-idea-title', title);
  await page.fill('#edit-idea-brief', 'The waterfront studios open Saturday at 10 am. The ferry stops at the pier nearby.');
  await page.fill('#post-angle-0', 'A car-free day trip for visitors.');
  await page.fill('#post-angle-1', 'Introduce the artists who make botanical inks.');
  assert.equal(prompts.length, 0);
  await page.click('#generate-brand-posts');
  await page.waitForSelector('#save-idea:enabled');
  assert.equal(prompts.length, 2);
  assert.ok(prompts.every(p => p.includes(title) && p.includes('waterfront studios')));
  assert.match(prompts[0], /car-free/);
  assert.match(prompts[0], /follow us.*introducing another brand/);
  assert.doesNotMatch(prompts[0], /botanical|Fern & Fold/);
  assert.match(prompts[1], /botanical/);
  assert.doesNotMatch(prompts[1], /car-free|Tide Atlas/);
  assert.equal(await page.inputValue('#brand-post-0'), ferry);
  assert.equal(await page.inputValue('#brand-post-1'), flowers);
  await page.click('#save-idea');
  await page.getByText('Idea saved', { exact: true }).waitFor();
  await page.locator('#drawer').evaluate(el => { el.scrollTop = 0; });
  await capture('edit-idea');
  await page.click('#close-drawer');
  await page.waitForSelector('#drawer-form form', { state: 'detached' });
  await page.reload();
  await page.waitForSelector('#new-idea:enabled');
  await page.selectOption('#brand-filter', 'tide');
  await page.locator('#ideas .card').filter({ hasText: title }).click();
  assert.equal(await page.inputValue('#post-angle-0'), 'A car-free day trip for visitors.');
  assert.equal(await page.inputValue('#brand-post-1'), flowers);
  await capture('brand-posts');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.brand-post').first().evaluate(el => el.scrollIntoView({ block: 'center' }));
  assert.ok(await page.locator('#drawer').evaluate(el => el.scrollWidth <= el.clientWidth));
  await capture('brand-posts-mobile');
  page.once('dialog', dialog => dialog.accept());
  await page.click('[data-generate-post=tide]');
  await page.waitForSelector('.adapt[data-busy=false]');
  assert.equal(await page.inputValue('#brand-post-0'), ferry);
  assert.equal(prompts.length, 3);
  await page.getByRole('button', { name: 'Retry 1 failed brand' }).waitFor();
  await page.fill('#brand-post-0', 'Bring a bike. ' + ferry);
  assert.equal(await page.getByRole('button', { name: 'Retry 1 failed brand' }).count(), 0);
  await page.click('#adapt-preview');
  await page.waitForSelector('#save-variants:enabled');
  assert.equal(prompts.length, 5);
  assert.match(prompts[3], /Bring a bike/);
  assert.doesNotMatch(prompts[3], /printmakers/);
  assert.match(prompts[4], /printmakers/);
  assert.doesNotMatch(prompts[4], /Bring a bike/);
  await page.click('#save-variants');
  await page.waitForSelector('#drawer', { state: 'hidden' });
  await page.locator('#queue .card').filter({ hasText: title }).first().click();
  await page.click('#open-idea');
  assert.equal(await page.inputValue('#brand-post-0'), 'Bring a bike. ' + ferry);
  assert.equal(await page.inputValue('#variant-0'), 'Sail to Port Vale.');
  assert.equal(await page.isEditable('#variant-0'), true);
  for (const card of await page.locator('.adapt-card').all()) {
    await card.getByText('Create another draft').click();
    await card.locator('textarea').fill('');
  }

  // Hold one response while the user types into the active card and a queued brand.
  const idle = () => page.waitForSelector('.adapt[data-busy=false]');
  const requests = [];
  let release;
  await page.route('**/api/v1/inference/generate', async route => {
    requests.push(route.request().postDataJSON());
    await new Promise(resolve => { release = resolve; });
    await route.fulfill({ json: { text: 'Late result' } });
  });
  async function begin(selector, confirm = true) {
    release = null;
    if (confirm) page.once('dialog', dlg => dlg.accept());
    const started = page.waitForRequest('**/api/v1/inference/generate');
    await page.click(selector);
    await started;
    await page.waitForSelector('.adapt[data-busy=true]');
    assert.ok(await page.isDisabled('#main-post-tidy'));
    assert.ok(await page.isDisabled('#save-idea'));
  }
  await page.setViewportSize({ width: 1440, height: 1024 });
  await begin('#generate-brand-posts');
  await page.fill('#brand-post-0', 'Catch the ferry to Port Vale this Saturday. Bring a bike and ride down to the studios.');
  await page.fill('#post-angle-1', 'A new angle about printmaking.');
  await page.locator('#drawer').evaluate(el => { el.scrollTop = 0; });
  await capture('brand-writing');
  release();
  await idle();
  assert.equal(requests.length, 1);
  assert.match(await page.inputValue('#brand-post-0'), /Bring a bike and ride/);
  assert.equal(await page.inputValue('#brand-post-1'), flowers);
  assert.match(await page.innerText('.idea-feedback'), /Kept your edits/);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'post-angle-1');
  await begin('#adapt-preview', false);
  await page.fill('#variant-0', 'An edit to the first channel.');
  await page.fill('#adjust-1', 'Private note after the click.');
  release();
  await idle();
  assert.equal(requests.length, 2);
  assert.equal(await page.inputValue('#variant-0'), 'An edit to the first channel.');
  assert.equal(await page.inputValue('#variant-1'), '');
  await begin('#generate-brand-posts');
  await page.fill('#main-post', 'A revised shared post.');
  await page.getByRole('button', { name: 'Stop generating' }).click();
  await idle();
  release();
  assert.equal(requests.length, 3);
  assert.match(await page.innerText('.idea-feedback'), /Stopped/);
  assert.equal(await page.inputValue('#main-post'), 'A revised shared post.');
  assert.ok(await page.isEnabled('#save-idea'));
});

test('Facebook Page mentions use one opt-in scan and require a choice at Buffer handoff', async t => {
  const sends = [];
  let scans = 0, facebookAvailable = true;
  const { page, capture } = await desk(t, {
    discover: async ({ reportIssue, remoteId }) => {
      if (remoteId === 'garden') return [{ network: 'facebook_page', id: 'fern-page', name: 'Fern & Fold' },
        { network: 'facebook_page', id: 'prints', name: 'Print shop' }];
      if (!facebookAvailable) reportIssue('ferry', 'disconnected');
      return [{ network: 'facebook_page', id: 'ferry', name: 'Tide Atlas' },
        { network: 'linkedin', id: 'studio', name: 'Ferry Studio' }].filter(t => facebookAvailable || t.id !== 'ferry');
    },
    lookupPages: async ({ network, channelId }) => {
      scans++;
      if (channelId === 'prints') return [{ id: '105', name: 'Island Arts' }];
      if (network === 'linkedin') return [{ id: '800', name: 'Port Vale Prints', vanityName: 'port-vale-prints' }];
      return [{ id: '101', name: 'Port Vale Studios' }, { id: '102', name: 'Fern & Fold' }];
    },
    sendBuffer: async payload => { sends.push(payload); return { status: 'success', id: 'example-247' }; },
  });
  const headers = { 'X-Postbox-Session': await page.evaluate(() => sessionStorage.getItem('postbox-session')) };
  const post = async (route, data) => {
    const response = await page.request.post(new URL(page.url()).origin + '/api/v1/' + route, { headers, data });
    assert.ok(response.ok(), await response.text());
    return response.json();
  };
  await post('accounts', { id: 'port', name: 'Harbour', provider: 'buffer', plan: 'free', remoteId: 'org' });
  await post('accounts/port/token', { token: 'mock-page-key' });
  await post('accounts/port/discover', {});
  await post('channels', { brandId: 'tide', name: 'Tide Atlas', network: 'facebook_page', accountId: 'port', targetId: 'ferry' });
  await page.click('#refresh');
  await page.locator('#ideas .card').filter({ hasText: 'Fare alert' }).click();
  await page.click('#single-draft');
  const option = page.locator('#draft-channel option').filter({ hasText: 'Facebook Pages' });
  await page.selectOption('#draft-channel', await option.getAttribute('value'));
  await page.fill('#draft-text', 'Meet @Port Vale Studios and ');
  await page.click('.page-picker summary');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.waitForSelector('.page-tags .actions button');
  assert.equal(scans, 0);
  await click('Scan once');
  await page.waitForSelector('.page-option');
  assert.equal(scans, 1);
  await capture('page-scan');
  await page.click('.manage-pages summary');
  await click('Enable daily refresh');
  await page.getByText('Refreshes at most once a day when used.').waitFor();
  await click('Disable daily refresh');
  await page.getByText('Automatic refresh is off.').waitFor();
  await click('Fern & Fold');
  assert.equal(await page.inputValue('#draft-text'), 'Meet @Port Vale Studios and @Fern & Fold');
  const marks = page.locator('.mention-highlights mark');
  assert.deepEqual(await marks.allTextContents(), ['@Fern & Fold']);
  await page.getByText('Facebook Page selected for Buffer').waitFor();
  await page.fill('#draft-text', 'Meet @Port Vale Studios and @Fern & Fold' + '\nMore travel tips 🚢'.repeat(18) + '\n');
  await page.locator('#draft-text').evaluate(input => { input.scrollTop = input.scrollHeight; });
  await page.waitForFunction(() => {
    const input = document.querySelector('#draft-text');
    return input.scrollTop > 0 && document.querySelector('.mention-highlights').scrollTop === input.scrollTop;
  });
  await page.fill('#draft-text', 'Meet @Port Vale Studios and @Fern & Fold at the pier this Saturday.');
  const confirm = () => page.click('#drawer-form button.primary');
  await confirm();
  await page.locator('#open-idea').waitFor();
  facebookAvailable = false;
  await post('accounts/port/discover', {});
  await page.reload();
  await page.locator('#drawer-object .buffer-alert').getByText('Disconnected').waitFor();
  await page.click('#close-drawer');
  const alerts = page.locator('#buffer-alerts');
  assert.match(await alerts.innerText(), /Tide Atlas · Facebook Pages/);
  assert.equal(await alerts.locator('a').getAttribute('href'), 'https://publish.buffer.com/settings/channels');
  await capture('buffer-alert');
  await page.setViewportSize({ width: 390, height: 844 });
  await alerts.scrollIntoViewIfNeeded();
  assert.ok(await alerts.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.ok(await alerts.evaluate(el => el.getBoundingClientRect().bottom <=
    document.getElementById('reminders').getBoundingClientRect().top));
  await capture('buffer-alert-mobile');
  await page.setViewportSize({ width: 1440, height: 1024 });
  await page.click('#manage-channels');
  await page.locator('.account-alerts .buffer-alert').getByText('Disconnected').waitFor();
  await capture('buffer-account-alert');
  await page.click('#close-drawer');
  await page.selectOption('#brand-filter', 'fern');
  assert.equal(await alerts.isVisible(), false);
  await page.selectOption('#brand-filter', 'tide');
  facebookAvailable = true;
  await alerts.getByText('Recheck Buffer').click();
  await alerts.waitFor({ state: 'hidden' });
  assert.equal(scans, 1);
  facebookAvailable = false;
  await post('accounts/port/discover', {});
  await page.click('#refresh');
  await alerts.waitFor();
  await page.locator('#ideas .card').filter({ hasText: 'Fare alert' }).click();
  const facebook = page.locator('.adapt-card').filter({ hasText: 'Facebook Pages' });
  await facebook.locator('.mention-warning').waitFor();
  const pending = 'Meet @Port Vale Studios and @Fern & Fold at the pier this Saturday. Bring a friend!';
  await facebook.locator('textarea').fill(pending);
  await facebook.locator('.page-picker summary').click();
  await facebook.getByRole('button', { name: 'Port Vale Studios', exact: true }).waitFor();
  await facebook.getByText('Recheck Buffer').click();
  await facebook.getByText(/Still unavailable/).waitFor();
  await facebook.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await capture('offline-page-tags');
  facebookAvailable = true;
  await facebook.getByText('Recheck Buffer').click();
  await facebook.getByText('Buffer channel reconnected.').waitFor();
  assert.equal(await facebook.locator('.mention-warning').isVisible(), false);
  assert.equal(await facebook.locator('textarea').inputValue(), pending);
  assert.equal(scans, 1);
  await facebook.getByText('Cancel edits').click();
  await facebook.locator('.saved-draft-link').click();
  for (const action of ['submit', 'approve']) {
    await page.click('[data-action="' + action + '"]');
    await confirm();
    await page.locator('#drawer-form button.primary').waitFor({ state: 'detached' });
  }
  await page.click('[data-action="buffer"]');
  await page.waitForSelector('.page-option input');
  assert.equal(await page.locator('.page-option input:checked').count(), 1);
  await page.locator('.page-option input').first().check();
  await page.locator('.page-option input').last().check();
  await page.locator('#drawer-form button.primary').scrollIntoViewIfNeeded();
  await capture('facebook-mentions');
  await page.locator('.page-option input').last().uncheck();
  await confirm();
  await page.getByText(/Buffer draft ID.*example-247/).waitFor();
  assert.equal(scans, 1);
  assert.equal(sends.length, 1);
  assert.equal(sends[0].text, 'Meet Port Vale Studios and @Fern & Fold at the pier this Saturday.');
  assert.deepEqual(sends[0].annotations.map(a => a.content), ['101']);

  await post('channels', { brandId: 'tide', name: 'Ferry Studio', network: 'linkedin', accountId: 'port', targetId: 'studio' });
  await page.click('#close-drawer');
  await page.click('#refresh');
  await page.locator('#ideas .card').filter({ hasText: 'Fare alert' }).click();
  const studio = page.locator('.adapt-card').filter({ hasText: 'Ferry Studio' });
  await studio.locator('textarea').fill('See the latest from ');
  await page.keyboard.type('@');
  await studio.locator('.page-picker[open] .page-tags .actions button').waitFor();
  assert.equal(scans, 1);
  assert.doesNotMatch(await studio.innerText(), /Port Vale Studios/);
  await click('Scan once');
  await click('Port Vale Prints');
  assert.equal(await studio.locator('textarea').inputValue(), 'See the latest from @Port Vale Prints');
  await studio.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await studio.locator('.mention-chips button').waitFor();
  const url = page.url();
  await page.click('#save-variants');
  await studio.locator('.saved-draft-link').waitFor();
  assert.equal(page.url(), url);
  await page.reload();
  await studio.locator('.mention-chips button').waitFor();
  const copy = studio.locator('textarea');
  const selected = studio.locator('.mention-highlights mark');
  assert.deepEqual(await selected.allTextContents(), ['@Port Vale Prints']);
  const sentCard = page.locator('.adapt-card').filter({ hasText: 'Already sent to Buffer' });
  assert.equal(await sentCard.locator('textarea').isEditable(), false);
  await studio.locator('.mention-chips button').click();
  assert.equal(await selected.count(), 0);
  assert.equal(await copy.inputValue(), 'See the latest from @Port Vale Prints');
  await studio.getByText('Cancel edits').click();
  assert.equal(await selected.count(), 1);
  assert.equal(await studio.locator('.mention-chips button').count(), 1);
  assert.ok(await copy.isEditable());
  const snapshot = async () => (await (await page.request.get(new URL('/api/v1/state', url).href, { headers })).json()).drafts;
  const before = await snapshot();
  const saved = before.find(d => d.text === 'See the latest from @Port Vale Prints');
  assert.deepEqual(saved.mentions, [{ id: '800', name: 'Port Vale Prints', start: 20 }]);
  await copy.fill('Our ferry guide features ');
  assert.equal(await selected.count(), 0);
  assert.equal(await studio.locator('.mention-chips button').count(), 0);
  await page.keyboard.type('@por');
  await studio.getByRole('button', { name: 'Port Vale Prints', exact: true }).waitFor();
  await studio.getByText('Scan for more Pages').waitFor();
  await page.keyboard.press('ArrowDown');
  await studio.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await capture('mention-dropdown');
  await page.setViewportSize({ width: 390, height: 844 });
  await studio.locator('.page-picker').evaluate(el => el.scrollIntoView({ block: 'center' }));
  assert.ok(await page.locator('#drawer').evaluate(el => el.scrollWidth <= el.clientWidth));
  await capture('mention-mobile');
  await page.setViewportSize({ width: 1440, height: 1024 });
  await page.keyboard.press('Enter');
  await studio.locator('.mention-chips button').waitFor();
  assert.equal(await copy.inputValue(), 'Our ferry guide features @Port Vale Prints');
  await page.keyboard.type(' this Saturday.');
  const savedText = await copy.inputValue();
  await copy.fill(savedText + '\n\nFind more from Port Vale Prints at the pier.');
  assert.deepEqual(await selected.allTextContents(), ['@Port Vale Prints']);
  await studio.getByText('LinkedIn company Page selected for Buffer').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await studio.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await capture('inline-tag-mobile');
  await page.setViewportSize({ width: 1440, height: 1024 });
  await studio.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await capture('inline-draft');
  await copy.fill(savedText);
  await studio.getByText('Save changes', { exact: true }).click();
  await page.getByText('Draft updated', { exact: true }).waitFor();
  await page.reload();
  await studio.locator('.mention-chips button').waitFor();
  const after = await snapshot();
  assert.equal(after.length, before.length);
  const updated = after.find(d => d.id === saved.id);
  assert.equal(updated.version, saved.version + 1);
  assert.equal(updated.text, 'Our ferry guide features @Port Vale Prints this Saturday.');
  assert.equal(updated.mentions[0].start, 25);
  await studio.locator('.saved-draft-link').click();
  await page.click('[data-action="edit"]');
  assert.deepEqual(await marks.allTextContents(), ['@Port Vale Prints']);
  await page.locator('#edit-text').press('Home');
  await page.keyboard.insertText('⛴️ ');
  assert.deepEqual(await marks.allTextContents(), ['@Port Vale Prints']);
  await page.locator('#edit-text').press('Control+z');
  assert.equal(await page.inputValue('#edit-text'), updated.text);
  assert.deepEqual(await marks.allTextContents(), ['@Port Vale Prints']);
  for (const action of ['submit', 'approve']) {
    await page.click('[data-action="' + action + '"]');
    await confirm();
    await page.locator('#drawer-form button.primary').waitFor({ state: 'detached' });
  }
  await page.click('#open-idea');
  await copy.fill('Temporary edit while approved');
  page.once('dialog', dialog => dialog.dismiss());
  await studio.getByText('Save changes', { exact: true }).click();
  assert.equal((await snapshot()).find(d => d.id === saved.id).status, 'approved');
  await studio.getByText('Cancel edits').click();
  await studio.locator('.saved-draft-link').click();
  await page.click('[data-action="buffer"]');
  await page.waitForSelector('.page-option input:checked');
  assert.equal(await page.innerText('.page-preview mark'), 'Port Vale Prints');
  await page.locator('#drawer-form button.primary').scrollIntoViewIfNeeded();
  await capture('mention-review');
  await confirm();
  await page.getByText(/Buffer draft ID.*example-247/).waitFor();
  assert.deepEqual(sends[1].annotations.map(a => a.content), ['800']);
  assert.equal(scans, 2);

  await page.click('#close-drawer');
  await post('accounts', { id: 'garden', name: 'Garden', provider: 'buffer', plan: 'free', remoteId: 'garden' });
  await post('accounts/garden/token', { token: 'mock-other-key' });
  await post('accounts/garden/discover', {});
  await post('channels', { brandId: 'fern', name: 'Fern & Fold', network: 'facebook_page', accountId: 'garden', targetId: 'fern-page' });
  await post('channels', { brandId: 'fern', name: 'Print shop', network: 'facebook_page', accountId: 'garden', targetId: 'prints' });
  await post('ideas', { brandId: 'fern', title: 'Printmaking on the pier' });
  await page.click('#refresh');
  await page.selectOption('#brand-filter', 'fern');
  await page.locator('#ideas .card').filter({ hasText: 'Printmaking on the pier' }).click();
  const garden = page.locator('.adapt-card').filter({ hasText: 'Fern & Fold · Buffer' });
  await garden.locator('textarea').fill('Join us for a weekend of printmaking with ');
  await page.keyboard.type('@port');
  await garden.getByText('Facebook Pages · All brands').waitFor();
  const reused = garden.getByRole('button', { name: 'Port Vale Studios', exact: true });
  await reused.waitFor();
  assert.doesNotMatch(await garden.innerText(), /Port Vale Prints/);
  await garden.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await capture('shared-facebook-pages');
  await reused.click();
  assert.equal(await garden.locator('.mention-highlights mark').innerText(), '@Port Vale Studios');
  assert.equal(scans, 2);
  const prints = page.locator('.adapt-card').filter({ hasText: 'Print shop' });
  await prints.locator('.page-picker summary').click();
  await prints.getByText('Scan for more Pages').click();
  await prints.getByText('Island Arts').waitFor();
  await garden.locator('.page-picker > summary').click();
  await garden.getByText('Island Arts').waitFor();
  assert.equal(scans, 3);
});

test('owner reviews saved posts across brands and explicitly queues selected Buffer channels only', async t => {
  const old = process.env.POSTBOX_ENABLE_BUFFER_QUEUE;
  t.after(() => {
    if (old === undefined) delete process.env.POSTBOX_ENABLE_BUFFER_QUEUE;
    else process.env.POSTBOX_ENABLE_BUFFER_QUEUE = old;
  });
  process.env.POSTBOX_ENABLE_BUFFER_QUEUE = '0';
  const sent = [];
  const targets = [
    ['tide', 'facebook_page', 'Tide Atlas', 'Sailing with @Island Arts this Saturday. Join our sunrise print walk along the harbour.'],
    ['tide', 'threads', 'tideatlas', 'First ferry at 7. Bring a sketchbook and meet us by the blue kiosk. Who’s coming?'],
    ['fern', 'linkedin', 'Fern & Fold', 'We’re bringing our print workshop to the waterfront. Meet the artists behind this year’s coastal series.'],
    ['fern', 'bluesky', 'fern.example', 'One ferry, two inks and a morning by the water. See you on the pier!'],
  ];
  let blueskyStatus = 'scheduled', blueskyId;
  const { page, capture, now, checkPublications } = await desk(t, {
    discover: async () => targets.map(([, network, name]) => ({ network, name, id: network })),
    getBufferStatus: async ({ channelId }) => channelId === 'bluesky' ? { status: blueskyStatus } : {
      status: 'sent', sentAt: '2030-06-05T18:00:20Z',
      externalLink: channelId === 'linkedin' ? 'https://www.linkedin.com/feed/update/urn:li:share:123/' : 'https://www.facebook.com/permalink.php?story_fbid=456&id=123&utm_source=fixture',
    },
    lookupPages: async () => [{ id: '121', name: 'Island Arts' }],
    queueBuffer: async delivery => {
      sent.push(delivery);
      if (delivery.network === 'threads') return { status: 'uncertain' };
      return { status: 'queued', id: 'test-' + delivery.network, dueAt: '2030-06-05T18:00:00.000Z' };
    },
  });
  const headers = { 'X-Postbox-Session': await page.evaluate(() => sessionStorage.getItem('postbox-session')) };
  const post = async (route, data) => {
    const response = await page.request.post(new URL('/api/v1/' + route, page.url()).href, { headers, data });
    assert.ok(response.ok(), await response.text());
    return response.json();
  };
  const { ideas } = await post('ideas', { title: 'Printmaking by the harbour', variants: [{ brandId: 'tide' }, { brandId: 'fern' }] });
  await post('accounts', { id: 'studio', name: 'Harbour Studio', provider: 'buffer', plan: 'paid', remoteId: 'org' });
  await post('accounts/studio/token', { token: 'fixture-only' });
  await post('accounts/studio/discover', {});
  for (const [brandId, network, name, text] of targets) {
    const { channel } = await post('channels', { brandId, network, accountId: 'studio', name, targetId: network });
    let mentions;
    if (network === 'facebook_page') {
      await post('facebook-pages', { brandId, channel: channel.id, mode: 'scan' });
      mentions = [{ id: '121', name: 'Island Arts', start: text.indexOf('@') }];
    }
    const { draft } = await post('drafts', { ideaId: ideas.find(i => i.brandId === brandId).id, channel: channel.id, text, mentions });
    if (network === 'bluesky') blueskyId = draft.id;
  }
  await page.evaluate(id => history.replaceState(null, '', '#/ideas/' + id), ideas[0].id);
  await page.reload();
  await page.click('#review-buffer');
  await page.getByText(/Review only/).waitFor();
  assert.ok(await page.isHidden('#queue-submit'));
  process.env.POSTBOX_ENABLE_BUFFER_QUEUE = '1';
  await page.reload();
  const editor = page.locator('.adapt-card').filter({ hasText: 'Threads' }).locator('textarea').first();
  const before = await editor.inputValue();
  await editor.fill('Unsaved draft');
  await page.click('#review-buffer');
  await page.getByText(/Save or cancel your edits/).waitFor();
  await editor.fill(before);
  await capture('queue-editor');
  await page.click('#review-buffer');
  await page.getByText('4 of 4 selected').waitFor();
  assert.equal(await page.innerText('.queue-post mark'), '@Island Arts');
  assert.equal(sent.length, 0);
  assert.ok(await page.isDisabled('#queue-submit'));
  await capture('queue-review');
  await page.check('#queue-confirm');
  await page.locator('.queue-post').filter({ hasText: 'Bluesky' }).locator('input').uncheck();
  assert.ok(!await page.isChecked('#queue-confirm'));
  assert.ok(await page.isDisabled('#queue-submit'));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.check('#queue-confirm');
  await page.locator('#drawer').evaluate(el => { el.scrollTop = 0; });
  assert.ok(await page.locator('#drawer').evaluate(el => el.scrollWidth <= el.clientWidth));
  await capture('queue-review-mobile');
  await page.click('#queue-submit');
  await page.getByText('2 queued · Check 1 in Buffer').waitFor();
  await page.locator('.queue-footer button:enabled').first().waitFor();
  await page.setViewportSize({ width: 1440, height: 1024 });
  await capture('queue-results');
  assert.deepEqual(sent.map(x => x.network).sort(), ['facebook_page', 'linkedin', 'threads']);
  assert.equal(sent.find(x => x.network === 'facebook_page').annotations[0].content, '121');
  await page.getByText('Back to editor').click();
  await page.click('#review-buffer');
  await page.getByText('1 of 4 selected · 3 unavailable').waitFor();
  assert.equal(sent.length, 3);
  await page.check('#queue-confirm');
  await page.click('#queue-submit');
  await page.getByText('Post queued', { exact: true }).waitFor();
  await page.locator('#queue-home:enabled').waitFor();
  await capture('queue-complete');
  const blueskyRow = page.locator('.queue-post').filter({ hasText: 'Bluesky' });
  for (const [status, label, summary] of [
    ['sending', 'Sending from Buffer', '1 pending'],
    ['unavailable', 'Buffer status unavailable', '1 to check'],
    ['scheduled', 'Queued ·', '1 queued'],
  ]) {
    blueskyStatus = status;
    const response = await page.request.post(new URL('/api/v1/drafts/' + blueskyId + '/buffer-status', page.url()).href,
      { headers, data: {} });
    assert.equal(response.status(), status === 'unavailable' ? 502 : 200);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await blueskyRow.getByText(label).waitFor();
    assert.equal(await page.innerText('.queue-progress'), summary);
    if (status === 'sending') await capture('publication-sending');
    if (status === 'scheduled') await capture('publication-recovered');
  }
  await page.click('#queue-home');
  await page.waitForFunction(() => location.hash === '' && !document.querySelector('#drawer').open);
  assert.match(await page.innerText('#workspace-message'), /1 queued/);
  assert.equal(sent.length, 4);
  await page.reload();
  await page.click('#publication-results summary');
  now.setTime(Date.parse('2030-06-05T18:01:00Z'));
  await checkPublications();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForSelector('#publication-count:has-text("2 published")');
  assert.equal(await page.locator('.publication-row').count(), 4);
  assert.equal(await page.locator('#publication-list section').count(), 1);
  assert.equal(await page.locator('#publication-list a').count(), 2);
  assert.equal(await page.locator('#publication-list a[href*="facebook.com"]').getAttribute('href'),
    'https://www.facebook.com/permalink.php?story_fbid=456&id=123');
  assert.equal(await page.locator('#publication-list a[href*="linkedin.com"]').getAttribute('rel'), 'noopener noreferrer');
  assert.equal(sent.length, 4);
  await page.mouse.move(0, 0);
  await capture('publication-results');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#publication-results').scrollIntoViewIfNeeded();
  assert.ok(await page.locator('#publication-list').evaluate(el => el.scrollWidth <= el.clientWidth));
  await capture('publication-mobile');
});

async function articleDesk(t, checkPublicPage, queueBuffer) {
  const origin = 'https://blog.example.test';
  const settings = checkPublicPage ? { POSTBOX_ENABLE_BUFFER_QUEUE: '1' } : { POSTBOX_EMDASH_ORIGIN: origin, POSTBOX_BRIEF_TOKEN: crypto.randomUUID(),
    POSTBOX_EMDASH_BRAND_ID: 'tide', POSTBOX_ENABLE_BUFFER_QUEUE: '1' };
  for (const [name, value] of Object.entries(settings)) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  const brief = { title: 'Crossing at sunrise', summary: 'Meet at the pier.', id: 'ferry', authorEmail: 'writer@example.test', url: origin + '/posts/ferry', live: false };
  const { page, capture } = await desk(t, {
    checkPublicPage, emdashRequest: async () => Response.json(brief),
    discover: async () => ['linkedin', 'bluesky'].map(network => ({ network, id: network, name: 'Tide Atlas' })),
    queueBuffer: queueBuffer ?? (() => assert.fail('Waiting posts must stay local.')),
  });
  const headers = { 'X-Postbox-Session': await page.evaluate(() => sessionStorage.getItem('postbox-session')) };
  async function post(route, data) {
    const response = await page.request.post(new URL('/api/v1/' + route, page.url()).href, { headers, data });
    assert.ok(response.ok());
    return response.json();
  }
  await post('accounts', { id: 'coast', name: 'Coast', provider: 'buffer', plan: 'paid', remoteId: 'studio' });
  await post('accounts/coast/token', { token: crypto.randomUUID() });
  await post('accounts/coast/discover', {});
  for (const network of ['linkedin', 'bluesky']) {
    await post('channels', { brandId: 'tide', network, accountId: 'coast', targetId: network, name: 'Tide ' + network });
  }
  return { page, capture, post, brief };
}

test('a team writer can submit their EmDash copy without seeing other drafts or approving it', async t => {
  const { page, capture, post, brief } = await articleDesk(t);
  const { team } = await post('team', { action: 'saveTeam', name: 'Writers', role: 'writer', brandIds: ['tide'] });
  const { code } = await post('team', { action: 'invite', teamId: team.id, email: brief.authorEmail });
  const base = new URL(page.url()).origin;
  await Promise.all([page.waitForResponse('**/auth/logout'), page.click('#sign-out')]);
  await page.goto(base + '/#invite=' + code);
  await page.waitForSelector('#join-guide');
  await page.fill('#email', brief.authorEmail);
  await page.fill('#password', ownerPassword);
  await page.fill('#password-confirm', ownerPassword);
  await page.click('#email-form button');
  await page.waitForSelector('#sign-out:visible');
  assert.equal(await page.locator('#queue .card').count(), 0);
  assert.ok(await page.isHidden('#manage-channels'));
  await page.goto(base + '/?emdash=ferry');
  assert.match(await page.inputValue('#main-post'), /Meet at the pier/);
  await page.fill('#main-post', 'Meet at dawn. ' + brief.url);
  await page.click('#save-variants');
  const draft = page.locator('#queue .card:has-text("Meet at dawn")').first();
  await draft.waitFor();
  assert.ok(await page.isHidden('#review-buffer'));
  await draft.click();
  await page.getByRole('button', { name: 'Submit for review', exact: true }).click();
  await page.click('#drawer-form button.primary');
  await page.locator('#drawer').getByText('In review', { exact: true }).waitFor();
  await page.click('.history summary');
  assert.ok(await page.getByRole('button', { name: 'Approve', exact: true }).isHidden());
  await capture('writer-review');
});

test('EmDash link opens an editable idea and the owner can hold or cancel release by channel', async t => {
  const { page, capture, brief } = await articleDesk(t);
  const link = new URL('/?emdash=ferry', page.url()).href;
  await page.goto(link);
  assert.match(await page.inputValue('#main-post'), /Meet at the pier/);
  const saved = page.url();
  assert.match(saved, /\/#\/ideas\/[a-f0-9-]+$/);
  await page.fill('#main-post', 'Meet at dawn. ' + brief.url);
  await page.click('#save-variants');
  await page.waitForSelector('#queue .card:has-text("Meet at dawn")');
  await page.goto(link);
  assert.equal(await page.inputValue('#main-post'), 'Meet at dawn. ' + brief.url);
  assert.equal(page.url(), saved);
  await page.click('#review-buffer');
  await page.getByText('0 of 2 selected').waitFor();
  await page.locator('.queue-post').filter({ hasText: 'LinkedIn' }).locator('input').check();
  await page.check('#queue-confirm');
  await capture('queue-live');
  await page.route('**/api/v1/state', route => route.abort(), { times: 1 });
  await page.click('#queue-submit');
  await page.getByText(/Refresh the planner to check status/).waitFor();
  assert.match(await page.locator('.queue-post').filter({ hasText: 'LinkedIn' }).innerText(), /Waiting for publication/);
  await page.waitForSelector('#queue-count:has-text("Waiting for publication")');
  await page.click('#queue-home');
  await page.click('#refresh');
  await page.locator('#queue .card').filter({ hasText: 'Waiting for publication' }).click();
  await page.click('[data-action=cancel_release]');
  await page.click('#drawer-form button.primary');
  await page.locator('#drawer-object .badge').filter({ hasText: 'Draft' }).waitFor();
});

test('generated cross-mentions use local owner choices for Pages and per-network handles', async t => {
  let scans = 0;
  const copy = 'Tide Atlas joins Island Arts for a harbour walk this weekend.';
  const { page, capture } = await desk(t, {
    inferenceFetch: async (url, options) => {
      assert.doesNotMatch(options.body, /island_arts|island\.example/);
      const content = options.body.includes('d2') ? JSON.stringify({ d1: copy, d2: copy, d3: copy }) : copy;
      return Response.json({ choices: [{ message: { content } }] });
    },
    discover: async () => [{ id: 'tide-page', name: 'Tide Atlas', network: 'facebook_page' }],
    lookupPages: async () => {
      scans++;
      return [{ id: '151', name: 'Tide Atlas' }, { id: '217', name: 'Island Arts' }];
    },
  });
  const headers = { 'X-Postbox-Session': await page.evaluate(() => sessionStorage.getItem('postbox-session')) };
  async function post(path, data) {
    const response = await page.request.post(new URL('/api/v1/' + path, page.url()).href, { headers, data });
    assert.ok(response.ok(), await response.text());
    return response.json();
  }
  await post('inference/save', { provider: 'openrouter', name: 'Studio writing', textModel: 'fixture/writer', apiKey: 'synthetic' });
  await post('accounts', { id: 'art', name: 'Ferry', provider: 'buffer', plan: 'free', remoteId: 'org' });
  await post('accounts/art/token', { token: 'synthetic' });
  await post('accounts/art/discover', {});
  const { channel } = await post('channels', { brandId: 'tide', name: 'Ferry', network: 'facebook_page', accountId: 'art', targetId: 'tide-page' });
  await post('facebook-pages', { brandId: 'tide', channel: channel.id, mode: 'scan' });
  const { channel: threads } = await post('channels', { brandId: 'tide', name: 'Ferry desk', network: 'threads' });
  await post('channels', { brandId: 'tide', name: 'X', network: 'twitter' });
  await post('channels', { brandId: 'tide', name: 'Sky', network: 'bluesky' });
  const { idea: earlier } = await post('ideas', { brandId: 'tide', title: 'Earlier visit' });
  await post('drafts', { ideaId: earlier.id, channel: threads.id, text: 'Island Arts (@island_arts) hosted our previous visit.' });
  const { idea } = await post('ideas', { brandId: 'tide', title: 'Harbour walk', body: 'Walk by the water.' });
  await page.reload();
  await page.click('#settings');
  await page.getByRole('button', { name: 'Mentions', exact: true }).click();
  await page.fill('#mention-name', 'Island Arts');
  assert.equal(await page.getByRole('link', { name: 'Check @islandarts on twitter' }).getAttribute('href'), 'https://x.com/islandarts');
  await page.fill('#mention-bluesky', '@island.example');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#mention-twitter').scrollIntoViewIfNeeded();
  await capture('mention-mobile-handles');
  await page.setViewportSize({ width: 1440, height: 1024 });
  await page.locator('#drawer').evaluate(el => { el.scrollTop = 0; });
  await capture('mention-handles');
  await page.getByRole('button', { name: 'Name guess · @islandarts', exact: true }).click();
  await page.getByRole('button', { name: /Past mention · @island_arts/ }).click();
  assert.equal(await page.inputValue('#mention-threads'), '@island_arts');
  await page.click('#drawer-form button.primary');
  await page.getByText('Handles saved.').waitFor();
  await page.click('#close-drawer');
  await page.evaluate(id => history.replaceState(null, '', '#/ideas/' + id), idea.id);
  await page.reload();
  await page.fill('#main-post', 'A waterfront walk hosted by Island Arts.');
  assert.ok(await page.isChecked('#auto-pages'));
  await page.click('#adapt-preview');
  const card = name => page.locator('.adapt-card').filter({ hasText: name }).first();
  const fb = card('Facebook Pages');
  await fb.locator('.mention-highlights mark').waitFor();
  await page.waitForSelector('#save-variants:enabled');
  assert.deepEqual(await fb.locator('mark').allTextContents(), ['Island Arts']);
  assert.equal(await fb.locator('textarea').first().inputValue(), copy);
  for (const [site, handle] of [['Threads', '@island_arts'], ['Bluesky', '@island.example'], ['X (Twitter)', '@islandarts']]) {
    assert.equal(await card(site).locator('textarea').first().inputValue(), copy.replace('Island Arts', handle));
  }
  await page.locator('#drawer').evaluate(el => { el.scrollTop = 0; });
  await capture('mention-preference');
  await fb.evaluate(el => el.scrollIntoView({ block: 'start' }));
  await capture('mention-generated');
  await fb.getByRole('button', { name: 'Remove tag for Island Arts' }).click();
  assert.equal(await fb.locator('mark').count(), 0);
  await page.uncheck('#auto-pages');
  page.once('dialog', dialog => dialog.accept());
  await page.click('#adapt-preview');
  await page.waitForSelector('#save-variants:enabled');
  assert.equal(await card('Threads').locator('textarea').first().inputValue(), copy);
  assert.equal(await fb.locator('mark').count(), 0);
  assert.equal(scans, 1);
  await page.click('#save-variants');
  await page.waitForSelector('#drawer', { state: 'hidden' });
  await page.locator('#ideas .card').filter({ hasText: 'Harbour walk' }).click();
  assert.ok(!await page.isChecked('#auto-pages'));
});

test('AI access is explicit about review edits, reveals once and revokes a single device', async t => {
  const { page, capture } = await desk(t);
  await page.click('#settings');
  await page.getByText('AI & API access', { exact: true }).click();
  await page.click('#ai-add');
  await page.fill('#ai-name', 'Tokyo writing desk');
  for (const box of await page.locator('.ai-form input[type=checkbox]').all()) await box.check();
  await page.locator('#ai-name').blur();
  assert.equal(await page.inputValue('#ai-days'), '365');
  await capture('ai-key-permissions');
  const request = page.waitForResponse('**/api/v1/ai-access');
  await page.click('.ai-form button.primary');
  const { token } = await (await request).json();
  assert.ok(token?.startsWith('pbai_'));
  await page.getByText('I saved it').click();
  await page.locator('.ai-record summary').click();
  await capture('ai-devices');
  page.once('dialog', dialog => dialog.accept());
  await page.getByText('Remove expiry').click();
  await page.locator('.ai-record small', { hasText: 'Never expires' }).waitFor();
  const origin = new URL(page.url()).origin;
  const run = async (name, fields = {}) => {
    const out = await mcpCall(name, { workspace: 'local', ...fields }, () => ({ origin, token }));
    assert.equal(out.isError, false, name);
    return JSON.parse(out.content[0].text);
  };
  const created = await run('create_idea', { requestId: 'island-trip', title: 'Island day trip', mainPost: 'Take a ferry.',
    variants: [{ brandId: 'tide', angle: 'Morning sailing' }, { brandId: 'fern', angle: 'Packing list' }] });
  const [a, b] = created.ideas;
  const { ideas } = await run('get_idea', { id: a.id });
  assert.equal(ideas.length, 2);
  const channels = await Promise.all([a,b].map(row => run('list_channels', { brandId: row.brandId })));
  const batch = { ideaId: a.id, requestId: 'island-drafts', drafts: [a,b].map((row, i) => ({
    ideaId: row.id, channel: channels[i].channels[0].id, text: ['Catch the first ferry.', 'Pack a day bag.'][i],
  })) };
  const createdDrafts = await run('save_drafts', batch);
  assert.equal(createdDrafts.drafts.length, 2);
  assert.ok((await run('save_drafts', batch)).duplicate);
  assert.equal((await run('list_drafts', { ideaId: a.id })).drafts.length, 2);
  const call = () => page.evaluate(async key => {
    const response = await fetch('/api/v1/ai/local/list_brands', {
      method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: '{}',
    });
    return response.status;
  }, token);
  assert.equal(await call(), 200);
  page.once('dialog', async dialog => dialog.accept());
  await page.getByText('Revoke key').click();
  await page.locator(".ai-record .badge", { hasText: "Revoked" }).waitFor();
  assert.equal(await call(), 401);
  await page.click('#close-drawer');
  await page.goto('about:blank');
  await page.goto(a.reviewUrl);
  await page.waitForFunction(() => Array.from(document.querySelectorAll('textarea')).some(el => el.value === 'Catch the first ferry.'));
  await capture('ai-draft-review');
});

test('manual page link supports site setup, selective release, edits and removal without EmDash', async t => {
  let status = 'draft';
  const { page, capture, post } = await articleDesk(t, async () => status);
  const { idea } = await post('ideas', { title: 'First ferry to Northbay', brandId: 'tide' });
  const base = new URL(page.url()).origin;
  const address = base + '/#/ideas/' + idea.id;
  await page.reload();
  await page.waitForSelector('#queue .card');
  await page.goto(address);
  const press = name => page.getByRole('button', { name, exact: true }).click();
  await press('Attach page URL');
  await press('Manage supported sites');
  const site = 'https://tideatlas.example.org';
  await page.fill('#public-sites', site);
  await capture('public-sites');
  await press('Save sites');
  await page.fill('#page-url', site + '/routes/northbay');
  await press('Save & check page');
  await page.getByText('Waiting for page', { exact: true }).waitFor();
  await page.fill('#main-post', 'Catch the sunrise on the first ferry to Northbay. See the summer timetable at ' + site + '/routes/northbay');
  await page.click('#save-variants');
  await page.waitForSelector('#queue .card:has-text("Catch the sunrise")');
  await page.goto(address);
  await page.click('#review-buffer');
  await page.getByText('0 of 2 selected').waitFor();
  await page.locator('.queue-post').filter({ hasText: 'LinkedIn' }).locator('input').check();
  await page.check('#queue-confirm');
  await capture('public-page-review');
  await page.click('#queue-submit');
  await page.waitForSelector('#queue-count:has-text("Waiting for publication")');
  await press('Back to editor');
  await press('Edit link');
  await page.fill('#page-url', site + '/northbay');
  await capture('public-page-edit');
  await press('Save & check page');
  await page.getByText(site + '/northbay', { exact: true }).waitFor();
  assert.equal(await page.locator('#queue .card:has-text("Waiting for publication")').count(), 0);
  status = 'unavailable';
  await press('Check now');
  await page.getByText('Check unavailable', { exact: true }).waitFor();
  status = 'live';
  await press('Check now');
  await page.getByText('Page live', { exact: true }).waitFor();
  await press('Edit link');
  page.once('dialog', d => d.accept());
  await press('Remove link');
  await page.getByRole('button', { name: 'Attach page URL' }).waitFor();
});

test('one brand edits one main post, uses its angle and preserves the original shared text', async t => {
  const prompts = [];
  const { page, capture } = await desk(t, { inferenceFetch: async (_, options) => {
    prompts.push(JSON.parse(options.body).messages.at(-1).content);
    return Response.json({ choices: [{ message: { content: 'Ride the ferry to Port Vale. Bring your bike and explore the studios on Saturday.' } }] });
  } });
  const headers = { 'X-Postbox-Session': await page.evaluate(() => sessionStorage.getItem('postbox-session')) };
  const base = new URL(page.url()).origin;
  const post = async (path, data) => {
    const response = await page.request.post(base + '/api/v1/' + path, { headers, data });
    assert.ok(response.ok());
    return response.json();
  };
  await post('inference/save', { name: 'Studio', provider: 'openrouter',
    textModel: 'fixture/writer', apiKey: 'synthetic-profile' });
  await post('channels', { brandId: 'tide', network: 'threads', name: 'Weekend travel' });
  await post('channels', { brandId: 'tide', network: 'bluesky', name: 'Ferry updates' });
  const { idea } = await post('ideas', { brandId: 'tide', title: 'Saturday in Port Vale' });
  const original = 'The studios in Port Vale will open on Saturday.';
  const angle = 'Plan a car-free day trip by ferry and bike.';
  const prior = 'Take the ferry to Port Vale this Saturday and see the print studios.';
  await post('ideas/' + idea.id + '/edit', { title: idea.title, body: 'Print studio open day', ideaRevision: null,
    mainPost: original, versions: [{ id: idea.id, angle, brandPost: prior }] });
  await page.reload();
  await page.waitForSelector('#queue .card');
  const address = base + '/#/ideas/' + idea.id;
  await page.goto(address);
  const main = page.getByLabel('Main post for Tide Atlas', { exact: true });
  assert.equal(await main.inputValue(), prior);
  assert.equal(await page.inputValue('#post-angle-0'), angle);
  assert.equal(await page.locator('.brand-posts, #generate-brand-posts').count(), 0);
  await page.click('#main-post-generate');
  await page.getByRole('button', { name: 'Use suggestion' }).click();
  await page.waitForSelector('.adapt-lead:not([inert])');
  assert.ok(prompts[0].includes(angle) && prompts[0].includes(prior));
  assert.ok(!prompts[0].includes(original));
  const updated = await main.inputValue();
  assert.match(updated, /Bring your bike/);
  await page.click('#save-idea');
  await page.getByText('Idea saved', { exact: true }).waitFor();
  await page.click('#close-drawer');
  await page.goto(address);
  assert.equal(await main.inputValue(), updated);
  await page.click('.saved-source summary');
  assert.equal(await page.innerText('.saved-source .prose'), original);
  await page.click('.saved-source summary');
  await page.selectOption('#adapt-profile', '');
  assert.equal(await page.inputValue('#variant-0'), updated);
  await main.fill('');
  assert.equal(await page.inputValue('#variant-0'), original);
  await page.click('#save-idea');
  await page.getByText('Idea saved', { exact: true }).waitFor();
  assert.equal(await main.inputValue(), original);
  assert.equal(await page.locator('.saved-source').count(), 0);
  await page.selectOption('#adapt-profile', { index: 0 });
  await main.fill(updated);
  await page.locator('#drawer').evaluate(el => { el.scrollTop = 0; });
  await main.blur();
  assert.equal(await page.locator('.adapt-strip .adapt-chip').count(), 3);
  await capture('single-brand');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('.writing-guidance summary');
  await page.locator('#drawer').evaluate(el => { el.scrollTop = 0; });
  assert.ok(await page.locator('#drawer').evaluate(el => el.scrollWidth <= el.clientWidth));
  await capture('single-brand-mobile');
  assert.equal(prompts.length, 1);

  // A partial batch save reopens the composer after applying the saved version.
  // Restoring the original must survive this path and a later angle-only save.
  await page.setViewportSize({ width: 1440, height: 1024 });
  page.once('dialog', dialog => dialog.accept());
  await page.click('#close-drawer');
  const saved = async () => (await (await page.request.get(base + '/api/v1/state', { headers })).json()).ideas.find(i => i.id === idea.id);
  await post('ideas/' + idea.id + '/edit', { title: idea.title, body: '', ideaRevision: (await saved()).ideaRevision,
    mainPost: original, versions: [{ id: idea.id, angle, brandPost: prior }] });
  await page.reload();
  await page.waitForSelector('#queue .card');
  await page.goto(address);
  await page.selectOption('#adapt-profile', '');
  await main.fill('');
  await page.locator('.adapt-strip input').last().uncheck();
  await page.click('#save-variants');
  await page.getByText(/Your skipped drafts are still here/).waitFor();
  assert.equal(await main.inputValue(), original);
  await page.fill('#post-angle-0', 'Focus on Saturday.');
  await page.click('#save-idea');
  await page.getByText('Idea saved', { exact: true }).waitFor();
  assert.equal((await saved()).mainPost, original);
});

test('an invited editor adapts a post with a shared text profile and no owner controls', async t => {
  const result = 'Catch the first ferry to Port Vale this Saturday for a day of open studios.';
  const { page, capture, dir } = await desk(t, { inferenceFetch: async () =>
    Response.json({ choices: [{ message: { content: result } }] }) });
  const base = new URL(page.url()).origin;
  const headers = { 'X-Postbox-Session': await page.evaluate(() => sessionStorage.getItem('postbox-session')) };
  const post = async (path, data) => {
    const response = await page.request.post(base + '/api/v1/' + path, { headers, data });
    assert.ok(response.ok());
    return response.json();
  };
  const email = 'writer@example.test';
  await post('inference/save', { name: 'Studio writer', provider: 'openrouter', textModel: 'fixture/writer', apiKey: 'fixture' });
  const { idea } = await post('ideas', { brandId: 'tide', title: 'Saturday in Port Vale' });
  const { code } = await post('team', { action: 'invite', email, brandIds: ['tide'] });
  setTextAccess(dir, JSON.parse(await readFile(join(dir, 'config.json'), 'utf8')), email, 'grant');
  await Promise.all([page.waitForResponse('**/auth/logout'), page.click('#sign-out')]);
  await page.goto(base + '/#invite=' + code);
  await page.waitForSelector('#join-guide');
  await page.fill('#email', email);
  await page.fill('#password', ownerPassword);
  await page.fill('#password-confirm', ownerPassword);
  await page.click('#email-form button');
  await page.waitForSelector('#sign-out:visible');
  await page.goto(base + '/#/ideas/' + idea.id);
  assert.match(await page.innerText('#adapt-profile'), /Studio writer/);
  await page.fill('#main-post', 'Port Vale studios open this Saturday. Take the first ferry.');
  await page.click('#adapt-preview');
  await page.waitForFunction(value => document.querySelector('#variant-0')?.value === value, result);
  assert.equal(await page.locator('#save-idea, #review-buffer:visible, #inference-add').count(), 0);
  await page.locator('#drawer').evaluate(el => { el.scrollTop = 0; });
  await capture('editor-writing');
  await page.click('#save-variants');
  await page.locator('#queue .card:has-text("Catch the first ferry")').first().waitFor();
});

test('publication updates review, queue and federated composer without replacing edits', { timeout: 45000 }, async t => {
  const secret = crypto.randomUUID();
  const old = process.env.POSTBOX_EMDASH_WEBHOOK_TOKEN;
  process.env.POSTBOX_EMDASH_WEBHOOK_TOKEN = secret;
  t.after(() => {
    if (old === undefined) delete process.env.POSTBOX_EMDASH_WEBHOOK_TOKEN;
    else process.env.POSTBOX_EMDASH_WEBHOOK_TOKEN = old;
  });
  const sent = [];
  const { page, capture, brief, post } = await articleDesk(t, undefined, async delivery => {
    sent.push(delivery.network);
    return { status: 'queued', id: 'fixture', dueAt: '2030-06-04T16:00:00Z' };
  });
  const base = new URL(page.url()).origin;
  await page.goto(base + '/?emdash=ferry');
  await page.fill('#main-post', 'The first ferry sails at sunrise. Meet us at the pier. ' + brief.url);
  await page.click('#save-variants');
  await page.waitForSelector('#queue .card:has-text("first ferry")');
  await page.goto(base + '/?emdash=ferry');
  await page.click('#review-buffer');
  await page.locator('.queue-post').filter({ hasText: 'LinkedIn' }).locator('input').check();
  await page.check('#queue-confirm');
  await page.click('#queue-submit');
  await page.getByText('Waiting for publication', { exact: true }).first().waitFor();
  await page.waitForSelector('#queue-home');
  const hub = await desk(t, { workspaceRequest: async ({ path, body, token }) => {
    const r = await fetch(base + path, { method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) } });
    return { status: r.status, body: await r.json() };
  } });
  const { code } = await post('workspaces/invite', { name: 'Studio writer', brandIds: ['tide'], permissions: ['draft'] });
  const remote = hub.page;
  const headers = { 'X-Postbox-Session': await remote.evaluate(() => sessionStorage.getItem('postbox-session')) };
  const connect = await remote.request.post(new URL('/api/v1/workspaces/connect', remote.url()).href, {
    headers, data: { name: 'Island Studio', origin: 'https://studio.example', code },
  });
  assert.ok(connect.ok(), 'Pairing failed');
  await remote.reload();
  await remote.selectOption('#workspace-filter', { label: 'All workspaces' });
  await remote.locator('#queue .card:has-text("Waiting for publication")').first().waitFor();
  const combined = await remote.context().newPage();
  combined.setDefaultTimeout(12000);
  await combined.addInitScript(id => sessionStorage.setItem('postbox-session', id), headers['X-Postbox-Session']);
  await combined.goto(remote.url());
  await combined.selectOption('#workspace-filter', { label: 'All workspaces' });
  await combined.waitForSelector('#queue .card:has-text("Waiting for publication")');
  // Drill through to the source and leave unsaved text in its open composer.
  await remote.locator('#ideas .card:has-text("Crossing at sunrise")').first().click();
  const main = remote.locator('#main-post');
  await main.fill('Unsaved alternate opening for the evening ferry.');
  await remote.locator('.adapt-card:has-text("Waiting for publication")').first().waitFor();
  brief.live = true;
  const response = await page.request.post(base + '/api/v1/emdash/published', {
    headers: { Authorization: 'Bearer ' + secret }, data: { id: brief.id },
  });
  assert.equal(response.status(), 202);
  await page.waitForSelector('#queue-count:has-text("Queued in Buffer")');
  await page.waitForSelector('.article-source:has-text("Article live")');
  await remote.waitForSelector('.adapt-card:has-text("Queued in Buffer")');
  await remote.waitForSelector('.article-source:has-text("Article live")');
  assert.equal(await main.inputValue(), 'Unsaved alternate opening for the evening ferry.');
  assert.ok(await main.evaluate(el => document.activeElement === el));
  assert.deepEqual(sent, ['linkedin']);
  assert.match(await page.locator('.queue-post').filter({ hasText: 'Bluesky' }).innerText(), /Hold for manual review/);
  await capture('release-updated');
  await hub.capture('release-remote');
  await combined.waitForSelector('#queue .card:has-text("Queued in Buffer")');
  await combined.close();
  await page.click('#queue-home');
  await page.waitForSelector('#queue .card:has-text("Queued in Buffer")');
  await page.waitForSelector('#queue .card:has-text("first ferry"):has-text("Draft")');
});

test('Publish when live composes, previews and approves only selected revisions, with page and element options', async t => {
  const { page, capture, post } = await articleDesk(t, async (url, { format } = {}) => {
    if (url.hostname === 'chromewebstore.google.com') return { body: '<div><span>Version</span>0.0.13</div>' };
    if (url.hostname === 'addons.mozilla.org') return { body: '{"current_version":{"version":"0.0.12"}}' };
    if (format === 'json') return { body: '{"release":{"status":"pending"}}' };
    return { body: '<p id="release">Available now</p>' };
  });
  await page.click('#settings');
  await page.getByRole('button', { name: 'Supported sites' }).click();
  await page.fill('#public-sites', 'https://tideatlas.example.org');
  await page.click('.watch-presets summary');
  assert.equal(await page.locator('.watch-presets input:checked').count(), 0);
  await page.check('.watch-presets input[value=chrome]');
  await page.check('.watch-presets input[value=firefox]');
  await capture('watch-presets');
  await page.getByRole('button', { name: 'Save sites' }).click();
  await page.getByText('Supported sites saved.').waitFor();
  await page.click('#close-drawer');
  const { idea } = await post('ideas', { title: 'Tide Atlas extension update', brandId: 'tide' });
  const headers = { 'X-Postbox-Session': await page.evaluate(() => sessionStorage.getItem('postbox-session')) };
  const snapshot = await (await page.request.get(new URL('/api/v1/state', page.url()).href, { headers })).json();
  const channels = snapshot.brands.find(b => b.id === 'tide').channels.filter(c => c.provider === 'buffer');
  assert.equal(channels.length, 2);
  for (const channel of channels) await post('drafts', { ideaId: idea.id, channel: channel.id, text: channel.network === 'linkedin' ?
    'Tide Atlas now shows ferry fares while you plan a trip. Try the new extension today.' :
    'Compare ferry fares as you browse. Tide Atlas 0.0.13 is here!' });
  await page.reload();
  await page.waitForSelector('#queue .card');
  await page.goto(new URL('/#/ideas/' + idea.id, page.url()).href);
  await page.waitForSelector('[data-watch-idea]');
  await page.evaluate(() => document.activeElement.blur());
  await capture('watch-entry');
  await page.click('[data-watch-idea]');
  await page.fill('#watch-url', 'https://tideatlas.example.org/extension');
  await page.check('[name=watch-drafts] >> nth=0');
  await capture('watch-page');
  await page.selectOption('#watch-mode', 'contains');
  await page.fill('#watch-target', 'Available now');
  await capture('watch-contains');
  await page.selectOption('#watch-mode', 'element');
  await page.fill('#watch-field', '#release');
  await page.fill('#watch-target', 'Available now');
  await capture('watch-element');
  await page.click('#watch-add');
  await page.fill('#watch-url-2', 'https://tideatlas.example.org/launch.json');
  assert.equal(await page.inputValue('#watch-mode-2'), 'json');
  await page.fill('#watch-field-2', 'release.status');
  await page.fill('#watch-target-2', 'published');
  await capture('watch-json');
  await page.click('#watch-preview');
  await page.getByText('pending · Waiting').waitFor();
  await page.getByText('Available now · Match').waitFor();
  await capture('watch-mixed');
  page.once('dialog', d => d.accept());
  await page.click('#watch-cancel');
  await page.locator('.watch-condition').last().getByText('Remove').click();
  await page.fill('#watch-url', 'https://chromewebstore.google.com/detail/atlas/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/?hl=en');
  await page.fill('#watch-target', '0.0.13');
  await page.click('#watch-add');
  await page.fill('#watch-url-3', 'https://addons.mozilla.org/en-US/firefox/addon/atlas/');
  assert.equal(await page.inputValue('#watch-target-3'), '0.0.13');
  await page.check('[name=watch-drafts] >> nth=0');
  await page.check('[name=watch-drafts] >> nth=1');
  await capture('watch-editor');
  await page.click('#watch-preview');
  await page.getByText('0.0.12 · Waiting', { exact: true }).waitFor();
  await page.getByText('0.0.13 · Match', { exact: true }).waitFor();
  await page.check('[name=watch-drafts] >> nth=0');
  assert.equal(await page.isDisabled('#watch-approve'), true);
  await page.check('[name=watch-drafts] >> nth=1');
  await capture('watch-review');
  await page.click('#watch-approve');
  await page.getByText('Waiting posts', { exact: true }).waitFor();
  await page.click('#watch-check');
  await page.getByText('0.0.12 · Waiting', { exact: true }).waitFor();
  await capture('watch-approved');
  await page.click('#close-drawer');
  await page.locator('#ideas').getByText('Watching').waitFor();
  await capture('watch-inbox');
  await page.locator('#ideas').getByText(idea.title).click();
  await page.click('#review-buffer');
  await page.getByText('Publish when live is watching this channel').first().waitFor();
  await capture('watch-queue');
  await page.click('#close-drawer');
  await page.locator('#ideas').getByText(idea.title).click();
  await page.click('[data-watch-idea]');
  await page.click('#watch-check');
  await page.getByText('0.0.12 · Waiting', { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture('watch-mobile');
  assert.ok(await page.locator('#drawer').evaluate(d => d.scrollWidth <= d.clientWidth));
  page.once('dialog', d => d.accept());
  await page.click('#watch-cancel');
  await page.getByText(/Watch cancelled/).waitFor();
  await capture('watch-cancelled');
});

test('an owner can add a brand and group a standalone idea without recreating drafts', async t => {
  const { page, capture } = await desk(t, { brands: [...demoBrands, { id: 'studio', name: 'Port Vale Studio', timezone: 'UTC' }] });
  const base = new URL(page.url()).origin;
  const headers = { 'X-Postbox-Session': await page.evaluate(() => sessionStorage.getItem('postbox-session')) };
  const post = async (path, data) => {
    const response = await page.request.post(base + '/api/v1/' + path, { headers, data });
    assert.ok(response.ok(), await response.text());
    return response.json();
  };
  const shared = { title: 'Port Vale open studios', body: 'A weekend visiting local printmakers.' };
  const { idea: root } = await post('ideas', { ...shared, brandId: 'tide' });
  const { idea: existing } = await post('ideas', { ...shared, brandId: 'fern', angle: 'Meet the printmakers' });
  const { draft } = await post('drafts', { ideaId: existing.id, channel: 'threads', text: 'Meet the printmakers at noon.' });
  await post('drafts/' + draft.id + '/submit', { version: draft.version });
  const { draft: second } = await post('drafts', { ideaId: existing.id, channel: 'threads', text: 'A second studio post.' });
  const { draft: third } = await post('drafts', { ideaId: existing.id, channel: 'threads', text: 'A third studio post.' });
  const { draft: inReview } = await post('drafts/' + third.id + '/submit', { version: third.version });
  const { draft: approved } = await post('drafts/' + third.id + '/approve', { version: inReview.version });
  const { draft: scheduled } = await post('drafts/' + third.id + '/schedule', {
    version: approved.version, scheduledAt: '2030-06-04T17:00:00.000Z',
  });

  await page.click('#refresh');
  await page.selectOption('#brand-filter', 'tide');
  await page.locator('#ideas .card').filter({ hasText: shared.title }).click();
  assert.equal(new URL(page.url()).hash, '#/ideas/' + root.id);
  await page.click('#manage-idea-brands');
  await page.click('#add-idea-brand');
  await page.selectOption('#idea-brand-target', 'fern');
  await page.selectOption('#idea-brand-existing', existing.id);
  await capture('idea-brand-link');
  await page.locator('#drawer-form').getByRole('button', { name: 'Add brand', exact: true }).click();
  await page.getByText('Brand added.', { exact: true }).waitFor();
  assert.equal(new URL(page.url()).hash, '#/ideas/' + root.id);
  assert.match(await page.innerText('#drawer'), /Fern & Fold/);
  await capture('idea-brand-group');
  await page.click('#manage-idea-brands');
  await page.click('#add-idea-brand');
  await page.selectOption('#idea-brand-target', 'studio');
  await page.setViewportSize({ width: 390, height: 844 });
  await capture('idea-brand-new-mobile');
  await page.locator('#drawer-form').getByRole('button', { name: 'Add brand', exact: true }).click();
  await page.getByText('Brand added.', { exact: true }).waitFor();
  assert.match(await page.innerText('#drawer'), /Port Vale Studio/);

  await page.click('#manage-idea-brands');
  const fern = page.locator('[data-idea-brand="fern"]');
  assert.match(await fern.innerText(), /3 saved drafts/);
  await fern.getByRole('button', { name: 'Disable Fern & Fold' }).click();
  await page.locator('#idea-brand-conflicts').getByText(/Scheduled/).waitFor();
  await capture('idea-brand-conflict');
  assert.equal(await page.locator('#drawer-form button.primary').count(), 0);
  await post('drafts/' + third.id + '/edit', { version: scheduled.version, text: scheduled.text });
  await page.getByRole('button', { name: '← Manage brands' }).click();
  await page.click('#close-drawer');
  await Promise.all([page.waitForResponse('**/api/v1/state'), page.click('#refresh')]);
  await page.locator('#ideas .card').filter({ hasText: shared.title }).click();
  await page.click('#manage-idea-brands');
  await fern.getByRole('button', { name: 'Disable Fern & Fold' }).click();
  await page.locator('#drawer-form').getByRole('button', { name: 'Disable brand', exact: true }).click();
  await fern.getByRole('button', { name: 'Re-enable Fern & Fold' }).waitFor();
  await capture('idea-brand-disabled');
  await fern.getByRole('button', { name: 'View idea version' }).click();
  await page.getByText('Brand disabled for this idea. Saved copy and drafts remain available.').waitFor();
  assert.equal(await page.locator('#draft-text').count(), 0);
  for (const item of [draft, second, third]) await page.locator('[data-release-id="' + item.id + '"]').waitFor();
  await capture('idea-brand-preserved');
  await page.click('#manage-idea-brands');
  await fern.getByRole('button', { name: 'Re-enable Fern & Fold' }).click();
  await capture('idea-brand-reenable');
  await page.locator('#drawer-form').getByRole('button', { name: 'Re-enable brand', exact: true }).click();
  await fern.getByRole('button', { name: 'Disable Fern & Fold' }).waitFor();

  await page.goto(base + '/#/ideas/' + existing.id);
  await page.waitForSelector('[data-release-id="' + draft.id + '"]');
  await page.locator('[data-release-id="' + draft.id + '"]').click();
  await page.locator('#drawer').getByText('In review', { exact: true }).waitFor();
  assert.match(await page.innerText('#drawer'), /Meet the printmakers at noon/);
});
