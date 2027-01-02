import { enabledChannel } from './catalog.mjs';
import { measureText } from './public/text-length.js';
import { occurrences } from './public/page-mentions.js';

export const permissions = {
  list_workspaces: ['catalog', 'read', 'create', 'edit_ideas', 'edit_drafts', 'edit_review'],
  list_brands: ['catalog'], list_channels: ['catalog'],
  search_ideas: ['read'], get_idea: ['read'], list_drafts: ['read'], get_draft: ['read'],
  create_idea: ['create'], save_drafts: ['create'], update_idea: ['edit_ideas'], add_idea_brand: ['edit_ideas'], set_idea_brand_enabled: ['edit_ideas'],
  propose_release_watch: ['create'], get_release_watch: ['read'],
  update_draft: ['edit_drafts', 'edit_review'],
};
export const writes = new Set(['propose_release_watch', 'create_idea', 'update_idea', 'add_idea_brand', 'set_idea_brand_enabled', 'save_drafts', 'update_draft']);

function usage(text, channel) {
  const { count, bytes } = measureText(text, channel);
  const { unit, limit, maxBytes } = channel;
  return { count, bytes, unit, limit, maxBytes,
    overLimit: (limit != null && count > limit) || (maxBytes != null && bytes > maxBytes) };
}

// The operation and its receipt run in one source-side transaction. Mutation results
// contain IDs and counters only, so receipts never retain a second copy of the text.
export async function edit({ db, watches, catalog, now, HttpError, createIdea, editIdea, addIdeaBrand, setIdeaBrandEnabled, createDraft, getDraft, save }, user, action, args) {
  const sql = query => db.prepare(query);
  const fail = () => { throw new HttpError(400, 'invalid_input', 'Check the supplied fields and brand or destination IDs.'); };
  const missing = () => { throw new HttpError(404, 'not_found', 'No matching item in the selected brands.'); };
  const id = value => typeof value === 'string' && /^[a-z0-9-]{1,100}$/.test(value) ? value : fail();
  const inScope = value => user.brands.some(brand => brand.id === value);
  const brands = user.brands.map(({ id, name }) => ({ id, name }));
  if (!brands.length) missing();
  if (action === 'propose_release_watch') {
    if (!user.aiPermissions.includes('read')) throw new HttpError(403, 'ai_forbidden', 'Read and create permissions required.');
    return watches.propose(user, args);
  }
  if (action === 'get_release_watch') return watches.read(user, id(args.ideaId));
  if (action === 'list_brands') return { brands };
  if (args.brandId !== undefined && !inScope(args.brandId)) missing();
  const cache = new Map();
  async function channels(brandId) {
    if (!inScope(brandId)) missing();
    if (!cache.has(brandId)) cache.set(brandId, (await catalog.channels(brandId)).filter(enabledChannel));
    return cache.get(brandId);
  }
  if (action === 'list_channels') {
    return { channels: (await channels(args.brandId)).map(({ id, name, provider, network, unit, limit, maxBytes, targetName }) =>
      ({ id, name, provider, network, unit, limit, maxBytes, targetName })) };
  }
  const versions = async ideaId => {
    const row = await sql('SELECT * FROM ideas WHERE id=?').get(id(ideaId));
    if (!row || !inScope(row.brandId)) missing();
    const all = row.groupId ? await sql('SELECT * FROM ideas WHERE groupId=? ORDER BY rowid').all(row.groupId) : [row];
    return all.filter(v => inScope(v.brandId));
  };
  const draft = async draftId => {
    const row = await getDraft(id(draftId));
    if (!row || !inScope(row.brandId)) missing();
    return row;
  };
  const draftView = async row => {
    const { id, ideaId, channel, brandId, version, status, updatedAt, text, pageTags } = row;
    const destination = (await channels(brandId)).find(c => c.id === channel);
    return { id, ideaId, channel, brandId, version, status, updatedAt, text,
      taggedPages: JSON.parse(pageTags ?? '[]').map(t => t.name),
      usage: destination ? usage(text, destination) : null };
  };
  if (action === 'get_draft') return { draft: await draftView(await draft(args.id)) };
  if (action === 'get_idea') {
    const rows = await versions(args.id);
    return { ideas: rows.map(({ id, title, body, brandId, angle, mainPost, brandPost, ideaRevision, expiresAt, groupId, articleUrl, brandDisabledAt }) =>
      ({ id, title, body, brandId, angle, mainPost, brandPost, ideaRevision, expiresAt, groupId, articleUrl, brandDisabled: Boolean(brandDisabledAt) })) };
  }
  if (action === 'list_drafts' || action === 'search_ideas') {
    const ids = args.brandId ? [args.brandId] : brands.map(b => b.id);
    const scope = 'i.brandId IN (' + ids.map(() => '?').join(',') + ')';
    const offset = args.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) fail();
    if (action === 'search_ideas') {
      const query = args.query ?? '';
      if (typeof query !== 'string' || query.length > 160) fail();
      const ideas = await sql(`SELECT i.id,i.title,i.brandId,i.createdAt FROM ideas i WHERE ${scope}
        AND LOWER(i.title) LIKE LOWER(?) ORDER BY i.rowid DESC LIMIT 25 OFFSET ?`).all(...ids, '%' + query + '%', offset);
      return { ideas };
    }
    let where = scope;
    if (args.ideaId) {
      const group = await versions(args.ideaId);
      where += ' AND d.ideaId IN (' + group.map(() => '?').join(',') + ')';
      ids.push(...group.map(row => row.id));
    }
    const drafts = await sql(`SELECT d.id,d.ideaId,i.brandId,d.version,d.status,d.channel,d.updatedAt,d.scheduledAt,i.title
      FROM drafts d JOIN ideas i ON d.ideaId=i.id WHERE ${where}
      ORDER BY d.updatedAt DESC,d.rowid DESC LIMIT 25 OFFSET ?`).all(...ids, offset);
    return { drafts };
  }
  if (action === 'create_idea') {
    const { title, body, variants, mainPost } = args;
    if (!Array.isArray(variants) || variants.some(v => !v || !inScope(v.brandId))) fail();
    const { ideas } = await createIdea(user, { title, body, variants, mainPost });
    return { ideas: ideas.map(({ id, brandId, ideaRevision }) => ({ id, brandId, ideaRevision })) };
  }
  if (action === 'add_idea_brand') {
    const { addedId, ideas } = await addIdeaBrand(user, id(args.id), args);
    return { addedId, ideas: ideas.map(({ id, brandId, groupId, ideaRevision, brandDisabled }) =>
      ({ id, brandId, groupId, ideaRevision, brandDisabled })) };
  }
  if (action === 'set_idea_brand_enabled') {
    const { ideas } = await setIdeaBrandEnabled(user, id(args.id), args);
    return { ideas: ideas.map(({ id, brandId, groupId, ideaRevision, brandDisabled }) =>
      ({ id, brandId, groupId, ideaRevision, brandDisabled })) };
  }
  if (action === 'update_idea') {
    const rows = await versions(args.id);
    if (!Array.isArray(args.versions) || args.versions.some(v => !rows.some(row => row.id === v?.id))) fail();
    const ideas = await editIdea(user, args.id, args);
    return { ideas: ideas.map(({ id, brandId, ideaRevision }) => ({ id, brandId, ideaRevision })) };
  }
  if (action === 'save_drafts') {
    if (!Array.isArray(args.drafts) || !args.drafts.length || args.drafts.length > 32) fail();
    const rows = await versions(args.ideaId);
    const drafts = args.drafts.map(d => ({ ideaId: id(d?.ideaId ?? args.ideaId), channel: d?.channel, text: d?.text }));
    const destinations = [];
    for (const item of drafts) {
      const idea = rows.find(r => r.id === item.ideaId);
      if (!idea) missing();
      const destination = (await channels(idea.brandId)).find(c => c.id === item.channel);
      if (!destination) fail();
      destinations.push(destination);
    }
    const result = await createDraft(user, { ideaId: args.ideaId, drafts }, true);
    return { drafts: result.drafts.map(({ id, ideaId, channel, version, text }, i) =>
      ({ id, ideaId, channel, version, usage: usage(text, destinations[i]) })) };
  }
  if (action !== 'update_draft') fail();
  const row = await draft(args.id);
  if (row.brandDisabledAt) throw new HttpError(409, 'idea_brand_disabled', 'Re-enable this brand before editing its drafts.');
  const right = row.status === 'draft' ? 'edit_drafts' : row.status === 'review' ? 'edit_review' : null;
  if (!right || !user.aiPermissions.includes(right) || row.expiresAt && row.expiresAt <= now()) {
    throw new HttpError(403, 'ai_forbidden', 'This key cannot edit the draft in its current state.');
  }
  if (row.version !== args.version) throw new HttpError(409, 'revision_conflict', 'Read the current version before editing.');
  const channel = (await channels(row.brandId)).find(c => c.id === row.channel);
  const text = args.text;
  if (!channel || typeof text !== 'string' || !text.trim() || text.length > 8000 || text.includes('\0')) fail();
  if (row.pageTags && row.text !== text) {
    let end = 0;
    const tags = JSON.parse(row.pageTags).map(tag => {
      const before = occurrences(row.text, tag.name);
      const after = occurrences(text, tag.name);
      if (before.length !== 1 || before[0].start !== tag.start || after.length !== 1 ||
          row.text.slice(tag.start, before[0].end) !== text.slice(after[0].start, after[0].end)) {
        throw new HttpError(409, 'mention_conflict', 'A Page mention changed or became ambiguous. Review the tags in Postbox.');
      }
      return { ...tag, ...after[0] };
    }).sort((a, b) => a.start - b.start);
    for (const tag of tags) {
      if (tag.start < end) throw new HttpError(409, 'mention_conflict', 'Overlapping Page mentions require review in Postbox.');
      end = tag.end;
      delete tag.end;
    }
    row.pageTags = JSON.stringify(tags);
  }
  row.text = text;
  row.status = 'draft';
  const result = await save(row, user, now(), 'edit');
  return { draft: { id: row.id, ideaId: row.ideaId, version: result.draft.version, status: 'draft', usage: usage(text, channel) } };
}
