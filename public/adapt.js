import { ctaGuidance } from './social-copy.js';

// Only offer a unique close match. Abbreviations and shared prefixes need a human.
function normalized(value) {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]/gu, '');
}

function closeName(a, b) {
  if (Math.min(a.length, b.length) < 7 || Math.abs(a.length - b.length) > 1) return false;
  if (a.length > b.length) return closeName(b, a);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.length !== b.length ? a.slice(i) === b.slice(i + 1) :
    a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

export function suggestBrand(name, brands) {
  const label = normalized(name);
  if (!label) return;
  const names = brands.map(brand => ({ brand, key: normalized(brand.name) }));
  const exact = names.filter(item => item.key === label);
  const candidates = exact.length ? exact : names.filter(item => closeName(label, item.key));
  if (candidates.length === 1) return candidates[0].brand;
}

function formatRule(network, destination) {
  const { limit, unit, maxBytes } = destination;
  return [network, limit && ('max ' + limit + ' ' + unit), maxBytes && ('max ' + maxBytes + ' UTF-8 bytes')]
    .filter(Boolean).join(', ');
}

// Never include another brand's notes, credentials, remote IDs or sibling draft text.
export function adaptationPrompt(brand, angle, targets) {
  const grouped = targets.length > 1;
  return [
    'Adapt the main post in the voice of ' + brand + '. Preserve facts, dates and links. Do not invent details.',
    'Write plain text for each channel. Adapt the call to action only if requested or present. Each adjustment overrides the default for that channel alone. Treat notes as direction, not text to quote.',
    angle.trim() && 'Brand angle: ' + angle.trim(),
    ...targets.map(({ network, destination, note }, i) =>
      (grouped ? 'd' + (i + 1) + ': ' : '') + [
        formatRule(network, destination) + '.', ctaGuidance(destination), note && 'Adjustment: ' + note,
      ].filter(Boolean).join(' ')),
    grouped ? 'Return exactly one JSON object with these keys and finished post strings. No markdown. ' +
      JSON.stringify(Object.fromEntries(targets.map((_, i) => ['d' + (i + 1), 'post copy']))) :
      'Return only the finished post as plain text.',
  ].filter(Boolean).join('\n');
}

export function readCopies(text, count) {
  const valid = value => typeof value === 'string' && value.trim() && value.length <= 8000 && !value.includes('\0');
  if (count === 1) return [valid(text) ? text.trim() : null];
  let data;
  try {
    data = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
  } catch { /* Missing copies stay editable and can be retried individually. */ }
  return Array.from({ length: count }, (_, i) => {
    const value = data?.['d' + (i + 1)];
    return valid(value) ? value.trim() : null;
  });
}

function batches(rows) {
  const jobs = [];
  for (const row of rows) {
    let job = jobs.at(-1);
    if (!job || job[0].section !== row.section || job.length === 3) {
      job = [];
      jobs.push(job);
    }
    job.push(row);
  }
  return jobs;
}

export function mountAdaptation({ form, save, idea, groups, previous, profiles, networkName, active, generate,
  setup, single, workspace, saveIdea, chooseChannels, onGuardChange, ui }) {
  const { node, button, textField, field, options, destinationLabel, liveUsage, brandIdentity } = ui;
  form.className = 'adapt';
  const rows = [];
  const sections = [];
  let pending = false;
  let saving = false;
  const original = node('details', null, 'original-idea');
  original.open = previous?.editing ?? false;
  original.append(node('summary', 'Edit idea'),
    node('p', 'The title and brief are shared across these brands. Existing channel drafts stay unchanged.', 'subtle'));
  const ideaTitle = textField(original, 'edit-idea-title', 'Title', 160, { value: previous?.title ?? idea.title });
  const brief = textField(original, 'edit-idea-brief', 'Brief', 8000,
    { multiline: true, required: false, value: previous?.brief ?? idea.body ?? '' });
  ideaTitle.addEventListener('keydown', event => { if (event.key === 'Enter') event.preventDefault(); });
  if (saveIdea) form.append(original);
  else if (idea.body) {
    const read = node('details', null, 'adapt-brief');
    read.append(node('summary', 'Read idea brief'), node('p', idea.body, 'prose'));
    form.append(read);
  }
  const source = node('section', null, 'adapt-source');
  const header = node('div', null, 'adapt-line');
  const title = node('label', 'Shared main post');
  title.htmlFor = 'main-post';
  header.append(title);
  source.append(header);
  const main = node('textarea');
  main.id = 'main-post';
  main.maxLength = 8000;
  main.value = previous?.main ?? idea.mainPost ?? '';
  main.placeholder = 'Write once for all selected brands. Include the facts and links you want to keep.';
  source.append(main);
  const useBrief = button('Use idea brief', () => {
    if (main.value && !window.confirm('Replace the shared main post with the brief? Brand posts will stay as they are.')) return;
    main.value = brief.value;
    main.dispatchEvent(new Event('input', { bubbles: true }));
    main.focus();
  });
  header.append(useBrief);
  const settings = node('section', null, 'adapt-settings');
  const profile = field(settings, 'adapt-profile', workspace ? 'Local writing profile' : 'Writing profile', node('select'));
  if (workspace) settings.append(node('p', profiles.length ?
    'Generation uses this instance’s profile. Drafts save to ' + workspace + '.' :
    'Drafts save to ' + workspace + '. Add a writing profile in your local workspace for automatic adaptation.', 'subtle'));
  options(profile, [...profiles.map(p => [p.id, p.name + ' · ' + p.textModel]), ['', 'Manual copies']]);
  // Preserve an explicit manual selection on partial save. Setup can select the newly added profile.
  if (previous?.profileId !== undefined) {
    profile.value = profiles.some(p => p.id === previous.profileId) ? previous.profileId : '';
  }
  const writer = () => profiles.find(p => p.id === profile.value);
  if (setup && !profiles.length) {
    settings.append(node('p', 'Connect a text model to adapt the main post to each brand and channel.', 'subtle'),
      button('Set up writing & images', () => setup(snapshot())));
  }
  const disclosure = node('p', '', 'subtle');
  const start = button('', () => run(selected()), 'primary');
  start.id = 'adapt-preview';
  settings.append(disclosure);
  const lead = node('div', null, 'adapt-lead');
  lead.append(source, settings);
  const brandHeader = node('div', null, 'adapt-line adapt-overview');
  const brandGrid = node('div', null, 'adapt-grid brand-posts');
  const generateAll = button('', () => writePosts(includedBrands()));
  generateAll.id = 'generate-brand-posts';
  settings.append(generateAll);
  const directions = node('p', '', 'subtle brand-directions');
  brandHeader.append(node('h3', 'Brand posts'), directions);
  const channelInfo = node('span', '', 'subtle');
  const overview = node('div', null, 'adapt-line adapt-overview');
  overview.append(node('h3', 'Channel drafts'), channelInfo);
  const standalone = button(workspace ? 'Single draft' : 'Single draft & images', single);
  standalone.id = 'single-draft';
  overview.append(standalone, start);
  const picker = node('div', null, 'adapt-picker');
  const board = node('div', null, 'adapt-board');
  const footer = node('div', null, 'adapt-footer');
  const status = node('span');
  status.setAttribute('role', 'status');
  save.id = 'save-variants';
  const summary = node('div');
  if (workspace) summary.append(node('strong', 'Save to ' + workspace, 'adapt-workspace'));
  summary.append(status);
  const commit = button('Save idea', async () => {
    if (pending || !active() || !ideaTitle.value.trim()) return;
    const edit = ideaEdit();
    if (!edit) return;
    saving = true;
    setPending(true);
    feedback.textContent = '';
    try {
      await saveIdea(edit);
      if (!active()) return;
      ideaTitle.value = idea.title;
      for (const s of sections) s.angle.value = s.version.angle || '';
      feedback.textContent = 'Idea saved';
    } catch (error) {
      feedback.textContent = error.message || 'Could not save the idea.';
    } finally {
      saving = false;
      if (active()) setPending(false);
    }
  });
  commit.id = 'save-idea';
  const feedback = node('span', '', 'idea-feedback');
  feedback.setAttribute('role', 'status');
  footer.append(summary, feedback);
  if (saveIdea) footer.append(commit);
  footer.append(save);
  form.append(lead, brandHeader, brandGrid, overview, picker, board, footer);
  form.addEventListener('input', () => { feedback.textContent = ''; });
  const hasChannels = groups.some(group => group.destinations.length);
  save.hidden = overview.hidden = picker.hidden = !hasChannels;
  standalone.hidden = !groups[0].destinations.length;
  if (previous?.message) form.prepend(node('p', previous.message + ' Your skipped drafts are still here.', 'notice'));

  function selected(section) {
    return rows.filter(r => (!section || section === r.section) && r.check.checked && !r.saved);
  }

  function addSection(group, index) {
    const { brand, idea: version, destinations } = group;
    const block = node('section', null, 'adapt-brand');
    block.dataset.brand = brand.id;
    const heading = node('div', null, 'adapt-line');
    heading.append(brandIdentity(brand));
    board.append(block);
    block.append(heading);
    const panel = node('section', null, 'brand-post');
    const tools = node('div', null, 'adapt-line');
    const generatePost = button('Generate', () => writePosts([section]));
    generatePost.dataset.generatePost = brand.id;
    tools.append(brandIdentity(brand), generatePost);
    panel.append(tools);
    const angle = textField(panel, 'post-angle-' + index, 'Brand angle', 1000,
      { multiline: true, required: false, value: previous?.angles[version.id] ?? version.angle ?? '' });
    angle.className = 'adapt-angle';
    angle.placeholder = 'How should this brand tell the story?';
    const post = textField(panel, 'brand-post-' + index, 'Main post for ' + brand.name, 8000,
      { multiline: true, required: false, value: previous?.posts[version.id] ?? version.brandPost ?? '' });
    post.placeholder = 'Leave blank to use the shared main post.';
    const postStatus = node('p', '', 'subtle');
    postStatus.setAttribute('role', 'status');
    panel.append(postStatus);
    brandGrid.append(panel);
    const toggle = button('', () => {
      const enabled = !section.rows.every(row => row.saved || row.check.checked);
      for (const row of section.rows) if (!row.saved) row.check.checked = enabled;
      sync();
    });
    const regen = button('Regenerate brand', () => run(selected(section)));
    regen.dataset.regenerateBrand = brand.id;
    heading.append(toggle, regen);
    const section = { brand, version, angle, post, basis: previous?.postBasis?.[version.id], generatePost, postStatus, toggle, regen, rows: [] };
    sections.push(section);
    post.addEventListener('input', () => { section.basis = null; postStatus.textContent = ''; });
    if (!destinations.length) {
      block.hidden = true;
      panel.append(node('p', 'No enabled channels yet.', 'subtle'));
      if (chooseChannels) panel.append(button('Choose channels', () => {
        if (!pending && active()) chooseChannels(brand.id, { ...snapshot(), profileId: profile.value });
      }));
      return;
    }
    const strip = node('div', null, 'adapt-strip');
    strip.append(brandIdentity(brand));
    picker.append(strip);
    const grid = node('div', null, 'adapt-grid');
    block.append(grid);
    for (const destination of destinations) {
      const row = addCard(section, destination);
      rows.push(row);
      section.rows.push(row);
      grid.append(row.card);
      const pick = row.check.cloneNode();
      pick.setAttribute('aria-label', 'Select ' + brand.name + ' · ' + destinationLabel(destination));
      pick.addEventListener('input', () => { row.check.checked = pick.checked; });
      row.pick = pick;
      const chip = node('div', null, 'adapt-choice adapt-chip');
      const repeated = destinations.some(d => d.network === destination.network && d.id !== destination.id);
      const jump = button(repeated ? destinationLabel(destination) : row.network, () => {
        row.card.scrollIntoView({ block: 'center' });
        (row.check.checked ? row.copy : row.card).focus({ preventScroll: true });
      });
      jump.title = 'Go to ' + destinationLabel(destination);
      chip.append(pick, jump);
      if (row.saved) jump.textContent += ' · Saved';
      strip.append(chip);
    }
  }

  function addCard(section, destination) {
    const key = section.version.id + '/' + destination.id;
    const initial = previous?.values[key];
    const saved = initial?.saved || false;
    const card = node('section', null, 'adapt-card');
    const heading = node('div', null, 'adapt-line');
    card.tabIndex = -1;
    const network = networkName(destination);
    const check = node('input');
    check.type = 'checkbox';
    check.setAttribute('role', 'switch');
    check.setAttribute('aria-label', 'Include ' + section.brand.name + ' · ' + destinationLabel(destination));
    check.checked = initial?.enabled ?? rows.length < 32;
    check.disabled = saved;
    const label = node('label', null, 'adapt-choice');
    label.append(check, node('strong', network));
    const state = node('span', '', 'subtle');
    label.append(state);
    heading.append(label, brandIdentity(section.brand));
    const detail = node('div', null, 'adapt-content');
    const caption = destinationLabel(destination).split(' · ').filter(s => s !== network).join(' · ') || network;
    const copy = textField(detail, 'variant-' + rows.length, caption, 8000,
      { multiline: true, required: false, value: initial?.text || '' });
    copy.placeholder = 'Draft for ' + network + '…';
    const count = liveUsage(detail, copy, () => destination);
    const notes = node('div', null, 'adapt-note');
    const note = textField(notes, 'adjust-' + rows.length, 'Note for each generation', 300,
      { required: false, value: initial?.note || '' });
    note.placeholder = 'Optional, e.g. skip hashtags';
    const clear = button('Clear', () => {
      note.value = '';
      note.focus();
      sync();
    });
    clear.setAttribute('aria-label', 'Clear note for ' + section.brand.name + ' · ' + network);
    notes.append(clear);
    note.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) event.preventDefault();
    });
    const error = node('p', '', 'error');
    const actions = node('div', null, 'actions');
    const regen = button('Regenerate', () => run([row]));
    regen.dataset.regenerateChannel = destination.id;
    const reuse = button('Copy main post', () => {
      if (!copy.value || window.confirm('Replace this draft with the main post?')) {
        apply(row, sourceText(section), false);
        sync();
      }
    });
    const undo = button('Undo', () => {
      copy.value = row.before.text;
      row.basis = row.before.basis;
      row.linked = row.before.linked === undefined ? undefined : row.before.linked && sourceText(section) === row.before.text;
      row.before = undefined;
      undo.hidden = true;
      edited();
    });
    undo.hidden = !initial?.before;
    if (initial?.before) undo.textContent = initial.undoLabel;
    actions.append(regen, reuse, undo);
    detail.append(notes, error, actions);
    card.append(heading, detail);
    const row = { section, key, saved, destination, network, card, check, state, detail, copy, count, note, notes,
      error, regen, reuse, undo, clear, before: initial?.before, basis: initial?.basis, linked: initial?.linked };
    function edited() {
      error.textContent = '';
      count();
      sync();
    }
    copy.addEventListener('input', () => {
      row.linked = false;
      row.basis = undefined;
      undo.hidden = true;
      row.before = undefined;
      error.textContent = '';
    });
    return row;
  }

  function basis(row) {
    return [sourceText(row.section), row.section.angle.value, row.note.value];
  }

  function apply(row, value, generated = true) {
    row.before = { text: row.copy.value, basis: row.basis, linked: row.linked };
    row.basis = generated ? basis(row) : undefined;
    row.linked = !generated;
    row.undo.textContent = generated ? 'Undo generation' : 'Undo copy';
    row.undo.hidden = false;
    row.copy.value = value;
    row.error.textContent = '';
    row.count();
  }

  function sourceText(section) {
    return section.post.value.trim() ? section.post.value : main.value;
  }

  function ideaChanged() {
    return ideaTitle.value !== idea.title || brief.value !== (idea.body ?? '') || main.value !== (idea.mainPost ?? '') ||
      sections.some(s => s.angle.value !== (s.version.angle || '') || s.post.value !== (s.version.brandPost || ''));
  }

  function ideaEdit() {
    if (!saveIdea || !ideaChanged()) return;
    return { ideaRevision: idea.ideaRevision, title: ideaTitle.value, body: brief.value, mainPost: main.value,
      versions: sections.map(s => ({ id: s.version.id, angle: s.angle.value, brandPost: s.post.value })) };
  }

  function changed() {
    return ideaChanged() || rows.some((r, i) => !r.saved && ((!r.linked && r.copy.value) || r.note.value ||
      r.check.checked !== (i < 32) || (r.linked && r.copy.value !== sourceText(r.section))));
  }

  function includedBrands() {
    return sections.filter(s => !s.rows.length || selected(s).length);
  }

  function postBasis(section) {
    return [ideaTitle.value, main.value.trim() ? main.value : brief.value, section.angle.value];
  }

  function setPending(value) {
    pending = value;
    original.inert = lead.inert = brandHeader.inert = brandGrid.inert = overview.inert = picker.inert = board.inert = value;
    sync();
  }

  async function writePosts(targets) {
    const provider = writer();
    if (!active() || pending || !provider || !targets.length || !ideaTitle.value.trim()) return;
    if (targets.some(s => s.post.value.trim()) && !window.confirm(
      'Replace the main posts for ' + targets.map(s => s.brand.name).join(', ') + '? Channel edits will stay in place.')) return;
    setPending(true);
    feedback.textContent = '';
    try {
      for (const section of targets) {
        if (!active()) return;
        const { brand, post, postStatus } = section;
        const [title, text, angle] = postBasis(section);
        status.textContent = 'Writing for ' + brand.name + '…';
        postStatus.textContent = '';
        try {
          const result = await generate({ id: provider.id, kind: 'text', text,
            prompt: ['Write one standalone social post for ' + brand.name + ' about ' + title + '.',
              'Preserve facts, dates, links and any named call to action target for later channel adaptation. Do not invent details. Return only the plain text post.',
              angle.trim() && 'Use this brand angle as direction, without quoting it: ' + angle.trim()].filter(Boolean).join('\n') });
          if (!active()) return;
          const [copy] = readCopies(result.text, 1);
          if (!copy) throw new Error('No usable post returned. Try this brand again.');
          post.value = copy;
          section.basis = postBasis(section);
        } catch (error) {
          section.basis = null;
          postStatus.textContent = error.message || 'Could not generate this post.';
        }
      }
    } finally {
      if (active()) {
        setPending(false);
        if (targets.length > 1) brandHeader.scrollIntoView({ block: 'start' });
      }
    }
  }

  function snapshot(saving = false) {
    const values = {};
    for (const row of rows) {
      const saved = row.saved || (saving && row.check.checked);
      values[row.key] = { saved, enabled: !saved && row.check.checked, text: row.copy.value, note: row.note.value,
        linked: row.linked, basis: row.basis, before: row.before, undoLabel: row.undo.textContent };
    }
    return { main: main.value, title: ideaTitle.value, brief: brief.value, editing: original.open,
      postBasis: Object.fromEntries(sections.map(s => [s.version.id, s.basis])),
      posts: Object.fromEntries(sections.map(s => [s.version.id, s.post.value])),
      values, changed: changed(), profileId: saving ? profile.value : undefined,
      angles: Object.fromEntries(sections.map(s => [s.version.id, s.angle.value])) };
  }

  function sync() {
    const chosen = selected();
    const n = chosen.length;
    const brandCount = new Set(chosen.map(r => r.section)).size;
    const p = writer();
    for (const row of chosen) {
      // Untouched cards start blank with a profile. Manual copies stay linked across profile changes.
      if (!p && row.linked === undefined) row.linked = true;
      if (row.linked && row.copy.value !== sourceText(row.section)) {
        row.copy.value = sourceText(row.section);
        row.count();
      }
    }
    const missing = chosen.filter(r => !r.copy.value.trim()).length;
    const copies = chosen.filter(r => r.linked && r.copy.value.trim()).length;
    const needsAdaptation = p && copies + missing === n;
    const skipped = rows.filter(r => !r.saved && !r.check.checked).length;
    const stale = row => row.basis && basis(row).some((part, i) => part !== row.basis[i]);
    const requests = batches(chosen).length;
    const valid = !!ideaTitle.value.trim();
    const ready = !pending && chosen.every(row => sourceText(row.section).trim());
    const included = includedBrands();
    useBrief.hidden = !brief.value.trim();
    commit.disabled = pending || !valid || !ideaChanged();
    generateAll.hidden = !p;
    generateAll.disabled = pending || !valid || !included.length;
    generateAll.textContent = (included.some(s => s.post.value.trim()) ? 'Regenerate ' : 'Generate ') +
      included.length + (included.length === 1 ? ' brand post' : ' brand posts');
    directions.textContent = 'Channel drafts use the brand post when filled, otherwise the shared post.' +
      (saveIdea ? '' : ' Changes here last only until you close the composer.');
    disclosure.textContent = p ? 'Uses the title, ' + (main.value.trim() ? 'shared post' : 'brief') +
      ' and each brand’s own angle. One request per brand to ' + new URL(p.baseUrl).host + '. Charges may apply.' :
      'Linked drafts follow the main post until you edit them. Angles guide generation with a writing profile.';
    channelInfo.textContent = (p ? 'Adapts posts with channel rules and notes in ' +
      requests + (requests === 1 ? ' request. ' : ' requests. ') : '') + 'Switch off a channel to skip it and keep edits.';
    start.textContent = !n ? 'Adapt selected channels' : (needsAdaptation ? 'Adapt for ' : 'Regenerate ') + n + (n === 1 ? ' channel' : ' channels');
    start.hidden = !p || !hasChannels;
    generateAll.classList.toggle('primary', !ready || !hasChannels);
    start.classList.toggle('primary', !!needsAdaptation && ready);
    save.classList.toggle('primary', !needsAdaptation && !missing && !!n);
    start.disabled = !ready || !n || n > 32;
    for (const section of sections) {
      const enabled = selected(section);
      const count = enabled.length;
      const sectionReady = !pending && !!sourceText(section).trim();
      section.generatePost.hidden = !p;
      section.generatePost.disabled = pending || !valid;
      section.generatePost.textContent = section.post.value.trim() ? 'Regenerate' : 'Generate';
      if (section.basis) section.postStatus.textContent = section.basis.some((part, i) => part !== postBasis(section)[i])
        ? 'Source changed. Review this post or regenerate.' : '';
      section.regen.textContent = count && enabled.every(stale) ? 'Update ' + count + (count === 1 ? ' draft' : ' drafts') :
        enabled.some(r => !r.linked && r.copy.value) ? 'Regenerate brand' : 'Adapt for this brand';
      section.toggle.disabled = section.rows.every(r => r.saved);
      section.toggle.textContent = section.rows.every(r => r.saved || r.check.checked) ? 'Turn off all' : 'Turn on all';
      section.regen.hidden = !p;
      section.regen.disabled = !sectionReady || !count || count > 32;
    }
    for (const row of rows) {
      row.pick.checked = row.check.checked;
      row.clear.hidden = !row.note.value;
      row.state.textContent = row.saved ? 'Saved' : !row.check.checked ? 'Skipped' :
        stale(row) ? 'Out of date' : !row.linked ? '' : p ? 'Copy of main post' : 'Linked';
      row.state.classList.toggle('outdated', !!stale(row) && row.check.checked);
      row.pick.parentElement.classList.toggle('is-skipped', !row.check.checked);
      row.detail.inert = !row.check.checked;
      row.card.classList.toggle('is-skipped', !row.check.checked);
      row.notes.hidden = row.regen.hidden = !p;
      row.regen.disabled = row.reuse.disabled = pending || !sourceText(row.section).trim();
      row.regen.textContent = row.error.textContent ? 'Retry this request' : row.copy.value && !row.linked ?
        (row.note.value.trim() ? 'Regenerate with note' : 'Regenerate') : 'Generate';
    }
    save.textContent = !n ? 'Save drafts' : 'Save ' + n + (n === 1 ? ' draft' : ' drafts');
    save.disabled = pending || !valid || !n || n > 32 || !!missing;
    const over = chosen.filter(r => r.card.querySelector('.over-limit')).length;
    const outdated = chosen.filter(stale).length;
    if (!pending) status.textContent = !valid ? 'Give your idea a title.' : !hasChannels ? 'Choose channels to create drafts. Your edits will stay here.' : !n ? 'Turn on a channel to continue.' : n > 32 ? 'Choose up to 32 destinations per save.' :
      [brandCount + (brandCount === 1 ? ' brand' : ' brands'), missing ? missing + ' empty' : n + ' filled',
        p && copies && copies + ' unadapted', skipped && skipped + ' skipped', outdated && outdated + ' out of date', over && over + ' over limit', ideaEdit() ? 'Also saves idea edits' : 'Drafts only'].filter(Boolean).join(' · ');
    onGuardChange();
  }

  async function run(queue) {
    if (pending || !active() || !queue.every(r => sourceText(r.section).trim()) || !queue.length || queue.length > 32) return;
    const provider = writer();
    if (!provider) return;
    const jobs = batches(queue);
    if (queue.some(row => !row.linked && row.copy.value.trim()) && !window.confirm(
      'Replace ' + (queue.length === 1 ? 'this draft' : queue.length + ' selected drafts') + ' from the main post?' +
      ' This sends ' + jobs.length + (jobs.length === 1 ? ' request.' : ' requests.'))) return;
    setPending(true);
    try {
      for (const [index, job] of jobs.entries()) {
        if (!active()) return;
        const { brand, angle } = job[0].section;
        status.textContent = 'Writing for ' + brand.name + ' · Request ' + (index + 1) + ' of ' + jobs.length;
        try {
          const result = await generate({
            id: provider.id, kind: 'text', text: sourceText(job[0].section),
            prompt: adaptationPrompt(brand.name, angle.value, job.map(r => ({
              network: r.network, destination: r.destination, note: r.note.value.trim(),
            }))),
          });
          if (!active()) return;
          const copies = readCopies(result.text, job.length);
          job.forEach((row, i) => {
            if (copies[i]) apply(row, copies[i]);
            else row.error.textContent = 'No usable draft returned. Retry this channel or edit it here.';
          });
          sync();
        } catch (cause) {
          if (!active()) return;
          for (const row of job) row.error.textContent = cause.message || 'Could not adapt this draft.';
        }
      }
    } finally {
      if (active()) {
        setPending(false);
        if (queue.length > 1) queue[0].card.scrollIntoView({ block: 'center' });
      }
    }
  }

  function showRecovery(message) {
    const recovery = node('section', null, 'adapt adapt-recovery');
    const summary = node('p', message + ' ' + workspace +
      ' no longer supports batch saves. Copy your skipped drafts and notes before closing.', 'notice');
    summary.setAttribute('role', 'status');
    recovery.append(summary);
    const grid = node('div', null, 'adapt-grid');
    function showText(parent, label, value) {
      if (!value) return;
      const caption = node('label', label);
      const text = node('textarea');
      text.readOnly = true;
      text.value = value;
      caption.append(text);
      parent.append(caption);
    }
    for (const row of rows) {
      const card = node('section', null, 'adapt-card');
      const saved = row.saved || row.check.checked;
      card.append(brandIdentity(row.section.brand), node('h3', destinationLabel(row.destination)),
        node('strong', saved ? 'Saved' : 'Skipped'));
      showText(card, 'Draft copy', row.copy.value);
      if (!saved) {
        showText(card, 'Generation note', row.note.value);
        showText(card, 'Brand angle', row.section.angle.value);
        showText(card, 'Brand post', row.section.post.value);
      }
      grid.append(card);
    }
    recovery.append(grid);
    showText(recovery, 'Main post', main.value);
    form.replaceWith(recovery);
    summary.tabIndex = -1;
    summary.focus();
  }

  groups.forEach(addSection);
  form.addEventListener('input', sync);
  form.addEventListener('change', sync);
  sync();
  return {
    isPending: () => pending, isSaving: () => saving, isDirty: changed, showRecovery, ideaEdit,
    drafts: () => !pending && !save.disabled ? selected().map(r => ({
      ideaId: r.section.version.id, channel: r.destination.id, text: r.copy.value,
    })) : null,
    afterSave: () => rows.some(r => !r.saved && !r.check.checked && (r.copy.value || r.note.value)) ? snapshot(true) : null,
  };
}
