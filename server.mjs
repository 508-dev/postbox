import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { protectedLogin } from './login-security.mjs';
import { createLogins } from './auth.mjs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { publishMessage, validInstagramImage } from './native-policy.mjs';
import { isNative, publishNative } from './native.mjs';
import { openDatabase } from './database.mjs';
import { readFederation } from './federation.mjs';
import { createPageLibrary } from './facebook-pages.mjs';
import { annotate } from './public/page-mentions.js';
import { sendBufferDraft, queueBufferPost, readBufferPages, readBufferStatus } from './buffer.mjs';
import { measureText } from './public/text-length.js';
import { createCatalog } from './catalog.mjs';
import { createInference } from './inference.mjs';
import { createOperations } from './operations.mjs';
import { createWritingAccess } from './ai-access.mjs';
import { createWorkspaces } from './workspaces.mjs';
import { createTeams, canManage, canReview, canDeliver } from './teams.mjs';
import { createPublicPages } from './public-pages.mjs';
import { createPublications, publicationView } from './publications.mjs';
import { createReleaseWatches, watchView } from './release-watches.mjs';
import { createEmDash } from './emdash.mjs';

const active = new Set(['draft', 'review', 'approved', 'scheduled']);
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/postbox.svg', ['postbox.svg', 'image/svg+xml; charset=utf-8']],
  ['/ai-settings.js', ['ai-settings.js', 'text/javascript; charset=utf-8']],
  ['/health.js', ['health.js', 'text/javascript; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/team.js', ['team.js', 'text/javascript; charset=utf-8']],
  ['/social-copy.js', ['social-copy.js', 'text/javascript; charset=utf-8']],
  ['/page-mentions.js', ['page-mentions.js', 'text/javascript; charset=utf-8']],
  ['/watch-rules.js', ['watch-rules.js', 'text/javascript; charset=utf-8']],
  ['/watch.js', ['watch.js', 'text/javascript; charset=utf-8']],
  ['/buffer-queue.js', ['buffer-queue.js', 'text/javascript; charset=utf-8']],
  ['/adapt.js', ['adapt.js', 'text/javascript; charset=utf-8']],
  ['/assistant.js', ['assistant.js', 'text/javascript; charset=utf-8']],
  ['/assistant.css', ['assistant.css', 'text/css; charset=utf-8']],
  ['/calendar.js', ['calendar.js', 'text/javascript; charset=utf-8']],
  ['/calendar.css', ['calendar.css', 'text/css; charset=utf-8']],
  ['/text-length.js', ['text-length.js', 'text/javascript; charset=utf-8']],
  ['/workspace-settings.js', ['workspace-settings.js', 'text/javascript; charset=utf-8']],
  ['/workspace-settings.css', ['workspace-settings.css', 'text/css; charset=utf-8']],
  ['/workspaces.js', ['workspaces.js', 'text/javascript; charset=utf-8']],
  ['/workspaces.css', ['workspaces.css', 'text/css; charset=utf-8']],
  ['/password.js', ['password.js', 'text/javascript; charset=utf-8']],
  ['/security.js', ['security.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
]);

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    Object.assign(this, { status, code });
  }
}

function invalid(message) {
  throw new HttpError(400, 'invalid_input', message);
}

function missing() {
  throw new HttpError(404, 'not_found', 'Resource not found.');
}

function string(value, key, max, required = true) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || (required && !value.trim())) {
    invalid(`Invalid ${key}.`);
  }
  return value;
}

function instant(value, key) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) {
    invalid(`Invalid ${key}. Use an ISO UTC instant.`);
  }
  const date = new Date(value);
  const canonical = value.includes('.') ? value : value.replace('Z', '.000Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== canonical) invalid(`Invalid ${key}.`);
  return canonical;
}

async function readJson(request, maxBytes = 65536) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'unsupported_media_type', 'Send application/json.');
  }
  const chunks = [];
  let size = 0;
  // Keep the socket available for the error response when exiting early.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      request.resume();
      throw new HttpError(413, 'body_too_large', 'Request body exceeds ' + maxBytes / 1024 + ' KiB.');
    }
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    invalid('Malformed JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('Expected a JSON object.');
  return body;
}

function expired(row, now) {
  return row.expiresAt !== null && row.expiresAt <= now;
}

// Only local logins have a durable ownership identity. Display names from
// external workspaces must never make their drafts visible to a local writer.
const creator = user => user.login && !user.delegated ? user.name : null;

const mayBatch = user => user.role === 'owner' || !!user.teamRole || !!user.textProfiles?.length ||
  (user.delegated && user.role === 'delegate' && user.permissions.includes('draft'));

const delegatedActionPermissions = new Map([
  ['edit', 'draft'], ['submit', 'draft'],
  ['approve', 'review'], ['request_changes', 'review'], ['schedule', 'review'],
  ['handoff', 'deliver'], ['buffer', 'deliver'], ['publish', 'publish'],
]);

function brandDisableConflict(row) {
  if (['scheduled', 'waiting_live'].includes(row.status)) return 'scheduled';
  if (['sending', 'publishing', 'queueing', 'uncertain', 'publish_uncertain', 'queue_uncertain'].includes(row.status)) return 'delivery';
  if (row.status === 'buffer_queued' && !['sent', 'error', 'draft', 'needs_approval'].includes(publicationView(row.publication)?.status)) return 'buffer';
  return null;
}

function disabledBrand() {
  throw new HttpError(409, 'idea_brand_disabled', 'This brand is disabled for the idea. Re-enable it before drafting or publishing.');
}

function actions(row, user, channel, now) {
  const allowed = draftActions(row, user, channel, now);
  return row.brandDisabledAt ? allowed.filter(action => ['archive', 'resolve'].includes(action)) : allowed;
}

function draftActions(row, user, channel, now) {
  if (row.status === 'waiting_live') return canDeliver(user) ? ['cancel_release', 'edit', 'archive'] : [];
  if (row.status === 'queue_uncertain') return canDeliver(user) ? ['resolve'] : [];
  if (user.teamRole) {
    const allowed = workflowActions(row, 'owner', channel, now);
    if (canDeliver(user)) return allowed;
    return allowed.filter(action => {
      if (action === 'edit') return ['draft', 'review'].includes(row.status);
      if (action === 'submit') return true;
      return canReview(user) && ['approve', 'request_changes', 'schedule'].includes(action);
    });
  }
  if (!user.delegated) return workflowActions(row, user.role, channel, now);
  if (user.role === 'agent') return [];

  return workflowActions(row, 'owner', channel, now).filter(action => {
    if (action === 'resolve') {
      return user.permissions.includes(row.status === 'publish_uncertain' ? 'publish' : 'deliver');
    }
    if (action === 'edit' && !['draft', 'review'].includes(row.status)) return false;
    return user.permissions.includes(delegatedActionPermissions.get(action));
  });
}

function workflowActions(row, role, channel, now) {
  const owner = role === 'owner';
  if (role === 'agent') return [];
  if (['uncertain', 'publish_uncertain'].includes(row.status)) return owner ? ['resolve'] : [];
  if (!active.has(row.status)) return [];
  const result = owner ? ['archive'] : [];
  if (expired(row, now)) return result;
  if (owner || row.status === 'draft' || row.status === 'review') result.push('edit');
  if (row.status === 'draft') result.push('submit');
  if (!owner) return result;
  if (row.status === 'review') result.push('approve', 'request_changes');
  if (row.status === 'approved' || row.status === 'scheduled') {
    result.push('schedule');
    if (channel?.canBuffer && !channel.archived) result.push('buffer');
    if (channel?.canPublish && isNative(channel.provider) && !channel.archived &&
        process.env.POSTBOX_ENABLE_PUBLISH === '1' && (row.scheduledAt === null || row.scheduledAt <= now)) {
      result.push('publish');
    }
  }
  if (row.status === 'scheduled') result.push('handoff');
  return result;
}

function validateImageUrl(channel, value, required = false) {
  const instagram = channel?.provider === 'instagram';
  if (value == null) {
    if (instagram && required) invalid('An HTTPS image URL is required for Instagram.');
    return null;
  }
  if (!instagram) invalid('Image URLs are available only for direct Instagram drafts.');
  const text = string(value, 'imageUrl', 2048);
  if (!validInstagramImage(text)) {
    invalid('Provide an HTTPS image URL with a public hostname and no fragment.');
  }
  return text;
}

function localDate(brand, instant) {
  const formatter = new Intl.DateTimeFormat('en', {
    timeZone: brand.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const parts = Object.fromEntries(formatter.formatToParts(new Date(instant)).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function viewIdea(row, now) {
  const { articleUrl, articleState, createdBy, releaseWatch, releaseDueAt, brandDisabledAt, ...idea } = row;
  return { ...idea, brandDisabled: Boolean(brandDisabledAt), ...(articleUrl && { articleUrl, articleState }), expired: expired(row, now) };
}

export async function createApp({ dbPath, databaseUrl, onDisconnect, requireExisting, config, admin, dataDir, queueBuffer = queueBufferPost, emdashRequest, publicationRequest, checkPublicPage,
  monitoring, reporter, oidcFetch, inferenceFetch, workspaceRequest, mailer, authClock, clock = () => new Date(), sendBuffer = sendBufferDraft, lookupPages = readBufferPages, getBufferStatus = readBufferStatus, publish = publishNative, discover }) {
  const inference = admin && dataDir && createInference({ dir: dataDir, HttpError, fetchImpl: inferenceFetch, observe: data => operations?.generation(data) });
  const logins = admin?.saveUsers && createLogins({ config, admin, HttpError, mailer, oidcFetch, now: authClock ?? (() => clock().getTime()) });
  const team = logins && createTeams({ config, admin, logins, HttpError });
  const workspaces = admin && dataDir && createWorkspaces({ dir: dataDir, config, clock, HttpError,
    request: workspaceRequest });
  const db = await openDatabase({ dbPath, databaseUrl, onDisconnect, requireExisting, instanceId: config.instanceId });
  const now = () => clock().toISOString();
  const sql = query => db.prepare(query);
  const log = (id, action, actor, at) => sql(
    'INSERT INTO activity (draftId, action, actor, at) VALUES (?, ?, ?, ?)',
  ).run(id, action, actor, at);
  const pages = createPublicPages({ db, config, now, log, HttpError, brandFor, check: checkPublicPage });
  const emdash = createEmDash({ db, now, log, HttpError, request: emdashRequest,
    authorFor: email => config.users.find(u => u.login?.email === email)?.name ?? null });

  let catalog, library;
  try {
    catalog = createCatalog({ db, config, admin, discover, HttpError });
    if (admin && dataDir) {
      const sources = await sql(`SELECT d.id,d.network,d.brandId FROM destinations d JOIN accounts a ON d.accountId=a.id
        WHERE d.archived=0 AND a.archived=0 AND a.provider='buffer' AND d.network IN ('facebook_page','linkedin')`).all();
      library = createPageLibrary({ dir: dataDir, clock, lookup: lookupPages, HttpError,
        sources: sources.filter(row => config.brands.some(brand => brand.id === row.brandId)) });
    }
    await db.transaction(async () => {
      const at = now();
      const recovered = await sql(`UPDATE drafts SET status = 'uncertain', version = version + 1, updatedAt = ?
        WHERE status = 'sending' RETURNING id`).all(at);
      for (const { id } of recovered) await log(id, 'buffer_uncertain', 'System', at);
      const interruptedQueues = await sql(`UPDATE drafts SET status = 'queue_uncertain', version = version + 1, updatedAt = ?
        WHERE status = 'queueing' RETURNING id`).all(at);
      for (const { id } of interruptedQueues) await log(id, 'queue_uncertain', 'System', at);
      const interrupted = await sql(`UPDATE drafts SET status = 'publish_uncertain', version = version + 1, updatedAt = ?
        WHERE status = 'publishing' RETURNING id`).all(at);
      for (const { id } of interrupted) await log(id, 'publish_uncertain', 'System', at);
    });
  } catch (error) {
    await db.close();
    throw error;
  }

  const publications = createPublications({ db, catalog, now, log, emdash, getBufferStatus, request: publicationRequest });
  const watches = createReleaseWatches({
    db, now, config, HttpError, catalog, log, changeDraft, enforceTextLimit, checkPreviousHandoff,
    checkPublicPage,
  });
  const joinedDrafts = 'SELECT d.*, i.brandId, i.expiresAt, i.brandDisabledAt FROM drafts d JOIN ideas i ON i.id = d.ideaId';
  const getDraft = id => sql(`${joinedDrafts} WHERE d.id = ?`).get(id);

  const operations = admin && dataDir && createOperations({
    dir: dataDir, clock, HttpError, settings: monitoring?.settings, send: monitoring?.send,
    collect: () => db.transaction(async () => {
      const at = now();
      const drafts = await sql(`SELECT d.id, i.brandId, i.expiresAt, d.status, d.scheduledAt,
        (SELECT a.action FROM activity a WHERE a.draftId=d.id ORDER BY a.id DESC LIMIT 1) AS action
        FROM drafts d JOIN ideas i ON i.id=d.ideaId
        WHERE d.status IN ('scheduled','approved','uncertain','publish_uncertain','queue_uncertain')
          OR d.scheduledAt >= ?`).all(new Date(Date.parse(at) - 2 * 86400000).toISOString());
      const brands = config.brands.map(brand => {
        const today = localDate(brand, at);
        const end = new Date(today);
        end.setUTCDate(end.getUTCDate() + 7);
        const after = end.toISOString().slice(0, 10);
        const planned = drafts.some(d => {
          if (d.brandId !== brand.id || !d.scheduledAt || d.status === 'archived' ||
              (expired(d, at) && !['buffer_draft', 'buffer_queued', 'published', 'handed_off'].includes(d.status))) return false;
          const day = localDate(brand, d.scheduledAt);
          return day >= today && day < after;
        });
        return { id: brand.id, name: brand.name, empty: !planned };
      });
      return { brands, drafts, accounts: await catalog.accounts() };
    }),
    peers: async () => {
      const user = config.users.find(u => u.role === 'owner');
      if (!user) return [];
      const { links } = workspaces.info(user);
      return Promise.all(links.map(async ({ id, name }) => {
        try {
          const { drafts } = await workspaces.handle({ path: '/api/v1/workspaces/' + id + '/state', method: 'GET', user, response: {} });
          return { id, name, drafts };
        } catch { return { id, name }; }
      }));
    },
  });
  if (!monitoring?.manual) operations?.start();

  function brandFor(user, id) {
    const brand = user.brands.find(brand => brand.id === id);
    if (!brand) missing();
    return brand;
  }

  async function viewDraft(row, user, at, channels) {
    channels ??= await catalog.channels(row.brandId);
    const channel = channels.find(channel => channel.id === row.channel);
    const { expiresAt, brandDisabledAt, pageTags, createdBy, publication, publicationCheckAt, publicationNotifyAt, ...draft } = row;
    if (publication) draft.publication = publicationView(publication);
    if (pageTags && canDeliver(user) && library) {
      const pages = library.pages(channel?.network);
      const savedTags = JSON.parse(pageTags);
      const matches = savedTags.filter(choice =>
        pages.some(page => page.id === choice.id && page.name === choice.name));
      if (matches.length) draft.mentions = matches;
      if (matches.length !== savedTags.length) draft.staleMentions = true;
    }
    const brand = brandFor(user, draft.brandId);
    const isExpired = expired({ expiresAt }, at);
    return {
      ...draft,
      expired: isExpired,
      brandDisabled: Boolean(brandDisabledAt),
      disableConflict: brandDisableConflict(row),
      due: !isExpired && draft.status === 'scheduled' && draft.scheduledAt <= at,
      allowedActions: actions(row, user, channel, at),
      scheduledDate: draft.scheduledAt ? localDate(brand, draft.scheduledAt) : null,
    };
  }

  async function snapshot(user, summary) {
    user.assertActive?.();
    const at = now();
    const brandIds = user.brands.map(brand => brand.id);
    const placeholders = brandIds.map(() => '?').join(',') || 'NULL';
    const channelsByBrand = new Map();
    for (const id of brandIds) channelsByBrand.set(id, await catalog.channels(id, canManage(user)));
    const writer = user.teamRole === 'writer';
    const draftScope = writer ? 'AND d.createdBy = ? AND i.createdBy = ?' : '';
    const params = writer ? [...brandIds, user.name, user.name] : brandIds;
    const rows = await sql(`${joinedDrafts} WHERE i.brandId IN (${placeholders}) ${draftScope}
      ORDER BY d.updatedAt DESC, d.rowid DESC`).all(...params);
    const drafts = await Promise.all(rows.map(row => viewDraft(row, user, at, channelsByBrand.get(row.brandId))));
    const gaps = [];
    const counts = user.brands.map(brand => {
      const rows = drafts.filter(draft => draft.brandId === brand.id);
      const filled = new Set(rows.filter(draft => ['handed_off', 'buffer_draft', 'buffer_queued', 'published'].includes(draft.status)
        || (!draft.expired && ['scheduled', 'sending', 'uncertain', 'publishing', 'publish_uncertain'].includes(draft.status))).map(draft => draft.scheduledDate));
      const today = new Date(`${localDate(brand, at)}T00:00:00.000Z`);
      let gapCount = 0;
      for (let day = 0; day < 7; day++, today.setUTCDate(today.getUTCDate() + 1)) {
        const date = today.toISOString().slice(0, 10);
        if (!filled.has(date)) {
          gaps.push({ brandId: brand.id, date });
          gapCount++;
        }
      }
      return {
        id: brand.id, name: brand.name, gaps: gapCount,
        due: rows.filter(row => row.due).length,
        review: rows.filter(row => !row.expired && !row.brandDisabled && row.status === 'review').length,
        uncertain: rows.filter(row => ['uncertain', 'publish_uncertain', 'queue_uncertain'].includes(row.status)).length,
      };
    });
    const base = { instanceId: config.instanceId, now: at };
    if (summary) return { ...base, brands: counts };

    const ideaRows = await sql(`SELECT * FROM ideas WHERE brandId IN (${placeholders}) ${writer ? 'AND createdBy = ?' : ''}
      ORDER BY createdAt DESC, rowid DESC`).all(...(writer ? [...brandIds, user.name] : brandIds));
    const ideas = ideaRows.map(row => {
      if (row.source === null && row.articleUrl && !config.publicSites?.includes(new URL(row.articleUrl).origin)) {
        row.articleState = 'unavailable';
      }
      const idea = viewIdea(row, at);
      if (canDeliver(user) && row.releaseWatch) idea.watch = watchView(row);
      return idea;
    });
    const activity = await sql(`
      WITH ranked AS (
        SELECT a.*, ROW_NUMBER() OVER (PARTITION BY i.brandId ORDER BY a.id DESC) AS rank
        FROM activity a
        JOIN drafts d ON d.id = a.draftId JOIN ideas i ON i.id = d.ideaId
        WHERE i.brandId IN (${placeholders}) ${draftScope}
      )
      SELECT draftId, action, actor, at FROM ranked WHERE rank <= 50 ORDER BY id DESC
    `).all(...params);
    const brands = user.brands.map(({ id, name, timezone, overview }) => {
      const channels = channelsByBrand.get(id);
      return {
        id, name, timezone, overview: overview !== false, channels,
        bufferChannels: channels.filter(channel => channel.canBuffer && !channel.archived).map(channel => channel.id),
      };
    });
    const accounts = canDeliver(user) ? {
      watchPresets: config.watchPresets ?? [],
      bufferQueueEnabled: process.env.POSTBOX_ENABLE_BUFFER_QUEUE === '1',
      ...(canManage(user) && { accounts: await catalog.accounts(), settingsEnabled: !!admin,
        mentionHandles: config.mentionHandles ?? [] }),
      ...(user.role === 'owner' && { inference: inference?.info(),
        ...(admin?.savePublicSites && { publicSites: config.publicSites ?? [] }),
        ...(operations ? { outstandingAlerts: operations.outstanding() } : {}) }),
    } : {};
    const identity = { name: user.name, role: user.role };
    if (user.role === 'owner' || user.teamRole) Object.assign(identity, {
      teamRole: user.teamRole, teamName: user.teamName, canBatch: mayBatch(user),
      canManageTeams: canManage(user), canManageIntegrations: canManage(user),
      canReview: canReview(user), canDeliver: canDeliver(user), canQueue: canDeliver(user),
    });
    if (user.textProfiles?.length) {
      identity.canBatch = true;
      accounts.inference = { profiles: user.textProfiles };
    }
    if (logins && !user.delegated && !user.login?.oidc && (user.role === 'owner' || user.login)) identity.canManageLogin = true;
    if (identity.canManageLogin && user.login?.digest) identity.protected = protectedLogin(user.login);
    if (user.role === 'delegate') {
      identity.permissions = user.permissions;
      if (mayBatch(user)) identity.canBatch = true;
    }
    if (user.role === 'owner' && workspaces) {
      try {
        accounts.workspaces = workspaces.info(user).links;
      } catch (error) {
        if (!(error instanceof HttpError) || error.code !== 'workspace_storage_unavailable') throw error;
        accounts.workspaceError = { code: error.code, message: error.message };
      }
    }
    return {
      ...base, user: identity, brands, networks: catalog.networks,
      ...accounts, ideas, drafts, activity, gaps,
      ...(reportsBrowserErrors(user) ? { reportBrowserErrors: true } : {}),
    };
  }

  const createIdea = (...args) => db.transaction(() => createIdeaInTransaction(...args));
  async function createIdeaInTransaction(user, body) {
    const shared = body.variants !== undefined;
    if (shared && (!Array.isArray(body.variants) || !body.variants.length || body.brandId !== undefined ||
        body.source != null || body.externalId != null || body.angle != null)) {
      invalid('Provide brand versions for a manual idea, or a single brandId.');
    }
    const versions = (shared ? body.variants : [body]).map(version => ({
      brandId: brandFor(user, version?.brandId).id,
      angle: version.angle == null ? null : string(version.angle, 'angle', 1000, false).trim() || null,
    }));
    if (new Set(versions.map(v => v.brandId)).size !== versions.length) invalid('Choose each brand only once.');
    const title = string(body.title, 'title', 160);
    const content = body.body == null ? null : string(body.body, 'body', 8000, false);
    const source = body.source == null ? null : string(body.source, 'source', 160);
    if (source !== null && user.teamRole === 'writer') invalid('Create a manual idea or import an EmDash article.');
    if (source === emdash?.source) invalid('Use the EmDash import for a linked article.');
    const externalId = body.externalId == null ? null : string(body.externalId, 'externalId', 500);
    if ((source === null) !== (externalId === null)) invalid('Supply source and externalId together.');
    const expiresAt = body.expiresAt == null ? null : instant(body.expiresAt, 'expiresAt');
    const at = now();
    if (source !== null) {
      const existing = await sql('SELECT * FROM ideas WHERE brandId = ? AND source = ? AND externalId = ?')
        .get(versions[0].brandId, source, externalId);
      if (existing) return { idea: viewIdea(existing, at), duplicate: true };
    }
    const mainPost = user.aiPermissions && body.mainPost != null ? string(body.mainPost, 'mainPost', 8000, false) : null;
    const groupId = versions.length > 1 ? randomUUID() : null;
    const ideas = [];
    const insert = sql(`INSERT INTO ideas (id, brandId, title, body, source, externalId, expiresAt, createdAt, groupId, angle, mainPost, createdBy)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const { brandId, angle } of versions) {
      const row = { id: randomUUID(), brandId, title, body: content, source, externalId, expiresAt, createdAt: at, groupId, angle, mainPost, brandPost: null, ideaRevision: null };
      await insert.run(row.id, brandId, title, content, source, externalId, expiresAt, at, groupId, angle, mainPost, creator(user));
      ideas.push(viewIdea(row, at));
    }
    user.assertActive?.();
    return { idea: ideas[0], duplicate: false, ...(shared && { ideas }) };
  }

  async function ideaBrandGroup(user, id, revision) {
    const original = await sql('SELECT * FROM ideas WHERE id=?').get(id);
    if (!original) missing();
    brandFor(user, original.brandId);
    const rows = original.groupId
      ? await sql('SELECT * FROM ideas WHERE groupId=? ORDER BY rowid').all(original.groupId)
      : [original];
    for (const row of rows) brandFor(user, row.brandId);
    if (rows.some(row => row.ideaRevision !== revision)) {
      throw new HttpError(409, 'revision_conflict', 'The idea changed. Reopen it and try again.');
    }
    return { original, rows };
  }

  async function reviseIdeaBrands(rows, groupId, revision) {
    const update = sql('UPDATE ideas SET groupId=?, ideaRevision=?, releaseWatch=? WHERE id=?');
    for (const row of rows) {
      const watch = JSON.parse(row.releaseWatch);
      // Membership changes leave watch content, selections and approval intact.
      const releaseWatch = watch && ['pending', 'approved'].includes(watch.status) && watch.ideaRevision === row.ideaRevision
        ? JSON.stringify({ ...watch, ideaRevision: revision }) : row.releaseWatch;
      await update.run(groupId, revision, releaseWatch, row.id);
    }
  }

  async function setIdeaBrandEnabled(user, id, { ideaRevision, enabled }) {
    if (user.delegated || (user.role !== 'owner' && !user.aiPermissions?.includes('edit_ideas'))) {
      throw new HttpError(403, 'forbidden', 'Changing an idea brand requires idea editing access.');
    }
    if (typeof enabled !== 'boolean') invalid('Specify whether the brand is enabled.');
    const { original, rows } = await ideaBrandGroup(user, id, ideaRevision);
    const at = now();
    if (original.source !== null || expired(original, at)) {
      throw new HttpError(409, 'immutable_idea', 'Choose a current, manual idea.');
    }
    if (enabled === !original.brandDisabledAt) return { ideas: rows.map(row => viewIdea(row, at)) };
    if (!enabled) {
      const drafts = await sql('SELECT status, publication FROM drafts WHERE ideaId=?').all(id);
      if (drafts.some(brandDisableConflict) || watchView(original)?.status === 'approved') {
        throw new HttpError(409, 'schedule_conflict',
          'Resolve scheduled posts, ongoing or unconfirmed deliveries, or approved release watches before disabling this brand. Existing schedules are unchanged.');
      }
    }
    await sql('UPDATE ideas SET brandDisabledAt=? WHERE id=?').run(enabled ? null : at, id);
    await reviseIdeaBrands(rows, original.groupId, randomUUID());
    const updated = original.groupId ? await sql('SELECT * FROM ideas WHERE groupId=? ORDER BY rowid').all(original.groupId)
      : [await sql('SELECT * FROM ideas WHERE id=?').get(id)];
    user.assertActive?.();
    return { ideas: updated.map(row => viewIdea(row, at)) };
  }

  async function addIdeaBrand(user, id, { ideaRevision, brandId, existing }) {
    const editingKey = user.aiPermissions?.includes('edit_ideas');
    if (user.delegated || (user.role !== 'owner' && !editingKey) ||
        (editingKey && existing === undefined && !user.aiPermissions.includes('create'))) {
      throw new HttpError(403, 'forbidden', 'Adding a brand requires idea editing access and creation access for a new version.');
    }
    const conflict = (code, message) => { throw new HttpError(409, code, message); };
    const stale = () => conflict('revision_conflict', 'The idea changed. Reopen it and try again.');
    const lookup = sql('SELECT * FROM ideas WHERE id=?');
    const { original, rows } = await ideaBrandGroup(user, id, ideaRevision);
    const brand = brandFor(user, brandId);

    const at = now();
    const currentManual = row => row.source === null && !expired(row, at);
    if (!rows.every(currentManual)) conflict('immutable_idea', 'Choose a current, manual idea.');
    if (rows.some(row => row.brandId === brand.id)) conflict('brand_exists', 'This idea already has that brand.');

    const shared = ['title', 'body', 'mainPost', 'expiresAt', 'articleUrl'];
    const matches = (a, b) => shared.every(key => (a[key] ?? '') === (b[key] ?? ''));
    if (!rows.every(row => matches(original, row))) {
      conflict('shared_fields_conflict', 'The group has different shared fields. Review its versions before adding a brand.');
    }

    let attached;
    if (existing !== undefined) {
      if (typeof existing?.id !== 'string' || !/^[a-f0-9-]{36}$/.test(existing.id)) invalid('Choose an existing idea.');
      attached = await lookup.get(existing.id);
      if (!attached || attached.brandId !== brand.id) missing();
      if (attached.ideaRevision !== existing.ideaRevision) stale();
      if (attached.groupId || !currentManual(attached)) {
        conflict('idea_not_standalone', 'Choose a current, standalone manual idea.');
      }
      if (!matches(original, attached)) {
        conflict('shared_fields_conflict', 'The title, brief, main post, expiry and page URL must match before linking.');
      }
    }

    const groupId = original.groupId ?? randomUUID();
    const revision = randomUUID();
    await reviseIdeaBrands(attached ? [...rows, attached] : rows, groupId, revision);

    const addedId = attached?.id ?? randomUUID();
    if (!attached) {
      await sql(`INSERT INTO ideas (id, brandId, title, body, mainPost, expiresAt, articleUrl, articleState, createdAt, groupId, ideaRevision, createdBy)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(addedId, brand.id, original.title, original.body,
        original.mainPost, original.expiresAt, original.articleUrl, original.articleState, at, groupId, revision, creator(user));
    }
    const ideas = await sql('SELECT * FROM ideas WHERE groupId=? ORDER BY rowid').all(groupId);
    user.assertActive?.();
    return { addedId, ideas: ideas.map(row => viewIdea(row, at)) };
  }

  // Called inside the same transaction as any accompanying channel drafts.
  async function editIdea(user, id, edit) {
    if ((user.role !== 'owner' && !user.aiPermissions?.includes('edit_ideas')) || user.delegated) {
      throw new HttpError(403, 'forbidden', 'Edit the idea as the owner of this workspace.');
    }
    const root = await sql('SELECT * FROM ideas WHERE id = ?').get(id);
    if (!root) missing();
    const rows = root.groupId ? await sql('SELECT * FROM ideas WHERE groupId = ?').all(root.groupId) : [root];
    const at = now();
    if (rows.some(row => (row.source !== null && !row.articleUrl) || expired(row, at))) {
      throw new HttpError(409, 'immutable_idea', 'Imported and expired ideas cannot be edited.');
    }
    const title = string(edit?.title, 'title', 160).trim();
    const body = string(edit.body, 'body', 8000, false);
    const mainPost = string(edit.mainPost, 'mainPost', 8000, false);
    if (!Array.isArray(edit.versions)) invalid('Include every enabled brand version.');
    const versions = new Map(edit.versions.map(version => [version?.id, version]));
    if (versions.size !== edit.versions.length || [...versions.keys()].some(id => !rows.some(row => row.id === id))) {
      invalid('Choose distinct versions of this idea.');
    }
    const ideaRevision = randomUUID();
    const update = sql('UPDATE ideas SET title = ?, body = ?, mainPost = ?, angle = ?, brandPost = ?, ideaRevision = ? WHERE id = ?');
    const ideas = [];
    for (const row of rows) {
      brandFor(user, row.brandId);
      const version = versions.get(row.id);
      if (!version && !row.brandDisabledAt) invalid('Include every enabled brand version.');
      if (edit.ideaRevision !== row.ideaRevision) {
        throw new HttpError(409, 'revision_conflict', 'This idea changed. Copy your edits before reopening it.');
      }
      const angle = version ? string(version.angle, 'angle', 1000, false).trim() || null : row.angle;
      const brandPost = version ? string(version.brandPost, 'brandPost', 8000, false) : row.brandPost;
      await watches.invalidate(row.id);
      await update.run(title, body, mainPost, angle, brandPost, ideaRevision, row.id);
      ideas.push(viewIdea({ ...row, title, body, mainPost, angle, brandPost, ideaRevision }, at));
    }
    return ideas;
  }

  // Draft selections are suggestions for the handoff screen, never authorization to tag or send.
  function selectedPages(user, channel, text, mentions) {
    if (mentions === undefined) return null;
    if (!canManage(user) || !library || channel?.provider !== 'buffer' || channel.id === channel.network ||
        !['facebook_page', 'linkedin'].includes(channel.network)) {
      throw new HttpError(403, 'forbidden', 'Page selection requires administrator access on connected Buffer channels.');
    }
    if (!annotate(text, library.pages(channel.network), mentions, channel.network)) {
      invalid('A selected Page no longer matches this draft. Remove the tag or choose the Page again.');
    }
    return JSON.stringify(mentions.map(({ id, name, start }) => ({ id, name, start })));
  }

  const createDraft = (...args) => db.transaction(() => createDraftInTransaction(...args));
  async function createDraftInTransaction(user, body, batch = false) {
    const entries = batch ? body.drafts : [body];
    if (!Array.isArray(entries) || !entries.length || entries.length > 32 ||
        entries.some(entry => typeof entry?.channel !== 'string')) {
      invalid('Choose 1 to 32 distinct destinations.');
    }
    const rootId = string(body.ideaId, 'ideaId', 100);
    const lookup = sql('SELECT * FROM ideas WHERE id = ?');
    const root = await lookup.get(rootId);
    if (!root || (user.teamRole === 'writer' && root.createdBy !== user.name)) missing();
    brandFor(user, root.brandId);
    const at = now();
    if (expired(root, at)) throw new HttpError(409, 'expired', 'This idea has expired.');
    const ideas = batch && body.ideaEdit !== undefined ? await editIdea(user, rootId, body.ideaEdit) : null;
    const versions = new Map();
    const drafts = [];
    for (const entry of entries) {
      const versionId = entry.ideaId === undefined ? rootId : string(entry.ideaId, 'ideaId', 100);
      if (!versions.has(versionId)) {
        const idea = versionId === rootId ? root : await lookup.get(versionId);
        if (!idea || (versionId !== rootId && (!root.groupId || idea.groupId !== root.groupId))) missing();
        if (user.teamRole === 'writer' && idea.createdBy !== user.name) missing();
        brandFor(user, idea.brandId);
        if (idea.brandDisabledAt) disabledBrand();
        if (expired(idea, at)) throw new HttpError(409, 'expired', 'This idea has expired.');
        versions.set(versionId, { channels: await catalog.channels(idea.brandId), used: new Set() });
      }
      const { channels, used } = versions.get(versionId);
      if (used.has(entry.channel)) invalid('Choose each destination once per brand.');
      used.add(entry.channel);
      const channel = channels.find(channel => channel.id === entry.channel);
      if (!channel || channel.archived) invalid('Invalid or archived channel.');
      const text = string(entry.text, 'text', 8000);
      const imageUrl = validateImageUrl(channel, entry.imageUrl);
      const id = randomUUID();
      const tags = selectedPages(user, channel, text, entry.mentions);
      await sql(`INSERT INTO drafts (id, ideaId, channel, text, imageUrl, pageTags, status, version, updatedAt, createdBy)
        VALUES (?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?)`).run(id, versionId, entry.channel, text, imageUrl, tags, at, creator(user));
      await log(id, 'create', user.name, at);
      drafts.push(await viewDraft(await getDraft(id), user, at, channels));
    }
    user.assertActive?.();
    return batch ? { drafts, ...(ideas && { ideas }) } : { draft: drafts[0] };
  }

  async function save(row, user, at, action) {
    const result = await sql(`UPDATE drafts SET status = ?, text = ?, scheduledAt = ?, bufferId = ?, postId = ?, imageUrl = ?, pageTags = ?, note = ?,
      version = version + 1, updatedAt = ? WHERE id = ? AND version = ?`)
      .run(row.status, row.text, row.scheduledAt, row.bufferId, row.postId, row.imageUrl, row.pageTags, row.note, at, row.id, row.version);
    if (!result.changes) throw new HttpError(409, 'revision_conflict', 'The draft changed. Refresh and try again.');
    await watches.invalidate(row.ideaId, row.id);
    await log(row.id, action, user.name, at);
    return { draft: await viewDraft(await getDraft(row.id), user, at) };
  }

  function enforceTextLimit(channel, text) {
    if (!channel) invalid('Invalid channel.');
    const { count, bytes } = measureText(text, channel);
    if (channel.limit !== null && count > channel.limit) {
      throw new HttpError(400, 'channel_limit_exceeded', `Draft exceeds the channel limit of ${channel.limit} ${channel.unit}.`);
    }
    if (channel.maxBytes != null && bytes > channel.maxBytes) {
      throw new HttpError(400, 'channel_limit_exceeded', `Draft exceeds the channel limit of ${channel.maxBytes} bytes.`);
    }
  }

  function beforeDelivery(row) {
    return row.scheduledAt === null ? 'approved' : 'scheduled';
  }

  async function checkPreviousHandoff(row) {
    if (await sql(`SELECT 1 FROM drafts WHERE ideaId=? AND channel=? AND id<>? AND
        status IN ('waiting_live','sending','uncertain','buffer_draft','queueing','queue_uncertain','buffer_queued','handed_off','published')`)
      .get(row.ideaId, row.channel, row.id)) {
      throw new HttpError(409, 'duplicate_delivery', 'Check the previous handoff for this idea and channel.');
    }
  }

  async function changeDraft(user, id, action, body, automatic = false, watchId = null) {
    let delivery;
    const queue = action === 'queue_buffer';
    const defer = action === 'queue_live';
    let article;
    if (queue || defer) {
      if (!canDeliver(user) || process.env.POSTBOX_ENABLE_BUFFER_QUEUE !== '1') {
        throw new HttpError(403, 'action_forbidden', 'Public queueing is unavailable for this draft.');
      }
      const idea = await sql('SELECT i.* FROM ideas i JOIN drafts d ON d.ideaId=i.id WHERE d.id=?').get(id);
      if (idea) {
        brandFor(user, idea.brandId);
        if (idea.brandDisabledAt) disabledBrand();
      }
      if (idea?.articleUrl) {
        if (idea.source === null) {
          article = await pages.sync(idea, user);
        } else if (!emdash || idea.brandId !== emdash.brandId || idea.source !== emdash.source) {
          throw new HttpError(409, 'blog_unavailable', 'Check the EmDash connection for this brand.');
        } else {
          article = await emdash.sync(idea.externalId, false, user);
        }
        if (automatic && article.articleState !== 'live') return { waiting: true };
        if (article.id !== idea.id || article.articleUrl !== body.articleUrl ||
            article.articleState !== (defer ? 'draft' : 'live')) {
          throw new HttpError(409, 'article_changed', 'The article link or publication status changed. Refresh and review again.');
        }
      } else if (defer || automatic || body.articleUrl != null) {
        throw new HttpError(409, 'article_changed', 'Check the linked page and review again.');
      }
    }
    const result = await db.transaction(async () => {
      const row = await getDraft(id);
      if (!row) missing();
      brandFor(user, row.brandId);
      if (user.teamRole === 'writer' && (row.createdBy !== user.name ||
          !await sql('SELECT 1 FROM ideas WHERE id=? AND createdBy=?').get(row.ideaId, user.name))) missing();
      const channel = (await catalog.channels(row.brandId)).find(channel => channel.id === row.channel);
      const at = now();
      if (!Number.isSafeInteger(body.version) || body.version < 1) invalid('Invalid version.');
      if (row.version !== body.version) throw new HttpError(409, 'revision_conflict', 'The draft changed. Refresh and try again.');
      if (row.brandDisabledAt && !['archive', 'resolve'].includes(action)) disabledBrand();
      if (queue || defer) {
        if (watchId) await watches.reserve(row, watchId);
        else if (queue && !automatic) await watches.guardManualQueue(row);
        const eligible = automatic ? row.status === 'waiting_live' : ['draft', 'review', 'approved'].includes(row.status);
        if (!eligible || row.expiresAt || row.scheduledAt ||
            row.bufferId || row.postId || !channel?.canBuffer || channel.archived || channel.id === channel.network) {
          throw new HttpError(403, 'action_forbidden', 'Public queueing is unavailable for this draft.');
        }
        if (body.confirm !== true || body.ideaId !== row.ideaId || body.channel !== row.channel) {
          invalid('Review and confirm the saved post and destination before queueing.');
        }
        if (!isDeepStrictEqual(body.mentions, JSON.parse(row.pageTags ?? '[]'))) {
          invalid('The saved Page selections changed. Review the post again.');
        }
        const current = await sql('SELECT articleUrl,articleState,source FROM ideas WHERE id=?').get(row.ideaId);
        if (current.articleUrl !== (article?.articleUrl ?? null) || (article && current.articleState !== article.articleState) ||
            (article && current.source === null && !config.publicSites?.includes(new URL(article.articleUrl).origin))) {
          throw new HttpError(409, 'article_changed', 'The article changed. Refresh and review again.');
        }
        await checkPreviousHandoff(row);
      } else if (!actions(row, user, channel, at).includes(action)) {
        throw new HttpError(403, 'action_forbidden', 'This action is unavailable for this draft.');
      }

      let auditAction = action;
      switch (action) {
        case 'cancel_release':
          row.status = 'draft';
          break;
        case 'edit':
          row.text = string(body.text, 'text', 8000);
          row.pageTags = selectedPages(user, channel, row.text, body.mentions);
          if (Object.hasOwn(body, 'imageUrl')) row.imageUrl = validateImageUrl(channel, body.imageUrl);
          row.status = 'draft';
          row.scheduledAt = null;
          break;
        case 'submit':
          row.status = 'review';
          row.note = null;
          break;
        case 'approve':
          enforceTextLimit(channel, row.text);
          validateImageUrl(channel, row.imageUrl, true);
          row.status = 'approved';
          break;
        case 'request_changes':
          row.status = 'draft';
          row.note = string(body.note, 'note', 500);
          break;
        case 'schedule':
          row.scheduledAt = instant(body.scheduledAt, 'scheduledAt');
          if (row.scheduledAt <= at || (row.expiresAt && row.scheduledAt >= row.expiresAt)) {
            invalid('Schedule a future time before the idea expires.');
          }
          row.status = 'scheduled';
          break;
        case 'handoff':
          row.status = 'handed_off';
          break;
        case 'archive':
          row.status = 'archived';
          break;
        case 'resolve': {
          if (typeof body.found !== 'boolean') invalid('Invalid found value.');
          if (row.status === 'queue_uncertain') {
            row.status = body.found ? 'buffer_queued' : 'approved';
            auditAction = body.found ? 'queue_resolve_found' : 'queue_resolve_absent';
            break;
          }
          const native = row.status === 'publish_uncertain';
          row.status = body.found ? (native ? 'published' : 'buffer_draft') : beforeDelivery(row);
          auditAction = body.found ? 'resolve_found' : 'resolve_absent';
          if (native) auditAction = 'publish_' + auditAction;
          break;
        }
        case 'publish': {
          if (body.confirm !== true) invalid('Confirm publishing before continuing.');
          enforceTextLimit(channel, row.text);
          const imageUrl = validateImageUrl(channel, row.imageUrl, true);
          const destination = await catalog.nativeDelivery(row.brandId, row.channel);
          if (!destination || process.env.POSTBOX_ENABLE_PUBLISH !== '1') {
            throw new HttpError(403, 'action_forbidden', 'Publishing is unavailable for this draft.');
          }
          delivery = { ...destination, text: row.text, imageUrl, draftId: row.id, version: row.version + 1 };
          row.status = 'publishing';
          break;
        }
        case 'queue_live':
        case 'queue_buffer':
        case 'buffer': {
          enforceTextLimit(channel, row.text);
          const destination = await catalog.delivery(row.brandId, row.channel);
          if (!destination) throw new HttpError(403, 'action_forbidden', 'Buffer is unavailable for this draft.');
          const message = { ...destination, text: row.text };
          const hasMentions = (queue || defer) ? body.mentions.length > 0 : Object.hasOwn(body, 'mentions');
          if (hasMentions) {
            if (!canDeliver(user) || !library || !['facebook_page', 'linkedin'].includes(destination.network) ||
                !destination.organizationId || (!canManage(user) && !isDeepStrictEqual(body.mentions, JSON.parse(row.pageTags ?? '[]')))) {
              throw new HttpError(403, 'forbidden', 'Use the saved Page tags on connected Buffer channels.');
            }
            const tagged = annotate(row.text, library.pages(destination.network), body.mentions, destination.network);
            if (!tagged) invalid('Choose up to ten matching Page tags. Reopen this action if the list changed.');
            Object.assign(message, tagged);
          }
          if ((queue || defer) && !automatic && row.status !== 'approved') await log(id, 'approve', user.name, at);
          if (defer) {
            row.status = 'waiting_live';
            break;
          }
          delivery = message;
          row.status = queue ? 'queueing' : 'sending';
          break;
        }
      }
      user.assertActive?.();
      return save(row, user, at, auditAction);
    });
    if (!delivery) return result;

    const native = action === 'publish';
    const send = native ? publish : queue ? queueBuffer : sendBuffer;
    let denied = false;
    if ([publishNative, queueBufferPost, sendBufferDraft].includes(send)) {
      delivery.fetchImpl = async (...args) => {
        const response = await fetch(...args);
        if ([401, 403].includes(response.status)) denied = true;
        return response;
      };
    }
    let outcome;
    try {
      outcome = await send(delivery);
    } catch {
      outcome = { status: 'uncertain' };
    }

    return db.transaction(async () => {
      const row = await getDraft(id);
      if (row.status !== result.draft.status || row.version !== result.draft.version) {
        throw new HttpError(409, 'revision_conflict', 'The draft changed. Refresh and try again.');
      }
      const rejected = outcome?.status === 'rejected';
      if (queue) {
        const known = typeof outcome?.id === 'string' && outcome.id.trim() && !outcome.id.includes(delivery.token);
        if (known && outcome.status === 'queued' && typeof outcome.dueAt === 'string' && Number.isFinite(Date.parse(outcome.dueAt))) {
          row.bufferId = outcome.id;
          row.scheduledAt = new Date(outcome.dueAt).toISOString();
          row.status = 'buffer_queued';
          await publications.queued(row);
          return save(row, user, now(), row.status);
        }
        if (known && outcome.status === 'draft') {
          row.bufferId = outcome.id;
          row.status = 'buffer_draft';
          return { ...await save(row, user, now(), row.status), message: 'Saved as a draft only. Check approvals in Buffer.' };
        }
        row.status = rejected ? 'approved' : 'queue_uncertain';
        const saved = await save(row, user, now(), rejected ? (denied ? 'access_denied' : 'queue_rejected') : row.status);
        return { ...saved, message: rejected ? 'Buffer declined this post. Check permissions, copy and queue capacity.' :
          'Queueing unconfirmed. Check the Buffer queue and sent posts before retrying.' };
      }
      if (native) {
        if (outcome?.status === 'success' && typeof outcome.id === 'string' &&
            /^[A-Za-z0-9._:/%~-]{1,512}$/.test(outcome.id) && !outcome.id.includes(delivery.token)) {
          row.status = 'published';
          row.postId = outcome.id;
          await publications.direct(row, delivery, outcome);
          return save(row, user, now(), 'published');
        }
        row.status = rejected ? beforeDelivery(row) : 'publish_uncertain';
        const saved = await save(row, user, now(), rejected ? (denied ? 'access_denied' : 'publish_rejected') : 'publish_uncertain');
        return { ...saved, message: publishMessage(outcome, delivery.token) };
      }
      if (outcome?.status === 'success' && typeof outcome.id === 'string' && outcome.id) {
        row.status = 'buffer_draft';
        row.bufferId = outcome.id;
      } else {
        row.status = rejected ? beforeDelivery(row) : 'uncertain';
      }
      const auditAction = rejected ? (denied ? 'access_denied' : 'buffer_rejected') : row.status === 'uncertain' ? 'buffer_uncertain' : 'buffer_draft';
      const saved = await save(row, user, now(), auditAction);
      if (row.status === 'buffer_draft') return saved;

      // The adapter returns fixed user-facing messages for these outcomes.
      const adapterMessage = ['rejected', 'uncertain'].includes(outcome?.status) ? outcome.message : null;
      const fallback = rejected
        ? 'Buffer rejected the draft. Check the channel settings and draft text.'
        : 'Buffer did not confirm the draft outcome. Check Buffer before retrying.';
      return { ...saved, message: adapterMessage || fallback };
    });
  }

  function authenticate(request, bootstrap = false) {
    const match = /^Bearer ([^\s]{1,1024})$/i.exec(request.headers.authorization ?? '');
    const hash = match && createHash('sha256').update(match[1]).digest('hex');
    const user = request.headers.authorization === undefined ? logins?.session(request)
      : hash && (config.users.find(user => !user.login?.oidc && user.tokenHash === hash) ?? workspaces?.authenticate(hash));
    const ownerKey = user?.role === 'owner' && request.headers.authorization !== undefined;
    if (!user || (ownerKey && (!bootstrap || user.login))) {
      throw new HttpError(401, 'unauthorized', 'Sign in with email or use a valid scoped access token.');
    }
    const brands = config.brands.filter(brand => user.role === 'owner' || user.brandIds.includes(brand.id));
    if (user.delegated && brands.length === 0) {
      throw new HttpError(403, 'forbidden', 'This token has no available brands.');
    }
    const team = user.teamId && config.teams?.find(t => t.id === user.teamId);
    if (user.teamId && (!team || !user.login || user.role !== 'editor' || user.delegated || request.headers.authorization)) {
      throw new HttpError(403, 'forbidden', 'Sign in with an active team membership.');
    }
    const textProfiles = request.headers.authorization === undefined && user.role === 'editor'
      ? inference?.forEditor(user) : undefined;
    return { ...user, brands, teamRole: team?.role, teamName: team?.name, textProfiles };
  }

  const writing = admin && dataDir && createWritingAccess({
    dir: dataDir, config, workspaces, request: workspaceRequest, db, catalog, now, HttpError,
    watches, createIdea: createIdeaInTransaction, createDraft: createDraftInTransaction, editIdea, addIdeaBrand, setIdeaBrandEnabled, getDraft, save,
  });

  function reportsBrowserErrors(user) {
    return reporter && !user.delegated && (user.role === 'owner' || user.role === 'editor');
  }

  async function route(request, response) {
    const path = request.url.split('?')[0];
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'no-store');
    if (request.method === 'GET' && staticFiles.has(path)) {
      const [file, mime] = staticFiles.get(path);
      const contents = await readFile(new URL(`./public/${file}`, import.meta.url));
      response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
      response.setHeader('Content-Type', mime);
      response.end(contents);
      return;
    }
    if (path === '/metrics' && request.method === 'GET' && operations?.metricsToken) {
      if (request.headers.authorization !== 'Bearer ' + operations.metricsToken) throw new HttpError(401, 'unauthorized', 'A metrics token is required.');
      response.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      response.end(operations.metrics());
      return;
    }
    if (!path.startsWith('/api/v1/')) missing();
    if (request.method === 'GET' && path === '/api/v1/health') {
      await sql('SELECT 1').get();
      return { ok: true };
    }
    if (request.method === 'GET' && path === '/api/v1/setup/status') {
      if (!logins || !admin.claimed()) return { required: !!admin && !admin.claimed() };
      return { required: false, ownerSetup: config.users.some(u => u.role === 'owner' && !u.login),
        scopedTokens: config.users.some(u => u.role === 'agent' || (u.role === 'editor' && !u.login && !config.requireMfa)),
        ...(logins.oidc && { oidc: true }), smtp: logins.smtp, rememberDays: logins.rememberDays };
    }
    if (request.method === 'POST' && path === '/api/v1/setup') {
      if (!admin) missing();
      if (admin.claimed()) throw new HttpError(409, 'already_claimed', 'This instance is already set up.');
      const body = await readJson(request);
      if (admin.claimed()) throw new HttpError(409, 'already_claimed', 'This instance is already set up.');
      return admin.setup(body, HttpError);
    }
    if (admin && !admin.claimed()) throw new HttpError(403, 'setup_required', 'Set up this instance first.');
    const method = request.method;
    if (method === 'POST' && path === '/api/v1/emdash/published') {
      const secret = process.env.POSTBOX_EMDASH_WEBHOOK_TOKEN?.trim();
      if (!emdash || !secret || secret === process.env.POSTBOX_BRIEF_TOKEN?.trim()) missing();
      const digest = value => createHash('sha256').update(value).digest();
      if (!timingSafeEqual(digest(request.headers.authorization ?? ''), digest('Bearer ' + secret))) {
        throw new HttpError(401, 'unauthorized', 'Invalid notification credentials.');
      }
      const body = await readJson(request, 1024);
      if (Object.keys(body).length !== 1 || typeof body.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.id)) {
        invalid('Send only the EmDash article ID.');
      }
      // Acknowledge before outbound I/O. Never disclose whether this ID has approvals.
      if (!notifications.has(body.id) && notifications.size >= 128) {
        throw new HttpError(429, 'busy', 'Notification backlog full.');
      }
      releaseArticles(body.id);
      response.statusCode = 202;
      return { accepted: true };
    }
    if (logins?.oidc && method === 'GET' &&
        ['/api/v1/auth/oidc/login', '/api/v1/auth/oidc/callback'].includes(path)) {
      return logins.oidc.redirect(request, response);
    }
    if (logins?.oidc && method === 'POST' && path === '/api/v1/auth/oidc/finish') {
      await readJson(request, 1024);
      return logins.oidc.finish(request, response);
    }
    const actionName = path.match(/^\/api\/v1\/auth\/(login|join|logout|passkey-options|passkey-login|forgot|reset)$/)?.[1];
    if (logins && method === 'POST' && actionName) {
      return logins.publicAction(request, response, actionName, await readJson(request, 16384));
    }
    if (method === 'POST' && ['/api/v1/workspaces/inspect', '/api/v1/workspaces/redeem'].includes(path)) {
      if (!workspaces) missing();
      if (request.headers.authorization !== undefined || request.headers['x-postbox-session'] !== undefined) {
        throw new HttpError(403, 'forbidden', 'Pairing requires an invitation code.');
      }
      return workspaces.handle({ path, method, body: await readJson(request), response });
    }
    // Dedicated bearer namespace. These tokens can never authenticate an ordinary API route.
    if (writing && path.startsWith('/api/v1/ai/') && method === 'POST') {
      const key = request.headers.authorization?.match(/^Bearer (pbai_[a-zA-Z0-9_-]{60,200})$/i)?.[1];
      writing.authorize(key);
      return writing.run(key, path.slice('/api/v1/ai/'.length), await readJson(request, 1024 * 1024));
    }
    const bootstrap = method === 'POST' && path === '/api/v1/auth/account' && !!logins;
    const user = authenticate(request, bootstrap);
    function enforcePolicy() {
      if (!user.delegated && config.requireMfa && ['owner', 'editor'].includes(user.role) && !protectedLogin(user.login)
          && !(bootstrap && !user.login && user.role === 'owner') && path !== '/api/v1/auth/security') {
        throw new HttpError(403, 'enrollment_required', 'Set up two-factor sign-in before continuing.');
      }
    }
    enforcePolicy();
    if (user.delegated) {
      const state = method === 'GET' && path === '/api/v1/state';
      const create = method === 'POST' && ['/api/v1/ideas', '/api/v1/drafts'].includes(path);
      const action = method === 'POST' && /^\/api\/v1\/drafts\/[a-f0-9-]{36}\/[a-z_]+$/.test(path);
      const batch = method === 'POST' && path === '/api/v1/draft-batch' && mayBatch(user);
      if (!state && !batch && !(create && (user.role === 'agent' || user.permissions.includes('draft'))) &&
          !(action && user.role === 'delegate')) {
        throw new HttpError(403, 'forbidden', 'This token cannot access this resource.');
      }
    }
    // The login can be revoked during an upload, an EmDash fetch or a wait
    // for the database. Check it again before committing the protected action.
    if (!request.headers.authorization) user.assertActive = () => {
      if (logins?.session(request)?.tokenHash !== user.tokenHash) {
        throw new HttpError(401, 'unauthorized', 'Your session ended. Sign in again.');
      }
    };
    async function readAuthorized(maxBytes) {
      const data = await readJson(request, maxBytes);
      if (user.delegated) authenticate(request); // A grant may have been revoked during upload.
      enforcePolicy();
      user.assertActive?.();
      return data;
    }
    if (logins && path === '/api/v1/auth/security' && ['GET', 'POST'].includes(method)) {
      const body = method === 'POST' ? await readAuthorized() : undefined;
      if (request.headers.authorization !== undefined) throw new HttpError(403, 'forbidden', 'Use a signed-in account.');
      return logins.manage(request, response, logins.session(request), body);
    }
    if (logins && (path === '/api/v1/auth/account' || path === '/api/v1/team') && ['GET', 'POST'].includes(method)) {
      if (path.endsWith('/team') && !canManage(user)) throw new HttpError(403, 'forbidden', 'Team management requires administrator access.');
      const body = method === 'POST' ? await readAuthorized(8192) : undefined;
      return path.endsWith('/team') ? team(user, body, request) : logins.account(request, response, body, user);
    }
    if (writing && path === '/api/v1/ai-access') {
      if (user.role !== 'owner' || !user.login || request.headers.authorization) {
        throw new HttpError(403, 'forbidden', 'Sign in as the local owner to manage AI access.');
      }
      if (method === 'GET') return writing.list();
      if (method === 'POST') return writing.manage(user, await readAuthorized());
      missing();
    }
    if (path === '/api/v1/workspaces' || path.startsWith('/api/v1/workspaces/')) {
      if (!workspaces) missing();
      if (!['owner', 'agent'].includes(user.role)) {
        throw new HttpError(403, 'forbidden', 'This token cannot access workspaces.');
      }
      const batch = /^\/api\/v1\/workspaces\/[a-f0-9-]{36}\/draft-batch$/.test(path);
      const body = method === 'POST' ? await readAuthorized(batch ? 1024 * 1024 : undefined) : undefined;
      const result = await workspaces.handle({ path, method, user, body, response });
      if (path.endsWith('/unlink') || path.endsWith('/connect')) operations?.resetPeers();
      return result;
    }
    if (path === '/api/v1/operations' && operations && ['GET', 'POST'].includes(method)) {
      if (user.role !== 'owner') throw new HttpError(403, 'forbidden', 'Only the owner can manage monitoring.');
      return operations.handle(method === 'POST' ? await readAuthorized(1024) : undefined);
    }
    if (request.method === 'GET' && path === '/api/v1/federation') {
      if (user.role !== 'owner') throw new HttpError(403, 'forbidden', 'Federation requires an owner.');
      return readFederation();
    }
    if (request.method === 'GET' && path === '/api/v1/summary') return db.transaction(() => snapshot(user, true));
    if (user.role === 'reader') throw new HttpError(403, 'forbidden', 'This token can access the summary only.');
    if (request.method === 'GET' && path === '/api/v1/state') return db.transaction(() => snapshot(user, false));
    if (request.method !== 'POST') missing();
    if (path === '/api/v1/client-errors') {
      if (!reportsBrowserErrors(user)) missing();
      const body = await readAuthorized(256);
      if (body.kind === 'rejection' && Object.keys(body).length === 1) {
        void reporter.browser('rejection', []);
      } else {
        const { kind, file, line, column } = body;
        const coordinate = n => Number.isInteger(n) && n >= 0 && n <= 99999;
        if (kind !== 'error' || typeof file !== 'string' || !file.endsWith('.js') || !staticFiles.has('/' + file) ||
            !coordinate(line) || !coordinate(column) || Object.keys(body).length !== 4) invalid('Invalid browser event.');
        void reporter.browser('error', [{ filename: file, lineno: line, colno: column, in_app: true }]);
      }
      return { ok: true };
    }
    if (path.startsWith('/api/v1/inference/')) {
      if (user.role !== 'owner') {
        if (path !== '/api/v1/inference/generate' || !user.textProfiles?.length) {
          throw new HttpError(403, 'forbidden', 'Assistant access denied.');
        }
        return inference.generate(await readAuthorized(), user);
      }
      if (!inference) missing();
      if (path === '/api/v1/inference/save') return inference.save(await readAuthorized());
      if (path === '/api/v1/inference/remove') return inference.remove(await readAuthorized());
      if (path === '/api/v1/inference/generate') {
        // One 6 MiB raster encoded as base64, plus the normal allowance for instructions.
        return inference.generate(await readAuthorized(8 * 1024 * 1024 + 65536));
      }
      missing();
    }
    if (path === '/api/v1/facebook-pages' || path === '/api/v1/linkedin-pages') {
      const network = path === '/api/v1/linkedin-pages' ? 'linkedin' : 'facebook_page';
      if (!canManage(user)) throw new HttpError(403, 'forbidden', 'Page lookups require administrator access.');
      if (!library) missing();
      const body = await readAuthorized();
      const brand = brandFor(user, body.brandId);
      // Matching generated copy uses only local memory, even when daily refresh is enabled.
      if (body.mode === 'saved') {
        const channel = (await catalog.channels(brand.id)).find(c => c.id === body.channel);
        if (channel?.provider !== 'buffer' || channel.archived || channel.network !== network || channel.id === network) {
          invalid('Choose a matching Buffer destination.');
        }
        return { pages: library.pages(network) };
      }
      const destination = await catalog.delivery(brand.id, body.channel);
      // A disconnected Page can still have a private library from an earlier
      // scan. Keep it usable for drafting, without discovery or a background scan.
      if (!destination && body.mode === 'list') {
        const channel = (await catalog.channels(brand.id)).find(c => c.id === body.channel);
        if (channel?.provider === 'buffer' && !channel.archived && channel.network === network && channel.id !== network) {
          return { offline: true, pages: library.pages(network) };
        }
      }
      if (destination?.network !== network || !destination.organizationId) {
        invalid('Choose a matching connected Buffer destination.');
      }
      return library.handle(body, destination);
    }
    if (path === '/api/v1/mentions') {
      if (!canManage(user)) throw new HttpError(403, 'forbidden', 'Mention management requires administrator access.');
      if (!admin?.saveMention) missing();
      return admin.saveMention(await readAuthorized(), HttpError);
    }
    if (path === '/api/v1/brands') {
      if (!canManage(user)) throw new HttpError(403, 'forbidden', 'Brand management requires administrator access.');
      if (!admin) missing();
      return admin.saveBrand(await readAuthorized(), HttpError);
    }
    if (/^\/api\/v1\/(?:accounts|channels)(?:\/|$)/.test(path)) {
      if (!canManage(user)) throw new HttpError(403, 'forbidden', 'Catalog management requires administrator access.');
      const discovery = /^\/api\/v1\/accounts\/([^/]+)\/discover$/.exec(path);
      try {
        const result = await catalog.handle(path, await readAuthorized());
        const archived = /^\/api\/v1\/channels\/([a-f0-9-]{36})\/archive$/.exec(path);
        if (archived) library?.forget(archived[1]);
        if (discovery && !result.cached) operations?.discovery(discovery[1], true);
        return result;
      } catch (error) {
        if (discovery && error.code === 'discovery_failed') operations?.discovery(discovery[1], false, error.denied);
        throw error;
      }
    }
    if (path === '/api/v1/public-sites') {
      if (user.role !== 'owner' || !admin?.savePublicSites) throw new HttpError(403, 'forbidden', 'Only owners can configure sites.');
      return pages.sites(user, await readAuthorized(16384), admin);
    }
    const watchRoute = /^\/api\/v1\/ideas\/([a-f0-9-]{36})\/watch\/(propose|check|approve|cancel)$/.exec(path);
    if (method === 'POST' && watchRoute) {
      if (!canDeliver(user) || request.headers.authorization) throw new HttpError(403, 'forbidden', 'Sign in as a local publisher.');
      return watches.human(user, watchRoute[1], watchRoute[2], await readAuthorized(16384));
    }
    const pageRoute = /^\/api\/v1\/ideas\/([a-f0-9-]{36})\/(page|check-page)$/.exec(path);
    if (pageRoute) {
      const edit = pageRoute[2] === 'page';
      if (edit ? user.role !== 'owner' : !canDeliver(user)) throw new HttpError(403, 'forbidden', 'Page access denied.');
      const body = await readAuthorized();
      const idea = await sql('SELECT * FROM ideas WHERE id=?').get(pageRoute[1]);
      if (!idea) missing();
      brandFor(user, idea.brandId);
      if (idea.source !== null || expired(idea, now())) invalid('Choose a current, manual idea.');
      return pages.sync(idea, user, edit ? body : undefined);
    }
    if (path === '/api/v1/emdash') {
      if (!['owner', 'editor'].includes(user.role) || user.delegated) {
        throw new HttpError(403, 'forbidden', 'Only local editors can import articles.');
      }
      if (!emdash) throw new HttpError(409, 'blog_unavailable', 'Configure EmDash on this Postbox server first.');
      brandFor(user, emdash.brandId);
      const { id } = await readAuthorized(1024);
      return emdash.sync(id, true, user);
    }
    const ideaBrand = /^\/api\/v1\/ideas\/([a-f0-9-]{36})\/(brands|brand-state)$/.exec(path);
    if (ideaBrand) {
      if (user.role !== 'owner') throw new HttpError(403, 'forbidden', 'Only owners can manage an idea’s brands.');
      const body = await readAuthorized(4096);
      const change = ideaBrand[2] === 'brands' ? addIdeaBrand : setIdeaBrandEnabled;
      return db.transaction(() => change(user, ideaBrand[1], body));
    }
    const ideaEdit = /^\/api\/v1\/ideas\/([a-f0-9-]{36})\/edit$/.exec(path);
    if (ideaEdit) {
      if (user.role !== 'owner') throw new HttpError(403, 'forbidden', 'Only owners can edit an idea.');
      const edit = await readAuthorized(1024 * 1024);
      return db.transaction(async () => ({ ideas: await editIdea(user, ideaEdit[1], edit) }));
    }
    if (path === '/api/v1/ideas') {
      const result = await createIdea(user, await readAuthorized());
      if (!result.duplicate) operations?.milestone('idea_created');
      response.statusCode = result.duplicate ? 200 : 201;
      return result;
    }
    if (path === '/api/v1/drafts' || path === '/api/v1/draft-batch') {
      const batch = path === '/api/v1/draft-batch';
      if (batch && !mayBatch(user)) throw new HttpError(403, 'forbidden', 'Batch drafting is unavailable.');
      const body = await readAuthorized(batch ? 1024 * 1024 : undefined);
      if (batch && user.textProfiles?.length && !mayBatch(authenticate(request))) {
        throw new HttpError(403, 'forbidden', 'Batch drafting is unavailable.');
      }
      const result = await createDraft(user, body, batch);
      operations?.milestone('draft_created');
      response.statusCode = 201;
      return result;
    }
    const statusCheck = /^\/api\/v1\/drafts\/([a-f0-9-]{36})\/buffer-status$/.exec(path);
    if (statusCheck) {
      if (!canDeliver(user)) throw new HttpError(403, 'forbidden', 'Only publishers can check Buffer.');
      await readAuthorized();
      const row = await sql(joinedDrafts + ' WHERE d.id=?').get(statusCheck[1]);
      if (!row?.bufferId || !['buffer_draft', 'buffer_queued'].includes(row.status)) missing();
      brandFor(user, row.brandId);
      const destination = await catalog.delivery(row.brandId, row.channel);
      if (!destination) throw new HttpError(409, 'unavailable', 'Check the Buffer connection for this destination.');
      try {
        const status = await publications.check(row, destination);
        if (status === 'unavailable') throw new Error();
        return { status };
      } catch {
        throw new HttpError(502, 'status_unavailable', 'Could not check Buffer. Check posts:read, channel access and request limits.');
      }
    }
    const action = /^\/api\/v1\/drafts\/([a-f0-9-]{36})\/([a-z_]+)$/.exec(path);
    if (!action) missing();
    const result = await changeDraft(user, action[1], action[2], await readAuthorized());
    if (['approve', 'schedule', 'handoff', 'buffer', 'publish'].includes(action[2]) && !result.message) {
      operations?.milestone(result.draft.status);
    }
    return result;
  }

  const server = createServer(async (request, response) => {
    try {
      response.once('finish', () => operations?.request(response.statusCode));
      const result = await route(request, response);
      if (result !== undefined) {
        response.setHeader('Content-Type', 'application/json; charset=utf-8');
        response.end(JSON.stringify(result));
      }
    } catch (error) {
      if (response.destroyed) return;
      const knownError = error instanceof HttpError;
      response.statusCode = knownError ? error.status : 500;
      if (response.statusCode >= 500) void reporter?.server(error, response.statusCode);
      if (response.statusCode === 401) response.setHeader('WWW-Authenticate', 'Bearer');
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.end(JSON.stringify({
        error: knownError ? { code: error.code, message: error.message }
          : { code: 'internal_error', message: 'The request could not be completed.' },
      }));
    }
  });
  // Only an explicit, persisted publishing approval can enter this loop. The normal
  // queue reservation consumes it before contacting Buffer, even across restarts.
  async function checkWaiting(entryId) {
    if ((!emdash && !config.publicSites?.length) || process.env.POSTBOX_ENABLE_BUFFER_QUEUE !== '1') return;
    const owner = config.users.find(user => user.role === 'owner');
    if (!owner) return;
    const scope = entryId ? 'i.brandId=? AND i.source=? AND i.externalId=?'
      : '(i.source IS NULL OR (i.brandId=? AND i.source=?))';
    const waiting = await sql(`SELECT d.*, i.articleUrl FROM drafts d JOIN ideas i ON i.id=d.ideaId
      WHERE d.status='waiting_live' AND i.brandDisabledAt IS NULL AND i.articleUrl IS NOT NULL AND ${scope}`)
      .all(emdash?.brandId ?? null, emdash?.source ?? null, ...(entryId ? [entryId] : []));
    // A negative check can skip sibling channels until the next pass.
    // Always check a live URL again before each reservation.
    const pending = new Set();
    for (const row of waiting) {
      if (pending.has(row.ideaId)) continue;
      try {
        const outcome = await changeDraft({ role: owner.role, name: 'System', brands: config.brands }, row.id, 'queue_buffer', {
          version: row.version, ideaId: row.ideaId, channel: row.channel,
          articleUrl: row.articleUrl, confirm: true, mentions: JSON.parse(row.pageTags ?? '[]'),
        }, true);
        if (outcome?.waiting) pending.add(row.ideaId);
      } catch (error) {
        // A pending article or unavailable blog can be checked again. A lost
        // provider reply is already recorded as queue_uncertain by changeDraft.
        if (error.code !== 'article_changed') void reporter?.server(error, error.status ?? 500);
      }
    }
  }
  // Share one worker so a notification cannot supersede an in-flight poll's
  // article check. A wakeup during a stale poll gets one fresh, targeted pass.
  const notifications = new Set();
  let timer, running, pollPending = false, polling = false;
  function releaseArticles(entryId) {
    if (entryId) notifications.add(entryId);
    else if (!polling) pollPending = true;
    return running ??= drain();
  }
  async function drain() {
    try {
      while (pollPending || notifications.size) {
        const id = pollPending ? undefined : notifications.values().next().value;
        if (id) notifications.delete(id);
        else {
          pollPending = false;
          polling = true;
        }
        try {
          await checkWaiting(id);
        } catch (error) {
          void reporter?.server(error, 500);
        } finally {
          polling = false;
        }
      }
    } finally {
      running = null;
    }
  }
  if (emdash || admin || config.publicSites?.length) {
    timer = setInterval(releaseArticles, 60_000);
    timer.unref();
  }
  const publicationTimer = setInterval(() => {
    watches.run().catch(() => console.error('Release watch check failed.'));
    publications.run().catch(() => console.error('Publication result check failed.'));
  }, 60_000);
  publicationTimer.unref();
  return { server, releaseArticles, checkWatches: watches.run, checkPublications: publications.run, async close() {
    clearInterval(publicationTimer);
    clearInterval(timer);
    operations?.stop();
    await Promise.allSettled([running, publications.close(), watches.close()]);
    return db.close();
  } };
}
