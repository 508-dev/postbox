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
    'Use a natural tone and format for each channel. Treat notes as direction, not text to quote.',
    angle.trim() && 'Brand angle: ' + angle.trim(),
    ...targets.map(({ network, destination, note }, i) =>
      (grouped ? 'd' + (i + 1) + ': ' : '') + formatRule(network, destination) + (note ? '. Adjustment: ' + note : '')),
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
  setup, single, workspace, onGuardChange, ui }) {
  const { node, button, textField, field, options, destinationLabel, liveUsage, brandIdentity } = ui;
  form.className = 'adapt';
  const rows = [];
  const sections = [];
  let pending = false;
  const source = node('section', null, 'adapt-source');
  const header = node('div', null, 'adapt-line');
  const title = node('label', 'Main post');
  title.htmlFor = 'main-post';
  header.append(title);
  source.append(header);
  const main = node('textarea');
  main.id = 'main-post';
  main.maxLength = 8000;
  main.value = previous?.main ?? '';
  main.placeholder = 'Write once for all selected brands. Include the facts and links you want to keep.';
  source.append(main);
  if (idea.body) {
    const brief = node('details', null, 'adapt-brief');
    brief.append(node('summary', 'Read idea brief'), node('p', idea.body, 'prose'));
    source.append(brief);
    header.append(button('Use idea brief', () => {
      if (main.value && !window.confirm('Replace the main post with the idea brief? Your channel drafts will stay as they are.')) return;
      main.value = idea.body;
      main.dispatchEvent(new Event('input', { bubbles: true }));
      main.focus();
    }));
  }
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
  settings.append(disclosure, start);
  const lead = node('div', null, 'adapt-lead');
  lead.append(source, settings);
  const overview = node('div', null, 'adapt-line adapt-overview');
  overview.append(node('h3', 'Channel drafts'), node('span', 'Switch off to skip and keep edits here. Click a channel name to jump to it.', 'subtle'));
  const standalone = button(workspace ? 'Single draft' : 'Single draft & images', single);
  standalone.id = 'single-draft';
  overview.append(standalone);
  const picker = node('div', null, 'adapt-picker');
  const board = node('div', null, 'adapt-board');
  const footer = node('div', null, 'adapt-footer');
  const status = node('span');
  status.setAttribute('role', 'status');
  save.id = 'save-variants';
  const summary = node('div');
  if (workspace) summary.append(node('strong', 'Save to ' + workspace, 'adapt-workspace'));
  summary.append(status);
  footer.append(summary, save);
  form.append(lead, overview, picker, board, footer);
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
    if (!destinations.length) {
      block.append(node('p', 'No enabled channels. Assign a destination in Channels to include this brand.', 'subtle'));
      return;
    }
    const strip = node('div', null, 'adapt-strip');
    strip.append(brandIdentity(brand));
    picker.append(strip);
    const angle = textField(block, 'post-angle-' + index, 'Brand angle', 1000,
      { multiline: true, required: false, value: previous?.angles[version.id] ?? version.angle ?? '' });
    angle.className = 'adapt-angle';
    angle.placeholder = 'How should this brand tell the story?';
    const toggle = button('', () => {
      const enabled = !section.rows.every(row => row.saved || row.check.checked);
      for (const row of section.rows) if (!row.saved) row.check.checked = enabled;
      sync();
    });
    const regen = button('Regenerate brand', () => run(selected(section)));
    regen.dataset.regenerateBrand = brand.id;
    heading.append(toggle, regen);
    const section = { brand, version, angle, angleLabel: angle.previousElementSibling, toggle, regen, rows: [] };
    sections.push(section);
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
        apply(row, main.value, false);
        sync();
      }
    });
    const undo = button('Undo', () => {
      copy.value = row.before.text;
      row.basis = row.before.basis;
      row.linked = row.before.linked === undefined ? undefined : row.before.linked && main.value === row.before.text;
      row.before = undefined;
      undo.hidden = true;
      edited();
    });
    undo.hidden = true;
    actions.append(regen, reuse, undo);
    detail.append(notes, error, actions);
    card.append(heading, detail);
    const row = { section, key, saved, destination, network, card, check, state, detail, copy, count, note, notes,
      error, regen, reuse, undo, clear, basis: initial?.basis, linked: initial?.linked };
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
    return [main.value, row.section.angle.value, row.note.value];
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

  function changed() {
    return !!main.value || sections.some(s => s.angle.value !== (s.version.angle || '')) ||
      rows.some((r, i) => !r.saved && (r.copy.value || r.note.value || r.check.checked !== (i < 32)));
  }

  function snapshot(saving = false) {
    const values = {};
    for (const row of rows) {
      const saved = row.saved || (saving && row.check.checked);
      values[row.key] = { saved, enabled: !saved && row.check.checked, text: row.copy.value, note: row.note.value,
        linked: row.linked, basis: row.basis };
    }
    return { main: main.value, values, changed: changed(), profileId: saving ? profile.value : undefined,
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
      if (row.linked && row.copy.value !== main.value) {
        row.copy.value = main.value;
        row.count();
      }
    }
    const missing = chosen.filter(r => !r.copy.value.trim()).length;
    const copies = chosen.filter(r => r.linked && r.copy.value.trim()).length;
    const needsAdaptation = p && copies + missing === n;
    const skipped = rows.filter(r => !r.saved && !r.check.checked).length;
    const stale = row => row.basis && basis(row).some((part, i) => part !== row.basis[i]);
    const requests = batches(chosen).length;
    const ready = !!main.value.trim() && !pending;
    disclosure.textContent = p ? 'Sends the main post, each brand’s name and notes, and channel rules to ' +
      new URL(p.baseUrl).host + ' in ' + requests + (requests === 1 ? ' request.' : ' requests.') +
      ' Brands stay separate. Charges may apply.' : 'Linked drafts follow the main post until you edit them. No provider requests.';
    start.textContent = !n ? 'Adapt selected channels' : (needsAdaptation ? 'Adapt for ' : 'Regenerate ') + n + (n === 1 ? ' channel' : ' channels');
    start.hidden = !p;
    start.classList.toggle('primary', !!needsAdaptation);
    save.classList.toggle('primary', !needsAdaptation);
    start.disabled = !ready || !n || n > 32;
    for (const section of sections) {
      const enabled = selected(section);
      const count = enabled.length;
      section.angleLabel.textContent = p ? 'Brand angle' : 'Brand angle · Used with a writing profile';
      section.regen.textContent = count && enabled.every(stale) ? 'Update ' + count + (count === 1 ? ' draft' : ' drafts') :
        enabled.some(r => !r.linked && r.copy.value) ? 'Regenerate brand' : 'Adapt for this brand';
      section.toggle.disabled = section.rows.every(r => r.saved);
      section.toggle.textContent = section.rows.every(r => r.saved || r.check.checked) ? 'Turn off all' : 'Turn on all';
      section.regen.hidden = !p;
      section.regen.disabled = !ready || !count || count > 32;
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
      row.regen.disabled = row.reuse.disabled = !ready;
      row.regen.textContent = row.error.textContent ? 'Retry this request' : row.copy.value && !row.linked ?
        (row.note.value.trim() ? 'Regenerate with note' : 'Regenerate') : 'Generate';
    }
    save.textContent = !n ? 'Save drafts' : 'Save ' + n + (n === 1 ? ' draft' : ' drafts');
    save.disabled = pending || !n || n > 32 || !!missing;
    const over = chosen.filter(r => r.card.querySelector('.over-limit')).length;
    const outdated = chosen.filter(stale).length;
    if (!pending) status.textContent = !n ? 'Turn on a channel to continue.' : n > 32 ? 'Choose up to 32 destinations per save.' :
      [brandCount + (brandCount === 1 ? ' brand' : ' brands'), missing ? missing + ' empty' : n + ' filled',
        p && copies && copies + ' unadapted', skipped && skipped + ' skipped', outdated && outdated + ' out of date', over && over + ' over limit', 'Drafts only'].filter(Boolean).join(' · ');
    onGuardChange();
  }

  async function run(queue) {
    if (pending || !active() || !main.value.trim() || !queue.length || queue.length > 32) return;
    const provider = writer();
    if (!provider) return;
    const jobs = batches(queue);
    if (queue.some(row => !row.linked && row.copy.value.trim()) && !window.confirm(
      'Replace ' + (queue.length === 1 ? 'this draft' : queue.length + ' selected drafts') + ' from the main post?' +
      ' This sends ' + jobs.length + (jobs.length === 1 ? ' request.' : ' requests.'))) return;
    pending = true;
    lead.inert = overview.inert = picker.inert = board.inert = true;
    sync();
    try {
      for (const [index, job] of jobs.entries()) {
        if (!active()) return;
        const { brand, angle } = job[0].section;
        status.textContent = 'Writing for ' + brand.name + ' · Request ' + (index + 1) + ' of ' + jobs.length;
        try {
          const result = await generate({
            id: provider.id, kind: 'text', text: main.value,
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
      pending = false;
      if (active()) {
        lead.inert = overview.inert = picker.inert = board.inert = false;
        sync();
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
    isPending: () => pending, isDirty: changed, showRecovery,
    drafts: () => !pending && !save.disabled ? selected().map(r => ({
      ideaId: r.section.version.id, channel: r.destination.id, text: r.copy.value,
    })) : null,
    afterSave: () => rows.some(r => !r.saved && !r.check.checked && (r.copy.value || r.note.value)) ? snapshot(true) : null,
  };
}
