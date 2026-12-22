import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writePrivate } from './admin.mjs';

const day = 86_400_000;

// Keep scans and refresh preferences per destination. Only the local owner
// can use the network-wide index. Existing files need no rewrite or rescan.
export function createPageLibrary({ dir, clock, lookup, HttpError, sources }) {
  const path = join(dir, 'facebook-pages.json');
  let entries = {};
  try { entries = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const pending = new Map();
  const networks = new Map(sources.map(({ id, network }) => [id, network]));
  const lists = new Map();

  function pages(network) {
    if (network !== 'facebook_page' && network !== 'linkedin') return [];
    if (!lists.has(network)) {
      const byId = new Map();
      const scans = Object.entries(entries).filter(([id]) => networks.get(id) === network)
        .sort(([, a], [, b]) => b.checked - a.checked);
      for (const [, scan] of scans) {
        for (const page of scan.pages) if (!byId.has(page.id)) byId.set(page.id, page);
      }
      lists.set(network, [...byId.values()]);
    }
    return lists.get(network);
  }

  function save(id, entry) {
    const next = { ...entries };
    if (entry) next[id] = entry;
    else delete next[id];
    writePrivate(path, JSON.stringify(next));
    entries = next;
    lists.clear();
  }

  function forget(id) {
    if (entries[id]) save(id, null);
    pending.delete(id);
  }

  function scan(id, destination) {
    if (pending.has(id)) return pending.get(id);
    const started = clock().getTime();
    const previous = entries[id];
    if (previous) save(id, { ...previous, attempted: started });
    const task = Promise.resolve().then(() => lookup(destination)).then(found => {
      if (pending.get(id) !== task) return;
      const merged = new Map(found.map(page => [page.id, page]));
      for (const page of previous?.pages ?? []) if (!merged.has(page.id)) merged.set(page.id, page);
      save(id, { automatic: entries[id]?.automatic ?? false, attempted: started, checked: started,
        pages: [...merged.values()].slice(0, 100) });
      networks.set(id, destination.network);
    }).finally(() => {
      if (pending.get(id) === task) pending.delete(id);
    });
    pending.set(id, task);
    return task;
  }

  async function handle({ channel: id, mode, automatic }, destination) {
    const prior = entries[id];
    if (mode === 'forget') forget(id);
    else if (mode === 'configure' && prior && typeof automatic === 'boolean') save(id, { ...prior, automatic });
    else if (mode === 'scan') {
      try { await scan(id, destination); }
      catch { throw new HttpError(502, 'lookup_failed', 'Could not load Page tags. Check Buffer posts:read and channel access.'); }
    } else if (mode === 'list') {
      if (prior?.automatic && clock().getTime() - prior.attempted >= day) {
        // Serve the existing list immediately. A failed attempt also backs off for a day.
        scan(id, destination).catch(() => {});
      }
    } else throw new HttpError(400, 'invalid_request', 'Choose a Page library action.');
    const entry = entries[id];
    return { pages: pages(destination.network), automatic: !!entry?.automatic, checked: entry?.checked ?? null,
      refreshing: pending.has(id), failed: !!entry && entry.attempted > entry.checked && !pending.has(id) };
  }

  return { handle, forget, pages };
}
