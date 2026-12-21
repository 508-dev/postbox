// Use the exact visible Page name. Avoid partial words, emails and links.
export function occurrences(text, name) {
  const ranges = [];
  if (!name) return ranges;
  for (let offset = 0; offset < text.length;) {
    const at = text.indexOf(name, offset);
    if (at < 0) break;
    const start = text[at - 1] === '@' ? at - 1 : at;
    const end = at + name.length;
    const prefix = text.slice(0, start);
    if (!/[\p{L}\p{M}\p{N}_@/]$/u.test(prefix) && !/^(?:[\p{L}\p{M}\p{N}_]|[.][\p{L}\p{N}])/u.test(text.slice(end)) &&
        !/(?:https?:\/\/|www\.)\S*$/i.test(prefix)) ranges.push({ start, end });
    offset = end;
  }
  return ranges;
}

// Rebuild indices after removing only the @ markers the owner explicitly selected.
function pageUrl(page, network) {
  return network === 'linkedin' ? 'https://www.linkedin.com/company/' + page.vanityName :
    'https://www.facebook.com/' + page.id;
}

export function annotate(text, pages, choices, network = 'facebook_page') {
  if (!Array.isArray(choices) || !choices.length || choices.length > 10) return null;
  const annotations = [];
  let output = '', offset = 0;
  for (const choice of choices) {
    const page = pages.find(p => p.id === choice?.id && p.name === choice.name);
    if (!page || !Number.isSafeInteger(choice.start) || choice.start < offset) return null;
    const range = occurrences(text, page.name).find(r => r.start === choice.start);
    if (!range) return null;
    output += text.slice(offset, range.start);
    const start = output.length;
    output += page.name;
    if (network === 'linkedin' && !page.vanityName) return null;
    annotations.push({ text: page.name, indices: [start, output.length], content: page.id,
      url: pageUrl(page, network), ...(network === 'linkedin' && { vanityName: page.vanityName }) });
    offset = range.end;
  }
  return { text: output + text.slice(offset), annotations };
}

export function mountPages({ container, node, button, request, input, draft, save, onChange, network }) {
  const site = network === 'linkedin' ? 'LinkedIn' : 'Facebook';
  const root = node('div', null, 'page-tags');
  const status = node('p', '', 'subtle');
  status.setAttribute('role', 'status');
  const list = node('div', null, 'page-list');
  const preview = node('div', null, 'page-preview');
  const controls = node('div', null, 'actions');
  const help = node('p', '', 'subtle');
  if (draft) root.append(node('strong', site + ' Page mentions'));
  root.append(help, list, preview, status, controls);
  container.append(root);
  let data, busy = false;
  const selected = new Map();
  const choices = () => [...selected.values()].sort((a, b) => a.start - b.start);

  function update() {
    if (!draft) return;
    const tagged = selected.size && annotate(draft.text, data.pages, choices(), network);
    for (const control of controls.querySelectorAll('button')) control.disabled = !!selected.size;
    save.disabled = busy || !!selected.size && !tagged;
    preview.replaceChildren();
    if (!selected.size) return;
    if (!tagged) {
      preview.append('Choose up to 10 tags without overlapping names.');
      return;
    }
    preview.append(node('strong', 'Buffer draft preview'));
    const line = node('p', null, 'prose');
    let offset = 0;
    for (const { indices: [start, end], text } of tagged.annotations) {
      line.append(tagged.text.slice(offset, start), node('mark', text));
      offset = end;
    }
    line.append(tagged.text.slice(offset));
    preview.append(line);
  }

  function render() {
    const { pages, checked, automatic, failed, refreshing } = data;
    status.textContent = refreshing ? 'Refreshing in the background. Reopen to see new tags.' :
      failed ? 'Refresh failed. Showing saved Pages.' :
      checked == null ? '' : 'Last scanned ' + new Date(checked).toLocaleDateString() + ' · ' + pages.length + ' saved';
    help.textContent = checked == null
      ? 'Scan up to 20 saved Buffer drafts on this channel for Page tags. Saves Page names and IDs' + (network === 'linkedin' ? ' and company slugs' : '') + '. Requires posts:read.'
      : !pages.length ? 'Tag a Page in a saved ' + site + ' draft in Buffer, then scan again.' :
        input ? 'Insert a name here. Confirm tags when sending to Buffer.' :
          'Check the names to tag. Unchecked names stay plain text. A leading @ is removed for selected tags.';
    list.replaceChildren();
    for (const page of pages) {
      const { name, id } = page;
      const item = node('div', null, 'page-option');
      const link = node('a', 'View Page ↗');
      link.href = pageUrl(page, network);
      link.rel = 'noopener noreferrer';
      link.target = '_blank';
      link.setAttribute('aria-label', 'View ' + name + ' on ' + site + ', Page ' + id);
      if (input) {
        item.append(button(name, () => {
          if (input.disabled || input.readOnly) return;
          const from = input.selectionStart, to = input.selectionEnd;
          if (input.value.length + name.length - (to - from) > input.maxLength) {
            status.textContent = 'Shorten the draft before inserting this name.';
            return;
          }
          input.setRangeText(name, from, to, 'end');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.focus();
        }));
      } else {
        const matches = occurrences(draft.text, name);
        if (!matches.length) item.append(node('span', name + ' · Add this name in Edit copy', 'subtle'));
        for (const [i, { start }] of matches.entries()) {
          const key = id + ':' + start;
          const label = node('label');
          const box = node('input');
          box.type = 'checkbox';
          box.checked = selected.has(key);
          box.addEventListener('change', () => {
            if (box.checked) selected.set(key, { id, name, start });
            else selected.delete(key);
            update();
            onChange();
          });
          label.append(box, ' ' + name + (matches.length > 1 ? ' (' + (i + 1) + ')' : ''));
          item.append(label);
        }
      }
      item.append(link);
      list.append(item);
    }
    const scan = button(checked == null ? 'Scan once' : 'Scan again', () => load('scan'));
    controls.replaceChildren(scan);
    if (checked != null) {
      controls.append(button(automatic ? 'Disable daily refresh' : 'Enable daily refresh', () => load('configure', !automatic)),
        button('Forget Pages', () => {
          if (window.confirm('Forget all saved Pages for this channel and stop refreshes?')) load('forget');
        }), node('span', automatic ? 'Refreshes at most once a day when used.' : 'Automatic refresh is off.', 'subtle'));
    }
  }

  async function load(mode, automatic) {
    if (busy || !root.isConnected) return;
    if (selected.size && mode !== 'list') {
      status.textContent = 'Uncheck selected tags before changing saved Pages.';
      return;
    }
    busy = true;
    controls.inert = list.inert = true;
    status.textContent = mode === 'scan' ? 'Scanning Buffer drafts…' : 'Loading…';
    update();
    try {
      data = await request({ mode, automatic });
      if (root.isConnected) render();
    } catch (error) {
      status.textContent = error.message;
      if (!data) controls.replaceChildren(button('Retry', () => load('list')));
    } finally {
      busy = false;
      controls.inert = list.inert = false;
      update();
    }
  }
  load('list');
  return { isDirty: () => !!selected.size, isPending: () => false,
    payload: () => save.disabled ? null : selected.size ? { mentions: choices() } : {} };
}
