import { queueBlock } from './buffer-queue.js';

const labels = {
  pending: 'Needs approval', approved: 'Watching', invalidated: 'Review again',
  processed: 'Watch complete', cancelled: 'Cancelled',
};
const active = watch => ['pending', 'approved'].includes(watch?.status);
const storeName = value => {
  const host = URL.parse(value)?.hostname;
  if (host === 'chromewebstore.google.com') return 'Chrome';
  if (host === 'addons.mozilla.org') return 'Firefox';
};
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
      const urls = [url.value.trim()];
      if (!second.disabled && second.value.trim()) urls.push(second.value.trim());
      const condition = mode.disabled ? undefined : mode.value;
      write(endpoint + 'propose', { urls, condition, target: target.value.trim(), elementId: element.value.trim().replace(/^#/, ''),
        drafts: selected.map(({ id, version }) => ({ id, version })) }, () => reopen(true));
    });
    form.classList.add('watch-form');
    const url = textField(form, 'watch-url', 'What should we watch?', 1600);
    url.type = 'url';
    url.placeholder = 'Paste a store listing or public page URL';
    const guide = node('p', '', 'subtle');
    form.append(guide);
    const second = textField(form, 'watch-other', 'Second store URL (optional)', 500, { required: false });
    second.type = 'url';
    const mode = field(form, 'watch-mode', 'Publish when', node('select'));
    mode.append(new Option('The page responds with HTML (HTTP 200)', 'page'),
      new Option('An element’s text matches exactly', 'element'));
    const element = textField(form, 'watch-element', 'Element ID', 81);
    element.placeholder = '#version';
    const target = textField(form, 'watch-target', 'Target version', 100);
    const toggle = (control, show) => {
      control.disabled = control.hidden = !show;
      control.labels[0].hidden = !show;
    };
    function sync() {
      const store = storeName(url.value.trim());
      const page = !store && !!url.value.trim();
      const dom = page && mode.value === 'element';
      toggle(second, !!store);
      second.placeholder = store === 'Chrome' ? 'Firefox add-on URL' : 'Chrome Web Store URL';
      toggle(mode, page);
      toggle(element, dom);
      toggle(target, !!store || dom);
      target.labels[0].textContent = dom ? 'Exact text' : 'Target version';
      target.placeholder = dom ? 'Available now' : '0.0.13';
      guide.textContent = store ? (store === 'Chrome' ? 'Chrome · Version beside the label.' : 'Firefox · Current add-on version.') +
        ' Every selected store must match exactly.' : page ?
        'Use a site approved in Settings → Supported sites. ' + (dom ? 'One unique ID in the original HTML. JavaScript does not run.' : 'Use the final URL without a query or fragment.') :
        'Chrome Web Store, Firefox Add-ons or a supported HTTPS site.';
    }
    if (watch && ['invalidated', 'cancelled'].includes(watch.status)) {
      url.value = watch.urls[0];
      second.value = watch.urls[1] ?? '';
      if (watch.condition) mode.value = watch.condition;
      element.value = watch.elementId ?? '';
      if (watch.condition !== 'page') target.value = watch.target;
    }
    url.oninput = mode.onchange = sync;
    sync();
    form.append(node('strong', 'Choose saved posts'));
    const controls = choices.map(d => postCard(form, d, true, 'Saved'));
    controls.forEach((input, i) => input.onchange = () => {
      if (input.checked) controls.forEach((other, j) => {
        if (j !== i && choices[i].channel === choices[j].channel) other.checked = false;
      });
    });
    form.append(node('p', 'Preview saves a proposal. You’ll approve each channel separately before hourly checks begin.', 'subtle'));
    finish();
    save.id = 'watch-preview';
    if (!url.value) url.focus();
    return;
  }

  const pending = watch.status === 'pending';
  const summary = node('section', null, 'watch-summary');
  const heading = watch.condition === 'page' ? 'HTML page returns 200' :
    watch.condition === 'element' ? '#' + watch.elementId + ' equals “' + watch.target + '”' :
      'Version ' + watch.target + (watch.urls.length > 1 ? ' on both stores' : '');
  summary.append(node('span', labels[watch.status], 'badge ' + (pending ? 'review' : 'approved')), node('h3', heading));
  const outputs = watch.urls.map(url => {
    const row = node('div', null, 'watch-listing');
    const link = externalLink(url, storeName(url) || new URL(url).hostname);
    const value = node('strong');
    row.append(link, value);
    summary.append(row, node('div', url, 'subtle'));
    return value;
  });
  const feedback = node('p', '', 'subtle');
  feedback.setAttribute('role', 'status');
  function render(result) {
    outputs.forEach((out, i) => {
      const version = result?.results?.[i]?.version;
      out.textContent = !result ? 'Not checked' : version === null ? 'Unavailable' : version === watch.target ? version + ' · Match' : version + ' · Waiting';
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
