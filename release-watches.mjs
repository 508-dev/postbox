import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { normalizeChecks } from './public/watch-rules.js';
import { checkRelease } from './watch-checks.mjs';
import { pageStatus } from './public-pages.mjs';
import { canDeliver } from './teams.mjs';

const binding = user => createHash('sha256').update(user.tokenHash).digest('hex');
const active = watch => ['pending', 'approved'].includes(watch?.status);
const remaining = watch => watch.drafts.filter(d => !watch.claimed.includes(d.id));
const selections = watch => watch.drafts.map(({ id, version }) => ({ id, version }));

export function watchView(idea) {
  if (!idea.releaseWatch) return null;
  const { approver, ...watch } = JSON.parse(idea.releaseWatch);
  return { ...watch, nextCheck: idea.releaseDueAt };
}

export function createReleaseWatches({ db, now, config, HttpError, catalog, log, changeDraft, enforceTextLimit, checkPreviousHandoff, checkPublicPage = pageStatus }) {
  const sql = query => db.prepare(query);
  const conflict = () => { throw new HttpError(409, 'revision_conflict', 'The watch or a selected post changed. Refresh and review again.'); };
  const invalid = () => { throw new HttpError(400, 'invalid_input', 'Choose distinct saved Buffer drafts for one current idea.'); };
  const find = id => sql('SELECT * FROM ideas WHERE id=?').get(id);
  const save = (idea, watch, due = null) => sql('UPDATE ideas SET releaseWatch=?, releaseDueAt=? WHERE id=?')
    .run(JSON.stringify(watch), due, idea.id);

  async function validate(idea, entries) {
    if (idea.brandDisabledAt) throw new HttpError(409, 'idea_brand_disabled', 'Re-enable this brand before approving or proposing a watch.');
    if (idea.articleUrl || idea.source || idea.expiresAt) invalid();
    const channels = await catalog.channels(idea.brandId);
    const selected = [];
    for (const entry of entries) {
      if (typeof entry?.id !== 'string' || !Number.isSafeInteger(entry.version)) invalid();
      const row = await sql('SELECT * FROM drafts WHERE ideaId=? AND id=?').get(idea.id, entry.id);
      if (!row || row.version !== entry.version) conflict();
      const channel = channels.find(c => c.id === row.channel);
      if (!['draft', 'review', 'approved'].includes(row.status) || row.scheduledAt || row.bufferId || row.postId ||
          !channel?.canBuffer || channel.archived || channel.id === channel.network ||
          selected.some(item => item.channel === row.channel)) invalid();
      enforceTextLimit(channel, row.text);
      await checkPreviousHandoff(row);
      selected.push({ id: row.id, version: row.version, channel: row.channel });
    }
    return selected;
  }

  function rules(input) {
    try {
      return normalizeChecks(input, config);
    } catch (e) {
      throw new HttpError(400, 'invalid_input', e.message);
    }
  }

  function authorized(watch) {
    try {
      const current = rules(watch.checks.map(({ preset, ...rule }) => rule));
      return isDeepStrictEqual(current, watch.checks);
    } catch { return false; }
  }

  function observe(watch) {
    if (!authorized(watch)) conflict();
    return checkRelease(watch.checks, checkPublicPage);
  }

  async function read(user, ideaId) {
    const idea = await find(ideaId);
    if (!idea || !user.brands.some(b => b.id === idea.brandId)) throw new HttpError(404, 'not_found', 'Idea not found.');
    const watch = watchView(idea);
    // Keep arbitrary page contents out of the agent's context.
    if (watch?.results) watch.results = watch.results.map(({ matches }) => ({ matches }));
    return { watch: watch && { ...watch, ideaId } };
  }

  // Called inside the existing scoped writer transaction, including its
  // idempotency receipt. An agent cannot replace a human-approved watch.
  async function propose(user, args) {
    const { ideaId, drafts } = args;
    if (typeof ideaId !== 'string' || !Array.isArray(drafts) || !drafts.length || drafts.length > 32 ||
        Object.keys(args).some(k => !['ideaId', 'checks', 'drafts', 'requestId'].includes(k))) invalid();
    const checks = rules(args.checks);
    const idea = await find(ideaId);
    if (!idea || !user.brands.some(b => b.id === idea.brandId)) throw new HttpError(404, 'not_found', 'Idea not found.');
    if (active(watchView(idea))) conflict();
    const watch = {
      id: randomUUID(), status: 'pending', checks,
      drafts: await validate(idea, drafts), claimed: [], ideaRevision: idea.ideaRevision,
    };
    await save(idea, watch);
    for (const d of watch.drafts) await log(d.id, 'watch_proposed', user.name, now());
    return { watch: { id: watch.id, ideaId, status: watch.status } };
  }

  async function invalidate(ideaId, draftId) {
    const idea = await find(ideaId);
    const watch = JSON.parse(idea.releaseWatch);
    if (!active(watch) || (draftId && !remaining(watch).some(d => d.id === draftId))) return;
    watch.status = 'invalidated';
    await save(idea, watch);
    for (const d of remaining(watch)) await log(d.id, 'watch_invalidated', 'System', now());
  }

  async function human(user, ideaId, action, body) {
    if (action === 'propose') {
      return db.transaction(async () => {
        const result = await propose(user, { ideaId, checks: body.checks, drafts: body.drafts });
        user.assertActive?.();
        return result;
      });
    }
    async function current() {
      user.assertActive?.();
      const idea = await find(ideaId);
      if (!idea || !user.brands.some(b => b.id === idea.brandId)) throw new HttpError(404, 'not_found', 'Idea not found.');
      const watch = JSON.parse(idea.releaseWatch);
      if (!active(watch) || watch.id !== body.id) conflict();
      return { idea, watch };
    }
    if (action === 'check') {
      const { watch } = await current();
      const preview = await observe(watch);
      await current();
      return preview;
    }
    return db.transaction(async () => {
      const { idea, watch } = await current();
      if (action === 'approve') {
        if (watch.status !== 'pending' || !authorized(watch) || watch.ideaRevision !== idea.ideaRevision ||
            process.env.POSTBOX_ENABLE_BUFFER_QUEUE !== '1' || body.confirm !== true ||
            !isDeepStrictEqual(body.drafts, selections(watch))) conflict();
        await validate(idea, watch.drafts);
        watch.approver = binding(user);
        watch.status = 'approved';
      } else {
        watch.status = 'cancelled';
      }
      await save(idea, watch, action === 'approve' ? now() : null);
      for (const d of remaining(watch)) await log(d.id, 'watch_' + watch.status, user.name, now());
      user.assertActive?.();
      return { status: watch.status };
    });
  }

  function publisher(idea, watch) {
    const user = config.users.find(u => u.tokenHash && binding(u) === watch.approver);
    if (!user?.login || !(user.role === 'owner' || user.brandIds?.includes(idea.brandId))) return;
    const teamRole = config.teams?.find(t => t.id === user.teamId)?.role;
    if (!canDeliver({ ...user, teamRole })) return;
    return { role: user.role, teamRole, name: 'System', brands: config.brands.filter(b => b.id === idea.brandId) };
  }

  async function guardManualQueue(row) {
    const watch = watchView(await find(row.ideaId));
    if (watch?.status === 'approved' && remaining(watch).some(d => d.channel === row.channel)) {
      throw new HttpError(409, 'watch_active', 'Cancel Publish when live before queueing this channel separately.');
    }
  }

  // Consume this revision in the SAME transaction as the normal queueing
  // reservation. A crash or ambiguous provider reply must never replay it.
  async function reserve(row, watchId) {
    const idea = await find(row.ideaId);
    const watch = JSON.parse(idea.releaseWatch);
    if (idea.brandDisabledAt || watch?.id !== watchId || watch.status !== 'approved' || !watch.matches || !authorized(watch) ||
        watch.ideaRevision !== idea.ideaRevision || !publisher(idea, watch) ||
        !remaining(watch).some(d => d.id === row.id && d.version === row.version && d.channel === row.channel)) conflict();
    watch.claimed.push(row.id);
    const done = !remaining(watch).length;
    if (done) watch.status = 'processed';
    await save(idea, watch, done ? null : idea.releaseDueAt);
  }

  async function poll(idea) {
    const prior = JSON.parse(idea.releaseWatch);
    if (idea.brandDisabledAt || prior?.status !== 'approved') return;
    const result = publisher(idea, prior) && authorized(prior) ? await observe(prior) : null;
    const ready = await db.transaction(async () => {
      const fresh = await find(idea.id);
      const watch = JSON.parse(fresh.releaseWatch);
      if (watch?.id !== prior.id || watch.status !== 'approved') return;
      const user = publisher(fresh, watch);
      if (!user || !result || fresh.ideaRevision !== watch.ideaRevision) return invalidate(idea.id);
      const at = now();
      Object.assign(watch, result, { checkedAt: at });
      await save(fresh, watch, new Date(Date.parse(at) + 3600000).toISOString());
      if (result.matches) return { user, watch };
    });
    if (!ready) return;
    for (const draft of remaining(ready.watch)) {
      const row = await sql('SELECT pageTags FROM drafts WHERE id=?').get(draft.id);
      try {
        await changeDraft(ready.user, draft.id, 'queue_buffer', {
          version: draft.version, ideaId: idea.id, channel: draft.channel, confirm: true,
          mentions: JSON.parse(row.pageTags ?? '[]'),
        }, false, prior.id);
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        await db.transaction(async () => {
          if (watchView(await find(idea.id))?.id === prior.id) await invalidate(idea.id);
        });
        break;
      }
    }
  }

  let running;
  async function tick() {
    if (process.env.POSTBOX_ENABLE_BUFFER_QUEUE !== '1') return;
    const due = await sql('SELECT * FROM ideas WHERE releaseDueAt<=? ORDER BY releaseDueAt LIMIT 20').all(now());
    for (const idea of due) await poll(idea);
  }
  const run = () => running ??= tick().finally(() => { running = null; });
  return { run, propose, read, human, invalidate, reserve, guardManualQueue, close: () => running };
}
