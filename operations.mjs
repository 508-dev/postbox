import { randomUUID } from 'node:crypto';
import { readFileSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { writePrivate } from './admin.mjs';
import { analyticsRequest, deliver, notification, traceRequest } from './telemetry.mjs';

const minute = 60000;
const hour = 60 * minute;
const messages = {
  uncertain: 'Check delivery before retrying',
  denied: 'Provider access denied',
  rejected: 'Delivery rejected',
  overdue: 'Scheduled post overdue',
  empty: 'No posts planned for seven days',
  credentials: 'Provider credentials missing',
  expiry: 'Provider credential expires soon',
  capacity: 'Buffer Free limit reached',
  discovery: 'Provider verification failed',
  assistant: 'Repeated assistant failures',
  database: 'Database check failed',
  backup: 'Backup confirmation overdue',
  workspace: 'Workspace unavailable',
  storage: 'Check monitoring configuration',
  outbound: 'Reporting destination unreachable',
};

function read(path, missing = {}) {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch (error) {
    if (error.code === 'ENOENT') return missing;
  }
  return { invalid: true };
}

const cloudRegion = region => region === 'us' || region === 'eu';
const projectToken = token => typeof token === 'string' && /^phc_[a-zA-Z0-9_-]{16,200}$/.test(token);

export function createOperations({ dir, clock, collect, peers, send = deliver, settings, HttpError }) {
  const cfg = settings ?? read(join(dir, 'observability.json'));
  const projectPath = join(dir, 'posthog.json');
  let project = read(projectPath, null);
  const projectInvalid = project !== null && !(cloudRegion(project.region) && projectToken(project.token) &&
    typeof project.enabled === 'boolean' && typeof project.revision === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(project.revision));
  if (projectInvalid) project = null;
  const path = join(dir, 'alerts.json');
  const state = read(path);
  const profiles = ['langfuse', 'langsmith', 'otlp'].filter(name => typeof cfg.traces?.[name]?.url === 'string');
  const destinations = Array.isArray(cfg.notifications) ? cfg.notifications.slice(0, 8) : [];
  const overrides = {};
  if (typeof state.preferences?.analytics === 'boolean') overrides.analytics = state.preferences.analytics;
  if (typeof state.preferences?.alerts === 'boolean') overrides.alerts = state.preferences.alerts;
  if (state.preferences?.trace === 'off' || profiles.includes(state.preferences?.trace)) overrides.trace = state.preferences.trace;
  const prefs = { trace: cfg.trace || 'off', analytics: !!cfg.posthog, alerts: true, ...overrides };
  if (!profiles.includes(prefs.trace)) prefs.trace = 'off';
  const now = () => clock().getTime();
  const failed = new Set();
  const discovery = new Map();
  const recent = [];
  let pending = 0;
  let peerEpoch = 0;
  let current = [], remote = [], lastCheck, lastRemote = -Infinity, busy, failures = 0;
  let count = 0, errors = 0, generations = 0, tokens = 0;
  if (!cfg.posthog) prefs.analytics = project?.enabled ?? false;
  let lastWritten = JSON.stringify(state);
  if (state.open !== undefined && (!Array.isArray(state.open) || !state.open.every(a =>
    a && typeof a.key === 'string' && Object.hasOwn(messages, a.code) && Number.isFinite(a.since)))) state.invalid = true;
  if (state.invalid || cfg.invalid) Object.assign(prefs, { trace: 'off', analytics: false, alerts: false });
  let open = state.invalid ? [] : (state.open ?? []);
  function persist() {
    if (state.invalid) return;
    const next = JSON.stringify({ open, preferences: overrides });
    if (next !== lastWritten) {
      writePrivate(path, next + '\n');
      lastWritten = next;
    }
  }

  async function push(key, request) {
    if (pending >= 12) { failed.add(key); return false; }
    pending++;
    try {
      if (await send(request)) {
        failed.delete(key);
        return true;
      }
    } catch { /* The receiver may include credentials in an error. */ } finally { pending--; }
    failed.add(key);
    return false;
  }

  async function trace(data, type = prefs.trace) {
    if (!profiles.includes(type)) return;
    try {
      const request = traceRequest(type, cfg.traces[type], data);
      if (await push(type, request)) return request.traceId;
    } catch { failed.add(type); }
  }

  function generation(data) {
    generations++;
    const time = now();
    if (!data.success) {
      failures++;
      recent.push(time);
      if (recent.length > 3) recent.shift();
    }
    const usage = data.usage || {};
    for (const n of [usage.input_tokens ?? usage.prompt_tokens, usage.output_tokens ?? usage.completion_tokens]) {
      if (Number.isSafeInteger(n) && n >= 0) tokens += n;
    }
    void trace(data);
  }

  function alert(key, code, level, detail, draftId) {
    return { key: code + ':' + key, code, level, title: messages[code], detail, draftId };
  }

  async function inspect() {
    const time = now();
    const items = [];
    let healthy = true;
    try {
      const { brands, accounts, drafts } = await collect();
      for (const b of brands) {
        if (b.empty) items.push(alert(b.id, 'empty', 'reminder', b.name + ' · Plan the next week.'));
      }
      for (const d of drafts) {
        const name = brands.find(b => b.id === d.brandId)?.name;
        if (!name) continue;
        if (['publish_uncertain', 'uncertain', 'queue_uncertain'].includes(d.status)) {
          items.push(alert(d.id, 'uncertain', 'critical', name + (d.status === 'queue_uncertain' ? ' · Check the Buffer queue and sent posts.' : d.status === 'uncertain' ? ' · Check Buffer drafts.' : ' · Check the public account.'), d.id));
        } else if (['scheduled', 'approved'].includes(d.status) && !(d.expiresAt && Date.parse(d.expiresAt) <= time)) {
          if (d.action === 'access_denied') {
            items.push(alert(d.id, 'denied', 'critical', name + ' · Check provider permissions before retrying.', d.id));
          } else if (['publish_rejected', 'buffer_rejected', 'queue_rejected'].includes(d.action)) {
            items.push(alert(d.id, 'rejected', 'warning', name + ' · Review the destination and copy.', d.id));
          } else if (d.status === 'scheduled' && Date.parse(d.scheduledAt) <= time - 15 * minute) {
            items.push(alert(d.id, 'overdue', 'warning', name + ' · Due more than 15 minutes ago.', d.id));
          }
        }
      }
      for (const a of accounts.filter(a => !a.archived)) {
        if (!a.ready) items.push(alert(a.id, 'credentials', 'critical', a.name + ' · Add a token in Channels.'));
        else if (discovery.get(a.id)) items.push(alert(a.id, 'denied', 'critical', a.name + ' · Verify the account token and permissions.'));
        else if (discovery.has(a.id)) items.push(alert(a.id, 'discovery', 'warning', a.name + ' · Retry discovery in Channels.'));
        if (a.plan === 'free' && a.provider === 'buffer' && a.count >= 3) {
          items.push(alert(a.id, 'capacity', 'warning', a.name + ' · All three channels are assigned.'));
        }
        const expiry = Date.parse(a.expiresOn || cfg.expires?.[a.id]);
        if (expiry <= time + 7 * 24 * hour) items.push(alert(a.id, 'expiry', expiry <= time ? 'critical' : 'warning',
          a.name + (expiry <= time ? ' · Key renewal due ' : ' · Key expires ') + new Date(expiry).toISOString().slice(0, 10) + '.'));
      }
    } catch {
      healthy = false;
      items.push(...current.filter(a => !a.remote && ['uncertain','denied','rejected','overdue','empty','credentials','expiry','capacity','discovery'].includes(a.code)));
      items.push(alert('db', 'database', 'critical', 'Check database connectivity and application logs.'));
    }
    if (cfg.monitorLinks === true && peers && time - lastRemote >= 5 * minute) {
      const version = peerEpoch;
      // Keep only the last confirmed categories. No remote names or content on disk.
      const carry = id => open.filter(item => item.linkId && (!id || id === item.linkId))
        .map(({ code, level, key, linkId }) => ({ key, code, level, linkId, title: messages[code], remote: true, stale: true,
          detail: 'Last known workspace status · Waiting for a successful check.' }));
      try {
        const results = await peers();
        if (version !== peerEpoch) return { items, healthy };
        remote = results.flatMap(({ id, name, drafts }) => {
          const incident = (code, level, detail) => ({
            ...alert('link:' + id, code, level, name + ' · ' + detail), linkId: id, remote: true,
          });
          if (!drafts) return [
            incident('workspace', 'warning', 'Check the connection and grant.'),
            ...carry(id).filter(a => a.code !== 'workspace'),
          ];
          const list = [];
          if (drafts.some(d => ['publish_uncertain', 'uncertain', 'queue_uncertain'].includes(d.status))) {
            list.push(incident('uncertain', 'critical', 'Open workspace to reconcile.'));
          }
          if (drafts.some(d => d.due && Date.parse(d.scheduledAt) <= time - 15 * minute)) {
            list.push(incident('overdue', 'warning', 'Open workspace to review.'));
          }
          return list;
        });
      } catch {
        remote = [alert('links', 'workspace', 'warning', 'Check workspace configuration.'), ...carry()];
      }
      lastRemote = time;
    }
    items.push(...remote);
    if (cfg.invalid || state.invalid || projectInvalid) items.push(alert('files', 'storage', 'critical', 'Check observability.json, posthog.json and alerts.json.'));
    if (recent.length >= 3 && recent[0] > time - 15 * minute) items.push(alert('ai', 'assistant', 'warning', 'Three failures in 15 minutes. Check model access.'));
    if (cfg.backupHours > 0) {
      let modified = 0;
      try { modified = statSync(join(dir, 'backup.ok')).mtimeMs; } catch { /* No confirmation. */ }
      if (modified < time - cfg.backupHours * hour || modified > time) items.push(alert('backup', 'backup', 'critical', 'Check the last successful backup.'));
    }
    for (const key of failed) items.push(alert(key, 'outbound', 'warning', 'Check ' + key + ' delivery.'));
    return { items, healthy };
  }

  function notify(item, resolved) {
    if (!prefs.alerts || item.level === 'reminder' || item.code === 'outbound') return;
    for (const [index, target] of destinations.entries()) {
      const key = 'notification ' + (index + 1);
      try {
        void push(key, notification(target, (resolved ? 'Resolved' : item.level) + ' · ' + messages[item.code]));
      } catch { failed.add(key); }
    }
  }

  async function scan() {
    const { items, healthy } = await inspect();
    const time = now();
    const next = items.map(item => {
      const previous = open.find(a => a.key === item.key);
      const active = previous && previous.level === item.level && (item.stale || !(previous.until && previous.until <= time));
      return active ? previous : { key: item.key, code: item.code, level: item.level, since: time, linkId: item.linkId };
    });
    const old = open;
    open = [...next];
    current = items;
    if (!healthy) {
      // A failed read cannot establish recovery of any previous database alert.
      for (const item of old) if (!open.some(a => a.key === item.key)) open.push(item);
    }
    try { persist(); } catch { open = old; throw new HttpError(503, 'health_storage', 'Check alert storage permissions.'); }
    lastCheck = time;
    if (!state.invalid) {
      for (const item of next) if (!old.includes(item)) notify(item, false);
      for (const item of old) if (!open.some(a => a.key === item.key)) notify(item, true);
    }
    return healthy;
  }

  function refresh() {
    if (!busy) busy = scan().finally(() => { busy = undefined; });
    return busy;
  }

  function view() {
    const incidents = current.map(item => {
      const entry = open.find(a => a.key === item.key);
      return { ...item, since: entry?.since, until: entry?.until, acknowledged: !!entry?.acknowledged };
    });
    return {
      incidents, lastCheck, profiles, preferences: { ...prefs }, analyticsConfigured: !!(cfg.posthog || project),
      posthog: cfg.posthog ? { managed: true } : { region: project?.region ?? null, revision: project?.revision ?? null },
      notifications: destinations.length, metrics: !!metricsToken, heartbeat: !!cfg.heartbeat,
      backup: cfg.backupHours > 0, federation: cfg.monitorLinks === true,
      database: !current.some(item => item.code === 'database'),
      generations, failures, tokens,
    };
  }

  function updateProject({ action, revision, value, region, token }) {
    if (cfg.invalid || projectInvalid || state.invalid) {
      throw new HttpError(503, 'health_storage', 'Check monitoring files before changing PostHog.');
    }
    if (cfg.posthog || revision !== (project?.revision ?? null)) {
      throw new HttpError(409, 'project_changed', 'PostHog settings changed. Reopen the panel and try again.');
    }
    let next;
    if (action === 'save_posthog') {
      if (!cloudRegion(region) || typeof token !== 'string' || !projectToken(token.trim())) {
        throw new HttpError(400, 'invalid_project', 'Select a PostHog region and enter a project token starting with phc_.');
      }
      next = { region, token: token.trim(), enabled: false, revision: randomUUID() };
    } else if (action === 'analytics' && project && typeof value === 'boolean') {
      next = { ...project, enabled: value, revision: randomUUID() };
    } else if (action === 'remove_posthog' && project) {
      next = null;
    } else throw new HttpError(409, 'project_changed', 'Check the saved PostHog project.');
    try {
      if (next) writePrivate(projectPath, JSON.stringify(next) + '\n');
      else unlinkSync(projectPath);
    } catch {
      throw new HttpError(503, 'health_storage', 'Check PostHog storage permissions.');
    }
    project = next;
    prefs.analytics = next?.enabled ?? false;
    failed.delete('PostHog');
    return view();
  }

  async function handle(body) {
    await refresh();
    if (!body) return view();
    const { key, action, value } = body;
    if (action === 'save_posthog' || action === 'remove_posthog' ||
        (action === 'analytics' && (!cfg.posthog || body.revision !== undefined))) {
      return updateProject(body);
    }
    const item = open.find(item => item.key === key);
    const previous = JSON.stringify({ open, prefs, overrides });
    if (action === 'trace' && (value === 'off' || profiles.includes(value))) prefs.trace = value;
    else if ((action === 'alerts' || (action === 'analytics' && cfg.posthog)) && typeof value === 'boolean') prefs[action] = value;
    else if (item && body.since === item.since && ['acknowledge', 'snooze', 'resume'].includes(action)) {
      item.acknowledged = action === 'acknowledge';
      item.until = action === 'snooze' ? now() + hour : null;
    } else throw new HttpError(409, 'health_changed', 'Refresh health and try again.');
    if (['trace', 'alerts', 'analytics'].includes(action)) overrides[action] = value;
    try {
      if (state.invalid) throw new Error();
      persist();
    } catch {
      open = JSON.parse(previous).open;
      Object.assign(prefs, JSON.parse(previous).prefs);
      delete overrides[action];
      Object.assign(overrides, JSON.parse(previous).overrides);
      throw new HttpError(503, 'health_storage', 'Check alert storage permissions.');
    }
    return view();
  }

  const metricsToken = typeof cfg.metricsToken === 'string' && cfg.metricsToken.length >= 32 ? cfg.metricsToken : null;
  function metrics() {
    return Object.entries({
      http_requests_total: count, http_errors_total: errors, generations_total: generations,
      generation_errors_total: failures, tokens_total: tokens, alerts: current.length,
      last_check_seconds: Math.floor((lastCheck || 0) / 1000),
    }).map(([key, n]) => 'postbox_' + key + ' ' + n + '\n').join('');
  }

  async function tick() {
    try {
      if (await refresh() && cfg.heartbeat) await push('heartbeat', { url: cfg.heartbeat, method: 'GET' });
    } catch { /* A failed check withholds the heartbeat. */ }
  }

  let timer;
  return {
    tick, handle, generation, metricsToken, metrics,
    outstanding: () => open.filter(item => !item.acknowledged && !item.until).length,
    discovery(id, ok, denied = false) { if (ok) discovery.delete(id); else discovery.set(id, denied); },
    resetPeers() { peerEpoch++; remote = []; lastRemote = -Infinity; },
    request(status) { count++; if (status >= 500) errors++; },
    milestone(event) {
      if (!prefs.analytics) return;
      const target = cfg.posthog || (project && {
        url: 'https://' + project.region + '.i.posthog.com/i/v0/e/', token: project.token,
      });
      if (!target) return;
      const request = analyticsRequest(target, event);
      if (request) void push('PostHog', request);
    },
    test: () => trace({ provider: 'postbox', model: 'synthetic', operation: 'test', start: now() - 10, end: now(), success: true }),
    start() {
      timer = setInterval(tick, minute);
      timer.unref();
      void tick();
    },
    stop() { clearInterval(timer); },
  };
}
