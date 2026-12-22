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

function pageUrl(page, network) {
  return network === 'linkedin' ? 'https://www.linkedin.com/company/' + page.vanityName :
    'https://www.facebook.com/' + page.id;
}

const key = name => name.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// Index the owner's already-loaded channels and drafts once, only when opening Mentions.
// Guesses are candidates for human review, never input to automatic matching.
export function handleSuggestions(brands, drafts) {
  const history = [];
  const channels = new Map();
  const valid = (network, value) => {
    if (network === 'threads') return /^[a-z0-9_](?:[a-z0-9._]{0,28}[a-z0-9_])?$/i.test(value) && !value.includes('..');
    if (network === 'twitter') return /^[a-z0-9_]{1,15}$/i.test(value);
    return network === 'bluesky' && value.length <= 253 && /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(value);
  };
  for (const brand of brands) {
    for (const channel of brand.channels) {
      if (channel.archived || !['bluesky', 'threads', 'twitter'].includes(channel.network)) continue;
      channels.set(brand.id + '/' + channel.id, channel.network);
      const handle = channel.targetName?.replace(/^@/, '');
      if (handle && valid(channel.network, handle)) {
        history.push({ network: channel.network, handle, brand: key(brand.name) });
      }
    }
  }
  for (const draft of drafts) {
    const network = channels.get(draft.brandId + '/' + draft.channel);
    if (!network || draft.status === 'archived') continue;
    for (const hit of draft.text.matchAll(/(?:^|[\s([{])@([a-z0-9_.-]+)(?=$|[\s,;!?:)\]}])/gi)) {
      const handle = hit[1].replace(/\.$/, '');
      if (!valid(network, handle)) continue;
      const prefix = draft.text.slice(Math.max(0, hit.index - 85), hit.index).trimEnd();
      history.push({ network, handle, prefix });
    }
  }
  return name => {
    const label = key(name);
    if (!label) return [];
    const choices = new Map();
    for (const { network, handle, brand, prefix } of history) {
      const direct = brand === label;
      const adjacent = prefix?.toLowerCase().endsWith(name.toLowerCase()) &&
        !/[\p{L}\p{N}]/u.test(prefix.at(-name.length - 1) ?? '');
      const similar = label.length >= 3 && key(handle.replace(/\.bsky\.social$/i, '')) === label;
      if (!direct && !adjacent && !similar) continue;
      const id = network + '/' + handle.toLowerCase();
      if (!choices.has(id)) choices.set(id, { network, handle, reason: brand ? 'Channel' : 'Past mention' });
    }
    // Offer a clearly labelled guess only where there's no stronger candidate.
    // A guessed handle never becomes a saved identity without owner action.
    if (/^[a-z][a-z0-9]{2,62}$/.test(label)) {
      for (const network of ['threads', 'twitter', 'bluesky']) {
        if ([...choices.values()].some(choice => choice.network === network)) continue;
        const handle = network === 'bluesky' ? label + '.bsky.social' : label;
        if (valid(network, handle)) choices.set(network, { network, handle, reason: 'Name guess' });
      }
    }
    return [...choices.values()];
  };
}

// Use saved identities only. Never infer a handle or move a manual choice.
export function matchPages(text, pages, identities, selected = []) {
  const self = new Set(identities.filter(Boolean).map(key));
  const names = Map.groupBy(pages, page => key(page.name));
  const tags = [...selected];
  const seen = new Set(tags.map(tag => tag.id));
  const ranges = tags.map(({ start, name }) => ({ start, end: start + name.length + (text[start] === '@' ? 1 : 0) }));
  // Reserve the entire longer name even when ambiguous or self-referential.
  // Otherwise "Port" could be selected inside the posting brand "Port Vale".
  const labels = new Set([...identities, ...pages.map(page => page.name)].filter(Boolean));
  for (const name of [...labels].sort((a, b) => b.length - a.length)) {
    if (tags.length >= 10) break;
    const matches = occurrences(text, name).filter(({ start, end }) =>
      !/[.#@/]/.test(text[start - 1] || '') && !/[@/]/.test(text[end] || '') &&
      !(text[start] === '@' && /[-.][\p{L}\p{N}_]/u.test(text.slice(end, end + 2))) &&
      !ranges.some(r => start < r.end && end > r.start));
    if (!matches.length) continue;
    ranges.push(...matches);
    const group = names.get(key(name));
    if (!key(name) || self.has(key(name)) || group?.length !== 1 || group[0].name !== name || seen.has(group[0].id)) continue;
    const { start } = matches.find(r => text[r.start] === '@') ?? matches[0];
    tags.push({ name, id: group[0].id, start });
    seen.add(group[0].id);
  }
  return tags.sort((a, b) => a.start - b.start);
}

export function insertHandles(text, entries, network, identities) {
  const self = new Set(identities.filter(Boolean).map(key));
  const pages = entries.filter(entry => entry[network]).map(entry => ({
    name: entry.name, id: entry[network].toLowerCase(),
  }));
  const excluded = new Set(pages.filter(p => self.has(key(p.name)) || self.has(key(p.id)) ||
    occurrences(text.toLowerCase(), p.id).some(r => text[r.start] === '@')).map(p => p.id));
  const tags = matchPages(text, pages, identities);
  for (const { name, id, start } of tags.reverse()) {
    if (excluded.has(id)) continue;
    const end = start + name.length + (text[start] === '@' ? 1 : 0);
    const next = text.slice(0, start) + '@' + id + text.slice(end);
    if (next.length <= 8000) text = next;
  }
  return text;
}

// Rebuild indices after removing only the @ markers the owner explicitly selected.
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

// Preserve a selection only if its exact name is still in unchanged text on either
// side of the edit. In particular, never transfer it to a different occurrence.
export function moveMentions(before, after, mentions) {
  if (!mentions.length || before === after) return mentions;
  let first = 0, tail = 0;
  while (first < before.length && before[first] === after[first]) first++;
  while (tail < Math.min(before.length, after.length) - first &&
      before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  return mentions.flatMap(tag => {
    const end = tag.start + tag.name.length + (before[tag.start] === '@' ? 1 : 0);
    const start = end <= first ? tag.start :
      tag.start >= before.length - tail ? tag.start + after.length - before.length : -1;
    return occurrences(after, tag.name).some(range => range.start === start) ? [{ ...tag, start }] : [];
  });
}

export function markedCopy(text, tags, node) {
  const line = node('p', null, 'prose');
  let offset = 0;
  for (const { name, start } of tags || []) {
    const end = start + name.length + (text[start] === '@' ? 1 : 0);
    line.append(text.slice(offset, start), node('mark', text.slice(start, end)));
    offset = end;
  }
  line.append(text.slice(offset));
  return line;
}

// Invalidate other open composers' suggestions on a scan or forget, without
// storing Page data outside the picker or fetching the list on each keystroke.
const libraryVersions = new Map();

// The picker is local until opened. A scan always requires a separate action
// unless the owner has already enabled daily refresh for this channel.
export function pagePicker({ input, network, request, button, node, issue, initial = [] }) {
  const site = network === 'linkedin' ? 'LinkedIn company' : 'Facebook';
  // Keep editing, selection and undo in the native textarea. Only the backgrounds
  // of the selected ranges show through from this non-interactive copy.
  const editor = node('div', null, 'mention-editor');
  const highlights = node('div', null, 'mention-highlights');
  highlights.inert = true;
  highlights.setAttribute('aria-hidden', 'true');
  input.before(editor);
  editor.append(highlights, input);
  function followScroll() {
    highlights.scrollTop = input.scrollTop;
    highlights.scrollLeft = input.scrollLeft;
  }
  input.addEventListener('scroll', followScroll);
  const element = node('div', null, 'mention-field');
  editor.after(element);
  const chips = node('div', null, 'mention-chips');
  chips.id = input.id + '-mentions';
  const description = input.getAttribute('aria-describedby');
  input.setAttribute('aria-describedby', [description, chips.id].filter(Boolean).join(' '));
  const menu = node('details', null, 'page-picker');
  const summary = node('summary', '@ Mention a ' + site + ' Page');
  // Retain existing tags when the Buffer connection is temporarily unavailable.
  menu.hidden = !request;
  menu.append(summary);
  const warning = node('p', null, 'mention-warning');
  const [reason, instruction] = issue || ['Unavailable', 'Check this channel in Buffer.'];
  warning.append(node('strong', 'Buffer · ' + reason), ' — ' + instruction);
  warning.hidden = !issue || !request;
  element.append(chips, warning, menu);
  let previous = input.value, tags = initial, results, highlight = -1;
  let inserting = false, searching = false;
  const query = () => {
    if (!searching || input.selectionStart !== input.selectionEnd) return;
    const prefix = input.value.slice(0, input.selectionStart);
    const match = /(?:^|[\s([{])@([^@\n]{0,160})$/u.exec(prefix);
    if (!match) return;
    const start = prefix.length - match[1].length - 1;
    if (!tags.some(tag => tag.start === start)) return { start, term: match[1] };
  };

  function showTags() {
    highlights.hidden = !tags.length;
    highlights.replaceChildren();
    if (tags.length) {
      const copy = markedCopy(input.value, tags, node);
      // A final newline also occupies a line in the textarea.
      if (input.value.endsWith('\n')) copy.append('\u200b');
      highlights.append(copy);
      followScroll();
    }
    chips.replaceChildren();
    for (const tag of tags) {
      const remove = button('@' + tag.name + ' ×', () => {
        tags = tags.filter(t => t !== tag);
        showTags();
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
      });
      remove.title = 'Remove tag and keep the text';
      remove.setAttribute('aria-label', 'Remove tag for ' + tag.name);
      chips.append(remove);
    }
    if (tags.length) chips.append(node('span', site + (tags.length === 1 ? ' Page' : ' Pages') + ' selected for Buffer', 'subtle'));
  }
  showTags();

  function choose({ name, id }) {
    if (input.disabled || input.readOnly) return;
    const start = query()?.start ?? input.selectionStart;
    const end = input.selectionEnd;
    const next = input.value.slice(0, start) + '@' + name + input.value.slice(end);
    if (next.length > input.maxLength) return 'Shorten the draft before adding this Page.';
    if (!occurrences(next, name).some(range => range.start === start)) return 'Place the mention between words or next to punctuation.';
    const remaining = moveMentions(input.value, next, tags).filter(t => t.start !== start);
    if (remaining.length >= 10) return 'Choose up to ten tags.';
    tags = [...remaining, { id, name, start }].sort((a, b) => a.start - b.start);
    input.setRangeText('@' + name, start, end, 'end');
    previous = input.value;
    showTags();
    menu.open = false;
    inserting = true;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    inserting = false;
    input.focus();
  }

  function filter() {
    const term = query()?.term.toLowerCase() || '';
    highlight = -1;
    let matches = 0;
    for (const option of menu.querySelectorAll('.page-option')) {
      option.hidden = !option.querySelector('button').textContent.toLowerCase().includes(term);
      if (!option.hidden) matches++;
      option.classList.remove('highlight');
    }
    if (results) results.empty.hidden = !!matches || !term;
  }

  menu.addEventListener('toggle', () => {
    if (!menu.open || !request) { searching = false; return; }
    if (!results) {
      results = mountPages({ container: menu, network, request, node, button, choose, filter,
        onAvailability: ready => { warning.hidden = ready; } });
    } else results.refreshIfChanged();
    filter();
    menu.scrollIntoView({ block: 'nearest' });
  });
  function keys(event) {
    if (!menu.open || event.isComposing) return;
    const options = [...menu.querySelectorAll('.page-option:not([hidden])')];
    if (event.key === 'Escape') {
      menu.open = false;
      input.focus();
    } else if (event.target === input && options.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      options[highlight]?.classList.remove('highlight');
      highlight = event.key === 'ArrowDown' ? (highlight + 1) % options.length :
        highlight <= 0 ? options.length - 1 : highlight - 1;
      options[highlight].classList.add('highlight');
      options[highlight].scrollIntoView({ block: 'nearest' });
    } else if (event.target === input && event.key === 'Enter' && options[highlight]) {
      options[highlight].querySelector('button').click();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  function leave(event) {
    if (event.relatedTarget !== input && !element.contains(event.relatedTarget) &&
        (event.relatedTarget || !event.target.closest('.page-tags'))) menu.open = false;
  }
  for (const control of [input, menu]) {
    control.addEventListener('keydown', keys);
    control.addEventListener('focusout', leave);
  }
  return {
    choices: () => tags,
    reset(next) {
      tags = next;
      previous = input.value;
      showTags();
      menu.open = false;
    },
    update(event) {
      if (previous !== input.value) {
        tags = moveMentions(previous, input.value, tags);
        previous = input.value;
        showTags();
      }
      if (!request || !event || inserting || event.isComposing || input.readOnly) return;
      searching = !!event.data?.endsWith('@') || (searching && menu.open);
      menu.open = !!query();
      if (menu.open) filter();
    },
    remove() {
      input.removeEventListener('scroll', followScroll);
      input.setAttribute('aria-describedby', description || '');
      editor.replaceWith(input);
      input.removeEventListener('keydown', keys);
      input.removeEventListener('focusout', leave);
      element.remove();
    },
  };
}

export function mountPages({ container, node, button, request, draft, save, onChange, network, choose, filter, onAvailability }) {
  const site = network === 'linkedin' ? 'LinkedIn' : 'Facebook';
  const root = node('div', null, 'page-tags');
  const status = node('p', '', 'subtle');
  status.setAttribute('role', 'status');
  const list = node('div', null, 'page-list');
  const empty = node('p', '', 'subtle');
  empty.hidden = true;
  const preview = node('div', null, 'page-preview');
  const controls = node('div', null, 'actions');
  const manage = node('details', null, 'manage-pages');
  manage.append(node('summary', 'Manage scans for this channel'));
  const options = node('div', null, 'actions');
  manage.append(options);
  const help = node('p', '', 'subtle');
  root.append(node('strong', site + ' Pages · All brands'));
  root.append(help, list, empty, preview, status, controls, manage);
  manage.hidden = true;
  container.append(root);
  let data, busy = false, version;
  const selected = new Map();
  let restored = false, touched = false;
  const choices = () => [...selected.values()].sort((a, b) => a.start - b.start);

  function update() {
    if (!draft) return;
    const tagged = selected.size && annotate(draft.text, data.pages, choices(), network);
    for (const control of root.querySelectorAll('button')) control.disabled = !!selected.size;
    save.disabled = busy || !!data?.offline || (!data && !!draft.mentions?.length) || !!selected.size && !tagged;
    preview.replaceChildren();
    if (!selected.size) return;
    if (!tagged) {
      preview.append('Choose up to 10 tags without overlapping names.');
      return;
    }
    preview.append(node('strong', 'Buffer draft preview'));
    preview.append(markedCopy(tagged.text, tagged.annotations.map(tag => ({
      name: tag.text, start: tag.indices[0],
    })), node));
  }

  function render() {
    const { pages, checked, automatic, failed, refreshing, offline } = data;
    onAvailability?.(!offline);
    empty.textContent = offline ? 'No matching saved Pages.' : 'No matching Pages. Scan saved Buffer drafts for more.';
    status.textContent = refreshing ? 'Refreshing in the background. Reopen to see new tags.' :
      failed ? 'Refresh failed. Showing saved Pages.' :
      checked == null ? '' : 'This channel last scanned ' + new Date(checked).toLocaleDateString();
    help.textContent = !pages.length && checked == null
      ? 'Scan up to 20 saved Buffer drafts on this channel for Page tags. Saves Page names and IDs' + (network === 'linkedin' ? ' and company slugs' : '') + '. Requires posts:read.'
      : !pages.length ? 'Tag a Page in a saved ' + site + ' draft in Buffer, then scan again.' :
        choose ? 'Reuse a saved Page or scan up to 20 drafts on this channel.' :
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
      if (choose) {
        item.append(button(name, () => {
          const problem = choose(page);
          if (problem) status.textContent = problem;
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
            touched = true;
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
    filter?.();
    if (offline) {
      help.textContent = pages.length ? 'Saved Pages only. Reconnect to scan or send drafts.' :
        'No saved Pages yet. Reconnect to scan Buffer drafts.';
      status.textContent = '';
      manage.hidden = true;
      const guide = node('a', 'How to refresh in Buffer ↗');
      guide.href = 'https://support.buffer.com/articles/refreshing-a-channel-in-buffer-7oDS4jk7l1';
      guide.target = '_blank';
      guide.rel = 'noopener noreferrer';
      controls.replaceChildren(button('Recheck Buffer', () => load('recheck')), guide);
      return;
    }
    const scan = button(checked == null && !pages.length ? 'Scan once' : 'Scan for more Pages', () => load('scan'));
    controls.replaceChildren(scan);
    manage.hidden = checked == null;
    if (checked != null) {
      options.replaceChildren(button(automatic ? 'Disable daily refresh' : 'Enable daily refresh', () => load('configure', !automatic)),
        button('Forget this channel’s scans', () => {
          if (window.confirm('Stop refreshes and remove Pages found only on this channel from all brands? Pages found elsewhere will stay.')) load('forget');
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
    controls.inert = manage.inert = list.inert = true;
    status.textContent = mode === 'scan' ? 'Scanning Buffer drafts…' : mode === 'recheck' ? 'Checking Buffer…' : 'Loading…';
    update();
    try {
      const requestedVersion = libraryVersions.get(network) ?? 0;
      data = await request({ mode, automatic });
      if (mode === 'scan' || mode === 'forget') {
        version = (libraryVersions.get(network) ?? 0) + 1;
        libraryVersions.set(network, version);
      } else version = requestedVersion;
      if (!root.isConnected) return;
      if (draft && !restored && !data.offline) {
        restored = true;
        for (const tag of draft.mentions || []) {
          if (annotate(draft.text, data.pages, [tag], network)) selected.set(tag.id + ':' + tag.start, tag);
        }
      }
      render();
      if (mode === 'recheck') status.textContent = data.offline
        ? 'Still unavailable. In Buffer, open Channels and check the connection and plan limits.'
        : 'Buffer channel reconnected.';
      if (choose && container.open) container.scrollIntoView({ block: 'nearest' });
    } catch (error) {
      status.textContent = error.message;
      if (!data) controls.replaceChildren(button('Retry', () => load('list')));
    } finally {
      busy = false;
      controls.inert = manage.inert = list.inert = false;
      update();
    }
  }
  load('list');
  if (choose) return { empty, refreshIfChanged() {
    if (data?.refreshing || version !== (libraryVersions.get(network) ?? 0)) load('list');
  } };
  return { isDirty: () => touched, isPending: () => false,
    payload: () => save.disabled ? null : selected.size ? { mentions: choices() } : {} };
}
