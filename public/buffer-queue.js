import { markedCopy } from './page-mentions.js';

const delivered = new Set(['waiting_live', 'sending', 'uncertain', 'buffer_draft', 'queueing', 'queue_uncertain',
  'buffer_queued', 'handed_off', 'published']);

export function queueBlock(draft, channel, drafts, statusLabel, over) {
  if (draft.brandDisabled) return 'Brand disabled for this idea';
  if (draft.watching) return 'Publish when live is watching this channel';
  if (!['draft', 'review', 'approved'].includes(draft.status)) return statusLabel(draft);
  if (channel.archived) return 'Archived channel';
  if (!channel.canBuffer) return 'Check the Buffer connection';
  if (channel.id === channel.network) return 'Connect this account in Channels';
  if (draft.staleMentions) return 'Review missing Page tags in the editor';
  if (over) return 'Over the channel limit';
  if (drafts.some(d => d.channel === draft.channel && delivered.has(d.status))) return 'Previous handoff on this channel';
  return '';
}

// Review only saved revisions. The server repeats all checks and loads the
// copy and credentials itself. A request is never replayed on a lost reply.
export function reviewQueue({ root, drafts, enabled, articleState, destinationFor, brandFor, networkName,
  statusLabel, textUsage, node, button, brandIdentity, displayTime, back, home, send, busy, active, refresh, snapshot }) {
  const defer = articleState === 'draft';
  const intro = node('div', null, 'queue-intro');
  const count = node('strong');
  count.id = 'queue-count';
  const all = button('Select all', () => {
    const seen = new Set();
    for (const row of rows) {
      row.check.checked = !row.block && !seen.has(row.draft.channel);
      if (row.check.checked) seen.add(row.draft.channel);
    }
    sync();
  });
  const none = button('Clear selection', () => {
    for (const row of rows) row.check.checked = false;
    sync();
  });
  const controls = node('div', null, 'actions');
  controls.append(all, none);
  intro.append(count, controls);
  const grid = node('div', null, 'queue-grid');
  const footer = node('div', null, 'adapt-footer queue-footer');
  const progress = node('p', '', 'queue-progress');
  progress.setAttribute('role', 'status');
  const confirm = node('input');
  confirm.type = 'checkbox';
  confirm.id = 'queue-confirm';
  const permission = node('label');
  permission.append(confirm, defer
    ? 'I approve the selected posts for automatic queueing in Buffer when the linked page goes live.'
    : 'I approve these posts for public release at each channel’s next Buffer slot.');
  const submit = button('', run, 'primary');
  submit.id = 'queue-submit';
  const edit = button('Back to editor', back);
  footer.append(edit, progress, permission, submit);
  const heading = node('p', 'Review saved posts · Buffer', 'eyebrow');
  const hint = node('p', 'Each channel uses its own posting schedule. Slots may be soon. Highlighted names will be sent as Page tags.', 'subtle');
  if (defer) hint.textContent = 'Selected posts go to each channel’s next Buffer slot after publication. Leave a post unchecked to keep it for manual review.';
  root.append(heading, intro, hint);
  if (!enabled) root.append(node('p', 'Review only. To enable queueing, set POSTBOX_ENABLE_BUFFER_QUEUE=1 on this server.', 'notice'));
  root.append(grid, footer);

  const rows = drafts.map(draft => {
    const channel = destinationFor(draft);
    const brand = brandFor(draft.brandId);
    const network = networkName(channel);
    const card = node('article', null, 'queue-post');
    const check = node('input');
    check.type = 'checkbox';
    check.setAttribute('aria-label', [brand.name, network, channel.name].join(' · '));
    const label = node('label');
    label.append(check, node('strong', network), brandIdentity(brand));
    const identity = [...new Set([channel.targetName || channel.name, channel.accountName].filter(Boolean))].join(' · ');
    const block = draft.expiresAt ? 'Expiring idea · choose a specific time instead' :
      queueBlock(draft, channel, drafts, statusLabel, textUsage(draft.text, channel).over);
    const outcome = node('p', block || 'Next available slot', 'queue-outcome');
    check.disabled = !!block;
    // Multiple saved versions must be chosen deliberately.
    check.checked = !articleState && !block && drafts.filter(d => d.channel === draft.channel).length === 1;
    check.onchange = () => {
      for (const other of rows) {
        if (check.checked && other.check !== check && other.draft.channel === draft.channel) other.check.checked = false;
      }
      sync();
    };
    card.append(label, node('div', identity, 'subtle'), markedCopy(draft.text, draft.mentions, node), outcome);
    if (draft.note) card.append(node('div', 'Review note · ' + draft.note, 'subtle'));
    grid.append(card);
    return { card, check, draft, brand, block, outcome };
  });
  const selected = () => rows.filter(row => row.check.checked && !row.block);
  function sync() {
    confirm.checked = false;
    const n = selected().length;
    const skipped = rows.filter(row => row.block).length;
    count.textContent = n + ' of ' + rows.length + ' selected' + (skipped ? ' · ' + skipped + ' unavailable' : '');
    for (const row of rows) {
      row.card.classList.toggle('included', row.check.checked);
      if (!row.block) row.outcome.textContent = defer
        ? (row.check.checked ? 'Queue when live' : 'Hold for manual review')
        : (row.check.checked ? 'Next available slot' : 'Skipped');
    }
    submit.textContent = defer ? 'Queue when live (' + n + ')' : 'Approve & queue ' + n;
    submit.disabled = true;
    permission.hidden = !enabled || !n;
    submit.hidden = !enabled;
  }
  confirm.onchange = () => { submit.disabled = !enabled || !confirm.checked || !selected().length; };
  sync();

  let started = false;
  const tracking = new Set(rows.filter(row => ['waiting_live', 'queueing'].includes(row.draft.status)));
  function queuedLabel(draft, brand) {
    return Number.isFinite(Date.parse(draft.scheduledAt))
      ? 'Queued · ' + displayTime(draft.scheduledAt, brand.timezone) : 'Queued in Buffer';
  }
  function update(fresh, idea) {
    for (const row of rows) {
      const latest = fresh.get(row.draft.id);
      if (latest?.version !== row.draft.version && ['waiting_live', 'queueing', 'buffer_queued', 'queue_uncertain'].includes(latest?.status)) {
        tracking.add(row);
      }
    }
    const totals = new Map();
    for (const row of tracking) {
      const draft = fresh.get(row.draft.id);
      const status = draft?.status;
      const queued = status === 'buffer_queued';
      const waiting = status === 'waiting_live' || status === 'queueing';
      const reported = queued && draft.publication && draft.publication.status !== 'scheduled';
      row.outcome.textContent = reported ? statusLabel(draft) : queued ? queuedLabel(draft, row.brand) :
        status === 'queue_uncertain' ? 'Unconfirmed · Check Buffer before retrying' :
        status === 'draft' ? 'Draft · Review again' : statusLabel(draft) ?? 'Refresh to check this draft';
      row.card.classList.toggle('queued', queued);
      row.card.classList.toggle('blocked', !queued && !waiting);
      let key = 'to check';
      if (waiting || (queued && draft.publication?.status === 'sending')) key = 'pending';
      else if (queued && draft.publication?.status === 'sent') key = 'published';
      else if (queued && !reported) key = 'queued';
      totals.set(key, (totals.get(key) || 0) + 1);
    }
    if (!started) {
      if (idea?.articleState !== articleState || [...tracking].some(row => !row.block)) {
        confirm.checked = false;
        submit.hidden = permission.hidden = controls.hidden = true;
        for (const row of rows) row.check.disabled = true;
        hint.textContent = 'Publication status changed. Return to the editor and review the remaining channels again.';
      }
      return;
    }
    if (!tracking.size) return;
    const complete = totals.get('queued') === tracking.size && selected().every(row => tracking.has(row));
    const published = totals.get('published') === tracking.size && selected().every(row => tracking.has(row));
    count.textContent = published ? 'Published' : complete ? 'Queued in Buffer' : 'Release status';
    const unchecked = selected().filter(row => !tracking.has(row)).length;
    if (unchecked) totals.set('to check', (totals.get('to check') || 0) + unchecked);
    progress.textContent = [...totals].map(([key, n]) => n + ' ' + key).join(' · ');
    hint.textContent = published ? 'Go home and open Publication results for links.' : complete ? 'Go home to see the scheduled posts in your planner.' :
      'Check the results below. Only approved channels can queue automatically.';
  }
  async function run() {
    const chosen = selected();
    if (started || !enabled || !active() || !confirm.checked || !chosen.length) return;
    started = true;
    busy(true);
    edit.disabled = true;
    permission.hidden = submit.hidden = controls.hidden = true;
    let queued = 0, attempted = 0;
    for (const row of rows) {
      row.check.disabled = true;
      if (!row.block && row.check.checked) row.outcome.textContent = 'Waiting';
    }
    try {
      for (const row of chosen) {
        const { draft, outcome, brand, card } = row;
        if (!active()) break;
        attempted++;
        progress.textContent = (defer ? 'Approving ' : 'Queueing ') + attempted + ' of ' + chosen.length + '…';
        outcome.textContent = defer ? 'Saving approval…' : 'Sending to Buffer…';
        try {
          const result = await send(draft);
          if (!active()) break;
          if (defer && result.draft.status === 'waiting_live') {
            queued++;
            tracking.add(row);
            outcome.textContent = 'Waiting for publication';
            card.classList.add('queued');
          } else if (result.draft.status === 'buffer_queued') {
            queued++;
            outcome.textContent = queuedLabel(result.draft, brand);
            card.classList.add('queued');
          } else {
            card.classList.add('blocked');
            outcome.textContent = result.message || 'Check Buffer before retrying.';
          }
        } catch (error) {
          card.classList.add('blocked');
          outcome.textContent = error.status >= 400 && error.status < 500 ? error.message :
            defer ? 'Refresh Postbox to check the approval.' : 'Result unknown. Check the Buffer queue and sent posts before retrying.';
          if (error.status === 401 || !error.status || error.status >= 500) break;
        }
      }
      if (!active()) return;
      for (const row of chosen.slice(attempted)) row.outcome.textContent = 'Not attempted';
      progress.textContent = queued + (defer ? ' waiting for publication' : ' queued') +
        (attempted > queued ? ' · Check ' + (attempted - queued) + (defer ? ' in Postbox' : ' in Buffer') : '') +
        (chosen.length > attempted ? ' · ' + (chosen.length - attempted) + ' not attempted' : '');
      let refreshed = false;
      try { await refresh(); refreshed = true; }
      catch { progress.append(' · Refresh the planner to check status.'); }
      if (active()) {
        const complete = queued === chosen.length;
        heading.textContent = 'Buffer results';
        count.textContent = complete ? (queued === 1 ? 'Post queued' : 'All ' + queued + ' selected posts queued') : 'Review your results';
        hint.textContent = complete ? 'Go home to see the scheduled posts in your planner.' :
          'Check the results below before trying again. Go home to see your planner and follow up on unconfirmed posts.';
        if (defer) {
          heading.textContent = 'Release approvals';
          count.textContent = complete ? 'Waiting for publication' : 'Review your results';
          hint.textContent = 'Open a waiting draft to edit it or cancel automatic release.';
        }
        if (refreshed && tracking.size) {
          const fresh = snapshot();
          if ([...tracking].some(row => fresh.get(row.draft.id)?.status !== 'waiting_live')) update(fresh);
        }
        const done = button('Go home', () => home(progress.textContent), 'primary');
        done.id = 'queue-home';
        footer.append(done);
        root.closest('dialog').scrollTop = 0;
        done.focus({ preventScroll: true });
      }
    } finally {
      busy(false);
      edit.disabled = false;
    }
  }
  return update;
}
