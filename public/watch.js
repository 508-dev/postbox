import { modes, presets, presetFor, endpointFor } from './watch-rules.js';
import { queueBlock } from './buffer-queue.js';

const labels = {
  pending: 'Needs approval', approved: 'Watching', invalidated: 'Review again',
  processed: 'Watch complete', cancelled: 'Cancelled',
};
const active = watch => ['pending', 'approved'].includes(watch?.status);
export const watchLabel = watch => labels[watch?.status];

export function watchPanel({ idea, state, root, back, write, reopen, check, node, button, brandIdentity,
  destinationFor, externalLink, textUsage, statusLabel, displayTime, error, makeForm, field, textField, markedCopy }) {
  const brand = state.brands.find(b => b.id === idea.brandId);
  const watch = idea.watch;
  const drafts = state.drafts.filter(d => d.ideaId === idea.id);
  const endpoint = '/ideas/' + idea.id + '/watch/';
  root.classList.add('watch-panel');
  root.append(button('← Back to idea', back, 'catalog-back'), brandIdentity(brand), node('h3', idea.title));
  function postCard(parent, draft, selectable, caption) {
    const card = node('label', null, 'watch-draft');
    const input = node('input');
    input.type = 'checkbox';
    input.value = draft.id;
    input.name = 'watch-drafts';
    const heading = node('span', null, 'meta');
    if (selectable) heading.append(input);
    const channel = destinationFor(draft);
    const network = state.networks.find(n => n.id === channel.network)?.name;
    heading.append(node('strong', [network, channel.targetName || channel.name, channel.accountName].filter(Boolean).join(' · ')));
    card.append(heading, markedCopy(draft.text, draft.mentions, node),
      node('span', caption + ' · Revision ' + draft.version, 'subtle'));
    parent.append(card);
    return input;
  }
  if (!active(watch)) {
    if (watch) root.append(node('p', watch.status === 'processed' ?
      'Watch complete. Check Publication results for each channel before trying again.' :
      watch.status === 'cancelled' ? 'Watch cancelled. Nothing else will be sent by this watch.' :
        'The watch stopped. Review the current drafts and create a new watch.', 'notice'));
    const choices = drafts.filter(d => {
      const channel = destinationFor(d);
      return channel?.provider === 'buffer' && !queueBlock(d, channel, drafts, statusLabel, textUsage(d.text, channel).over);
    });
    if (!choices.length) {
      root.append(node('p', 'No eligible posts. Save a draft on a connected Buffer channel and check Review & queue for any issues.'));
      return;
    }
    const { form, save, finish } = makeForm('Save & preview', () => {
      const selected = choices.filter((_, i) => controls[i].checked);
      if (!selected.length) return error('Select at least one draft.');
      write(endpoint + 'propose', { checks: rows.map(row => row.read()),
        drafts: selected.map(({ id, version }) => ({ id, version })) }, () => reopen(true));
    });
    form.classList.add('watch-form');
    const conditions = node('div', null, 'watch-conditions');
    const rows = [];
    let sequence = 0;
    const add = button('+ Add condition', () => {
      addRow().focus();
      form.dispatchEvent(new Event('input'));
    }, 'catalog-back');
    add.id = 'watch-add';
    function renumber() {
      add.hidden = rows.length >= 5;
      rows.forEach((row, i) => {
        row.title.textContent = rows.length > 1 ? 'Condition ' + (i + 1) : 'What should we watch?';
        row.remove.hidden = rows.length === 1;
      });
    }
    function addRow(existing = {}) {
      const suffix = ++sequence === 1 ? '' : '-' + sequence;
      const box = node('div', null, 'watch-condition');
      const heading = node('div', null, 'watch-listing');
      const title = node('strong');
      const remove = button('Remove', () => {
        rows.splice(rows.indexOf(row), 1);
        box.remove();
        renumber();
        form.dispatchEvent(new Event('input'));
      }, 'catalog-back');
      heading.append(title, remove);
      box.append(heading);
      const url = textField(box, 'watch-url' + suffix, 'Public URL', 1600, { value: existing.url });
      url.type = 'url';
      url.placeholder = 'https://example.com/launch';
      const mode = field(box, 'watch-mode' + suffix, 'Publish when', node('select'));
      for (const [key, name] of Object.entries(modes)) mode.append(new Option(name, key));
      const guide = node('p', '', 'subtle');
      box.append(guide);
      const key = textField(box, 'watch-field' + suffix, 'Element ID', 160, { value: existing.field });
      const target = textField(box, 'watch-target' + suffix, 'Exact text', 100, { value: existing.target });
      const toggle = (control, show) => {
        control.disabled = control.hidden = !show;
        control.labels[0].hidden = !show;
      };
      const preset = () => {
        const name = presetFor(url.value.trim());
        return state.watchPresets?.includes(name) ? name : null;
      };
      const read = () => {
        const kind = preset() ? 'preset' : mode.value;
        return { kind, url: url.value.trim(), ...(!key.disabled && { field: key.value.trim() }),
          ...(!target.disabled && { target: target.value }) };
      };
      function sync() {
        const id = preset();
        const kind = id ? 'preset' : mode.value;
        toggle(mode, !id);
        toggle(key, ['element', 'json'].includes(kind));
        toggle(target, kind !== 'page');
        key.labels[0].textContent = kind === 'json' ? 'JSON field' : 'Element ID';
        key.placeholder = kind === 'json' ? 'release.version' : '#release';
        target.labels[0].textContent = id ? presets[id].label : kind === 'contains' ? 'Text to find' : kind === 'json' ? 'Expected value' : 'Exact text';
        target.placeholder = id ? '1.2.3' : kind === 'json' ? 'published' : 'Available now';
        guide.textContent = id ? presets[id].name + ' · Must match exactly.' :
          ['chrome', 'firefox'].includes(presetFor(url.value)) ? 'Enable this preset in Settings → Supported sites.' :
          { page: 'Use a supported site. Even a placeholder may return 200. Choose a text check if the page already exists.',
            contains: 'Looks for this phrase in the original HTML, matching capitalization.',
            element: 'One unique ID in the original HTML. JavaScript does not run.',
            json: 'Use dots for nested fields, for example release.version.' }[kind];
      }
      if (existing.kind && existing.kind !== 'preset') mode.value = existing.kind;
      url.oninput = () => {
        const parsed = URL.parse(url.value);
        if (parsed?.pathname.endsWith('.json')) mode.value = 'json';
        if (['chrome','firefox'].includes(preset()) && !target.value) {
          target.value = rows.map(r => r.read()).find(r => r.kind === 'preset' &&
            ['chrome','firefox'].includes(presetFor(r.url)) && r.target)?.target ?? '';
        }
        sync();
      };
      mode.onchange = sync;
      const row = { read, title, remove };
      rows.push(row);
      conditions.append(box);
      sync();
      renumber();
      return url;
    }
    form.append(conditions, add, node('p', 'All conditions must match in the same check.', 'subtle'));
    const prior = ['invalidated','cancelled'].includes(watch?.status) ? watch.checks : [{}];
    const [url] = prior.map(addRow);
    form.append(node('strong', 'Choose saved posts'));
    const controls = choices.map(d => postCard(form, d, true, 'Saved'));
    controls.forEach((input, i) => input.onchange = () => {
      if (input.checked) controls.forEach((other, j) => {
        if (j !== i && choices[i].channel === choices[j].channel) other.checked = false;
      });
    });
    form.append(node('p', 'Preview saves a proposal. You’ll approve each channel separately before hourly checks begin.', 'subtle'));
    finish(true);
    save.id = 'watch-preview';
    if (!url.value) url.focus();
    return;
  }

  const pending = watch.status === 'pending';
  const summary = node('section', null, 'watch-summary');
  summary.append(node('span', labels[watch.status], 'badge ' + (pending ? 'review' : 'approved')),
    node('h3', watch.checks.length > 1 ? 'All conditions must match' : 'Release condition'));
  const outputs = watch.checks.map(rule => {
    const row = node('div', null, 'watch-listing');
    const preset = presets[rule.preset];
    const link = externalLink(rule.url, preset?.name || new URL(rule.url).hostname);
    const value = node('strong');
    row.append(link, value);
    const condition = preset?.label || { page: 'Page returns HTTP 200 HTML', contains: 'Page contains',
      element: '#' + rule.field + ' equals', json: rule.field + ' equals' }[rule.kind];
    summary.append(row, node('div', condition + (rule.target ? ' “' + rule.target + '”' : '')),
      node('div', endpointFor(rule), 'subtle'));
    return value;
  });
  const feedback = node('p', '', 'subtle');
  feedback.setAttribute('role', 'status');
  function render(result) {
    outputs.forEach((out, i) => {
      const item = result?.results?.[i];
      out.textContent = !item ? 'Not checked' : item.value === null ? 'Unavailable' : item.value + (item.matches ? ' · Match' : ' · Waiting');
      out.classList.toggle('matched', !!item?.matches);
    });
    feedback.textContent = !result ? (pending ? 'Check the condition before approval.' : 'First check pending.') :
      result.matches ? 'Matches now. This preview does not send posts.' : 'Waiting until every condition matches.';
  }
  render(watch.results ? watch : null);
  const preview = button('Check now', async () => {
    preview.disabled = true;
    feedback.textContent = 'Checking…';
    try { render(await check(endpoint + 'check', { id: watch.id })); }
    catch (e) { feedback.textContent = e.message; }
    finally { preview.disabled = false; }
  });
  preview.id = 'watch-check';
  summary.append(feedback, preview);
  if (!pending && watch.nextCheck) summary.append(node('p', watch.checkedAt
    ? 'Next check · ' + displayTime(watch.nextCheck, brand.timezone)
    : 'First automatic check due within a minute.', 'subtle'));
  root.append(summary);
  const rows = watch.drafts.filter(d => !watch.claimed.includes(d.id));
  root.append(node('h3', pending ? 'Approve each post' : 'Waiting posts'));
  const inputs = rows.map(entry => {
    const draft = drafts.find(d => d.id === entry.id);
    if (!draft || draft.version !== entry.version || draft.staleMentions || !destinationFor(draft)?.canBuffer) {
      root.append(node('p', 'This channel or revision is unavailable. Cancel and check the draft.', 'notice'));
      return null;
    }
    return postCard(root, draft, pending, pending ? 'Approve for public release' : 'Approved');
  });
  root.append(node('p', 'Postbox checks after approval, then hourly. Matching puts these posts into the next public Buffer slots, which could be soon. Editing a selected draft stops the watch.', 'subtle'));
  if (!state.bufferQueueEnabled) root.append(node('p', 'Buffer queueing is disabled on this server.', 'notice'));
  const actions = node('div', null, 'actions');
  if (pending) {
    const approve = button('Approve & watch', () => write(endpoint + 'approve', {
      id: watch.id, confirm: true, drafts: rows.map(({ id, version }) => ({ id, version })),
    }, () => reopen(false)), 'primary');
    approve.id = 'watch-approve';
    approve.disabled = true;
    for (const input of inputs) if (input) input.onchange = () => {
      approve.disabled = !state.bufferQueueEnabled || !inputs.every(item => item?.checked);
    };
    actions.append(approve);
  }
  const cancel = button('Cancel watch', () => {
    if (confirm('Stop this watch? Posts already sent to Buffer stay there.')) write(endpoint + 'cancel', { id: watch.id }, () => reopen(false));
  });
  cancel.id = 'watch-cancel';
  actions.append(cancel);
  root.append(actions);
  return preview;
}
