import { brandChoices, showTeam } from './team.js';
import { mountKeys } from './ai-settings.js';
import { markdownExample } from './social-copy.js';
import { presets } from './watch-rules.js';
import { watchLabel, watchPanel } from './watch.js';
import { mountPages, pagePicker, markedCopy, matchPages, insertHandles, handleSuggestions } from './page-mentions.js';
import { reviewQueue } from './buffer-queue.js';
import { passwordPair } from './password.js';
import { passkeyRequest, securityPanel } from './security.js';
import { mountHealth } from './health.js';
import { renderAgenda, renderQueue, scheduleFields, rememberGap, resetPlanner } from './calendar.js';
import { mountAdaptation, rewriteTools, suggestBrand } from './adapt.js';
import { mountAssistant, mountSettings } from './assistant.js';
import { mountWorkspaceSettings } from './workspace-settings.js';
import { localView, combinedView, workspacePath, workspaceKey, ownState, mayCreate, mayAct, combineStates } from './workspaces.js';
import { measureText } from './text-length.js';

const get = (id) => document.getElementById(id);
const overviewView = '@overview';
const allBrandsView = '@all';
const channelGuidance = {
  instagram: ['Instagram', 'Include the caption and any image, carousel or video notes.'],
  threads: ['Threads', 'Write the post as plain text.'],
  facebook_page: ['Facebook Pages', 'Include the post copy, link and any media notes.'],
  linkedin: ['LinkedIn', 'Write the post as plain text.'],
  facebook_group: ['Facebook Groups', 'Include posting context and any group-specific notes.'],
  reddit: ['Reddit', 'Include the subreddit, post title and body.'],
  email: ['Email', 'Include the subject line, preview text and email body.'],
};
const directCopyGuidance = 'Enter only the final caption or post text. Keep private notes and media instructions out of this field.';
const directAccounts = {
  instagram: ['Instagram', 'Instagram professional account ID', 'Use the user_id returned by /me with Instagram Login. Use a token authorized to publish to that professional account.'],
  threads: ['Threads', 'Threads user ID', 'Use the id returned by the Threads /me endpoint. Use a token with publishing permission for that profile.'],
  facebook_page: ['Facebook Pages', 'Facebook Page ID', 'Use the Page id returned by /me with a Page access token authorized to publish.'],
  linkedin: ['LinkedIn', 'LinkedIn OpenID Connect subject', 'Use the sub returned by /v2/userinfo. Use a member token with identity and posting permissions.'],
  mastodon: ['Mastodon', 'Mastodon account ID and host', 'Use the numeric id from /api/v1/accounts/verify_credentials, followed by @ and the lowercase server host. The host must be listed in POSTBOX_MASTODON_HOSTS. Use an access token authorized to post.'],
  bluesky: ['Bluesky', 'Bluesky handle', 'Copy the handle from the Bluesky profile, lowercase and without @. Use an app password for that account.'],
};

function isDirect(provider) {
  return Object.hasOwn(directAccounts, provider);
}

const statuses = {
  waiting_live: 'Waiting for publication',
  draft: 'Draft', review: 'In review', approved: 'Approved', scheduled: 'Scheduled',
  handed_off: 'Handed off', sending: 'Sending', buffer_draft: 'Buffer draft',
  queueing: 'Queueing in Buffer', buffer_queued: 'Queued in Buffer', queue_uncertain: 'Buffer queue unconfirmed',
  publishing: 'Publishing', publish_uncertain: 'Public post unconfirmed', published: 'Published',
  uncertain: 'Needs reconciliation', archived: 'Archived',
};
const publicationLabels = new Map([
  ['sent', 'Published'], ['error', 'Failed in Buffer'], ['sending', 'Sending from Buffer'],
  ['unavailable', 'Buffer status unavailable'], ['unconfirmed', 'Check Buffer'],
  ['needs_approval', 'Needs approval in Buffer'], ['draft', 'Draft in Buffer'],
]);
function statusLabel(draft) {
  return publicationLabels.get(draft?.publication?.status) ?? statuses[draft?.status];
}

const labels = {
  cancel_release: 'Cancel automatic release',
  edit: 'Edit copy', submit: 'Submit for review', approve: 'Approve',
  request_changes: 'Request changes', schedule: 'Schedule', handoff: 'Confirm manual handoff',
  publish: 'Publish publicly', buffer: 'Send to Buffer drafts', resolve: 'Resolve Buffer handoff', archive: 'Archive',
};

const historyLabels = {
  watch_proposed: 'Release proposed', watch_approved: 'Release approved',
  watch_cancelled: 'Release cancelled', watch_invalidated: 'Release needs review',
  publication_notified: 'Publication receipt delivered to EmDash',
  publication_notify_failed: 'EmDash receipt delivery failed',
  buffer_status_sent: 'Buffer confirmed publication', buffer_status_sending: 'Buffer is sending',
  buffer_status_unavailable: 'Could not reach Buffer for a status update',
  buffer_status_scheduled: 'Buffer confirmed scheduling', buffer_status_error: 'Buffer reported a failure',
  buffer_status_unconfirmed: 'Automatic checks stopped · check Buffer',
  buffer_status_draft: 'Returned to draft in Buffer', buffer_status_needs_approval: 'Awaiting Buffer approval',
  queue_live: 'Approved for Buffer when the linked page goes live',
  cancel_release: 'Cancelled automatic release', article_changed: 'Page link changed or unavailable · review again',
  access_denied: 'Provider denied access',
  publish: 'Requested public post', published: 'Published', publish_success: 'Published',
  publish_rejected: 'Provider rejected public post', publish_uncertain: 'Public post outcome unconfirmed',
  publish_resolve_found: 'Confirmed public post', publish_resolve_absent: 'Confirmed public post absent',
  create: 'Created draft', edit: 'Edited copy', submit: 'Submitted for review',
  approve: 'Approved', request_changes: 'Requested changes', schedule: 'Set schedule',
  handoff: 'Confirmed manual handoff', buffer: 'Requested Buffer draft',
  buffer_draft: 'Saved to Buffer drafts', buffer_rejected: 'Buffer rejected draft',
  queue_buffer: 'Requested public scheduling in Buffer', buffer_queued: 'Queued in Buffer',
  queue_rejected: 'Buffer declined scheduling', queue_uncertain: 'Buffer queue unconfirmed',
  queue_resolve_found: 'Confirmed in Buffer queue or sent posts', queue_resolve_absent: 'Confirmed absent from Buffer',
  buffer_uncertain: 'Buffer outcome unconfirmed', resolve: 'Recorded Buffer outcome',
  resolve_found: 'Confirmed draft in Buffer', resolve_absent: 'Confirmed draft absent from Buffer',
  archive: 'Archived',
};

let token = '';
let state;
let localState;
let links = [];
let workspaceView = localView;
let targets = new Map();
const workspaceGaps = new Map();
let panel;
let writing = false;
let reading = 0;
let sessionVersion = 0;
let backgroundReading = false;
let formIsDirty, assistantGuard;

function node(tag, value, className) {
  const item = document.createElement(tag);
  if (value != null) item.textContent = value;
  if (className) item.className = className;
  return item;
}

function button(label, onClick, className) {
  const control = node('button', label, className);
  control.type = 'button';
  control.addEventListener('click', onClick);
  return control;
}

function notice(message, error = false) {
  const feedback = get('workspace-message');
  feedback.textContent = message;
  feedback.classList.toggle('is-error', error);
  feedback.hidden = !message;
}

async function localApi(path, payload, signal) {
  const current = token;
  const auth = current?.sessionId ? { 'X-Postbox-Session': current.sessionId } :
    current ? { Authorization: 'Bearer ' + current } : {};
  const response = await fetch('/api/v1' + path, {
    method: payload === undefined ? 'GET' : 'POST',
    headers: { ...auth, ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    cache: 'no-store', signal,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && current?.sessionId && current === token && result?.error?.code === 'unauthorized') {
      clearSession();
      get('signin-error').textContent = 'Your session ended. Sign in again.';
    }
    const message = result?.error?.code === 'unauthorized' && current?.sessionId
      ? 'Your session ended. Sign in again.' : result?.error?.message;
    throw Object.assign(new Error(typeof message === 'string' && message ? message : 'The request failed.'), { status: response.status, code: result?.error?.code });
  }
  if (!result || typeof result !== 'object') throw new Error('The server returned an unexpected response.');
  return result;
}

// Send only local module coordinates. Keep messages, rejected values and URLs in the browser.
let nextReport = 0;
function reportBrowserError(payload) {
  if (!token || !localState?.reportBrowserErrors || Date.now() < nextReport) return;
  nextReport = Date.now() + 10000;
  void localApi('/client-errors', payload, AbortSignal.timeout(3000)).catch(() => {});
}
window.addEventListener('error', event => {
  const url = URL.parse(event.filename);
  if (url?.origin !== location.origin || !/^\/[a-z-]+\.js$/.test(url.pathname)) return;
  reportBrowserError({ kind: 'error', file: url.pathname.slice(1), line: event.lineno, column: event.colno });
});
window.addEventListener('unhandledrejection', () => reportBrowserError({ kind: 'rejection' }));

function localPermission(capability) {
  return workspaceView === localView && (state?.user.role === 'owner' || !!state?.user[capability]);
}

function canComposeBatch() {
  if (workspaceView === localView) return state?.user.role === 'owner' || !!state?.user.canBatch;
  return workspaceView !== combinedView && localState?.user.role === 'owner' && !!currentLink() &&
    state?.user.role === 'delegate' && state.user.canBatch && state.user.permissions.includes('draft');
}

function api(path, payload) {
  if (workspaceView === localView) return localApi(path, payload);
  const action = /^\/drafts\/([^/]+)\/([a-z_]+)$/.exec(path);
  const allowed = payload !== undefined && state.brands.length > 0 && (action
    ? mayAct(state, state.drafts.find(({ id }) => encodeURIComponent(id) === action[1]), action[2])
    : path === '/draft-batch' ? canComposeBatch() : ['/ideas', '/drafts'].includes(path) && mayCreate(state));
  if (workspaceView === combinedView || !allowed) throw new Error('This workspace does not allow that action.');
  return localApi(workspacePath(workspaceView, path), payload);
}

function workspaceStatus(message) {
  const status = get('workspace-view-status');
  status.textContent = message;
  status.hidden = !message;
}

function currentLink() {
  return links.find(({ id }) => id === workspaceView);
}

function emptyWorkspace(user = {
  name: currentLink()?.name || 'Workspace',
  role: localState.user.role === 'agent' ? 'agent' : 'delegate',
  permissions: [],
}) {
  return { now: localState.now, networks: [], brands: [], ideas: [], drafts: [], activity: [], user };
}

async function loadRemote(link, user) {
  const snapshot = await localApi(workspacePath(link.id, '/state'), undefined, AbortSignal.timeout(15000));
  return ownState(snapshot, link, user);
}

async function refresh(updatePanel = true, preserveBatch = false) {
  const session = ++sessionVersion;
  reading++;
  get('workspace-filter').disabled = true;
  try {
    const next = await localApi('/state');
    let eligible = next.workspaces || [];
    let linksUnavailable = false;
    if (next.user.role === 'agent') {
      try {
        eligible = (await localApi('/workspaces')).links || [];
      } catch (error) {
        linksUnavailable = error.status !== 404;
        if (linksUnavailable && workspaceView !== localView) throw error;
      }
    }
    if (session !== sessionVersion) return;
    localState = next;
    links = eligible;
    targets.clear();
    if (workspaceView !== localView && (workspaceView === combinedView ? !links.length : !currentLink())) {
      get('drawer').close();
      workspaceView = localView;
      notice('The selected workspace is no longer available.', true);
    }
    if (workspaceView === localView) {
      state = next;
      workspaceStatus(next.workspaceError?.message || (linksUnavailable ? 'Connected workspaces are unavailable. Refresh to try again.' : ''));
    } else if (workspaceView === combinedView) {
      workspaceStatus('Loading connected workspaces…');
      const results = await Promise.allSettled(links.map(async (link) => [link.id, link.name, await loadRemote(link, next.user)]));
      if (session !== sessionVersion) return;
      const available = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
      const unavailable = results.flatMap((result, index) => result.status === 'rejected'
        ? [links[index].name + ' · ' + (result.reason?.message || 'Workspace unavailable.')]
        : []);
      ({ state, targets } = combineStates(next, available));
      workspaceStatus(unavailable.join(' / '));
    } else {
      const link = currentLink();
      workspaceStatus('Loading ' + link.name + '…');
      const snapshot = await loadRemote(link, next.user);
      if (session !== sessionVersion) return;
      state = snapshot;
      workspaceStatus(link.origin);
    }
    render();
    if (updatePanel && get('drawer').open && panel?.type === 'draft') renderDraftContext(panel.id);
  } catch (error) {
    if (session !== sessionVersion) return;
    if (workspaceView !== localView) {
      // Keep the open composer through a transient read failure, never through a lost grant.
      if (preserveBatch && currentLink() && panel?.type === 'adapt' && get('drawer').open &&
          (!error.status || error.status >= 500)) {
        workspaceStatus('Refresh the workspace after editing to load the latest drafts.');
        throw error;
      }
      if (workspaceView === combinedView) {
        ({ state, targets } = combineStates(localState, []));
      } else {
        targets.clear();
        state = emptyWorkspace(state.user);
      }
      get('drawer').close();
      workspaceStatus(workspaceView === combinedView
        ? 'Showing the last local snapshot. Open an item to reload it or refresh to see all workspaces.'
        : error.message || 'Workspace unavailable. Refresh to try again.');
      render();
    }
    throw error;
  } finally {
    reading--;
    if (!reading) get('workspace-filter').disabled = false;
  }
}

async function switchWorkspace(view, open) {
  if (writing || reading || !canDiscardForm()) return;
  get('drawer').close();
  clearFormGuard();
  panel = undefined;
  workspaceView = view;
  targets.clear();
  resetPlanner();
  notice('');
  workspaceStatus('Loading workspace…');
  state = view === localView ? localState : emptyWorkspace();
  render();
  try {
    await refresh(false);
    if (token && workspaceView === view) open?.();
  } catch (error) {
    if (token && workspaceView === localView) notice(error.message || 'Could not refresh the local workspace.', true);
  }
}

function openWorkspaceItem(kind, key, date) {
  const target = targets.get(kind + ':' + key);
  if (!target) return;
  const view = target.workspace || localView;
  return switchWorkspace(view, () => {
    const item = state[kind].find(({ id }) => id === target.id);
    if (!item) {
      notice('This item is no longer available.', true);
      return;
    }
    if (kind === 'drafts') openDraft(item.id);
    else if (kind === 'ideas') openIdea(item.id);
    else openNewIdea(item.id, date);
  });
}

const releasing = draft => ['waiting_live', 'queueing'].includes(draft.status);
function hasLinkedDraft(snapshot) {
  return snapshot.ideas.some(i => i.watch?.status === 'approved' || (i.articleState === 'draft' && i.articleUrl)) ||
    snapshot.drafts.some(d => d.status === 'buffer_queued' && d.publication?.status !== 'sent');
}

function watchingRelease(discover, manualId) {
  return token && state && !document.hidden && !get('workspace').hidden && !writing && !reading &&
    ((manualId && panel?.id === manualId) || state.drafts.some(releasing) || (discover && hasLinkedDraft(state)) ||
     (panel?.updateArticle && state.ideas.some(i => i.id === panel.id && i.articleState === 'draft')));
}

// Combined IDs are namespaced. Reload only origins with pending releases.
async function readReleases(discover) {
  const local = () => localApi('/state', undefined, AbortSignal.timeout(12000));
  if (workspaceView === localView) return { state: await local() };
  if (workspaceView !== combinedView) return { state: await loadRemote(currentLink(), localState.user) };
  const sources = new Map();
  for (const { workspace, snapshot } of targets.values()) sources.set(workspace, snapshot);
  const peers = links.filter(link => sources.has(link.id));
  await Promise.all([...sources].map(async ([id, snapshot]) => {
    if (!snapshot.drafts.some(releasing) && !(discover && hasLinkedDraft(snapshot))) return;
    try {
      sources.set(id, id ? await loadRemote(peers.find(l => l.id === id), localState.user) : await local());
    } catch (error) {
      if ([401, 403, 404].includes(error.status)) throw error;
      // A transient outage on one peer should not hide other releases.
    }
  }));
  return combineStates(sources.get('') ?? localState, peers.map(l => [l.id, l.name, sources.get(l.id)]));
}

async function updateReleases(discover = false, manualId) {
  if (backgroundReading || !watchingRelease(discover, manualId)) return;
  const session = sessionVersion, previous = state, view = workspaceView;
  const current = () => session === sessionVersion && view === workspaceView && previous === state && watchingRelease(discover, manualId);
  backgroundReading = true;
  try {
    const next = await readReleases(discover);
    if (!current()) return;
    const fresh = new Map(next.state.drafts.map(d => [d.id, d]));
    const changed = previous.drafts.filter(d => {
      const updated = fresh.get(d.id);
      return updated?.brandDisabled !== d.brandDisabled || updated?.version !== d.version && (releasing(d) || (updated && (releasing(updated) ||
        ['buffer_queued', 'queue_uncertain'].includes(updated.status))));
    });
    const latest = new Map(next.state.ideas.map(i => [i.id, i]));
    const updated = previous.ideas.filter(i => JSON.stringify(i.watch) !== JSON.stringify(latest.get(i.id)?.watch) ||
      i.articleUrl && (i.articleState !== latest.get(i.id)?.articleState ||
      i.articleUrl !== latest.get(i.id)?.articleUrl));
    if (!changed.length && !updated.length) return;
    if (next.targets) targets = next.targets;
    state = next.state;
    if (view === localView) localState = state;
    render();
    if (!get('drawer').open) return;
    if (panel?.type === 'draft' && changed.some(d => d.id === panel.id)) renderDraftContext(panel.id);
    if (!['idea', 'adapt'].includes(panel?.type)) return;
    const idea = latest.get(panel.id);
    if (!idea || !(changed.some(d => d.ideaId === panel.id || panel.included?.has(d.ideaId)) ||
        updated.some(i => i.id === panel.id))) return;
    if (panel.watch && JSON.stringify(idea.watch) !== JSON.stringify(panel.watch)) return openWatch(idea.id);
    panel.updateArticle?.(idea);
    panel.updateReleases?.(fresh, idea);
    for (const control of get('drawer-object').querySelectorAll('[data-release-id]')) {
      const draft = fresh.get(control.dataset.releaseId);
      if (draft) control.textContent = statusLabel(draft) + ' · ' + destinationLabel(destinationFor(draft)) +
        ' · ' + draft.text.slice(0, 80);
    }
  } catch (error) {
    if (current() && view !== localView && [403, 404].includes(error.status)) await refresh().catch(() => {});
  } finally { backgroundReading = false; }
}

function canRefreshReminders() {
  return token && state && workspaceView === localView && !document.hidden && !get('workspace').hidden &&
    !get('drawer').open && !writing && !reading;
}

setInterval(async () => {
  if (!canRefreshReminders()) return updateReleases(true);
  if (backgroundReading) return;
  const session = sessionVersion;
  backgroundReading = true;
  try {
    const next = await localApi('/state');
    if (session !== sessionVersion || !canRefreshReminders()) return;
    const changed = JSON.stringify({ ...state, now: next.now }) !== JSON.stringify(next) ||
      next.brands.some(({ timezone }) => localDate(state.now, timezone) !== localDate(next.now, timezone));
    localState = state = next;
    if (next.user.role === 'owner') {
      links = next.workspaces || [];
      workspaceStatus(next.workspaceError?.message || '');
    }
    if (changed) render();
  } catch {
    // Leave the current workspace intact during a transient network outage.
  } finally {
    backgroundReading = false;
  }
}, 60000);
setInterval(updateReleases, 5000);
document.addEventListener('visibilitychange', () => updateReleases(true));

function options(select, entries, value) {
  const current = Array.from(select.options, (option) => [option.value, option.textContent]);
  if (JSON.stringify(entries) === JSON.stringify(current)) return;
  select.replaceChildren(...entries.map(([id, name]) => {
    const option = node('option', name);
    option.value = id;
    return option;
  }));
  if (entries.some(([id]) => id === value)) select.value = value;
}

function brandFor(id) {
  return state.brands.find((brand) => brand.id === id);
}

function brandTone(brand) {
  const tones = ['plum', 'blue', 'green', 'ochre'];
  let hash = 2166136261;
  for (const character of brand.id) hash = (Math.imul(hash, 16777619) ^ character.codePointAt(0)) >>> 0;
  return tones[hash % tones.length];
}

function brandIdentity(brand, detail) {
  const identity = node('span', null, 'brand-identity subtle');
  const initial = Array.from(brand.name.trim())[0]?.toUpperCase() || '•';
  const glyph = node('span', initial, 'brand-glyph tone-' + brandTone(brand));
  glyph.setAttribute('aria-hidden', 'true');
  identity.append(glyph, node('span', brand.name + (detail ? ' · ' + detail : '')));
  return identity;
}

function localDate(time, timezone) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(time));
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return [values.year, values.month, values.day].join('-');
}

function displayTime(time, timezone, showDate = true) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: timezone, ...(showDate ? { month: 'short', day: 'numeric' } : {}), hour: 'numeric', minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(time));
}

function offsetDate(date, offset) {
  const day = new Date(date + 'T00:00:00Z');
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}

function dateLabel(date, format) {
  return new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', ...format })
    .format(new Date(date + 'T00:00:00Z'));
}

function badge(label, tone) {
  return node('span', label, 'badge' + (tone ? ' ' + tone : ''));
}

function destinationFor(draft) {
  return brandFor(draft.brandId).channels.find(({ id }) => id === draft.channel);
}

// Keep legacy network IDs readable on old drafts and through the API.
function configured(destination) {
  return !destination.archived && !(destination.provider === 'manual' && Object.hasOwn(channelGuidance, destination.id));
}

function destinationLabel(destination, compact = false) {
  const provider = { manual: 'Manual', buffer: 'Buffer', metricool: 'Metricool manual' }[destination.provider] || (isDirect(destination.provider) ? 'Direct publishing' : destination.provider);
  const network = state.networks.find(({ id }) => id === destination.network)?.name;
  const context = compact
    ? [destination.provider !== 'manual' && provider]
    : [network !== destination.name && network, provider, destination.accountName,
      destination.targetName !== destination.name && destination.targetName];
  return [...new Set([destination.name, ...context, destination.archived && 'Archived'].filter(Boolean))].join(' · ');
}

function textUsage(text, destination) {
  const { unit, limit, maxBytes, network } = destination;
  const { count, bytes, links } = measureText(text, destination);
  const over = limit != null && count > limit;
  const overBytes = maxBytes != null && bytes > maxBytes;
  const format = (n, units) => n + ' ' + (n === 1 ? units.slice(0, -1) : units);
  const counts = [limit == null ? format(count, unit || 'characters') :
    Math.abs(limit - count) + (over ? ' over the limit' : ' remaining')];
  if (overBytes && unit !== 'bytes') counts.push(format(bytes - maxBytes, 'bytes') + ' over the limit');
  const details = limit == null ? [] : [count + ' / ' + limit + ' ' + unit];
  if (maxBytes != null && (unit !== 'bytes' || limit !== maxBytes)) details.push(bytes + ' / ' + maxBytes + ' UTF-8 bytes');
  if (network === 'twitter') {
    details.push('Estimate only. Check the final length in X, which weights links and some characters differently.');
  } else if (network === 'mastodon' && destination.provider === 'buffer') {
    details.push('Buffer counts links as 23 units and skips the server in @user@server mentions.');
  } else if (links) details.push(network === 'linkedin'
    ? 'LinkedIn counts each link as 24 units'
    : 'Bluesky counts the host plus up to 16 more graphemes per link');
  return { over: over || overBytes, text: counts.join(' · '), details: details.join(' · ') };
}

function usageDisplay(container, output) {
  const wrapper = node('div', null, 'copy-usage subtle');
  const details = node('details');
  const meter = node('p');
  details.append(node('summary', 'Counting details'), meter);
  wrapper.append(output, details);
  container.append(wrapper);
  return (text, destination) => {
    const usage = textUsage(text, destination);
    output.textContent = usage.text;
    output.classList.toggle('over-limit', usage.over);
    details.hidden = !usage.details;
    meter.textContent = usage.details;
    return usage.over;
  };
}

const bufferProblems = {
  disconnected: ['Disconnected', 'Choose Refresh next to the channel in Buffer and sign in again.'],
  locked: ['Locked', 'Check your plan and unlock this channel in Buffer.'],
  key: ['Missing API key', 'Add a key under Channels → Manage connection.'],
  unavailable: ['Unavailable', 'Check the channel in Buffer, then recheck its connection here.'],
};

function bufferProblemsFor(brands, accountId) {
  return brands.flatMap(brand => brand.channels
    .filter(channel => channel.bufferIssue && (!accountId || channel.bufferAccountId === accountId))
    .map(channel => ({ brand, channel })));
}

function bufferAlert({ brand, channel }, planner = false) {
  const [reason, instruction] = bufferProblems[channel.bufferIssue];
  const network = state.networks.find(n => n.id === channel.network).name;
  const label = [...new Set([brand.name, network, channel.targetName || channel.name])].join(' · ');
  const box = node('div', null, 'buffer-alert');
  const detail = node('div');
  detail.append(node('strong', label), badge(reason, 'attention'),
    node('p', 'Draft delivery blocked. ' + instruction));
  const actions = node('div', null, 'actions');
  if (channel.bufferIssue !== 'key') {
    const link = node('a', 'Open Buffer channels ↗');
    link.href = 'https://publish.buffer.com/settings/channels';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    actions.append(link);
  }
  if (planner) {
    const control = channel.bufferIssue === 'key'
      ? button('Manage connection', () => connectionSettings(state.accounts.find(a => a.id === channel.bufferAccountId)))
      : button('Recheck Buffer', async () => {
        const session = token;
        control.disabled = true;
        control.textContent = 'Checking…';
        try {
          await localApi('/accounts/' + encodeURIComponent(channel.bufferAccountId) + '/discover', {});
          if (session !== token || workspaceView !== localView) return;
          await refresh(false);
          if (session !== token || workspaceView !== localView) return;
          const latest = state.brands.find(b => b.id === brand.id)?.channels.find(c => c.id === channel.id);
          notice(label + (latest?.canBuffer ? ' is connected.' : ' still needs attention.'), !latest?.canBuffer);
        } catch (error) {
          if (session === token && workspaceView === localView) notice(error.message, true);
        } finally {
          control.disabled = false;
          control.textContent = 'Recheck Buffer';
        }
      });
    control.dataset.focusKey = 'buffer:' + channel.id;
    actions.append(control);
  }
  box.append(detail);
  if (actions.childElementCount) box.append(actions);
  return box;
}

function pageLookup(destination) {
  if (!localPermission('canManageIntegrations') || !state.settingsEnabled ||
      !['facebook_page', 'linkedin'].includes(destination.network) || destination.provider !== 'buffer' ||
      destination.archived || destination.id === destination.network) return;
  const brand = state.brands.find(b => b.channels.some(c => c.id === destination.id));
  if (!brand) return;
  const path = destination.network === 'linkedin' ? '/linkedin-pages' : '/facebook-pages';
  const current = token;
  return async (options, signal) => {
    if (token !== current || workspaceView !== localView) throw new Error('Reopen the draft to check its connection.');
    if (options.mode === 'recheck') {
      const account = state.accounts.find(a => !a.archived && a.provider === 'buffer' && a.name === destination.accountName);
      if (!account) throw new Error('Check the Buffer connection in Channels.');
      await localApi('/accounts/' + encodeURIComponent(account.id) + '/discover', {});
      if (current === token && workspaceView === localView) await refresh(false);
      if (token !== current || workspaceView !== localView) throw new Error('Reopen the draft to check its connection.');
      options = { mode: 'list' };
    }
    return localApi(path, { brandId: brand.id, channel: destination.id, ...options }, signal);
  };
}

function formattingWarning() {
  const box = node('div', null, 'format-warning');
  box.setAttribute('role', 'status');
  const sample = node('code');
  box.append(node('strong', 'Markdown may show up as typed'), sample,
    node('span', 'Buffer sends plain text. Remove the formatting marks and keep URLs as plain links.'));
  box.hidden = true;
  return {
    box,
    update(text, channel) {
      const match = channel.provider === 'buffer' && markdownExample(text);
      box.hidden = !match;
      const chars = match ? [...match] : [];
      sample.textContent = chars.slice(0, 72).join('') + (chars.length > 72 ? '…' : '');
    },
  };
}

function usesHandles(channel) {
  return localPermission('canManageIntegrations') &&
    ['threads', 'bluesky', 'twitter'].includes(channel.network) && configured(channel);
}

function pagePreference(parent) {
  const key = 'postbox-match-pages-' + state.instanceId;
  const label = node('label', null, 'auto-pages');
  const box = node('input');
  box.type = 'checkbox';
  box.id = 'auto-pages';
  box.checked = true;
  try { box.checked = localStorage.getItem(key) !== 'off'; } catch { /* Private browsing. */ }
  box.onchange = () => {
    try { localStorage.setItem(key, box.checked ? 'on' : 'off'); } catch { /* Keep this form's choice. */ }
  };
  label.append(box, 'Mention other saved accounts in generated drafts');
  const help = node('p', 'Uses saved Buffer Pages and handles from Settings → Mentions. Review before saving. Remembered on this browser.', 'subtle');
  const group = node('div', null, 'auto-pages-setting');
  group.append(label, help);
  parent.append(group);
  return { box, group };
}

function liveUsage(form, input, destination, initial, single = false) {
  const output = node('output', '', 'copy-count subtle');
  output.id = input.id + '-count';
  output.htmlFor = input.id;
  output.setAttribute('aria-live', 'off');
  input.setAttribute('aria-describedby', [input.getAttribute('aria-describedby'), output.id].filter(Boolean).join(' '));
  const display = usageDisplay(form, output);
  const warning = formattingWarning();
  form.append(warning.box);
  const preference = single && state.inference?.profiles.some(p => p.textModel) ? pagePreference(form) : null;
  let current, picker, request;
  const update = event => {
    const channel = destination();
    if (current !== channel.id) {
      if (picker) picker.remove();
      request = pageLookup(channel);
      if (preference) preference.group.hidden = !request && !usesHandles(channel);
      const tags = current ? [] : initial;
      const issue = channel.bufferIssue && bufferProblems[channel.bufferIssue];
      picker = request || tags?.length ? pagePicker({ input, request, button, node, network: channel.network,
        issue, initial: tags }) : undefined;
      current = channel.id;
    }
    if (picker) picker.update(event);
    warning.update(input.value, channel);
    return display(input.value, channel);
  };
  update.mentions = () => picker?.choices().length ? picker.choices() : undefined;
  update.reset = tags => picker?.reset(tags || []);
  update.loadPages = (cache = new Map()) => {
    if (!request || (preference && !preference.box.checked)) return;
    const { network } = destination();
    if (!cache.has(network)) cache.set(network, request({ mode: 'saved' }, AbortSignal.timeout(4000))
      .then(result => result.pages).catch(() => null));
    return cache.get(network);
  };
  update.generated = (text, pages, enabled = true) => {
    const channel = destination();
    const brand = state.brands.find(b => b.channels.some(c => c.id === channel.id));
    const identities = [brand?.name, channel.targetName, channel.name];
    const auto = enabled && (!preference || preference.box.checked);
    input.value = auto && usesHandles(channel)
      ? insertHandles(text, state.mentionHandles ?? [], channel.network, identities) : text;
    update();
    if (!auto || !picker || pages === undefined) return;
    if (!pages) return drawerError('Saved Pages could not load. Review the copy and select any tags manually.');
    picker.reset(matchPages(text, pages, identities, picker.choices()));
  };
  input.addEventListener('input', update);
  update();
  return update;
}

function draftTitle(draft) {
  return state.ideas.find((idea) => idea.id === draft.ideaId)?.title || destinationFor(draft)?.name || draft.channel;
}

function inView(brand, view) {
  if (view === overviewView) return brand.overview !== false;
  return view === allBrandsView || brand.id === view;
}

function renderBrandFilter() {
  const filter = get('brand-filter');
  const separate = state.brands.filter((brand) => brand.overview === false).length;
  const showOverview = separate > 0 && (workspaceView === combinedView || separate < state.brands.length);
  const entries = state.brands.map(({ id, name }) => [id, name]);
  if (state.brands.length > 1 || showOverview) {
    const all = [allBrandsView, 'All brands'];
    if (showOverview) entries.unshift([overviewView, 'Overview'], all);
    else if (separate === 0) entries.unshift(all);
    else entries.push(all);
  }
  if (localPermission('canManageIntegrations') && state.settingsEnabled && entries.length) {
    entries.push(['@add-brand', '＋ Add new brand']);
  }
  options(filter, entries, filter.value);
  filter.dataset.previous = filter.value;
  filter.disabled = !entries.length;
  get('overview-note').hidden = filter.value !== overviewView;
  get('overview-note-text').textContent = separate + (separate === 1 ? ' brand separate' : ' brands separate');
  return filter.value;
}

function render() {
  const selector = get('workspace-filter');
  options(selector, [[localView, 'Local workspace'],
    ...links.map(({ id, name }) => [id, name]),
    ...(links.length ? [[combinedView, 'All workspaces']] : []),
  ], workspaceView);
  selector.value = workspaceView;
  get('workspace-control').hidden = !links.length;
  const combined = workspaceView === combinedView;
  const local = workspaceView === localView;
  const owner = local && state.user.role === 'owner';
  const canCreate = local || mayCreate(state);
  const focused = document.activeElement;
  const focusKey = focused?.dataset.focusKey;
  const fallbackKey = focused?.closest('.day')?.querySelector('.day-heading')?.dataset.focusKey;
  const wasOverviewLink = focused === get('view-all-brands');
  const agenda = get('agenda');
  const agendaScroll = agenda.scrollLeft;
  const view = renderBrandFilter();
  const brands = state.brands.filter((brand) => inView(brand, view));
  const brandIds = new Set(brands.map(({ id }) => id));
  const visible = (id) => brandIds.has(id);
  const ideas = state.ideas.filter(({ brandId }) => visible(brandId));
  const drafts = state.drafts.filter(({ brandId }) => visible(brandId));
  const ctx = {
    state, view, brands, drafts, get, node, button, brandTone, brandIdentity, localDate,
    displayTime, dateLabel, offsetDate, badge, draftTitle, destinationLabel, destinationFor,
    draftAttention, statusLabel, render,
    openDraft: combined ? (id) => openWorkspaceItem('drafts', id) : openDraft,
    openNewIdea: combined ? (id, date) => openWorkspaceItem('brands', id, date) : openNewIdea,
  };
  const { name, role } = state.user;
  const invitedEditor = role === 'editor' && state.user.canManageLogin;
  get('identity').textContent = state.user.teamName ? state.user.teamName + ' · ' + state.user.teamRole : invitedEditor ? 'Editor' : name.trim().toLowerCase() === role ? name : name + ' · ' + role;
  const empty = owner && state.settingsEnabled && !state.brands.length;
  get('empty-planner').hidden = !empty;
  get('brand-filter').parentElement.hidden = empty;
  get('week-range').hidden = empty;
  get('new-idea').hidden = empty;
  document.querySelector('.agenda-section').hidden = empty;
  document.querySelector('.desk').hidden = empty;
  get('new-idea').disabled = combined || !canCreate || !state.brands.length;
  get('security-nudge').hidden = !local || state.user.protected !== false || dismissed;
  const manage = localPermission('canManageIntegrations');
  get('manage-channels').hidden = !manage;
  const issues = manage ? bufferProblemsFor(brands) : [];
  const alerts = get('buffer-alerts');
  alerts.hidden = !issues.length;
  alerts.replaceChildren(...issues.slice(0, 2).map(issue => bufferAlert(issue, true)));
  if (issues.length > 2) alerts.append(button('Review all ' + issues.length + ' channel problems', () => manageChannels()));
  get('settings').hidden = !manage && !(local && state.user.canManageLogin);
  get('settings').textContent = manage ? 'Settings' : 'Account';
  get('system-health').hidden = !owner || state.outstandingAlerts === undefined;
  if (owner) healthCount(state.outstandingAlerts);
  const groups = new Map();
  for (const idea of ideas) {
    const key = idea.groupId ?? idea.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(idea);
  }
  get('idea-count').textContent = groups.size;
  renderAgenda(ctx);
  for (const gap of agenda.querySelectorAll('.gap')) {
    const target = targets.get('brands:' + gap.dataset.focusKey.slice('gap:0000-00-00:'.length));
    if (combined ? !target || (target.workspace && !mayCreate(target.snapshot)) : !canCreate) gap.remove();
  }
  get('ideas').replaceChildren(...[...groups.values()].map((versions) => {
    const idea = versions.find(version => !version.brandDisabled) ?? versions[0];
    const card = button('', () => combined ? openWorkspaceItem('ideas', idea.id) : openIdea(idea.id), 'card');
    card.dataset.focusKey = 'idea:' + idea.id;
    card.append(node('span', idea.title, 'card-title'));
    for (const version of versions) {
      card.append(brandIdentity(brandFor(version.brandId), version.brandDisabled ? 'Disabled for this idea' : version.source));
      if (version.watch && !['processed', 'cancelled'].includes(version.watch.status)) {
        card.append(badge(watchLabel(version.watch), version.watch.status === 'approved' ? 'approved' : 'review'));
      }
    }
    if (idea.expired) card.append(badge('Expired', 'attention'));
    return card;
  }));
  renderQueue(ctx);
  renderPublications(ideas, drafts, ctx.openDraft);
  if (!ideas.length) get('ideas').append(node('p', 'No ideas in this view.', 'empty'));
  agenda.scrollLeft = agendaScroll;
  if (focusKey) {
    const candidates = Array.from(get('workspace').querySelectorAll('[data-focus-key]'));
    const replacement = candidates.find((item) => item.dataset.focusKey === focusKey) ||
      candidates.find((item) => item.dataset.focusKey === fallbackKey) || get('brand-filter');
    replacement.focus({ preventScroll: true });
  } else if (wasOverviewLink && get('overview-note').hidden) {
    get('brand-filter').focus({ preventScroll: true });
  }
}

function draftAttention(draft) {
  if (['handed_off', 'buffer_draft', 'buffer_queued', 'published', 'archived'].includes(draft.status)) return '';
  if (draft.expired) return 'Expired';
  return draft.due ? 'Due' : '';
}

function drawerError(message) {
  const error = get('drawer-error');
  error.textContent = message;
  if (message) error.scrollIntoView({ block: 'center' });
}

// Only the active settings form participates in discard prompts. A suspended
// composer still protects the whole page from accidental reloads.
let channelComposer;
function hasEdits() {
  return formIsDirty?.() || assistantGuard?.isDirty() || assistantGuard?.isPending();
}

function updateGuard() {
  if (writing || hasEdits() || channelComposer?.snapshot.changed) window.addEventListener('beforeunload', warnBeforeUnload);
  else window.removeEventListener('beforeunload', warnBeforeUnload);
}

function warnBeforeUnload(event) {
  if (!writing && !hasEdits() && !channelComposer?.snapshot.changed) return;
  event.preventDefault();
  event.returnValue = true;
}

function clearFormGuard() {
  formIsDirty = assistantGuard = undefined;
  updateGuard();
}

function canDiscardForm() {
  if (assistantGuard?.isPending()) {
    if (panel?.type === 'adapt' && assistantGuard.isSaving?.()) {
      drawerError('Wait for the idea to finish saving.');
      return false;
    }
    if (panel?.type === 'federation') {
      drawerError('Wait for the workspace update to finish.');
      return false;
    }
    if (panel?.type === 'settings' || panel?.type === 'writing') {
      drawerError('Wait for the profile change to finish.');
      return false;
    }
    return window.confirm('Leave while the assistant is working? You may still be charged and the result will be lost.');
  }
  return !hasEdits() || window.confirm('Discard unsaved changes?');
}

function focusForm(control, block = 'nearest') {
  if (!control) return;
  control.focus({ preventScroll: true });
  control.scrollIntoView({ block });
}

// Only link to views. Never serialize form values, credentials or action confirmations.
function panelHash() {
  if (!panel) return '';
  const { type, id, workspace } = panel;
  const path = type === 'draft' ? 'drafts/' + id :
    ['adapt', 'idea', 'idea-brand', 'idea-brands'].includes(type) ? 'ideas/' + id : type;
  return '#/' + (workspace === localView ? '' : 'workspaces/' + workspace + '/') + path;
}

function updateAddress(replace = false) {
  const hash = panelHash();
  if (location.hash !== hash) {
    history[replace ? 'replaceState' : 'pushState'](null, '', location.pathname + location.search + hash);
  }
}

async function followAddress() {
  if (!token || !state || get('workspace').hidden || location.hash.startsWith('#invite=')) return;
  if (writing || reading || !canDiscardForm() ||
      (channelComposer?.snapshot.changed && !window.confirm('Discard the unsaved post?'))) {
    return updateAddress(true);
  }
  const route = location.hash;
  const match = /^#\/(?:workspaces\/([a-f0-9-]{36})\/)?([a-z-]+)(?:\/([a-f0-9-]{36}))?$/.exec(route);
  const [, workspace = localView, view, id] = match || [];
  channelComposer = undefined;
  clearFormGuard();
  panel = undefined;
  get('drawer').close();
  if (!route) return;
  const unavailable = () => {
    notice('This link is unavailable for this account. Check the workspace and your access.', true);
    updateAddress(true);
  };
  if (!match || (workspace !== localView && !links.some(l => l.id === workspace))) return unavailable();
  if (workspace !== workspaceView) await switchWorkspace(workspace);
  if (!token || location.hash !== route || workspaceView !== workspace) return;
  if (view === 'ideas' && id) openIdea(id);
  else if (view === 'drafts' && id) openDraft(id);
  else if (view === 'new-idea' && !id && state.brands.length) openNewIdea();
  else if (!id && workspace === localView) {
    if (view === 'settings') openSettings();
    else if (view === 'mentions') openMentions();
    else if (view === 'channels') manageChannels();
    else if (view === 'writing' && state.user.role === 'owner' && state.inference) openWriting();
    else if (view === 'federation') openFederation();
    else if (view === 'posthog') openPostHog();
    else if (view === 'health') get('system-health').click();
  }
  if (!panel) unavailable();
}
window.addEventListener('popstate', followAddress);

function showPanel(type, id, title) {
  if (!canDiscardForm()) return false;
  clearFormGuard();
  panel = { type, id, workspace: workspaceView };
  updateAddress();
  const link = currentLink();
  const context = get('drawer-workspace');
  context.textContent = link ? link.name + ' · ' + link.origin : '';
  context.hidden = !link;
  const heading = get('drawer-title');
  heading.textContent = title;
  heading.tabIndex = -1;
  drawerError('');
  get('drawer-object').replaceChildren();
  get('drawer-form').replaceChildren();
  const drawer = get('drawer');
  const close = get('close-drawer');
  close.textContent = channelComposer ? 'Back to post' : '×';
  close.setAttribute('aria-label', channelComposer ? 'Back to post' : 'Close panel');
  drawer.classList.toggle('idea-stage', type === 'new-idea');
  drawer.classList.toggle('compose-stage', type === 'adapt');
  if (!drawer.open) drawer.showModal();
  drawer.scrollTop = 0;
  heading.focus({ preventScroll: true });
  return true;
}

function field(form, id, label, element) {
  const caption = node('label', label);
  caption.htmlFor = id;
  element.id = id;
  form.append(caption, element);
  return element;
}

function textField(form, id, label, maxLength, { multiline = false, required = true, value = '' } = {}) {
  const input = field(form, id, label, node(multiline ? 'textarea' : 'input'));
  input.required = required;
  input.maxLength = maxLength;
  input.value = value;
  return input;
}

function makeForm(label, submit) {
  const form = node('form');
  const save = node('button', label, 'primary');
  const workspace = workspaceView;
  const sessionToken = token;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!form.isConnected || !get('drawer').open || workspace !== workspaceView || sessionToken !== token || reading) return;
    submit();
  });
  get('drawer-form').replaceChildren(form);
  const finish = (dynamic = false) => {
    form.append(save);
    const capture = () => [...form.elements].filter((control) => control.matches('input:not(#auto-pages), select, textarea'));
    const initialFields = capture();
    const values = () => JSON.stringify((dynamic ? capture() : initialFields).map((control) => control.type === 'checkbox' ? control.checked : control.value));
    const initial = values();
    formIsDirty = () => values() !== initial;
    form.addEventListener('input', updateGuard);
    form.addEventListener('change', updateGuard);
  };
  return { form, finish, save };
}

async function write(path, payload, onSuccess, onSaved) {
  const dialog = get('drawer');
  if (writing || reading || !dialog.open || panel?.workspace !== workspaceView) return;
  writing = true;
  window.addEventListener('beforeunload', warnBeforeUnload);
  notice('');
  sessionVersion++;
  const workspace = workspaceView;
  dialog.classList.add('is-saving');
  const controls = [...dialog.querySelectorAll('button')].filter((control) => !control.disabled);
  for (const control of controls) control.disabled = true;
  drawerError('');
  try {
    let result;
    try {
      result = await api(path, payload);
    } catch (error) {
      const message = error.message || 'Could not save.';
      drawerError(message);
      try {
        await refresh(true, path === '/draft-batch' && error.status !== 403);
        if (!dialog.open || workspaceView !== workspace) notice(message, true);
      } catch {
        notice(message, true);
      }
      return;
    }
    clearFormGuard();
    onSaved?.(result);
    if (path === '/team') {
      // The invitation code is only returned once. No snapshot refresh is needed.
      onSuccess(result);
      return;
    }
    const bufferStatus = path.endsWith('/buffer') ? result.draft?.status : null;
    const bufferGuidance = {
      approved: 'Buffer rejected this draft. It remains approved.',
      scheduled: 'Buffer rejected this draft. It remains scheduled for handoff.',
      uncertain: 'Buffer may have received this draft. Check Buffer and record the outcome before trying another handoff.',
    };
    const publishStatus = path.endsWith('/publish') ? result.draft?.status : null;
    const publishGuidance = {
      approved: 'The provider rejected the post. It remains approved.',
      scheduled: 'The provider rejected the post. It remains scheduled.',
      publish_uncertain: 'The provider may have published this post. Check the destination and record the outcome before retrying.',
    };
    const fallback = bufferGuidance[bufferStatus] || publishGuidance[publishStatus];
    const handoffMessage = fallback &&
      (typeof result.message === 'string' && result.message.trim() ? result.message : fallback);
    try {
      await refresh(false, path === '/draft-batch');
    } catch {
      if (path === '/draft-batch' && workspaceView === workspace && dialog.open && token && canComposeBatch()) {
        // Keep the confirmed rows available even if the immediate refresh failed.
        const known = new Set(state.drafts.map(draft => draft.id));
        state.drafts.unshift(...result.drafts.filter(draft => !known.has(draft.id)));
        render();
        onSuccess(result);
        notice('Drafts saved. Refresh the queue when you finish editing.');
      } else if (channelComposer && workspace === localView && dialog.open) {
        drawerError('Saved. Refresh channels before returning to your post.');
        get('drawer-object').prepend(button('Refresh channels', async () => {
          if (reading || writing) return;
          try { await refresh(); if (channelComposer && dialog.open) manageChannels(); }
          catch { drawerError('Could not refresh channels. Try again.'); }
        }));
      } else if (handoffMessage && workspace === localView) {
        state.drafts = state.drafts.map((draft) => draft.id === result.draft.id ? result.draft : draft);
        render();
        onSuccess(result);
        drawerError(handoffMessage);
        notice('Refresh to load the latest workspace.');
      } else {
        dialog.close();
        notice(handoffMessage || 'Saved. Refresh to load the latest workspace.', Boolean(handoffMessage));
      }
      return;
    }
    if (workspaceView !== workspace) {
      if (handoffMessage) notice(handoffMessage, true);
      return;
    }
    onSuccess(result);
    if (handoffMessage) drawerError(handoffMessage);
  } finally {
    writing = false;
    updateGuard();
    dialog.classList.remove('is-saving');
    for (const control of controls) control.disabled = false;
  }
}

function openNewIdea(brandId = state.brands.find((brand) => inView(brand, get('brand-filter').value))?.id, date) {
  if (reading || workspaceView === combinedView || (workspaceView !== localView && !mayCreate(state))) return;
  if (!showPanel('new-idea', null, 'New idea')) return;
  let rewriting = false;
  const { form, finish } = makeForm('Save idea', () => {
    const variants = choices.filter(c => c.check.checked).map(c => ({ brandId: c.id, angle: c.angle.value.trim() }));
    if (!variants.length || writing || rewriting) return;
    if (!title.value.trim()) return drawerError('Give your idea a title.');
    const scope = variants.length === 1 && !variants[0].angle ? { brandId: variants[0].brandId } : { variants };
    write('/ideas', { ...scope, title: title.value.trim(), body: body.value }, ({ idea }) => {
      openIdea(idea.id, false, false, form.querySelector('#idea-profile')?.value);
    }, ({ idea }) => {
      if (date && idea.brandId === brandId) workspaceGaps.set(workspaceKey(workspaceView, idea.id), date);
    });
  });
  const brief = node('section', null, 'idea-brief');
  brief.append(node('h3', 'Shared brief'), node('p', 'Every selected brand gets this title and brief.', 'subtle'));
  const title = textField(brief, 'idea-title', 'Title', 160);
  title.placeholder = 'What’s the idea?';
  const body = textField(brief, 'idea-body', 'Brief (optional)', 8000, { multiline: true, required: false });
  body.placeholder = 'Collect the story, key facts and links here…';
  const brands = node('fieldset', null, 'idea-brands');
  brands.append(node('legend', 'Brands'), node('p', 'Choose one or more. Each angle stays with its brand.', 'subtle'));
  const ordered = [...state.brands].sort((a, b) => Number(b.id === brandId) - Number(a.id === brandId));
  const choices = ordered.map(brand => {
    const row = node('div', null, 'idea-choice');
    const label = node('label');
    const check = node('input');
    check.type = 'checkbox';
    check.name = 'brand';
    check.value = brand.id;
    check.checked = brand.id === brandId;
    label.append(check, brandIdentity(brand));
    row.append(label);
    const detail = node('div');
    const angle = textField(detail, 'angle-' + brand.id, 'Angle (optional)', 1000, { multiline: true, required: false });
    angle.setAttribute('aria-label', brand.name + ' angle (optional)');
    angle.placeholder = 'What matters to this audience?';
    detail.hidden = !check.checked;
    row.append(detail);
    brands.append(row);
    check.addEventListener('change', () => {
      if (!check.checked && angle.value.trim() && !window.confirm('Leave out ' + brand.name + ' and its angle when saving?')) {
        check.checked = true;
      }
      detail.hidden = !check.checked;
      update();
    });
    return { check, angle, id: brand.id };
  });
  form.append(brief, brands);
  finish();
  const save = form.querySelector('.primary');
  const footer = node('div', null, 'idea-footer');
  const status = node('span', '', 'subtle');
  status.setAttribute('role', 'status');
  footer.append(status, save);
  form.append(footer);
  const profiles = workspaceView === localView && state.inference?.profiles.filter(p => p.textModel);
  if (profiles?.length) {
    const current = panel;
    const profile = field(brief, 'idea-profile', 'Writing profile', node('select'));
    options(profile, profiles.map(p => [p.id, p.name + ' · ' + p.textModel]));
    const sync = rewriteTools({
      input: body, title, writer: () => profiles.find(p => p.id === profile.value),
      generate: (payload, signal) => localApi('/inference/generate', payload, signal),
      active: () => panel === current && form.isConnected && get('drawer').open && !writing,
      setPending(value) {
        form.inert = rewriting = value;
        update();
        updateGuard();
      },
      node, button,
    });
    assistantGuard = { isDirty: () => false, isPending: () => rewriting };
    form.addEventListener('input', () => sync(rewriting));
    sync();
  }
  function update() {
    const count = choices.filter(c => c.check.checked).length;
    save.disabled = !count || writing || rewriting;
    save.textContent = count > 1 ? 'Save for ' + count + ' brands' : 'Save idea';
    status.textContent = count ? 'Drafts and approvals stay separate.' : 'Select at least one brand.';
    if (date && choices[0].check.checked) status.textContent = 'Planning for ' +
      dateLabel(date, { weekday: 'long', month: 'long', day: 'numeric' }) + ' · ' + ordered[0].name;
  }
  update();
  focusForm(title);
}

function instagramImageField(form, id, value = '') {
  const input = textField(form, id, 'Public JPEG image URL', 2048, { value, required: false });
  input.type = 'url';
  input.pattern = 'https://.+';
  const hint = node('p', 'Use an HTTPS URL that the provider can access. An image is required before approval.', 'subtle');
  hint.id = id + '-hint';
  input.setAttribute('aria-describedby', hint.id);
  form.append(hint);
  return input;
}

function externalLink(url, label, className) {
  const link = node('a', label, className);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.referrerPolicy = 'no-referrer';
  return link;
}

function appendImageLink(container, value) {
  const url = /^https:\/\//i.test(value || '') && URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.username || url.password) return;
  const image = node('p', null, 'image-link subtle');
  image.append(externalLink(url.href, 'Open image ↗', 'image-preview-link'), node('span', url.hostname));
  container.append(image);
}

function renderPublications(ideas, drafts, showDraft) {
  const results = get('publication-results');
  const list = get('publication-list');
  const rows = drafts.filter(d => ['buffer_queued', 'published', 'queue_uncertain', 'publish_uncertain'].includes(d.status))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const groups = new Map();
  const byId = new Map(ideas.map(i => [i.id, i]));
  let live = 0, problems = 0;
  for (const row of rows) {
    const idea = byId.get(row.ideaId);
    if (!idea) continue;
    const key = idea.groupId || idea.id;
    if (!groups.has(key)) groups.set(key, { title: idea.title, drafts: [] });
    groups.get(key).drafts.push(row);
    if (row.status === 'published' || row.publication?.status === 'sent') live++;
    else if (row.status.endsWith('_uncertain') || (row.publication && !['scheduled', 'sending'].includes(row.publication.status))) problems++;
  }
  results.hidden = !groups.size;
  const count = [live + ' published', problems && problems + ' to check',
    rows.length - live - problems && (rows.length - live - problems) + ' pending'].filter(Boolean).join(' · ');
  if (get('publication-count').textContent !== count) get('publication-count').textContent = count;
  const scroll = list.scrollTop;
  list.replaceChildren();
  for (const group of groups.values()) {
    const section = node('section');
    section.append(node('h3', group.title));
    for (const draft of group.drafts) {
      const brand = brandFor(draft.brandId);
      const destination = destinationFor(draft);
      const line = node('div', null, 'publication-row');
      const open = button('', () => showDraft(draft.id));
      open.dataset.focusKey = 'result:' + draft.id;
      const network = state.networks.find(n => n.id === destination.network)?.name || destination.network;
      const account = destination.targetName || destination.name;
      open.append(brandIdentity(brand, [network, account !== brand.name && account !== network && account,
        destination.provider === 'buffer' ? 'Buffer' : 'Direct'].filter(Boolean).join(' · ')));
      const at = draft.publication?.sentAt;
      const published = draft.status === 'published' || draft.publication?.status === 'sent';
      line.append(open, node('span', statusLabel(draft) + (at && Number.isFinite(Date.parse(at)) ?
        ' · ' + displayTime(at, brand.timezone) : ''), published ? 'result-live' : 'subtle'));
      const link = viewPostLink(draft, destination);
      if (link) {
        link.dataset.focusKey = 'post:' + draft.id;
        line.append(link);
      } else if (published) line.append(node('span', 'No link returned', 'subtle'));
      section.append(line);
    }
    list.append(section);
  }
  list.scrollTop = scroll;
}

function viewPostLink(draft, destination) {
  if (draft.publication?.status === 'sent' && typeof draft.publication.url === 'string') {
    const url = URL.parse(draft.publication.url);
    if (url?.protocol === 'https:' && !url.username && !url.password) {
      return externalLink(url.href, 'View post ↗', 'view-post-link');
    }
  }
  if (draft.status !== 'published' || destination.provider !== 'bluesky' || !draft.postId) return;
  const match = /^at:\/\/(did:(?:plc|web):[A-Za-z0-9._:%-]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._~:-]{1,512})$/.exec(draft.postId);
  if (!match || match[0] !== draft.postId || match[2] === '.' || match[2] === '..') return;
  return externalLink('https://bsky.app/profile/' + encodeURIComponent(match[1]) +
    '/post/' + encodeURIComponent(match[2]), 'View post ↗', 'view-post-link');
}

async function openEmDash(id) {
  const session = token;
  notice('Opening the article in Postbox…');
  try {
    const idea = await localApi('/emdash', { id }, AbortSignal.timeout(20000));
    if (session !== token || panel || workspaceView !== localView) return;
    await refresh(false);
    if (session !== token || panel || workspaceView !== localView) return;
    history.replaceState(null, '', location.pathname + '#/ideas/' + idea.id);
    notice('');
    openIdea(idea.id);
  } catch (error) {
    if (session === token) notice(error.message || 'Could not open this article. Refresh to try again.', true);
  }
}

const liveRule = 'Postbox checks the exact URL about once a minute while posts are waiting. A public HTML response (HTTP 200) counts as live. A 404 means waiting. Redirects and other errors pause release.';

function openPublicSites(idea) {
  if (!showPanel('settings', null, 'Supported sites')) return;
  const back = () => idea ? openPageLink(idea) : openSettings();
  get('drawer-object').append(button(idea ? '← Page link' : '← Settings', back, 'catalog-back'),
    node('p', 'Allow public HTTPS sites for your brands. Include each subdomain separately.'),
    node('p', 'Linked pages check every minute. Publish when live watches check hourly after approval.', 'subtle'));
  const { form, finish } = makeForm('Save sites', () => {
    const sites = input.value.split('\n').map(site => site.trim()).filter(Boolean);
    write('/public-sites', { sites, watchPresets: options.filter(o => o.checked).map(o => o.value) }, () => idea ? openPageLink(idea) : openSettings('Supported sites saved.'));
  });
  const input = textField(form, 'public-sites', 'HTTPS sites · one per line', 12000,
    { multiline: true, required: false, value: state.publicSites.join('\n') });
  input.placeholder = 'https://example.com\nhttps://blog.example.com';
  input.spellcheck = false;
  const extras = node('details', null, 'watch-presets');
  extras.open = !!state.watchPresets?.length;
  extras.append(node('summary', 'Optional watch presets'),
    node('p', 'Recognize these public links in Publish when live. Each preset allows only its built-in release check.', 'subtle'));
  const options = Object.entries(presets).map(([id, preset]) => {
    const label = node('label');
    const box = node('input');
    box.type = 'checkbox';
    box.value = id;
    box.checked = state.watchPresets?.includes(id) ?? false;
    label.append(box, node('strong', preset.name), node('span', preset.label, 'subtle'));
    extras.append(label);
    return box;
  });
  form.append(extras);
  finish();
  input.focus();
}

function openPageLink(idea) {
  if (!showPanel('idea', idea.id, 'Page link')) return;
  const back = () => openIdea(idea.id);
  const context = get('drawer-object');
  context.append(button('← Back to idea', back, 'catalog-back'), node('strong', idea.title),
    node('p', liveRule, 'subtle'));
  const sites = state.publicSites;
  context.append(node('p', sites.length ? 'Supported sites · ' + sites.join(', ') : 'Add a supported site before linking a page.'),
    button('Manage supported sites', () => openPublicSites(idea)));
  if (!sites.length && !idea.articleUrl) return;
  const apply = articleUrl => write('/ideas/' + idea.id + '/page', {
    articleUrl, previousUrl: idea.articleUrl ?? null, ideaRevision: idea.ideaRevision,
  }, back);
  const { form, finish } = makeForm('Save & check page', () => apply(input.value.trim()));
  const input = textField(form, 'page-url', 'Public HTTPS URL', 1600, { value: idea.articleUrl ?? '' });
  input.type = 'url';
  input.placeholder = 'https://example.com/posts/summer-guide';
  form.append(node('p', 'Use the final URL without a query or fragment. This link controls release. Add it to your post text separately.', 'subtle'),
    node('p', 'Changing or removing this link resets reviews, approvals and schedules for all brand versions. Check the copy before approving again.', 'notice'));
  finish();
  if (idea.articleUrl) form.append(button('Remove link', () => {
    if (confirm('Remove this link and reset outstanding approvals for all brand versions?')) apply(null);
  }));
  input.focus();
}

function openWatch(id, preview = false) {
  const idea = state.ideas.find(item => item.id === id);
  if (!idea || !localPermission('canDeliver') || !showPanel('idea', id, 'Publish when live')) return;
  const root = node('div');
  get('drawer-object').append(root);
  const check = watchPanel({
    idea, state, root, back: () => openIdea(id), write, reopen: run => openWatch(id, run),
    check: localApi, node, button, brandIdentity, destinationFor, externalLink, textUsage, statusLabel,
    displayTime, error: drawerError, makeForm, field, textField, markedCopy,
  });
  if (check) panel.watch = idea.watch;
  if (preview) check?.click();
}

function articleInfo(idea, editable = false) {
  const remote = workspaceView !== localView;
  const manual = !idea.source;
  const manage = !remote && editable && manual && !idea.expired && state.user.role === 'owner' && state.publicSites;
  const row = node('div', null, 'meta article-source');
  if (editable && localPermission('canDeliver')) {
    const versions = state.ideas.filter(i => i.id === idea.id || (idea.groupId && i.groupId === idea.groupId));
    for (const version of versions) {
      if (version.brandDisabled || version.source || version.articleUrl || version.expiresAt) continue;
      if (!version.watch && !state.drafts.some(d => d.ideaId === version.id && destinationFor(d)?.provider === 'buffer')) continue;
      const name = versions.length > 1 ? ' · ' + brandFor(version.brandId).name : '';
      const status = version.watch ? ' · ' + watchLabel(version.watch) : '';
      const action = button('Publish when live' + name + status, () => {
        if (writing || reading || hasEdits()) return drawerError('Save your changes before choosing posts to watch.');
        openWatch(version.id);
      });
      action.dataset.watchIdea = version.id;
      row.append(action);
    }
  }
  if (!idea.articleUrl && !manage && !row.childElementCount) return;
  if (idea.articleUrl) {
    const info = node('span', null, 'meta');
    info.setAttribute('role', 'status');
    row.append(info);
    panel.updateArticle = latest => {
      const live = latest.articleState === 'live';
      const status = live ? 'Article live' : latest.articleState === 'draft' ? 'Article unpublished' : 'Article unavailable';
      const pageStatus = live ? 'Page live' : latest.articleState === 'draft' ? 'Waiting for page' : 'Check unavailable';
      info.replaceChildren(badge(manual ? pageStatus : status, live ? 'approved' : 'attention'));
      if (!remote && latest.articleUrl) info.append(live ? externalLink(latest.articleUrl, latest.articleUrl) : node('span', latest.articleUrl));
    };
    panel.updateArticle(idea);
  }
  if (manage) row.append(button(idea.articleUrl ? 'Edit link' : 'Attach page URL', () => openPageLink(idea)));
  if (!remote && manual && idea.articleUrl) {
    if (editable && localPermission('canQueue')) row.append(button('Check now', () => {
      if (hasEdits()) return drawerError('Save your edits before refreshing the page status.');
      write('/ideas/' + idea.id + '/check-page', {}, () => openIdea(idea.id));
    }));
    if (!editable || idea.articleState === 'unavailable') row.append(node('span', liveRule, 'subtle'));
  }
  get('drawer-object').append(row);
}

function ideaVersions(idea) {
  return [idea, ...state.ideas.filter(item => idea.groupId && item.groupId === idea.groupId && item.id !== idea.id)];
}

function canManageIdeaBrands(idea) {
  return workspaceView === localView && state.user.role === 'owner' && !idea.source && !idea.expired;
}

function availableIdeaBrands(idea) {
  if (!canManageIdeaBrands(idea)) return [];
  const used = new Set(ideaVersions(idea).map(item => item.brandId));
  return state.brands.filter(brand => !used.has(brand.id));
}

function ideaBrandsButton(idea) {
  if (!canManageIdeaBrands(idea)) return;
  const manage = button('Manage brands', () => openIdeaBrands(idea.id));
  manage.id = 'manage-idea-brands';
  const actions = node('div', null, 'actions');
  actions.append(manage);
  get('drawer-object').append(actions);
}

function openIdeaBrands(id, message) {
  const idea = state.ideas.find(item => item.id === id);
  if (!idea || !canManageIdeaBrands(idea) || reading ||
      !showPanel('idea-brands', id, 'Manage brands')) return;
  const target = get('drawer-object');
  target.append(button('← ' + idea.title, () => openIdea(id, false), 'catalog-back'));
  if (message) {
    const feedback = node('p', message, 'notice');
    feedback.setAttribute('role', 'status');
    target.append(feedback);
  }
  if (availableIdeaBrands(idea).length) {
    const add = button('Add brand', () => openIdeaBrandForm(id), 'catalog-back');
    add.id = 'add-idea-brand';
    target.append(add);
  }
  for (const version of ideaVersions(idea)) {
    const brand = brandFor(version.brandId);
    const row = node('section', null, 'account-card idea-brand-row');
    row.dataset.ideaBrand = version.brandId;
    const heading = node('div', null, 'meta');
    heading.append(brandIdentity(brand), badge(version.brandDisabled ? 'Disabled' : 'Enabled'));
    row.append(heading);
    const drafts = state.drafts.filter(draft => draft.ideaId === version.id);
    row.append(node('p', drafts.length + (drafts.length === 1 ? ' saved draft' : ' saved drafts'), 'subtle'));
    const control = button(version.brandDisabled ? 'Re-enable brand' : 'Disable brand',
      () => openIdeaBrandState(id, version.id));
    control.setAttribute('aria-label', (version.brandDisabled ? 'Re-enable ' : 'Disable ') + brand.name);
    const actions = node('div', null, 'actions');
    actions.append(button('View idea version', () => openIdea(version.id, false, true)), control);
    row.append(actions);
    target.append(row);
  }
}

function openIdeaBrandState(id, versionId) {
  const version = state.ideas.find(item => item.id === versionId);
  if (!version || !canManageIdeaBrands(version) || reading || writing) return;
  const brand = brandFor(version.brandId);
  const enabled = version.brandDisabled;
  const title = (enabled ? 'Re-enable ' : 'Disable ') + brand.name;
  if (!showPanel('idea-brands', id, title)) return;
  const target = get('drawer-object');
  target.append(button('← Manage brands', () => openIdeaBrands(id), 'catalog-back'),
    node('p', enabled ? 'Allow drafting and publishing actions for this brand on this idea again.' :
      'Stop new drafting and publishing for this brand on this idea. Its copy, drafts and history stay available.'));
  const drafts = state.drafts.filter(draft => draft.ideaId === version.id && draft.disableConflict);
  const approvedWatch = version.watch?.status === 'approved';
  if (!enabled && (drafts.length || approvedWatch)) {
    const conflicts = node('section', null, 'account-card');
    conflicts.id = 'idea-brand-conflicts';
    conflicts.append(node('strong', 'Resolve scheduling or delivery conflicts first'),
      node('p', 'Review these posts or release watches before disabling the brand. Existing schedules stay in place.', 'subtle'));
    for (const draft of drafts) {
      const when = draft.scheduledAt ? ' · ' + displayTime(draft.scheduledAt, brand.timezone) : '';
      const label = draft.disableConflict === 'buffer' ? 'Buffer schedule or unconfirmed post' : statusLabel(draft);
      conflicts.append(button(label + when + ' · ' + destinationLabel(destinationFor(draft)), () => openDraft(draft.id), 'saved-draft-link'));
    }
    if (approvedWatch) conflicts.append(button('Review approved release watch', () => openWatch(version.id), 'saved-draft-link'));
    target.append(conflicts);
    return;
  }
  const { finish } = makeForm(enabled ? 'Re-enable brand' : 'Disable brand', () => {
    write('/ideas/' + version.id + '/brand-state', { enabled: Boolean(enabled), ideaRevision: version.ideaRevision },
      () => openIdeaBrands(id, brand.name + (enabled ? ' re-enabled.' : ' disabled.')));
  });
  finish();
}

function openIdeaBrandForm(id) {
  const idea = state.ideas.find(item => item.id === id);
  const brands = idea && availableIdeaBrands(idea);
  if (reading || writing || !brands?.length || !showPanel('idea-brand', id, 'Add brand to idea')) return;
  get('drawer-object').append(button('← Manage brands', () => openIdeaBrands(id), 'catalog-back'));
  const { form, finish } = makeForm('Add brand', () => {
    const match = matches.find(item => item.id === existing.value && item.brandId === brand.value);
    write('/ideas/' + id + '/brands', {
      ideaRevision: idea.ideaRevision, brandId: brand.value,
      ...(match && { existing: { id: match.id, ideaRevision: match.ideaRevision } }),
    }, () => {
      openIdea(id, false);
      const feedback = node('p', 'Brand added.', 'notice');
      feedback.setAttribute('role', 'status');
      get('drawer-object').prepend(feedback);
    });
  });
  const brand = field(form, 'idea-brand-target', 'Brand', node('select'));
  options(brand, brands.map(item => [item.id, item.name]));
  const existing = field(form, 'idea-brand-existing', 'Idea version', node('select'));
  const shared = ['title', 'body', 'mainPost', 'expiresAt', 'articleUrl'];
  const matches = state.ideas.filter(item => !item.groupId && !item.source && !item.expired &&
    shared.every(key => (idea[key] ?? '') === (item[key] ?? '')));
  const hint = node('p', 'Linking keeps the existing idea and all its drafts. Standalone ideas appear here when their title, brief, main post, expiry and page URL match.', 'subtle');
  hint.id = 'idea-brand-match-help';
  existing.setAttribute('aria-describedby', hint.id);
  form.append(hint);
  const update = () => {
    const candidates = matches.filter(item => item.brandId === brand.value);
    options(existing, [['', 'Create a new brand version'], ...candidates.map(item => {
      const date = dateLabel(localDate(item.createdAt, brandFor(item.brandId).timezone),
        { month: 'short', day: 'numeric', year: 'numeric' });
      return [item.id, candidates.length === 1 ? 'Link existing idea' : 'Link idea from ' + date + ' · ' + item.id.slice(0, 8)];
    })], '');
    existing.value = '';
  };
  brand.addEventListener('change', update);
  update();
  finish();
  focusForm(brand);
}

function openIdea(id, focusComposer = true, single = false, profileId) {
  if (reading) return;
  const idea = state.ideas.find((item) => item.id === id);
  if (!idea) return;
  if (get('drawer').open && !canDiscardForm()) return;
  clearFormGuard();
  const filter = get('brand-filter');
  if (!inView(brandFor(idea.brandId), filter.value)) {
    filter.value = idea.brandId;
    render();
  }
  const siblings = ideaVersions(idea);
  if (!idea.expired && !idea.brandDisabled && canComposeBatch()) {
    const groups = siblings.filter(item => !item.expired && !item.brandDisabled).map(version => {
      const brand = brandFor(version.brandId);
      return { idea: version, brand, destinations: brand.channels.filter(configured) };
    });
    if (!single) return openAdaptation(idea, groups, { profileId });
  }
  if (!showPanel('idea', id, idea.title)) return;
  articleInfo(idea, true);
  ideaBrandsButton(idea);
  const context = get('drawer-object');
  const activeVersion = siblings.find(item => !item.brandDisabled && !item.expired);
  if (single && activeVersion && canComposeBatch()) context.append(button('← All channels', () => openIdea(activeVersion.id), 'catalog-back'));
  if (siblings.length > 1) {
    const versions = node('div', null, 'idea-versions');
    for (const version of siblings) {
      const tab = button('', () => {
        if (!writing && version.id !== id) openIdea(version.id, false, single);
      });
      tab.append(brandIdentity(brandFor(version.brandId), version.brandDisabled ? 'Disabled' : undefined));
      tab.setAttribute('aria-pressed', String(version.id === id));
      versions.append(tab);
    }
    context.append(node('strong', 'Single-brand drafts'), versions);
  } else context.append(brandIdentity(brandFor(idea.brandId)));
  if (idea.body) context.append(node('p', idea.body, 'prose'));
  if (idea.angle) {
    const angle = node('div', null, 'idea-angle');
    angle.append(node('strong', brandFor(idea.brandId).name + ' angle'), node('p', idea.angle, 'prose'));
    context.append(angle);
  }
  if (idea.expiresAt) context.append(node('p', (idea.expired ? 'Expired ' : 'Expires ') + displayTime(idea.expiresAt, brandFor(idea.brandId).timezone), 'subtle'));
  if (idea.brandDisabled) {
    context.append(node('p', 'Brand disabled for this idea. Saved copy and drafts remain available.', 'notice'));
    const copy = idea.brandPost || idea.mainPost;
    if (copy) {
      context.append(node('strong', idea.brandPost ? 'Brand post' : 'Shared main post'), node('p', copy, 'prose'));
    }
  }
  for (const draft of state.drafts.filter(d => d.ideaId === id && d.status !== 'archived')) {
    const link = button(statusLabel(draft) + ' · ' + destinationLabel(destinationFor(draft)) + ' · ' +
      draft.text.slice(0, 80), () => openDraft(draft.id), 'saved-draft-link');
    link.dataset.releaseId = draft.id;
    context.append(link);
  }
  if (idea.brandDisabled || idea.expired || (workspaceView !== localView && !mayCreate(state))) return;
  const destinations = brandFor(idea.brandId).channels.filter(configured);
  if (!destinations.length) {
    context.append(node('p', 'No destinations enabled for this brand yet.', 'empty'));
    if (localPermission('canManageIntegrations')) {
      context.append(button('Choose channels', () => manageChannels('', idea.brandId), 'primary'));
    }
    return;
  }
  const { form, finish } = makeForm('Create draft', () => {
    const payload = { ideaId: id, channel: channel.value, text: copy.value, mentions: updateCount.mentions() };
    if (selected().provider === 'instagram' && image.value.trim()) payload.imageUrl = image.value.trim();
    write('/drafts', payload, ({ draft }) => openDraft(draft.id));
  });
  const channel = field(form, 'draft-channel', 'Channel', node('select'));
  options(channel, destinations.map((destination) => [destination.id, destinationLabel(destination)]));
  const selected = () => destinations.find(({ id }) => id === channel.value);
  const guidance = node('p', '', 'subtle');
  guidance.id = 'channel-guidance';
  form.append(guidance);
  const copy = textField(form, 'draft-text', 'Draft copy', 8000, { multiline: true });
  copy.setAttribute('aria-describedby', guidance.id);
  const updateCount = liveUsage(form, copy, selected, undefined, true);
  const imageGroup = node('div', null, 'image-field');
  const image = instagramImageField(imageGroup, 'draft-image-url');
  form.append(imageGroup);
  const updateChannel = () => {
    const { network, provider } = selected();
    imageGroup.hidden = image.disabled = provider !== 'instagram';
    guidance.textContent = isDirect(provider) ? directCopyGuidance :
      provider === 'buffer' && network === 'mastodon' ? 'Write the Mastodon post as plain text. After approval you can send it to Buffer drafts.' :
      network === 'bluesky' ? 'Write the Bluesky post as plain text.' :
        channelGuidance[network]?.[1] || 'Include the copy and any notes for manual handoff.';
    updateCount();
  };
  channel.addEventListener('change', updateChannel);
  updateChannel();
  if (workspaceView === localView) assistantGuard = mountAssistant({ form, tags: updateCount, onGuardChange: updateGuard, input: copy, destination: selected, brand: brandFor(idea.brandId).name, idea, info: state.inference, api });
  finish();
  if (focusComposer) focusForm(channel);
}

function openAdaptation(idea, groups, previous) {
  if (!canComposeBatch() || !showPanel('adapt', idea.id, idea.title)) return;
  articleInfo(idea, true);
  ideaBrandsButton(idea);
  const link = currentLink();
  const current = panel;
  const { form, finish, save } = makeForm('Save drafts', async () => {
    if (guard.hasEdits()) return guard.saveEdits();
    const drafts = guard.drafts();
    if (!drafts || writing || current !== panel || !canComposeBatch()) return;
    form.inert = true;
    try {
      await write('/draft-batch', { ideaId: idea.id, drafts, ideaEdit: guard.ideaEdit() }, result => {
        if (result.ideas) applyIdeaChanges(result.ideas);
        const message = 'Saved ' + drafts.length + (drafts.length === 1 ? ' draft.' : ' drafts.');
        const remaining = guard.afterSave();
        if (remaining && !canComposeBatch()) {
          // The source accepted the save but no longer offers batch drafting.
          guard.showRecovery(message);
          assistantGuard = guard;
          updateGuard();
        } else if (remaining) {
          openAdaptation(idea, groups, { ...remaining, message });
        } else {
          get('drawer').close();
          notice(message + ' Review them in the queue.');
        }
      });
    } finally {
      form.inert = false;
    }
  });
  finish();
  function applyIdeaChanges(updated) {
    sessionVersion++;
    for (const { idea: version } of groups) {
      Object.assign(version, updated.find(row => row.id === version.id));
    }
    state.ideas = state.ideas.map(row => updated.find(saved => saved.id === row.id) ?? row);
    get('drawer-title').textContent = idea.title;
    render();
  }
  const disabled = ideaVersions(idea).filter(version => version.brandDisabled);
  for (const version of disabled) {
    const view = button('', () => openIdea(version.id, false, true), 'catalog-back');
    view.append(brandIdentity(brandFor(version.brandId), 'Disabled · View saved copy and drafts'));
    get('drawer-object').append(view);
  }
  const included = new Set(groups.map(group => group.idea.id));
  current.included = included;
  const attached = state.drafts.filter(d => included.has(d.ideaId) && d.status !== 'archived');
  // Older or disabled destinations cannot create new drafts, but their history still belongs to this idea.
  for (const draft of attached) {
    const destination = destinationFor(draft);
    if (destination && !configured(destination)) {
      const link = button(statusLabel(draft) + ' · ' + destinationLabel(destination) + ' · ' +
        draft.text.slice(0, 80), () => openDraft(draft.id), 'saved-draft-link');
      link.dataset.releaseId = draft.id;
      get('drawer-object').append(link);
    }
  }
  const guard = mountAdaptation({
    form, save, idea, groups, hasDisabledBrands: Boolean(disabled.length), previous,
    pagePreference: groups.some(g => g.destinations.some(d => pageLookup(d) || usesHandles(d))) ? pagePreference : null,
    existing: Map.groupBy(attached, d => d.ideaId + '/' + d.channel),
    openDraft, statusLabel,
    saveDraft: async (draft, changes) => {
      const { draft: updated } = await api('/drafts/' + draft.id + '/edit', { ...changes, version: draft.version });
      if (panel === current && get('drawer').open && workspaceView === current.workspace) {
        sessionVersion++;
        state.drafts = state.drafts.map(item => item.id === updated.id ? updated : item);
        render();
      }
      return updated;
    },
    single: () => openIdea(idea.id, false, true),
    workspace: link?.name,
    chooseChannels: !link && localPermission('canManageIntegrations') ? (brandId, snapshot) => {
      if (reading || writing || panel !== current || token == null) return;
      channelComposer = { idea, groups, brandId, snapshot, scroll: get('drawer').scrollTop };
      clearFormGuard();
      manageChannels('', brandId);
    } : null,
    saveIdea: !link && state.user.role === 'owner' && (!idea.source || idea.articleUrl) ? async edit => {
      const result = await api('/ideas/' + idea.id + '/edit', edit);
      if (current === panel && workspaceView === current.workspace && get('drawer').open) {
        applyIdeaChanges(result.ideas);
      }
    } : null,
    profiles: (localState.inference?.profiles || []).filter(p => p.textModel),
    setup: !link && localState.user.role === 'owner' && localState.inference ? snapshot => {
      clearFormGuard();
      openWriting('', { idea, groups, snapshot });
    } : null,
    active: () => panel === current && form.isConnected && get('drawer').open && workspaceView === current.workspace && canComposeBatch(),
    networkName: d => state.networks.find(n => n.id === d.network)?.name || d.network,
    generate: (payload, signal) => localApi('/inference/generate', payload, signal),
    onGuardChange: updateGuard,
    ui: { node, button, textField, field, options, destinationLabel, liveUsage, brandIdentity },
  });
  assistantGuard = guard;
  current.updateReleases = guard.updateReleases;
  if (localPermission('canQueue') &&
      attached.some(draft => destinationFor(draft)?.provider === 'buffer')) {
    const review = button('Review & queue', async () => {
      if (writing || reading || panel !== current || workspaceView !== localView) return;
      if (guard.isPending()) return drawerError('Wait for the current operation before reviewing.');
      if (guard.isDirty()) return drawerError('Save or cancel your edits before reviewing saved posts.');
      if (idea.articleUrl) {
        form.inert = true;
        try {
          const fresh = idea.source
            ? await localApi('/emdash', { id: idea.externalId }, AbortSignal.timeout(20000))
            : await localApi('/ideas/' + idea.id + '/check-page', {}, AbortSignal.timeout(12000));
          if (current !== panel || !get('drawer').open) return;
          if (fresh.id !== idea.id || fresh.articleState === 'unavailable') {
            if (!idea.source) {
              await refresh(false);
              if (current !== panel || !get('drawer').open) return;
              openIdea(idea.id);
              return drawerError('Release paused. Check the final URL and try again.');
            }
            return drawerError('Check the article and its brand in EmDash before queueing.');
          }
          await refresh(false);
          if (current !== panel || !get('drawer').open) return;
          const currentIdea = state.ideas.find(item => item.id === fresh.id);
          if (!currentIdea || idea.articleUrl !== fresh.articleUrl || currentIdea.articleUrl !== fresh.articleUrl ||
              currentIdea.articleState !== fresh.articleState) {
            return drawerError('The link or page status changed. Reopen the idea and update your drafts before review.');
          }
          idea = currentIdea;
        } catch (error) {
          if (current === panel) drawerError(error.message);
          return;
        } finally {
          form.inert = false;
        }
      }
      openBufferReview(idea, included);
    });
    review.id = 'review-buffer';
    form.querySelector('.adapt-footer').append(review);
  }
  updateGuard();
}

function openBufferReview(idea, included) {
  const drafts = state.drafts.filter(d => included.has(d.ideaId) && d.status !== 'archived' &&
    destinationFor(d)?.provider === 'buffer').map(d => {
      const version = state.ideas.find(i => i.id === d.ideaId);
      const watch = version?.watch;
      const watching = watch?.status === 'approved' && watch.drafts.some(entry =>
        entry.channel === d.channel && !watch.claimed.includes(entry.id));
      return { ...d, expiresAt: version?.expiresAt, watching };
    });
  if (!showPanel('adapt', idea.id, idea.title)) return;
  const current = panel, session = token;
  const dialog = get('drawer');
  articleInfo(idea);
  const defer = idea.articleState === 'draft';
  current.included = included;
  current.updateReleases = reviewQueue({
    snapshot() {
      const latest = state.ideas.find(i => i.id === idea.id);
      if (latest) current.updateArticle?.(latest);
      return new Map(state.drafts.map(d => [d.id, d]));
    },
    root: get('drawer-object'), drafts, enabled: state.bufferQueueEnabled, articleState: idea.articleState,
    destinationFor, brandFor, networkName: d => state.networks.find(n => n.id === d.network).name,
    statusLabel, textUsage, node, button, brandIdentity, displayTime,
    active: () => current === panel && dialog.open && token === session && workspaceView === localView,
    busy(value) {
      writing = value;
      get('close-drawer').disabled = value;
      updateGuard();
    },
    back: () => openIdea(idea.id),
    home: summary => {
      closeDrawer();
      notice(summary);
      window.scrollTo(0, 0);
    },
    send: draft => localApi('/drafts/' + draft.id + (defer ? '/queue_live' : '/queue_buffer'), {
      articleUrl: idea.articleUrl,
      version: draft.version, ideaId: draft.ideaId, channel: draft.channel,
      mentions: draft.mentions ?? [], confirm: true,
    }, AbortSignal.timeout(45000)),
    refresh: () => refresh(false),
  });
}

function renderDraftContext(id) {
  const draft = state.drafts.find((item) => item.id === id);
  const target = get('drawer-object');
  target.replaceChildren();
  if (!draft) {
    target.append(node('p', 'This draft is no longer available.'));
    return;
  }
  const brand = brandFor(draft.brandId);
  const meta = node('div', null, 'meta');
  meta.append(brandIdentity(brand, destinationLabel(destinationFor(draft))), badge(statusLabel(draft), draft.status));
  const attention = draftAttention(draft);
  if (attention) meta.append(badge(attention, 'attention'));
  const destination = destinationFor(draft);
  target.append(meta);
  if (draft.status === 'waiting_live') {
    target.append(node('p', 'Postbox will queue this copy at the next Buffer slot once the article is live. Editing the copy cancels automatic release.', 'notice'));
  }
  if (draft.brandDisabled) target.append(node('p', 'Brand disabled for this idea. Publishing and draft edits are paused.', 'notice'));
  if (!draft.brandDisabled && destination.bufferIssue && ['draft', 'review', 'approved', 'scheduled', 'waiting_live'].includes(draft.status)) {
    target.append(bufferAlert({ brand, channel: destination }));
  }
  if (!draft.expired && canComposeBatch()) {
    const compose = button(draft.brandDisabled ? 'Open idea' : 'Open idea & all channels', () => openIdea(draft.ideaId), 'catalog-back');
    compose.id = 'open-idea';
    target.append(compose);
  }
  target.append(markedCopy(draft.text, draft.status === 'buffer_draft' ? [] : draft.mentions, node));
  if (draft.mentions?.length && !['buffer_draft', 'buffer_queued', 'queue_uncertain', 'queueing'].includes(draft.status)) {
    target.append(node('p', 'Highlighted Pages are selected for review when sending to Buffer.', 'subtle'));
  }
  const overLimit = usageDisplay(target, node('p', '', 'copy-count'))(draft.text, destination);
  const direct = isDirect(destination.provider);
  const needsImage = destination.provider === 'instagram' && !draft.imageUrl;
  appendImageLink(target, draft.imageUrl);
  if (overLimit) target.append(node('p', direct ? 'Shorten the copy before approval or publishing.' :
    'Shorten the copy before approval or handoff.', 'subtle'));
  if (needsImage) target.append(node('p', 'Add a public HTTPS JPEG image URL before approving this Instagram draft.', 'subtle'));
  const ownerDirect = !draft.brandDisabled && direct && localPermission('canDeliver');
  if (ownerDirect && ['draft', 'review', 'approved', 'scheduled'].includes(draft.status) &&
      !destination.archived && !destination.canPublish) {
    target.append(node('p', 'Direct publishing is unavailable. Check that POSTBOX_ENABLE_PUBLISH=1 and that the connected account has a valid token and verified target.', 'subtle'));
  } else if (ownerDirect && draft.status === 'scheduled' && !draft.due) {
    target.append(node('p', 'Publish becomes available when this draft is due.', 'subtle'));
  }
  const delegatedPublish = workspaceView !== localView && state.user.role === 'delegate' &&
    state.user.permissions.includes('publish');
  if (delegatedPublish && direct && !draft.brandDisabled && !draft.expired && ['approved', 'scheduled'].includes(draft.status)) {
    if (destination.archived || !destination.canPublish ||
        ((draft.status === 'approved' || draft.due) && !mayAct(state, draft, 'publish'))) {
      target.append(node('p', 'Direct publishing is unavailable for this destination. Check with the workspace owner.', 'subtle'));
    } else if (draft.status === 'scheduled' && !draft.due) {
      target.append(node('p', 'Publish becomes available when this draft is due.', 'subtle'));
    }
  }
  if (draft.publication?.sentAt && Number.isFinite(Date.parse(draft.publication.sentAt))) target.append(node('p', 'Published · ' + displayTime(draft.publication.sentAt, brand.timezone), 'subtle'));
  else if (draft.scheduledAt && draft.publication?.status !== 'sent') target.append(node('p', 'Scheduled · ' + displayTime(draft.scheduledAt, brand.timezone), 'subtle'));
  const expiresAt = state.ideas.find((idea) => idea.id === draft.ideaId)?.expiresAt;
  if (expiresAt) target.append(node('p', (draft.expired ? 'Idea expired ' : 'Idea expires ') + displayTime(expiresAt, brand.timezone), 'subtle'));
  if (draft.note) target.append(node('p', 'Review note · ' + draft.note, 'prose'));
  if (draft.postId) target.append(node('p', 'Published post ID · ' + draft.postId, 'subtle'));
  const post = viewPostLink(draft, destination);
  if (post) target.append(post);
  if (draft.bufferId) {
    target.append(node('p', (draft.status === 'buffer_queued' ? 'Buffer post ID · ' : 'Buffer draft ID · ') + draft.bufferId, 'subtle'));
    if (localPermission('canDeliver') && ['buffer_draft', 'buffer_queued'].includes(draft.status)) {
      const result = node('p', '', 'subtle');
      result.setAttribute('role', 'status');
      const check = button('Check Buffer status', async () => {
        check.disabled = true;
        result.textContent = 'Checking Buffer…';
        try {
          const { status } = await localApi('/drafts/' + draft.id + '/buffer-status', {});
          if (draft.status === 'buffer_queued' && panel?.id === draft.id) {
            await updateReleases(true, draft.id);
          }
          result.textContent = 'In Buffer now · ' + status.replaceAll('_', ' ') + '. Postbox keeps the original handoff record.';
        } catch (error) { result.textContent = error.message; }
        finally { check.disabled = false; }
      });
      target.append(check, result);
    }
  }
  const actions = node('div', null, 'actions');
  const delivery = node('div', null, 'actions delivery-actions');
  const archive = node('div', null, 'actions archive-actions');
  actions.append(button('Copy draft', async (event) => {
    const control = event.currentTarget;
    try {
      await navigator.clipboard.writeText(draft.text);
      control.textContent = 'Copied';
    } catch {
      drawerError('Clipboard unavailable. Select and copy the draft text.');
    }
  }));
  for (const action of draft.allowedActions) {
    if (workspaceView !== localView && !mayAct(state, draft, action)) continue;
    if (action === 'publish' && !(draft.status === 'approved' || (draft.status === 'scheduled' && draft.due))) continue;
    const name = action === 'resolve' && draft.status === 'queue_uncertain' ? 'Resolve Buffer queue' :
      action === 'resolve' && draft.status === 'publish_uncertain' ? 'Resolve public post' : action === 'schedule' && draft.status === 'scheduled' ? 'Reschedule' : labels[action];
    if (!name) continue;
    const control = button(name, () => showAction(draft, action, name), action === 'publish' ? 'public-action' : undefined);
    control.dataset.action = action;
    control.disabled = (overLimit && ['approve', 'buffer', 'publish'].includes(action)) ||
      (needsImage && ['approve', 'publish'].includes(action));
    const group = action === 'archive' ? archive : ['publish', 'buffer', 'handoff', 'resolve'].includes(action) ? delivery : actions;
    group.append(control);
  }
  target.append(actions);
  if (delivery.childElementCount) target.append(delivery);
  if (archive.childElementCount) target.append(archive);
  const history = state.activity.filter((item) => item.draftId === id);
  if (history.length) {
    const details = node('details', null, 'history');
    const list = node('ul', null, 'subtle');
    for (const item of history) {
      list.append(node('li', (historyLabels[item.action] || item.action.replaceAll('_', ' ')) + ' · ' + item.actor + ' · ' + displayTime(item.at, brand.timezone)));
    }
    details.append(node('summary', 'Activity'), list);
    target.append(details);
  }
}

function openDraft(id) {
  if (reading) return;
  const draft = state.drafts.find((item) => item.id === id);
  if (!draft || !showPanel('draft', id, draftTitle(draft))) return;
  renderDraftContext(id);
}

function showAction(draft, action, name) {
  if (!canDiscardForm()) return;
  clearFormGuard();
  drawerError('');
  const submit = () => {
    const latest = state.drafts.find((item) => item.id === draft.id);
    if (!latest?.allowedActions.includes(action) || (workspaceView !== localView && !mayAct(state, latest, action))) {
      drawerError('This action is no longer available.');
      return;
    }
    if (latest.version !== draft.version) {
      drawerError('The draft changed. Keep a copy of your input, then reopen the action to use the latest revision.');
      return;
    }
    if (['approve', 'buffer', 'publish'].includes(action) && textUsage(latest.text, destinationFor(latest)).over) {
      drawerError('Shorten the copy before continuing.');
      return;
    }
    const fields = payload();
    if (fields) write('/drafts/' + encodeURIComponent(draft.id) + '/' + action,
      { version: draft.version, ...fields }, (result) => {
        openDraft(draft.id);
        if (action === 'publish' && result.draft.status === 'published') notice('Post published.');
        if (action === 'resolve') notice('Outcome saved.');
      });
  };
  const submitLabel = { publish: 'Publish publicly now', resolve: 'Save outcome' }[action] || name;
  const { form, finish, save } = makeForm(submitLabel, submit);
  const heading = node('h3', name, 'action-heading');
  heading.id = 'draft-action-title';
  heading.tabIndex = -1;
  form.setAttribute('aria-labelledby', heading.id);
  form.append(heading);
  const link = currentLink();
  if (link) form.append(node('p', link.name + ' · ' + link.origin, 'workspace-context subtle'));
  let payload = () => ({});
  let focus = heading;
  if (action === 'edit') {
    const text = textField(form, 'edit-text', 'Draft copy', 8000, { multiline: true, value: draft.text });
    focus = text;
    if (isDirect(destinationFor(draft).provider)) {
      const guidance = node('p', directCopyGuidance, 'subtle');
      guidance.id = 'edit-direct-guidance';
      text.setAttribute('aria-describedby', guidance.id);
      form.append(guidance);
    }
    const usage = liveUsage(form, text, () => destinationFor(draft), draft.mentions, true);
    const image = destinationFor(draft).provider === 'instagram' ? instagramImageField(form, 'edit-image-url', draft.imageUrl || '') : null;
    if (workspaceView === localView) assistantGuard = mountAssistant({ form, tags: usage, onGuardChange: updateGuard, input: text, destination: () => destinationFor(draft),
      brand: brandFor(draft.brandId).name, idea: state.ideas.find(item => item.id === draft.ideaId), info: state.inference, api });
    payload = () => image ? { text: text.value, imageUrl: image.value.trim() || null } :
      { text: text.value, mentions: usage.mentions() };
  } else if (action === 'request_changes') {
    const note = textField(form, 'review-note', 'Review note', 500, { multiline: true });
    focus = note;
    payload = () => ({ note: note.value });
  } else if (action === 'schedule') {
    const gap = workspaceGaps.get(workspaceKey(workspaceView, draft.ideaId));
    if (gap) rememberGap(draft.ideaId, gap);
    payload = scheduleFields({ form, draft, brand: brandFor(draft.brandId), state, field, node, drawerError, displayTime });
  } else if (action === 'resolve' && draft.status === 'queue_uncertain') {
    form.append(node('p', 'Check the Buffer queue and sent posts. Marking a post absent allows another attempt and could create a duplicate.', 'subtle'));
    const found = field(form, 'queue-found', 'Buffer queue outcome', node('select'));
    options(found, [['', 'Choose an outcome'], ['yes', 'Queued or already sent'], ['no', 'Absent · return to approved']]);
    found.required = true;
    payload = () => ({ found: found.value === 'yes' });
  } else if (action === 'resolve') {
    const direct = draft.status === 'publish_uncertain';
    const priorStatus = draft.scheduledAt ? 'Scheduled' : 'Approved';
    form.append(node('p', direct ? 'Check the public account for this post. Choose “Public post found” to mark it Published.' :
      'Check Buffer for this draft. Choose “Draft found” to mark it as a Buffer draft.', 'subtle'),
    node('p', 'Choosing “' + (direct ? 'Public post absent' : 'Draft absent') + '” returns it to ' + priorStatus +
      ' so delivery can be attempted when eligible.', 'subtle'));
    const found = field(form, direct ? 'publish-found' : 'buffer-found', direct ? 'Public post outcome' : 'Buffer draft outcome', node('select'));
    options(found, [['', 'Choose an outcome'], ['yes', direct ? 'Public post found' : 'Draft found'],
      ['no', direct ? 'Public post absent' : 'Draft absent']]);
    found.required = true;
    payload = () => ({ found: found.value === 'yes' });
  } else if (action === 'publish') {
    const preview = node('div', null, 'publish-preview');
    const destination = destinationFor(draft);
    const network = state.networks.find(({ id }) => id === destination.network)?.name || providerName(destination.provider);
    const identity = node('div', null, 'publish-identity');
    identity.append(node('span', 'Posting as', 'subtle'),
      node('strong', destination.targetName || destination.accountName || destination.name),
      brandIdentity(brandFor(draft.brandId), [network, destination.accountName !== destination.targetName && destination.targetName
        ? destination.accountName : null].filter(Boolean).join(' · ')));
    preview.append(identity,
      node('p', draft.text, 'prose'));
    appendImageLink(preview, draft.imageUrl);
    const label = node('label', null, 'check-row');
    const confirm = node('input');
    confirm.id = 'publish-confirm';
    confirm.type = 'checkbox';
    confirm.required = true;
    label.append(confirm, node('span', 'I confirm this post may be published publicly now.'));
    form.append(preview, label);
    payload = () => confirm.checked ? { confirm: true } : null;
  } else if (action === 'handoff') {
    form.append(node('p', 'Confirm after copying or passing this draft to the person responsible for the channel.', 'subtle'));
  } else if (action === 'buffer') {
    const warning = formattingWarning();
    warning.update(draft.text, destinationFor(draft));
    if (warning.box.hidden) {
      form.append(node('p', 'Send a draft to the configured Buffer channel.', 'subtle'));
    } else {
      const edit = get('drawer-object').querySelector('[data-action="edit"]');
      if (edit) warning.box.append(node('span', 'Edited drafts need approval again.'),
        button('Edit draft copy', () => edit.click()));
      form.append(warning.box);
      save.textContent = 'Send as written to Buffer drafts';
    }
    const request = pageLookup(destinationFor(draft));
    if (request) {
      assistantGuard = mountPages({ container: form, draft, request, button, node, save, onChange: updateGuard, network: destinationFor(draft).network });
      payload = assistantGuard.payload;
    }
  } else if (action === 'archive') {
    form.append(node('p', 'Archive this draft and keep its activity history. Any existing public post or Buffer draft stays in its destination.', 'subtle'));
  }
  finish();
  if (action === 'edit') {
    const dirty = formIsDirty;
    formIsDirty = () => dirty() || JSON.stringify(payload().mentions) !== JSON.stringify(draft.mentions);
  }
  if (action === 'publish') {
    const confirm = get('publish-confirm');
    const submitButton = form.querySelector('.primary');
    submitButton.disabled = true;
    confirm.addEventListener('change', () => { submitButton.disabled = writing || !confirm.checked; });
  }
  focusForm(focus, 'start');
}

function providerName(provider) {
  return directAccounts[provider]?.[0] || (provider === 'buffer' ? 'Buffer' : 'Metricool');
}

function accountCapacity(account) {
  const count = account.count + (account.count === 1 ? ' active destination' : ' active destinations');
  return account.provider === 'buffer' && account.plan === 'free' ? account.count + ' of 3 Postbox destinations assigned · Buffer Free' : count;
}

function bufferScopes() {
  const help = node('div', null, 'account-card buffer-scopes');
  help.append(node('strong', 'Recommended Buffer permissions'));
  for (const [scope, purpose] of [['account:read', 'Find organizations and channels'], ['posts:write', 'Create Buffer drafts and queue approved posts when enabled'], ['posts:read', 'Check status and find Facebook or LinkedIn Page tags (optional)']]) {
    const row = node('div');
    row.append(node('code', scope), ' ', purpose);
    help.append(row);
  }
  help.append(node('p', 'Status checks read one saved post at a time. Page scans read tag metadata from up to 20 drafts. Draft creation works without read access.', 'subtle'));
  return help;
}

function providerActions(brandId) {
  const actions = node('div', null, 'actions');
  if (state.settingsEnabled) actions.append(button('Connect Buffer', () => openBuffer(brandId)));
  actions.append(button('Provider guides & FAQs', () => openProviderGuide(brandId)));
  return actions;
}

function openProviderGuide(brandId) {
  if (!showPanel('channels', null, 'Provider guides & FAQs')) return;
  const context = get('drawer-object');
  const brand = brandFor(brandId);
  context.append(button(brand ? '← ' + brand.name : '← Channels', () => brand ? openBrandForm(brand) : manageChannels(), 'catalog-back'));
  function topic(title, text) {
    const details = node('details', null, 'guide-topic');
    details.append(node('summary', title), node('p', text));
    context.append(details);
    return details;
  }
  const buffer = topic('Buffer · send text drafts', 'In Buffer, open Settings → API and create a dedicated key.');
  buffer.open = true;
  buffer.append(bufferScopes(), node('p', 'Paste the key in Connect Buffer. Choose your organization and plan. Pick a brand beside each discovered channel and select Assign. Choose it in a draft and approve the copy before sending it to Buffer.'));
  if (state.settingsEnabled) buffer.append(button('Connect Buffer', () => openBuffer(brandId), 'primary'));
  context.append(node('h3', 'Other providers'), node('p', 'Choose Add provider account and save its details. In Channels, open Manage connection to save a token, then refresh the channels. Use Add destination to pair a brand with a target.', 'subtle'));
  topic('Metricool · manual handoff', 'Use your numeric user ID and an API token from Metricool’s API settings. Discovery lists brands. MCP access alone cannot authorize this API. Copy the draft to Metricool manually and record the handoff.');
  const permissions = {
    instagram: 'Request instagram_business_basic and instagram_business_content_publish. Use a Business or Creator account and a public JPEG URL.',
    threads: 'Request threads_basic and threads_content_publish.',
    facebook_page: 'Request pages_read_engagement and pages_manage_posts for the Page.',
    linkedin: 'For a personal profile, request openid, profile and w_member_social.',
    mastodon: 'Request read:accounts and write:statuses.',
    bluesky: 'Create a dedicated app password in Bluesky settings.',
  };
  for (const [id, [name, , hint]] of Object.entries(directAccounts)) topic(name + ' · direct', hint + ' ' + permissions[id]);
  context.append(button('Add provider account', () => openAccountForm(brandId)), node('h3', 'Common questions'));
  topic('Where do I replace a key?', 'In Channels, choose Manage connection, update its token, then refresh. Server environment variables take precedence. Revoke the old key at the provider.');
  topic('Can I reuse an account?', 'Yes. Add another destination for each channel. Each Buffer channel can be assigned once. Postbox limits Free accounts to three active destinations. Connect another organization separately.');
  topic('Why is a channel missing?', 'Check the organization and your access in Buffer. Reconnect any disconnected or locked channels and rediscover targets. Only unassigned Threads, LinkedIn, Facebook Pages, Bluesky and Mastodon channels appear for the selected network.');
  topic('What does Archive do?', 'It removes a destination from new drafts and stops provider delivery for that destination. Existing drafts stay in Postbox. Nothing is removed from Buffer. Assigning it again creates a new destination.');
  topic('Will this publish anything?', 'Connecting only looks up accounts and channels. Sending to Buffer drafts stays private. Review & queue can schedule public posts after owner confirmation when enabled. Direct publishing has a separate server setting. Facebook Groups, Reddit and email use manual handoff.');
}

function expiryField(parent, id, value = '') {
  const input = field(parent, id, 'Key expiry date (optional)', node('input'));
  input.type = 'date';
  input.value = value;
  parent.append(node('p', 'Use the date shown in Buffer. Postbox warns you seven days before it expires.', 'subtle'));
  return input;
}

function openBuffer(brandId, picker = false) {
  const setup = catalogForm('Connect Buffer', 'Find organizations', async () => {
    if (busy || writing) return;
    if (!choice.hidden && checkedKey === key.value) {
      return write('/accounts/connect-buffer', { token: key.value, remoteId: org.value, name: name.value.trim() || org.selectedOptions[0].textContent.slice(0, 80), plan: plan.value, expiresOn: expiry.value },
        ({ id }) => manageChannels('Buffer connected. Assign each channel to a brand.', brandId, id));
    }
    busy = true;
    key.readOnly = save.disabled = true;
    save.textContent = 'Finding organizations…';
    drawerError('');
    try {
      const { organizations } = await localApi('/accounts/buffer-organizations', { token: key.value });
      if (!form.isConnected || !get('drawer').open) return;
      if (!organizations.length) return drawerError('No organizations found. Check your access in Buffer.');
      checkedKey = key.value;
      options(org, organizations.map(row => [row.id, row.name]));
      org.onchange();
      choice.hidden = choice.disabled = false;
      org.focus();
    } catch (error) {
      if (form.isConnected) drawerError(error.message);
    } finally {
      key.readOnly = save.disabled = busy = false;
      save.textContent = choice.hidden ? 'Find organizations' : 'Connect and assign channels';
    }
  });
  if (!setup) return;
  let busy = false, checkedKey;
  const { form, finish } = setup;
  const link = node('a', 'Open Buffer API settings ↗');
  link.href = 'https://publish.buffer.com/settings/api';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const context = get('drawer-object');
  if (picker) {
    const provider = field(context, 'account-provider', 'Provider', node('select'));
    options(provider, [['buffer', 'Buffer'], ['metricool', 'Metricool · manual handoff'],
      ...Object.entries(directAccounts).map(([id, [name]]) => [id, name + ' · direct'])]);
    provider.onchange = () => openAccountForm(brandId, provider.value);
    const manual = button('Advanced · Enter Buffer organization ID', () => openAccountForm(brandId, 'buffer'), 'catalog-back');
    manual.id = 'buffer-manual';
    form.after(manual);
  }
  context.append(node('p', 'Create a dedicated key in Buffer under Settings → API.'), link,
    bufferScopes(),
    node('p', 'The key can access multiple organizations and allows more than drafts. Postbox only sends approved text as drafts. Keep your key private.', 'subtle'));
  const key = textField(form, 'buffer-key', 'Buffer API key', 8192);
  key.type = 'password';
  key.autocomplete = 'off';
  const choice = node('fieldset', null, 'buffer-options');
  choice.hidden = choice.disabled = true;
  form.append(choice);
  const org = field(choice, 'buffer-organization', 'Organization', node('select'));
  const alias = node('details', null, 'account-fields');
  alias.append(node('summary', 'Customize the display name'));
  const name = textField(alias, 'buffer-name', 'Nickname in Postbox (optional)', 80, { required: false });
  org.onchange = () => { name.value = org.selectedOptions[0].textContent.slice(0, 80); };
  const plan = field(choice, 'buffer-plan', 'Buffer plan', node('select'));
  options(plan, [['free', 'Free · 3 active destinations'], ['paid', 'Paid']]);
  const expiry = expiryField(choice, 'buffer-expiry');
  choice.append(alias);
  form.append(node('p', 'Lookup does not save the key. Connecting saves it privately on this server and fetches available channels.', 'subtle'));
  finish();
  const save = form.querySelector('button.primary');
  key.oninput = () => {
    choice.hidden = choice.disabled = true;
    checkedKey = undefined;
    save.textContent = 'Find organizations';
  };
}

function connectionSettings(account) {
  if (!showPanel('channels', null, 'Manage connection')) return;
  const context = get('drawer-object');
  context.append(button('← Channels', () => manageChannels(), 'catalog-back'),
    node('h3', account.name), node('p', providerName(account.provider) + ' · ' + accountCapacity(account)));
  if (account.tokenSource === 'env') {
    context.append(node('p', 'This token is managed by the server. It overrides any saved token.'));
  } else if (state.settingsEnabled) {
    const edit = button(account.tokenSource === 'file' ? 'Manage token' : 'Set token', () => openProviderToken(account));
    edit.dataset.accountToken = account.id;
    context.append(edit);
  }
  if (account.provider === 'buffer' && account.ready && state.settingsEnabled) {
    const card = node('form', null, 'account-card');
    const date = expiryField(card, 'connection-expiry', account.expiresOn);
    card.append(node('button', 'Save reminder', 'primary'));
    card.onsubmit = event => {
      event.preventDefault();
      write('/accounts/' + account.id + '/expiry', { expiresOn: date.value },
        () => manageChannels(date.value ? 'Expiry reminder saved.' : 'Expiry reminder removed.', undefined, account.id));
    };
    context.append(card);
  }
  const env = node('p', 'Server variable · ', 'subtle');
  env.append(node('code', account.env));
  context.append(env);
  if (isDirect(account.provider)) context.append(node('p', directAccounts[account.provider][2], 'subtle'));
  const archive = button('Archive connection', () => confirmCatalogArchive('/accounts', account.id, account.name));
  archive.dataset.archiveAccount = account.id;
  archive.disabled = account.count > 0;
  context.append(node('p', archive.disabled ? 'Archive this account’s destinations first.' :
    'Archiving removes the saved token from Postbox. It leaves your provider account unchanged.', 'subtle'), archive);
}

function bufferTargets(account, brandId) {
  const group = node('div', null, 'buffer-targets');
  const full = account.plan === 'free' && account.count >= 3;
  for (const target of account.targets) {
    const row = node('div', null, 'catalog-row');
    const network = state.networks.find(item => item.id === target.network)?.name || target.network;
    const detail = node('div');
    detail.append(node('strong', network), node('p', target.name, 'subtle'));
    row.append(detail);
    if (target.assigned) {
      row.append(badge('✓ ' + (brandFor(target.brandId)?.name || 'Assigned'), 'approved'));
    } else if (!state.brands.length || full) {
      row.append(node('span', full ? 'Free plan limit reached' : 'Add a brand first', 'subtle'));
    } else {
      const select = node('select');
      select.setAttribute('aria-label', 'Brand for ' + network + ' · ' + target.name);
      const match = !brandId && state.brands.length > 1 && suggestBrand(target.name, state.brands);
      options(select, [['', 'Choose brand'], ...state.brands.map(item => [item.id, item.name])],
        brandId || match?.id || (state.brands.length === 1 ? state.brands[0].id : ''));
      const hint = node('span', 'Suggested match', 'match-hint');
      if (match) detail.append(hint);
      const assign = button('Assign', () => {
        const brand = brandFor(select.value);
        if (!brand) return;
        const base = target.name.trim().slice(0, 56);
        let name = base;
        let suffix = 1;
        while (/^(x|twitter)$/i.test(name) || brand.channels.some(c => configured(c) && c.name.toLowerCase() === name.toLowerCase())) {
          name = base + ' · ' + network + (suffix > 1 ? ' ' + suffix : '');
          suffix++;
        }
        write('/channels', { brandId: brand.id, name, network: target.network, accountId: account.id, targetId: target.id },
          () => manageChannels(network + ' assigned to ' + brand.name + '.', brandId, account.id));
      }, 'primary');
      assign.dataset.assignTarget = target.id;
      assign.disabled = !select.value;
      select.onchange = () => {
        select.dataset.edited = 'true';
        hint.hidden = select.value !== match?.id;
        assign.disabled = !select.value;
      };
      row.append(select, assign);
    }
    group.append(row);
  }
  return group;
}

async function refreshCachedChannels(account, row, brandId) {
  const current = panel;
  const active = () => row.isConnected && panel === current && !writing && workspaceView === localView;
  try {
    const result = await localApi('/accounts/' + encodeURIComponent(account.id) + '/discover', { background: true });
    if (!active() || result.cached) return;
    const snapshot = await localApi('/state');
    if (!active()) return;
    const latest = snapshot.accounts.find(item => item.id === account.id);
    if (!latest || latest.archived) return;
    row.querySelector('.account-alerts').replaceChildren(...accountWarnings(snapshot.brands, latest));
    // Keep the planner in sync without replacing any in-progress channel choices.
    const refreshed = new Map(snapshot.brands.flatMap(b => b.channels.map(c => [c.id, c])));
    for (const brand of state.brands) {
      for (const channel of brand.channels) {
        if (channel.provider !== 'buffer' || channel.accountName !== account.name) continue;
        const next = refreshed.get(channel.id);
        if (!next || next.archived) continue;
        channel.bufferIssue = next.bufferIssue;
        channel.bufferAccountId = next.bufferAccountId;
        channel.canBuffer = next.canBuffer;
      }
    }
    render();
    if (row.contains(document.activeElement) || [...row.querySelectorAll('select')].some(item => item.dataset.edited)) {
      row.append(node('p', 'Channels refreshed. Reopen Channels to see changes.', 'subtle'));
      return;
    }
    row.querySelector('.buffer-targets')?.replaceWith(bufferTargets(latest, brandId));
    row.querySelector('.connection-count').textContent = connectionCount(latest);
  } catch {
    if (active()) row.append(node('p', 'Showing saved channels. Refresh to try again.', 'subtle'));
  }
}

function connectionCount(account) {
  return account.targets.length + ' available in Buffer · ' + accountCapacity(account);
}

function accountWarnings(brands, account) {
  return bufferProblemsFor(brands, account.id).map(issue => bufferAlert(issue));
}

function manageChannels(message = '', brandId = channelComposer?.brandId, firstAccount, background = false) {
  if (!localPermission('canManageIntegrations')) return;
  if (!showPanel('channels', null, 'Channels')) return;
  const context = get('drawer-object');
  const actions = node('div', null, 'actions');
  if (channelComposer) context.append(node('p', 'Choose channels for ' + brandFor(brandId).name +
    '. Your unsaved post is waiting here. Select Back to post when you’re done.', 'notice'));
  const addDestination = button('Add destination', () => openDestinationForm(brandId));
  addDestination.id = 'add-destination';
  addDestination.disabled = !state.brands.length;
  const addAccount = button('Add provider account', () => openAccountForm());
  addAccount.id = 'add-account';
  actions.append(addDestination, addAccount, ...providerActions().children);
  context.append(actions);
  if (message) {
    const feedback = node('p', message, 'notice');
    feedback.setAttribute('role', 'status');
    context.append(feedback);
  }

  const destinations = node('section', null, 'catalog-section');
  destinations.append(node('h3', 'Enabled destinations'),
    node('p', 'Archive stops new drafts and delivery here. Existing drafts and provider posts stay intact.', 'subtle'));
  for (const brand of state.brands) {
    const group = node('div', null, 'catalog-group');
    const title = node('h4');
    title.append(brandIdentity(brand));
    group.append(title);
    const enabled = brand.channels.filter(configured);
    if (!enabled.length) continue;
    for (const destination of enabled) {
      const row = node('div', null, 'catalog-row');
      const detail = node('div');
      const network = state.networks.find(({ id }) => id === destination.network);
      detail.append(node('strong', destinationLabel(destination)),
        node('p', [network?.name, destination.limit != null && destination.limit + ' ' + destination.unit,
          destination.provider === 'buffer' && !destination.archived && !destination.canBuffer && 'Buffer unavailable',
          isDirect(destination.provider) && !destination.archived &&
            (destination.canPublish ? 'Public posting available' : 'Public posting unavailable')]
          .filter(Boolean).join(' · '), 'subtle'));
      row.append(detail);
      if (!channelComposer && !destination.archived && !Object.hasOwn(channelGuidance, destination.id)) {
        const archive = button('Archive', () => confirmCatalogArchive('/channels', destination.id, destination.name));
        archive.dataset.archiveChannel = destination.id;
        archive.setAttribute('aria-label', 'Archive destination ' + destination.name);
        row.append(archive);
      }
      group.append(row);
    }
    destinations.append(group);
  }

  const accounts = node('section', null, 'catalog-section');
  accounts.append(node('h3', 'Provider accounts'));
  if (!state.accounts.length) accounts.append(node('p', 'Add a provider account to verify a direct publishing destination, discover Buffer channels, or label manual Metricool destinations.', 'subtle'));
  const visible = state.accounts.filter(item => !item.archived);
  const affected = new Set(bufferProblemsFor(state.brands).map(item => item.channel.bufferAccountId));
  visible.sort((a, b) => Number(b.id === firstAccount) - Number(a.id === firstAccount) ||
    Number(affected.has(b.id)) - Number(affected.has(a.id)));
  for (const account of visible) {
    const row = node('article', null, 'account-card');
    const title = node('div', null, 'meta');
    title.append(node('strong', account.name), badge(providerName(account.provider)),
      account.archived ? badge('Archived') : badge(account.ready ? 'Token configured' : 'Needs server token', account.ready ? 'approved' : 'attention'));
    row.append(title);
    const buffer = account.provider === 'buffer';
    row.append(node('p', buffer ? connectionCount(account) : accountCapacity(account), 'subtle connection-count'));
    if (buffer) {
      if (account.expiresOn) {
        const remaining = Date.parse(account.expiresOn) - Date.parse(state.now);
        row.append(node('p', (remaining <= 0 ? 'Renew key · expiry date ' : 'Key expires ') + account.expiresOn,
          remaining <= 7 * 86400000 ? 'badge attention' : 'subtle'));
      }
      const alerts = node('div', null, 'account-alerts');
      alerts.append(...accountWarnings(state.brands, account));
      row.append(alerts, bufferTargets(account, brandId));
      row.onchange = e => { e.target.dataset.edited = 'true'; };
      if (background && account.ready && account.targets.length) void refreshCachedChannels(account, row, brandId);
    } else if (account.targets.length) {
      row.append(node('p', account.targets.map(t => t.name).join(' · '), 'subtle'));
    }
    if (account.provider === 'metricool') row.append(node('p', 'Metricool is for manual handoff. Discovery lists brands only.', 'subtle'));
    const controls = node('div', null, 'actions connection-links');
    const discover = button('↻ Refresh', () => {
      write('/accounts/' + encodeURIComponent(account.id) + '/discover', {}, ({ targets }) =>
        manageChannels(targets.length ? 'Discovered ' + targets.length + (targets.length === 1 ? ' target for ' : ' targets for ') + account.name + '.' : 'No compatible targets found for ' + account.name + '.', brandId, account.id));
    });
    discover.dataset.discoverAccount = account.id;
    discover.disabled = !account.ready;
    const settings = button('Manage connection', () => connectionSettings(account));
    settings.dataset.connection = account.id;
    controls.append(discover, settings);
    row.append(controls);
    accounts.append(row);
  }
  context.append(accounts);
  if (destinations.querySelector('.catalog-group')) context.append(destinations);
}

function catalogForm(title, submitLabel, submit) {
  if (!showPanel('channels', null, title)) return null;
  get('drawer-object').append(button('← Channels', () => manageChannels(), 'catalog-back'));
  return makeForm(submitLabel, submit);
}

function confirmCatalogArchive(path, id, name) {
  const setup = catalogForm('Archive ' + name, 'Archive', () => {
    write(path + '/' + encodeURIComponent(id) + '/archive', {}, () => manageChannels(name + ' archived.'));
  });
  if (!setup) return;
  const { form, finish } = setup;
  form.append(node('p', path === '/channels'
    ? 'Existing drafts keep this destination in their history. It will be unavailable for new drafts and provider delivery.'
    : 'This account will be unavailable for discovery and new destinations.', 'subtle'));
  finish();
}

function openAccountForm(brandId, initial) {
  if (state.settingsEnabled && !initial) return openBuffer(brandId, true);
  const setup = catalogForm('Add provider account', 'Save account', () => {
    const payload = { id: id.value, name: name.value.trim(), provider: provider.value, remoteId: remoteId.value.trim() };
    if (provider.value === 'buffer') payload.plan = plan.value;
    write('/accounts', payload, ({ account }) => {
      const next = state.settingsEnabled && !account.ready
        ? ' Open Manage connection to set a token.'
        : account.ready ? ' Refresh to find channels.' : ' Configure the server token, then discover targets.';
      manageChannels(account.name + ' added.' + next);
    });
  });
  if (!setup) return;
  const { form, finish } = setup;
  get('drawer-object').append(providerActions(brandId));
  const provider = field(form, 'account-provider', 'Provider', node('select'));
  options(provider, [['buffer', 'Buffer'], ['metricool', 'Metricool · manual handoff'],
    ...Object.entries(directAccounts).map(([id, [name]]) => [id, name + ' · direct'])]);
  provider.value = initial || 'buffer';
  const name = textField(form, 'account-name', 'Account name', 80);
  const plan = field(form, 'account-plan', 'Buffer plan', node('select'));
  options(plan, [['free', 'Free · 3 active destinations'], ['paid', 'Paid']]);
  const remoteId = field(form, 'account-remote-id', 'Buffer organization ID', node('input'));
  remoteId.required = true;
  const help = node('p', '', 'subtle');
  help.id = 'account-provider-help';
  remoteId.setAttribute('aria-describedby', help.id);
  form.append(help);
  const advanced = node('details', null, 'account-advanced account-fields');
  advanced.append(node('summary', 'Advanced server settings'));
  const id = textField(advanced, 'account-id', 'Local account ID', 32);
  id.pattern = '[a-z](?:[a-z0-9]|-){0,31}';
  id.spellcheck = false;
  id.setAttribute('aria-describedby', 'account-env-guide');
  suggestBrandId(name, id);
  id.addEventListener('invalid', () => { advanced.open = true; });
  const guidance = node('p', '', 'subtle');
  guidance.id = 'account-env-guide';
  advanced.append(guidance);
  form.append(advanced);
  const update = () => {
    const buffer = provider.value === 'buffer';
    plan.hidden = plan.labels[0].hidden = !buffer;
    plan.disabled = !buffer;
    const direct = directAccounts[provider.value];
    const numeric = ['metricool', 'instagram', 'threads', 'facebook_page'].includes(provider.value);
    remoteId.labels[0].textContent = direct?.[1] || (buffer ? 'Buffer organization ID' : 'Metricool user ID');
    remoteId.inputMode = numeric ? 'numeric' : 'text';
    remoteId.maxLength = provider.value === 'metricool' ? 32 : 253;
    if (numeric) remoteId.pattern = '[0-9]+';
    else remoteId.removeAttribute('pattern');
    const suffix = id.validity.patternMismatch || !id.value ? '<ACCOUNT_ID>' : id.value.toUpperCase().replaceAll('-', '_');
    const env = 'POSTBOX_' + provider.value.toUpperCase() + '_' + suffix;
    const tokenHint = state.settingsEnabled
      ? 'After saving, use Set token on the account or configure ' + env + ' on the server.'
      : 'Configure ' + env + ' on the server.';
    const [identityHint, ...credentialHints] = direct?.[2].split('. ') || [];
    help.textContent = identityHint ? identityHint.replace(/\.$/, '') + '.' :
      buffer ? 'Use the ID for your Buffer organization.' : 'Use your Metricool user ID for manual handoff.';
    guidance.textContent = ['Use a lowercase ID beginning with a letter.', tokenHint, ...credentialHints].join(' ');
  };
  provider.addEventListener('change', () => {
    if (provider.value === 'buffer' && state.settingsEnabled) openBuffer(brandId, true);
    else update();
  });
  id.addEventListener('input', update);
  name.addEventListener('input', update);
  update();
  finish();
}

function openDestinationForm(brandId, preferredId) {
  const setup = catalogForm('Add destination', 'Save destination', () => {
    const account = selectedAccount();
    const nameValue = name.value.trim();
    if (network.value !== 'twitter' && /^(x|twitter)$/i.test(nameValue)) {
      drawerError('Choose a destination name other than X or Twitter.');
      return;
    }
    if (isDirect(account?.provider) && !target.value) {
      drawerError('Discover and choose the verified target for this account.');
      return;
    }
    if (account?.provider === 'buffer' && !canMapBuffer(account)) {
      drawerError('Choose a discovered Buffer target on an account with available capacity.');
      return;
    }
    const payload = { brandId: brand.value, name: nameValue, network: network.value };
    if (account) payload.accountId = account.id;
    if (target.value) payload.targetId = target.value;
    if (limit.value) payload.limit = limit.valueAsNumber;
    write('/channels', payload, ({ channel }) => manageChannels(channel.name + ' added.'));
  });
  if (!setup) return;
  const { form, finish } = setup;
  const brand = field(form, 'destination-brand', 'Brand', node('select'));
  const selectedBrand = brandFor(brandId) || state.brands.find((item) => inView(item, get('brand-filter').value));
  options(brand, state.brands.map(({ id, name }) => [id, name]), selectedBrand?.id);
  const name = textField(form, 'destination-name', 'Destination name', 80);
  const network = field(form, 'destination-network', 'Network', node('select'));
  options(network, state.networks.map(({ id, name }) => [id, name]));
  const account = field(form, 'destination-account', 'Provider account', node('select'));
  const target = field(form, 'destination-target', 'Discovered target', node('select'));
  const limit = field(form, 'destination-limit', 'Limit override (optional)', node('input'));
  limit.type = 'number';
  limit.min = '1';
  limit.step = '1';
  const guidance = node('p', '', 'subtle');
  guidance.setAttribute('role', 'status');
  form.append(guidance);
  const active = state.accounts.filter((item) => !item.archived);
  const selectedAccount = () => active.find(({ id }) => id === account.value);
  const canMapBuffer = (item) => target.value && (item.plan !== 'free' || item.count < 3);
  const updateTargets = () => {
    const item = selectedAccount();
    const isBuffer = item?.provider === 'buffer';
    const direct = isDirect(item?.provider);
    const verified = isBuffer || direct;
    const matching = item?.targets.filter((entry) => entry.network === (verified ? network.value : null)) || [];
    const matches = verified ? matching.filter((entry) => !entry.assigned) : matching;
    options(target, [['', verified ? 'Choose a target' : 'No Metricool brand'], ...matches.map(({ id, name }) => [id, name])], target.value);
    target.labels[0].hidden = target.hidden = !item;
    target.disabled = !item;
    target.required = verified;
    target.labels[0].textContent = verified ? 'Discovered target' : 'Discovered Metricool brand (optional)';
    const selectedNetwork = state.networks.find(({ id }) => id === network.value);
    const unit = isBuffer ? selectedNetwork.bufferUnit ?? selectedNetwork.unit : selectedNetwork.unit;
    const maximum = matches.find(entry => entry.id === target.value)?.limit ?? selectedNetwork.limit;
    limit.max = String(Math.min(maximum ?? 8000, 8000));
    guidance.textContent = [
      maximum == null ? 'No network limit.' : 'Network limit is ' + maximum + ' ' + unit + '.',
      network.value === 'twitter' && 'Manual handoff. Check weighted length in X before posting.',
      item && accountCapacity(item) + '.',
      item?.provider === 'metricool' && 'Manual handoff only.',
      verified && !matching.length && 'Discover matching targets from Channels before mapping this account.',
      verified && matching.length > 0 && !matches.length && 'All discovered targets for this network are already assigned.',
      isBuffer && item.plan === 'free' && item.count >= 3 && 'Archive a destination to free a slot.',
    ].filter(Boolean).join(' ');
  };
  const updateAccounts = () => {
    const selectedNetwork = state.networks.find(({ id }) => id === network.value);
    const eligible = network.value === 'twitter' ? [] : active.filter((item) => item.provider === 'metricool' ||
      (item.provider === 'buffer' && selectedNetwork.buffer) || item.provider === selectedNetwork.id);
    options(account, [['', 'Manual · no account'], ...eligible.map((item) =>
      [item.id, item.name + ' · ' + providerName(item.provider)])], account.value);
    updateTargets();
  };
  network.addEventListener('change', updateAccounts);
  account.addEventListener('change', updateTargets);
  target.addEventListener('change', updateTargets);
  const preferred = active.find(item => item.id === preferredId);
  const first = preferred?.targets.find(item => !item.assigned);
  if (preferred && !first) {
    manageChannels('Account connected. All discovered channels are already assigned.');
    return;
  }
  if (first) network.value = first.network;
  updateAccounts();
  if (first) {
    account.value = preferred.id;
    updateTargets();
    target.value = first.id;
    name.value = first.name.slice(0, 80);
  }
  finish();
}

function suggestedBrandId(name) {
  return name.normalize('NFKD').replace(/\p{Mark}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 40).replace(/-+$/, '');
}

function suggestBrandId(name, id) {
  let edited = false;
  id.addEventListener('input', () => { edited = id.value !== ''; });
  name.addEventListener('input', () => {
    if (!edited) id.value = suggestedBrandId(name.value).slice(0, id.maxLength < 0 ? 40 : id.maxLength).replace(/-+$/, '');
  });
}

function browserTimezone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

async function openPostHog(data, message, replacing = false) {
  if (workspaceView !== localView || state?.user.role !== 'owner' || !showPanel('posthog', null, 'PostHog')) return;
  const current = panel;
  const context = get('drawer-object');
  context.append(button('← Settings', () => openSettings(), 'catalog-back'));
  if (!data) {
    try {
      data = await localApi('/operations');
    } catch (error) {
      if (panel === current) drawerError(error.message);
      return;
    }
    if (panel !== current || !get('drawer').open) return;
  }
  const { region, managed, revision } = data.posthog;
  const enabled = data.preferences.analytics;
  const save = (payload, result) => {
    if (panel !== current || workspaceView !== localView) return;
    write('/operations', { ...payload, revision }, next => openPostHog(next, result));
  };
  if (message) {
    const feedback = node('p', message, 'notice');
    feedback.setAttribute('role', 'status');
    context.append(feedback);
  }
  const overview = node('section', null, 'account-card posthog-overview');
  const heading = node('div', null, 'health-heading');
  heading.append(node('strong', 'Activity tracking'), node('span', enabled ? 'On' : 'Off', 'badge'));
  overview.append(heading, node('p', 'Count new ideas, drafts, approvals, scheduled posts, handoffs, Buffer drafts and published posts across all brands.'),
    node('p', 'Postbox leaves out names, post content and images. Each event has a new random ID.', 'subtle'));
  context.append(overview);
  if (data.analyticsConfigured && !replacing) {
    const project = node('section', null, 'catalog-section');
    project.append(node('h3', managed ? 'Server-managed project' : 'PostHog Cloud · ' + region.toUpperCase()),
      node('p', managed ? 'The server administrator manages this project in observability.json.' :
        'Project token saved privately on this server.', 'subtle'));
    const actions = node('div', null, 'actions');
    const toggle = button(enabled ? 'Turn off tracking' : 'Turn on tracking', () =>
      save({ action: 'analytics', value: !enabled }, enabled ? 'Tracking turned off.' : 'Tracking turned on for future events.'), 'primary');
    toggle.id = 'posthog-toggle';
    actions.append(toggle);
    if (!managed) {
      actions.append(button('Replace project', () => openPostHog(data, '', true)), button('Remove project', () => {
        if (window.confirm('Stop tracking and delete the saved PostHog token? Past events will remain in PostHog.')) {
          save({ action: 'remove_posthog' }, 'Project removed. Tracking is off.');
        }
      }));
    }
    project.append(actions);
    context.append(project);
    return;
  }
  const { form, finish } = makeForm(replacing ? 'Save replacement' : 'Save project', () => {
    save({ action: 'save_posthog', region: location.value, token: key.value }, 'Project saved. Tracking is off.');
  });
  const location = field(form, 'posthog-region', 'Project region', node('select'));
  options(location, [['', 'Select your PostHog Cloud region'], ['us', 'United States (US)'], ['eu', 'European Union (EU)']], region || '');
  location.required = true;
  const key = textField(form, 'posthog-token', 'Project token', 204);
  key.type = 'password';
  key.autocomplete = 'off';
  key.spellcheck = false;
  key.placeholder = 'phc_…';
  key.setAttribute('aria-describedby', 'posthog-help');
  const help = node('p', 'Copy the project token from PostHog project settings. Keep personal API keys out of this field.', 'subtle');
  help.id = 'posthog-help';
  form.append(help, node('p', replacing ? 'Replacing the project turns tracking off. You can turn it back on after saving.' :
    'Saving leaves tracking off. You choose when to start sending events.', 'subtle'));
  finish();
  if (replacing) form.append(button('Cancel', () => openPostHog(data), 'catalog-back'));
}

async function openLogin() {
  if (!showPanel('settings', null, 'Email & password')) return;
  const current = panel;
  let info;
  try { info = await localApi('/auth/account'); }
  catch (error) { if (panel === current) drawerError(error.message); return; }
  if (panel !== current || !get('drawer').open) return;
  const context = get('drawer-object');
  if (info.owner) context.append(button('← Settings', () => openSettings(), 'catalog-back'));
  else context.append(securityButton());
  context.append(node('p', 'Saving a new password signs out your other sessions.', 'subtle'));
  const { form, finish } = makeForm('Save sign-in', () => {
    if (password.value !== confirm.value) return drawerError('The passwords do not match.');
    write('/auth/account', { email: email.value, password: password.value, currentPassword: old?.value }, () => {
      get('drawer').close();
      notice('Email sign-in saved.');
    }, result => { if (result.sessionId) rememberSession(result); });
  });
  const email = textField(form, 'login-email', 'Email', 254, { value: info.email });
  email.type = 'email';
  email.readOnly = !info.owner;
  email.autocomplete = 'username';
  const old = token.sessionId ? textField(form, 'login-current', 'Current password', 256) : null;
  if (old) { old.removeAttribute('maxlength'); old.type = 'password'; old.autocomplete = 'current-password'; }
  const password = textField(form, 'login-new', 'New password · 15 characters minimum', 256);
  const confirm = textField(form, 'login-confirm', 'Confirm new password', 256);
  for (const field of [password, confirm]) {
    field.type = 'password';
    field.removeAttribute('maxlength');
    field.autocomplete = 'new-password';
  }
  passwordPair(password, confirm);
  finish();
}

async function openTeam(message = '') {
  if (!localPermission('canManageTeams') || !showPanel('settings', null, 'Team')) return;
  const current = panel;
  let team;
  try { team = await localApi('/team'); }
  catch (error) { if (panel === current) drawerError(error.message); return; }
  if (panel !== current || !get('drawer').open) return;
  showTeam({ ...team, message, brands: state.brands, owner: state.user.role === 'owner',
    context: get('drawer-object'), node, button, field, textField, options, makeForm,
    show: title => showPanel('settings', null, title), error: drawerError,
    save: (body, then) => write('/team', body, then), done: openTeam,
    back: () => openSettings(), invite: openInvite });
}

function openInvite(teams) {
  if (!showPanel('settings', null, 'Invite editor')) return;
  const context = get('drawer-object');
  context.append(button('← Team', () => openTeam(), 'catalog-back'));
  const { form, finish, save } = makeForm('Create invitation', () => {
    const brands = [...group.querySelectorAll('input:checked')].map(input => input.value);
    const team = teams.find(t => t.id === choice.value);
    if (!team && !brands.length) return drawerError('Choose at least one brand.');
    if (!team && sso.checked) return drawerError('Choose a team for Authentik sign-in.');
    const address = email.value.trim();
    if (team?.role === 'administrator' &&
        !window.confirm('Allow ' + address + ' to publish for all brands and manage members and integrations?')) return;
    const access = team ? { teamId: team.id } : { brandIds: brands };
    const login = sso.checked ? { sso: true, subject: subject.value.trim() || undefined } : { sendEmail: send.checked };
    write('/team', { action: 'invite', email: address, ...access, ...login }, result => {
      if (result.sso) return openTeam(address + ' can now sign in with Authentik. No invitation email was sent.');
      showPanel('settings', null, 'Invitation ready');
      const url = location.origin + '/#invite=' + result.code;
      const link = node('input');
      link.hidden = link.readOnly = true;
      link.setAttribute('aria-label', 'Private invitation link');
      const feedback = node('p', '', 'subtle');
      feedback.setAttribute('role', 'status');
      const copy = button('Copy invitation link', async () => {
        try {
          await navigator.clipboard.writeText(url);
          feedback.textContent = 'Invitation link copied.';
        } catch {
          link.value = url;
          link.hidden = false;
          link.select();
          feedback.textContent = 'Copy the selected link and share it privately.';
        }
      }, 'primary');
      context.append(node('p', result.emailed ? 'Invitation sent to ' + address + '.' :
        'Share this private invitation link with ' + address + '.'));
      if (result.emailed === false) context.append(node('p', 'Email delivery couldn’t be confirmed. Copy the link below.', 'error'));
      const actions = node('div', null, 'actions');
      actions.append(copy);
      if (!result.emailed) actions.append(button('Open email draft', () => {
        const subject = 'Join your team on Postbox';
        const message = 'Open this private link and use this email address to choose a password. It works once and expires in 24 hours.\n\n' + url;
        location.href = 'mailto:' + encodeURIComponent(address).replaceAll('%40', '@') +
          '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(message);
      }));
      context.append(node('p', 'The link works once for this email address and expires in 24 hours. You can only copy it here.', 'subtle'),
        actions, link, feedback, button('Back to team', () => openTeam()));
    });
  });
  const email = textField(form, 'invite-email', 'Editor email', 254);
  email.type = 'email';
  const choice = field(form, 'invite-team', 'Team', node('select'));
  options(choice, [...teams.map(t => [t.id, t.name]), ['', 'Individual brand access · Editor']],
    teams.find(t => t.role === 'writer')?.id ?? '');
  const summary = node('p', '', 'subtle');
  form.append(summary);
  const group = brandChoices(form, state.brands);
  const sso = node('input');
  sso.id = 'invite-sso';
  sso.type = 'checkbox';
  const ssoLabel = node('label', null, 'check-row');
  ssoLabel.append(sso, 'Sign in with Authentik');
  const subject = textField(form, 'invite-subject', 'Authentik subject (sub)', 255, { required: false });
  form.insertBefore(ssoLabel, subject.labels[0]);
  const method = node('p', '', 'subtle');
  form.append(method);
  const send = node('input');
  send.type = 'checkbox';
  send.id = 'invite-send-email';
  const label = node('label', null, 'check-row');
  label.append(send, 'Email the invitation link');
  form.append(label);
  const update = () => {
    const team = teams.find(t => t.id === choice.value);
    group.hidden = !!team;
    summary.textContent = team ? team.role + ' · ' + team.brandIds.map(id => brandFor(id).name).join(', ')
      : 'Editors can edit other people’s drafts on these brands. Choose a Writer team to limit access to their own drafts.';
    ssoLabel.hidden = !features.oidc || !team;
    if (ssoLabel.hidden) sso.checked = false;
    subject.labels[0].hidden = subject.hidden = subject.disabled = !sso.checked;
    label.hidden = !features.smtp || sso.checked;
    method.textContent = sso.checked
      ? 'Use the immutable user ID configured as the OIDC subject. Required when Authentik does not verify email. No email will be sent.'
      : 'The private invitation link works once and expires in 24 hours.';
    save.textContent = sso.checked ? 'Grant SSO access' : send.checked ? 'Send invitation' : 'Create invitation';
  };
  sso.onchange = choice.onchange = send.onchange = update;
  update();
  finish();
}

function openSettings(message = '') {
  if (!localPermission('canManageIntegrations')) {
    if (workspaceView === localView && state?.user.canManageLogin) return openLogin();
    return;
  }
  const owner = state.user.role === 'owner';
  if (!showPanel('settings', null, 'Settings')) return;
  const context = get('drawer-object');
  const controls = node('div', null, 'actions');
  if (state.settingsEnabled) {
    const addBrand = button('Add brand', () => openBrandForm(), 'primary');
    addBrand.id = 'add-brand';
    controls.append(addBrand, button('Mentions', () => openMentions()));
    if (owner && state.publicSites) controls.append(button('Supported sites', () => openPublicSites()));
    if (owner && state.user.canManageLogin) controls.append(button('AI & API access', () => {
      if (!showPanel('settings', null, 'AI & API access')) return;
      assistantGuard = mountKeys({ root: get('drawer-object'), node, button, brands: state.brands,
        links: state.workspaces ?? [], api: localApi, back: () => openSettings(), error: drawerError, changed: updateGuard });
      updateGuard();
    }));
  }
  const federation = button('Connected Postbox instances', openFederation);
  federation.id = 'federation';
  if (state.user.role === 'owner' && state.inference) controls.append(button('Writing & images', () => openWriting()));
  if (state.user.canManageLogin) controls.append(button('Email & password', openLogin), securityButton());
  if (localPermission('canManageTeams')) controls.append(button('Team', () => openTeam()));
  if (owner) controls.append(federation);
  if (state.outstandingAlerts !== undefined) controls.append(button('PostHog', () => openPostHog()));
  context.append(controls);
  if (message) {
    const feedback = node('p', message, 'notice');
    feedback.setAttribute('role', 'status');
    context.append(feedback);
  }
  const brands = node('section', null, 'catalog-section');
  brands.append(node('h3', 'Brands'));
  if (!state.settingsEnabled) {
    brands.append(node('p', 'Manage brands through this installation’s configuration.', 'subtle'));
  }
  for (const brand of state.brands) {
    const row = node('article', null, 'account-card');
    row.append(brandIdentity(brand), node('p', brand.timezone, 'subtle'),
      node('p', brand.overview === false ? 'Separate from Overview' : 'Included in Overview', 'subtle'));
    if (state.settingsEnabled) {
      const actions = node('div', null, 'actions');
      const edit = button('Edit brand', () => openBrandForm(brand));
      edit.dataset.editBrand = brand.id;
      edit.setAttribute('aria-label', 'Edit brand ' + brand.name);
      actions.append(edit);
      row.append(actions);
    }
    brands.append(row);
  }
  context.append(brands);
}

function openMentions(previous, message) {
  if (!localPermission('canManageIntegrations') || !state.settingsEnabled ||
      !showPanel('mentions', null, 'Mentions')) return;
  const context = get('drawer-object');
  context.append(button('← Settings', () => openSettings(), 'catalog-back'),
    node('p', 'Save the name you use in posts and its exact handles, even for a property with no channel here. Postbox can replace the first matching name with the right @handle during generation.', 'subtle'),
    node('p', 'For Facebook and LinkedIn, open @ Mention in a draft and scan Buffer once to remember Pages.', 'subtle'));
  if (message) context.append(node('p', message, 'notice'));
  const fields = [['bluesky', 'Bluesky', 'studio.bsky.social'], ['threads', 'Threads', 'studio'], ['twitter', 'X (Twitter)', 'studio']];
  const profileUrl = { bluesky: 'https://bsky.app/profile/', threads: 'https://www.threads.com/@', twitter: 'https://x.com/' };
  for (const entry of state.mentionHandles) {
    const row = node('article', null, 'account-card');
    row.append(node('strong', entry.name));
    for (const [id, label] of fields) {
      if (entry[id]) row.append(node('div', label + ' · @' + entry[id], 'subtle'));
    }
    row.append(button('Edit', () => openMentions(entry)));
    context.append(row);
  }
  const { form, finish } = makeForm(previous ? 'Update handles' : 'Save handles', () => {
    const entry = { name: name.value };
    for (const [id] of fields) entry[id] = get('mention-' + id).value;
    write('/mentions', { entry, previous }, () => openMentions(null, 'Handles saved.'));
  });
  form.append(node('h3', previous ? 'Edit account' : 'Add an account'));
  const name = textField(form, 'mention-name', 'Name in posts', 80, { value: previous?.name });
  const suggestions = handleSuggestions(state.brands, state.drafts);
  const names = node('datalist');
  names.id = 'mention-properties';
  for (const brand of state.brands) names.append(new Option(brand.name, brand.name));
  name.setAttribute('list', names.id);
  form.append(names);
  const choices = new Map();
  for (const [id, label, example] of fields) {
    const input = textField(form, 'mention-' + id, label, 254, { required: false, value: previous?.[id] });
    input.placeholder = '@' + example;
    const group = node('div', null, 'handle-options');
    form.append(group);
    choices.set(id, group);
    input.addEventListener('input', update);
  }
  function update() {
    for (const group of choices.values()) group.replaceChildren();
    for (const { network, handle, reason } of suggestions(name.value.trim())) {
      const input = get('mention-' + network);
      if (input.value) continue;
      const view = node('a', 'View profile ↗');
      view.href = profileUrl[network] + encodeURIComponent(handle);
      view.target = '_blank';
      view.rel = 'noopener noreferrer';
      view.setAttribute('aria-label', 'Check @' + handle + ' on ' + network);
      const option = node('div');
      option.append(button(reason + ' · @' + handle, () => {
        input.value = '@' + handle;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
      }), view);
      choices.get(network).append(option);
    }
  }
  name.addEventListener('input', update);
  update();
  form.append(node('p', 'Enter at least one handle. Check spelling before saving. Handles are not verified online.', 'subtle'));
  if (previous) {
    form.append(button('Remove account', () => {
      if (window.confirm('Forget handles for ' + previous.name + '? Existing drafts will stay unchanged.')) {
        write('/mentions', { previous, entry: null }, () => openMentions(null, 'Handles removed.'));
      }
    }));
  }
  finish();
  if (previous) focusForm(name);
}

function openWriting(message, composer) {
  if (!showPanel('writing', null, 'Writing & images')) return;
  const context = get('drawer-object');
  context.append(button('← Settings', () => openSettings(), 'catalog-back'));
  if (composer) context.append(button('Back to main post', () => {
    if (settings.isPending() || (settings.isDirty() && !window.confirm('Discard unsaved profile changes?'))) return;
    clearFormGuard();
    openAdaptation(composer.idea, composer.groups, composer.snapshot);
  }));
  if (message) context.append(node('p', message, 'notice'));
  const settings = mountSettings({ context, info: state.inference, api, onGuardChange: updateGuard, onChange(next) {
    clearFormGuard();
    state.inference = next;
    openWriting('Assistant settings saved.', composer);
    get('inference-add')?.focus();
  } });
  assistantGuard = { isPending: settings.isPending, isDirty: () => settings.isDirty() || composer?.snapshot.changed };
  updateGuard();
}

function openBrandForm(brand, onboarding = false, fromPicker = false) {
  if (!showPanel('settings', null, onboarding ? 'Add your first brand' : brand ? 'Edit brand' : 'Add brand')) return;
  if (onboarding) {
    get('drawer').classList.add('first-brand');
    get('drawer-object').append(node('p', 'A brand groups your posts and channels. You can also add one later in Settings.'));
  } else {
    get('drawer-object').append(button('← Settings', () => openSettings(), 'catalog-back'));
  }
  if (brand) {
    const actions = providerActions(brand.id);
    actions.append(button('Assign channels', () => manageChannels('', brand.id, undefined, true)), button('Add provider account', () => openAccountForm(brand.id)));
    get('drawer-object').append(node('h3', 'Channels for ' + brand.name), actions);
  }
  const { form, finish } = makeForm(onboarding ? 'Add brand' : 'Save brand', () => {
    const payload = { name: name.value.trim(), timezone: timezone.value.trim() };
    if (id?.value) payload.id = id.value;
    if (overview) payload.overview = overview.checked;
    if (brand) payload.edit = true;
    write('/brands', payload, ({ brand: saved }) => {
      if (!onboarding && !fromPicker) return openSettings(saved.name + ' saved.');
      get('brand-filter').value = saved.id;
      render();
      get('drawer').close();
      notice(saved.name + ' added. Start with a new idea or set up your channels.');
      get('new-idea').focus();
    });
  });
  const name = textField(form, 'settings-brand-name', 'Brand name', 80, { value: brand?.name || '' });
  const timezone = textField(form, 'settings-brand-timezone', 'Brand timezone', 80, { value: brand?.timezone || browserTimezone() });
  timezone.spellcheck = false;
  let id, overview;
  if (!onboarding) {
    const label = node('label', null, 'check-row');
    overview = node('input');
    overview.id = 'settings-brand-overview';
    overview.type = 'checkbox';
    overview.checked = brand?.overview !== false;
    label.append(overview, node('span', 'Include in Overview'));
    const advanced = node('details', null, 'account-advanced');
    advanced.append(node('summary', 'Advanced'));
    id = textField(advanced, 'settings-brand-id', 'Brand ID', 40, { required: false, value: brand?.id || '' });
    id.pattern = '[a-z](?:[a-z0-9]|-){0,39}';
    id.spellcheck = false;
    id.readOnly = !!brand;
    id.addEventListener('invalid', () => { advanced.open = true; });
    advanced.append(node('p', brand ? 'Permanent ID for the API and integrations.'
      : 'Leave blank to generate a permanent ID. Custom IDs start with a lowercase letter and use lowercase letters, numbers and hyphens.'));
    form.append(label, advanced);
  }
  finish();
  if (onboarding) {
    const skip = button('Skip for now', () => {
      if (!writing && canDiscardForm()) get('drawer').close();
    });
    skip.id = 'setup-skip';
    const actions = node('div', null, 'actions');
    actions.append(form.querySelector('button.primary'), skip);
    form.append(actions);
  }
  name.focus();
}

async function openFederation() {
  if (workspaceView !== localView || state?.user.role !== 'owner') return;
  if (!showPanel('federation', null, 'Connected Postbox instances')) return;
  const view = panel;
  const context = get('drawer-object');
  const actions = node('div', null, 'actions');
  actions.append(button('← Settings', () => openSettings()), button('Refresh summaries', openFederation));
  const results = node('div', 'Loading summaries…', 'catalog-section');
  results.setAttribute('aria-live', 'polite');
  const workspaceSettings = node('section', null, 'catalog-section');
  context.append(actions, workspaceSettings, results);
  assistantGuard = mountWorkspaceSettings({
    container: workspaceSettings, brands: state.brands, api: localApi,
    onGuardChange: updateGuard,
    onChange: async () => {
      await refresh(false);
      if (localState.workspaceError) throw new Error(localState.workspaceError.message);
    },
  });
  updateGuard();
  try {
    const { peers } = await api('/federation');
    if (panel !== view || !get('drawer').open) return;
    results.replaceChildren();
    if (!peers.length) {
      results.append(node('p', 'No additional summary feeds.', 'subtle'));
    } else {
      results.append(node('h3', 'Read-only summary feeds'));
    }
    for (const peer of peers) {
      const card = node('section', null, 'account-card');
      card.append(node('h3', peer.name));
      if (peer.error) card.append(node('p', peer.error, 'error'));
      else if (!peer.brands.length) card.append(node('p', 'No brands available.', 'subtle'));
      else for (const brand of peer.brands) {
        const group = node('div', null, 'catalog-row');
        const counts = node('div', null, 'peer-counts');
        counts.append(badge(brand.due + ' due', brand.due ? 'attention' : ''),
          badge(brand.review + ' in review', brand.review ? 'review' : ''), badge(brand.gaps + ' gaps'),
          badge(brand.uncertain + ' to reconcile', brand.uncertain ? 'attention' : ''));
        group.append(node('strong', brand.name), counts);
        card.append(group);
      }
      results.append(card);
    }
  } catch (error) {
    if (panel !== view || !get('drawer').open) return;
    results.replaceChildren();
    drawerError(error.message || 'Could not load the instance summaries.');
  }
}

function openProviderToken(account, clearing = false) {
  const path = '/accounts/' + encodeURIComponent(account.id) + '/token';
  const setup = catalogForm(clearing ? 'Clear provider token' : 'Provider token', clearing ? 'Clear token' : 'Save token', () => {
    const value = clearing ? null : input.value.trim();
    if (input) input.value = '';
    if (!clearing && !value) {
      drawerError('Enter a provider token.');
      return;
    }
    write(path, { token: value, expiresOn: expiry?.value }, () => manageChannels(clearing ? 'Server token cleared.' : 'Server token saved.'));
  });
  if (!setup) return;
  const { form, finish } = setup;
  const hint = clearing
    ? 'Remove the saved token for ' + account.name + '? Discovery and provider delivery require an active token.'
    : 'Enter a token for ' + account.name + '. Postbox stores it on the server and never displays its value.';
  form.append(node('p', hint, 'subtle'));
  if (!clearing && account.provider === 'buffer') form.append(bufferScopes());
  const input = clearing ? null : field(form, 'provider-token', 'New token', node('input'));
  if (input) {
    input.type = 'password';
    input.autocomplete = 'off';
    input.required = true;
  }
  const expiry = !clearing && account.provider === 'buffer' ? expiryField(form, 'provider-expiry') : null;
  finish();
  if (!clearing && account.tokenSource === 'file') {
    const clear = button('Clear saved token', () => openProviderToken(account, true));
    clear.id = 'clear-provider-token';
    form.append(clear);
  }
}

const canUsePasskey = !!window.PublicKeyCredential?.parseRequestOptionsFromJSON &&
  !/^(?:[\d.]+|\[.*\])$/.test(location.hostname);
const savedDevice = 'postbox-device';
const preferPasskey = 'postbox-passkey';

function defaultLogin() {
  try { if (canUsePasskey && localStorage.getItem(preferPasskey)) return 'passkey'; } catch { /* Private browsing. */ }
  return 'email';
}

function rememberSession({ sessionId, remembered, passkey }) {
  get('remember-device').checked = false;
  try {
    if (passkey) localStorage.setItem(preferPasskey, '1');
    else localStorage.removeItem(preferPasskey);
    // This selector alone cannot authenticate. Its proof stays in an HttpOnly cookie.
    if (remembered) localStorage.setItem(savedDevice, sessionId);
    else localStorage.removeItem(savedDevice);
  } catch { /* Keep the session in this tab if persistent storage is unavailable. */ }
  token = { sessionId };
  try { sessionStorage.setItem('postbox-session', sessionId); } catch { /* Tab-only without storage. */ }
}

let dismissed = false;
const openSecurity = securityPanel({ api: localApi, remember: rememberSession, get, node, button, field,
  done: () => signIn(token), exit: () => get('sign-out').click() });
function securityButton() {
  return button('Account security', () => {
    if (!canDiscardForm()) return;
    get('drawer').close();
    openSecurity();
  });
}
get('secure-account').onclick = () => openSecurity();
get('security-later').onclick = () => { dismissed = get('security-nudge').hidden = true; };

let features = {};
let mode = 'email';
let invitation;
function takeInvitation() {
  if (!location.hash.startsWith('#invite=')) return;
  const code = location.hash.slice('#invite='.length);
  history.replaceState(history.state, '', location.pathname + location.search);
  return /^[a-zA-Z0-9_-]{43}$/.test(code) ? code : '';
}
function openInvitation(code) {
  if (get('signin').hidden || get('signin').inert || get('email-form').inert || token || state) {
    if (state) notice('Open your invitation link in a private window or after signing out.', true);
    return;
  }
  invitation = code;
  loginMode(code ? 'invite' : 'email');
  if (!code) get('signin-error').textContent = 'This invitation link is incomplete. Ask the owner for a new link.';
}
const checkPassword = passwordPair(get('password'), get('password-confirm'));
passwordPair(get('setup-password'), get('setup-confirm'));
function visibleField(id, visible) {
  const input = get(id);
  input.labels[0].hidden = input.hidden = input.disabled = !visible;
}
function loginMode(next, email = '', preferEmail = false) {
  mode = next;
  const creating = mode === 'invite' || mode === 'reset';
  get('signin-error').textContent = get('signin-info').textContent = '';
  get('signin-form').hidden = mode !== 'token';
  get('email-form').hidden = mode === 'token' || mode === 'passkey';
  get('use-code').hidden = true;
  const signingIn = mode === 'passkey' || mode === 'email';
  get('use-sso').hidden = !features.oidc || !signingIn;
  get('remember-choice').hidden = !signingIn || !features.rememberDays;
  get('remember-label').textContent = 'Keep me signed in for ' + features.rememberDays + (features.rememberDays === 1 ? ' day' : ' days');
  if (!signingIn) get('remember-device').checked = false;
  get('use-email').hidden = mode === 'email';
  get('use-token').hidden = !features.scopedTokens || !signingIn;
  if (mode !== 'invite') invitation = undefined;
  get('signin-title').textContent = mode === 'invite' ? 'Join your team.' : 'Sign in to Postbox';
  get('join-guide').hidden = mode !== 'invite';
  get('use-email').textContent = mode === 'invite' ? 'Back to sign in' : 'Use email and password';
  get('use-reset').hidden = !features.smtp || mode !== 'email';
  get('use-setup').hidden = !features.ownerSetup || mode !== 'email';
  get('passkey-choice').hidden = !canUsePasskey || !signingIn;
  const firstChoice = mode === 'passkey' || (canUsePasskey && mode === 'email' && !email && !features.ownerSetup && !preferEmail);
  get('use-passkey').classList.toggle('primary', firstChoice);
  get('email-form').querySelector('button').classList.toggle('primary', !firstChoice);
  get('email-divider').hidden = mode !== 'email';
  get('email-form').reset();
  get('signin-form').reset();
  get('email').value = email;
  visibleField('reset-code', mode === 'reset');
  visibleField('password-confirm', creating);
  visibleField('password', mode !== 'forgot');
  visibleField('factor', false);
  get('password').labels[0].textContent = creating ? 'New password' : 'Password';
  get('password').autocomplete = creating ? 'new-password' : 'current-password';
  checkPassword();
  get('email-form').querySelector('button').textContent =
    ({ invite: 'Join team', forgot: 'Request reset code', reset: 'Reset password' })[mode] || 'Sign in';
  get(mode === 'token' ? 'token' : firstChoice ? 'use-passkey' : 'email').focus();
}
get('use-token').onclick = () => loginMode('token');
get('use-email').onclick = () => loginMode('email', '', true);
get('use-reset').onclick = () => loginMode('forgot', get('email').value);
get('use-code').onclick = () => {
  get('email-form').hidden = false;
  get('use-code').hidden = get('use-email').hidden = true;
  get('use-passkey').classList.remove('primary');
  get('email-form').querySelector('button').classList.add('primary');
  get('signin-info').textContent = '';
  visibleField('factor', true);
  get('factor').focus();
};
get('use-passkey').onclick = async () => {
  if (reading || get('email-form').inert) return;
  const parent = get('signin');
  parent.inert = true;
  try {
    rememberSession(await localApi('/auth/passkey-login', {
      ...await passkeyRequest(localApi), remember: get('remember-device').checked,
    }));
    get('email-form').reset();
    await signIn(token);
  } catch { get('signin-error').textContent = 'Passkey sign-in didn’t finish. Try again or use another sign-in method.'; }
  finally { parent.inert = false; }
};

get('email-form').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  if (reading || form.inert) return;
  form.inert = true;
  get('passkey-choice').inert = get('remember-choice').inert = get('signin').querySelector('.signin-options').inert = true;
  get('signin-error').textContent = '';
  const email = get('email').value;
  try {
    const action = ({ email: 'login', invite: 'join' })[mode] || mode;
    const result = await localApi('/auth/' + action, { email,
      remember: action === 'login' && get('remember-device').checked,
      password: get('password').disabled ? undefined : get('password').value,
      code: mode === 'invite' ? invitation : mode === 'reset' ? get('reset-code').value : undefined,
      factor: get('factor').disabled ? undefined : get('factor').value });
    if (mode === 'forgot') {
      loginMode('reset', email);
      get('signin-info').textContent = 'If this email is verified, a code will arrive shortly. It expires in 15 minutes.';
    } else if (mode === 'reset') {
      loginMode('email', email);
      get('signin-info').textContent = 'Password updated. Sign in again.';
    } else if (result.factorRequired) {
      const hasApp = !result.passkey || result.totp;
      get('factor').labels[0].textContent = hasApp ? 'Authenticator or recovery code' : 'Recovery code';
      if (result.passkey && canUsePasskey) {
        get('email-form').hidden = get('email-divider').hidden = true;
        get('use-passkey').classList.add('primary');
        get('use-code').textContent = hasApp ? 'Use authenticator or recovery code' : 'Use a recovery code';
        get('use-code').hidden = get('use-email').hidden = false;
        get('use-email').textContent = 'Start over';
      } else {
        get('use-passkey').classList.remove('primary');
        get('email-form').querySelector('button').classList.add('primary');
        visibleField('factor', true);
        get('signin-info').textContent = hasApp ? 'Enter your authenticator code or one unused recovery code.' : 'Enter an unused recovery code.';
      }
    } else {
      form.reset();
      invitation = undefined;
      rememberSession(result);
      await signIn(token);
    }
  } catch (error) {
    get('signin-error').textContent = mode === 'invite' && error.status === 401
      ? 'Check the invited email address. If the link expired or was already used, ask the owner for a new one.'
      : mode === 'reset' && error.status === 401
      ? 'Check the email and reset code or request a new code.' : !get('factor').disabled && error.status === 401
        ? 'Check your password and enter a fresh code.' : error.message;
  } finally {
    form.inert = false;
    get('passkey-choice').inert = get('remember-choice').inert = get('signin').querySelector('.signin-options').inert = false;
    if (!get('use-code').hidden) get('use-passkey').focus();
    if (!get('factor').disabled) get('factor').focus();
  }
};

async function signIn(value, onboarding = false) {
  if (reading) return;
  token = value;
  get('signin-error').textContent = '';
  try {
    await refresh();
    if (token !== value) return;
    get('signin').hidden = true;
    get('workspace').hidden = false;
    get('account').hidden = false;
    const articleId = new URLSearchParams(location.search).get('emdash');
    if (articleId) await openEmDash(articleId);
    else if (location.hash.startsWith('#/')) await followAddress();
    else if (get('empty-planner').hidden) get('brand-filter').focus();
    else {
      get('first-brand').focus();
      if (onboarding) openBrandForm(undefined, true);
    }
  } catch (error) {
    if (error.code === 'enrollment_required' && value.sessionId) return openSecurity(true);
    token = '';
    get('signin-error').textContent = error.message || 'Could not sign in.';
    get(value.sessionId ? 'email' : 'token').focus();
  }
}

get('use-sso').onclick = () => {
  const target = new URL('/api/v1/auth/oidc/login', location.origin);
  const article = new URLSearchParams(location.search).get('emdash');
  if (article && /^[a-zA-Z0-9_-]{1,128}$/.test(article)) target.searchParams.set('emdash', article);
  location.assign(target.href);
};

get('signin-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = get('token');
  const value = input.value.trim();
  input.value = '';
  signIn(value);
});

const setupForm = get('setup-form');
const setupError = get('setup-error');

async function checkSetup() {
  const code = takeInvitation();
  try {
    features = await localApi('/setup/status');
    const { required } = features;
    if (token || state) return;
    if (!required) {
      window.addEventListener('hashchange', () => {
        const next = takeInvitation();
        if (next !== undefined) openInvitation(next);
      });
      const incoming = takeInvitation() ?? code;
      if (incoming !== undefined) {
        get('signin').hidden = false;
        return openInvitation(incoming);
      }
      if (mode === 'email' && !get('email-form').inert) {
        // Preserve password-manager autofill that completed while status was loading.
        const email = get('email').value;
        const password = get('password').value;
        loginMode(email || password ? 'email' : defaultLogin(), email);
        get('password').value = password;
      }
      if (features.oidc && ['#sso', '#sso-error'].includes(location.hash)) {
        const returning = location.hash === '#sso';
        history.replaceState(null, '', location.pathname + location.search);
        get('signin').inert = true;
        try {
          if (returning) {
            rememberSession(await localApi('/auth/oidc/finish', {}));
            return await signIn(token);
          }
        } catch { /* Leave the user on the login screen without disclosing account details. */ }
        finally { get('signin').inert = false; }
        get('signin-error').textContent = 'Authentik sign-in did not finish. Try again or ask your administrator to check your team access.';
        return;
      }
      let sessionId;
      try { sessionId = sessionStorage.getItem('postbox-session') || localStorage.getItem(savedDevice); }
      catch { /* Sign in normally when storage is disabled. */ }
      if (sessionId && !get('email-form').inert && !get('signin').inert) {
        get('signin').inert = true;
        try { await signIn({ sessionId }); } finally { get('signin').inert = false; }
      }
      return;
    }
    get('signin').hidden = true;
    get('token').value = '';
    get('setup').hidden = false;
    get('setup-code').focus();
  } catch {
    get('signin-error').textContent = 'Could not load sign-in options. Refresh to try again.';
  } finally {
    if (!token && get('setup').hidden) get('signin').hidden = false;
  }
}

setupForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = setupForm.querySelector('button');
  if (submit.disabled) return;
  const code = get('setup-code');
  const payload = { code: code.value.trim() };
  code.value = '';
  submit.disabled = true;
  window.addEventListener('beforeunload', warnDuringClaim);
  setupError.textContent = '';
  try {
    const result = await api('/setup', payload);
    if (typeof result.token !== 'string' || !result.token) throw new Error('Postbox did not return an owner token.');
    setupForm.reset();
    ownerSetup(result.token);
  } catch (error) {
    window.removeEventListener('beforeunload', warnDuringClaim);
    setupError.textContent = error.message || 'Could not set up Postbox.';
    code.focus();
  } finally {
    submit.disabled = false;
  }
});

function warnDuringClaim(event) {
  event.preventDefault();
  event.returnValue = true;
}

for (const control of document.querySelectorAll('[data-copy-command]')) {
  control.addEventListener('click', async () => {
    const command = get(control.dataset.copyCommand);
    const status = get('setup-command-status');
    try {
      await navigator.clipboard.writeText(command.textContent);
      status.textContent = 'Command copied.';
    } catch {
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(command);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      status.textContent = selection ? 'Copy the selected command manually.' : 'Select and copy the command manually.';
    }
  });
}

function ownerSetup(key = '') {
  get('signin').hidden = true;
  get('setup').hidden = false;
  setupForm.hidden = true;
  get('setup-instructions').hidden = true;
  get('setup-command-status').textContent = '';
  get('setup-step').textContent = key ? 'Step 2 of 3 · Sign-in' : 'Owner setup';
  get('setup-title').textContent = 'Set up sign-in';
  get('setup-reveal').hidden = false;
  get('setup-back').hidden = !!key;
  const input = get('setup-token');
  input.labels[0].hidden = input.hidden = !!key;
  input.value = key;
  (key ? get('setup-email') : input).focus();
}
get('use-setup').onclick = () => ownerSetup();
get('setup-back').onclick = () => {
  get('setup-login').reset();
  setupError.textContent = '';
  get('setup').hidden = true;
  get('signin').hidden = false;
  loginMode('email');
};
get('setup-login').onsubmit = async event => {
  event.preventDefault();
  const form = get('setup-login');
  if (form.inert) return;
  form.inert = true;
  token = get('setup-token').value.trim();
  try {
    const result = await localApi('/auth/account', {
      email: get('setup-email').value, password: get('setup-password').value,
    });
    rememberSession(result);
    if (features.required) features = await localApi('/setup/status').catch(() => features);
    features.ownerSetup = false;
    form.reset();
    window.removeEventListener('beforeunload', warnDuringClaim);
    get('setup').hidden = get('setup-reveal').hidden = true;
    get('signin').hidden = false;
    await signIn(token, true);
  } catch (error) {
    token = '';
    setupError.textContent = error.message;
  } finally { form.inert = false; }
};

checkSetup();

get('sign-out').addEventListener('click', () => {
  if (writing || !canDiscardForm()) return;
  if (token.sessionId) {
    const form = get('signin');
    form.inert = true;
    void localApi('/auth/logout', {}).catch(() => {
      get('signin-error').textContent = 'Could not confirm sign-out. Clear site data on this device or sign out other devices from Account security.';
    }).finally(() => { form.inert = false; });
  }
  clearSession();
});

function clearSession() {
  if (panel) history.replaceState(null, '', location.pathname + location.search);
  channelComposer = undefined;
  dismissed = false;
  get('security-panel').close();
  try {
    sessionStorage.removeItem('postbox-session');
    if (localStorage.getItem(savedDevice) === token?.sessionId) localStorage.removeItem(savedDevice);
  } catch { /* Storage disabled. */ }
  clearFormGuard();
  resetPlanner();
  token = '';
  sessionVersion++;
  workspaceGaps.clear();
  state = localState = undefined;
  links = [];
  workspaceView = localView;
  targets.clear();
  workspaceStatus('');
  get('workspace-filter').replaceChildren();
  get('publication-results').open = false;
  get('publication-count').textContent = '';
  get('drawer-workspace').textContent = '';
  panel = undefined;
  get('drawer').close();
  get('drawer-object').replaceChildren();
  get('drawer-form').replaceChildren();
  drawerError('');
  get('drawer-title').textContent = '';
  for (const id of ['agenda', 'ideas', 'queue', 'brand-filter', 'identity', 'week-range', 'idea-count', 'draft-count', 'reminders', 'publication-list']) {
    get(id).replaceChildren();
  }
  notice('');
  get('overview-note').hidden = true;
  get('overview-note-text').textContent = '';
  get('workspace').hidden = true;
  get('account').hidden = true;
  get('signin').hidden = false;
  get('remember-device').checked = false;
  loginMode(defaultLogin());
}

window.addEventListener('storage', event => {
  if (event.key === savedDevice && event.oldValue === token?.sessionId && event.newValue !== event.oldValue) clearSession();
});

function healthCount(count) {
  if (state && workspaceView === localView) state.outstandingAlerts = count;
  get('system-health').textContent = count ? 'Health · ' + count : 'Health';
}
get('system-health').addEventListener('click', () => {
  if (workspaceView !== localView || state?.user.role !== 'owner' || !showPanel('health', null, 'System health')) return;
  mountHealth({ container: get('drawer-object'), node, button, api: localApi, updateCount: healthCount, openDraft, openPostHog, onError: drawerError });
});
get('settings').addEventListener('click', () => openSettings());
get('first-brand').addEventListener('click', () => openBrandForm());
get('first-connection').addEventListener('click', openFederation);
get('manage-channels').addEventListener('click', () => manageChannels('', undefined, undefined, true));
get('brand-filter').addEventListener('change', ({ currentTarget: filter }) => {
  if (filter.value !== '@add-brand') return render();
  filter.value = filter.dataset.previous;
  openBrandForm(undefined, false, true);
});
get('workspace-filter').addEventListener('change', ({ currentTarget }) => {
  const view = currentTarget.value;
  currentTarget.value = workspaceView;
  switchWorkspace(view).then(() => {
    if (token && !get('workspace-control').hidden) currentTarget.focus();
  });
});
get('view-all-brands').addEventListener('click', () => {
  const filter = get('brand-filter');
  filter.value = allBrandsView;
  render();
  filter.focus();
});
get('new-idea').addEventListener('click', () => openNewIdea());
get('refresh').addEventListener('click', async () => {
  if (writing || reading || !canDiscardForm()) return;
  if (hasEdits() || workspaceView !== localView) get('drawer').close();
  notice('');
  try {
    await refresh();
  } catch (error) {
    notice(error.message || 'Could not refresh.', true);
  }
});
function closeDrawer() {
  if (writing || !canDiscardForm()) return;
  if (!channelComposer) return get('drawer').close();
  const { idea, groups, snapshot, scroll } = channelComposer;
  channelComposer = undefined;
  clearFormGuard();
  // Refresh only destinations. Keep the original idea revision for conflict detection.
  const updated = groups.map(group => {
    const brand = brandFor(group.brand.id);
    return { ...group, brand, destinations: brand.channels.filter(configured) };
  });
  openAdaptation(idea, updated, snapshot);
  get('drawer').scrollTop = scroll;
}
get('close-drawer').addEventListener('click', closeDrawer);
const drawer = get('drawer');
let clickedBackdrop = false;
function outside(event) {
  const rect = drawer.getBoundingClientRect();
  return event.target === drawer && (event.clientX < rect.left || event.clientX >= rect.right ||
    event.clientY < rect.top || event.clientY >= rect.bottom);
}
drawer.addEventListener('pointerdown', event => { clickedBackdrop = outside(event); });
drawer.addEventListener('click', event => {
  if (clickedBackdrop && outside(event)) closeDrawer();
  clickedBackdrop = false;
});
get('drawer').addEventListener('cancel', (event) => {
  event.preventDefault();
  closeDrawer();
});
get('drawer').addEventListener('close', () => {
  if (get('drawer').open) return;
  const closed = panel;
  channelComposer = undefined;
  get('drawer').classList.remove('first-brand', 'idea-stage', 'compose-stage');
  clearFormGuard();
  panel = undefined;
  if (closed) updateAddress(true);
  // Drop file inputs, image previews and credential fields as soon as the panel closes.
  get('drawer-object').replaceChildren();
  get('drawer-form').replaceChildren();
});
