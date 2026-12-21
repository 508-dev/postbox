import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writePrivate } from './admin.mjs';

const day = 86_400_000;

// Destination IDs are immutable. Never share Page suggestions across brands or accounts.
export function createPageLibrary({ dir, clock, lookup, HttpError }) {
  const path = join(dir, 'facebook-pages.json');
  let entries = {};
  try { entries = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const pending = new Map();

  function save(id, entry) {
    const next = { ...entries };
    if (entry) next[id] = entry;
    else delete next[id];
    writePrivate(path, JSON.stringify(next));
    entries = next;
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
      const pages = new Map(found.map(page => [page.id, page]));
      for (const page of previous?.pages ?? []) if (!pages.has(page.id)) pages.set(page.id, page);
      save(id, { automatic: entries[id]?.automatic ?? false, attempted: started, checked: started,
        pages: [...pages.values()].slice(0, 100) });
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
    return { pages: entry?.pages ?? [], automatic: !!entry?.automatic, checked: entry?.checked ?? null,
      refreshing: pending.has(id), failed: !!entry && entry.attempted > entry.checked && !pending.has(id) };
  }

  return { handle, forget, pages: id => entries[id]?.pages ?? [] };
}
