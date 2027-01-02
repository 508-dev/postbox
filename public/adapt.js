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

// Feedback stays in the review dialog. Only an accepted result reaches the form.
async function reviewCopy({ input, field, label, source, prompt, first, provider, generate, node, button }) {
  const review = node('dialog', null, 'rewrite-review');
  const heading = node('h2', 'Review ' + field);
  heading.id = input.id + '-review';
  review.setAttribute('aria-labelledby', heading.id);
  const versions = node('div', null, 'rewrite-versions');
  const original = node('section');
  original.append(node('strong', label), node('p', source, 'prose'));
  const proposed = node('section');
  const suggestion = node('p', 'Give feedback below to try a revision.', 'prose');
  suggestion.setAttribute('role', 'status');
  proposed.append(node('strong', first || 'Revision'), suggestion);
  versions.append(original, proposed);
  const comment = node('label', 'What should change?');
  const note = node('textarea');
  note.maxLength = 500;
  note.placeholder = 'Try a shorter opening and keep the last line.';
  note.id = 'revision-feedback';
  comment.htmlFor = note.id;
  const actions = node('div', null, 'actions');
  const error = node('p', '', 'error');
  error.setAttribute('role', 'alert');
  const keep = button('', () => review.close());
  const accept = button('Use suggestion', () => review.close('use'), 'primary');
  const revise = button('Revise with feedback', () => write(false));
  actions.append(keep, revise, accept);
  review.append(heading, versions, comment, note, error, actions);
  input.form.append(review);
  const controller = new AbortController();
  let copy, busy = false;
  function sync() {
    keep.textContent = busy ? 'Stop generating' : input.value.trim() ? 'Keep original' : 'Discard';
    accept.hidden = !copy || busy;
    note.disabled = busy;
    revise.disabled = busy || !note.value.trim();
    revise.classList.toggle('primary', !copy);
  }
  async function write(initial) {
    if (busy || (!initial && !note.value.trim())) return;
    busy = true;
    sync();
    error.textContent = '';
    suggestion.textContent = 'Writing a suggestion…';
    try {
      const result = await generate({ id: provider.id, kind: 'text', text: copy ?? source,
        prompt: initial ? prompt : prompt + '\nRevise the current version using this feedback. Preserve unrelated details.\n' + note.value.trim(),
      }, controller.signal);
      if (!review.open) return;
      const [value] = readCopies(result.text, 1);
      if (!value) throw new Error('No usable suggestion returned. Try again.');
      copy = value;
      note.value = '';
    } catch (cause) {
      if (!controller.signal.aborted) error.textContent = cause.message || 'Could not get a suggestion.';
    } finally {
      busy = false;
      suggestion.textContent = copy || 'Your original is unchanged.';
      sync();
    }
  }
  note.addEventListener('input', event => { event.stopPropagation(); sync(); });
  try {
    sync();
    const closed = new Promise(resolve => review.addEventListener('close', resolve, { once: true }));
    review.showModal();
    if (first) void write(true);
    else note.focus();
    await closed;
    if (review.returnValue === 'use') return copy;
  } finally {
    controller.abort();
    review.remove();
  }
}

// Brand guidance belongs only to single-brand post generation. Never include channel edits.
export function rewriteTools({ input, title, brief, guidance, writer, generate, active, setPending, node, button }) {
  const field = guidance ? 'main post' : brief ? 'shared main post' : 'idea brief';
  const tools = node('div', null, 'rewrite-tools');
  const tidy = button('Tidy', () => request(true));
  const fresh = button('', () => request(false));
  const revise = button('Revise…', () => request(null));
  revise.id = input.id + '-revise';
  const hint = node('span', '', 'subtle');
  const status = node('span', '', 'rewrite-status');
  status.setAttribute('role', 'status');
  tidy.id = input.id + '-tidy';
  fresh.id = input.id + '-generate';
  tidy.title = 'Fix grammar and improve flow while keeping your voice';
  tools.append(tidy, fresh, revise, hint, status);
  input.parentElement.append(tools);

  function sync(busy = false) {
    const provider = writer();
    tools.hidden = !provider;
    if (!provider) return;
    const filled = !!input.value.trim();
    const fromBrief = !filled && !!brief?.value.trim();
    tidy.disabled = busy || !filled;
    fresh.disabled = busy || (!filled && !fromBrief && !title.value.trim());
    fresh.textContent = filled ? 'Regenerate' : fromBrief ? 'Generate from brief' : 'Generate from title';
    revise.hidden = !filled;
    revise.disabled = busy;
    hint.textContent = filled ? 'Preview changes before applying.' : fromBrief ? 'Uses the title and brief.' : '';
  }

  async function request(polish) {
    const provider = writer();
    if (!active() || !provider || tools.closest('[inert]')) return;
    const original = input.value;
    const text = original.trim() ? original : brief?.value || '';
    const prompt = [
      polish === null ? 'Revise this ' + field + '.' : polish ? 'Tidy the ' + field + '. Fix grammar and flow. Keep the voice, structure and meaning.' :
        'Write a fresh ' + field + ' with a different opening and structure. Keep the intent.',
      guidance ? (polish ? 'Preserve the existing perspective.' : guidance()) :
      brief ? 'Keep this post suitable for later adaptation across brands. Preserve any named call to action target.' :
        'Keep this as planning notes. Do not turn it into a finished post or add a call to action.',
      'Preserve facts, dates, names and URLs. Return only the revised text without a title.',
      title.value.trim() && 'Idea title: ' + title.value.trim(),
    ].filter(Boolean).join('\n');
    setPending(true);
    status.textContent = '';
    try {
      const copy = await reviewCopy({ input, field, provider, generate, node, button, prompt,
        first: polish === null ? null : polish ? 'Tidied version' : 'New version',
        label: original.trim() ? 'Original' : text ? 'Brief' : 'Title', source: text || title.value });
      if (!copy || !active() || input.value !== original) return;
      input.value = copy;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    } catch (error) {
      status.textContent = error.message || 'Could not rewrite this ' + field + '.';
    } finally {
      if (active()) {
        setPending(false);
        (polish === null ? revise : polish ? tidy : fresh).focus({ preventScroll: true });
      }
    }
  }
  return sync;
}

export function mountAdaptation({ form, save, idea, groups, hasDisabledBrands = false, previous, profiles, networkName, active, generate, pagePreference,
  setup, single, workspace, saveIdea, chooseChannels, onGuardChange, existing, openDraft, statusLabel, saveDraft, ui }) {
  const { node, button, textField, field, options, destinationLabel, liveUsage, brandIdentity } = ui;
  form.className = 'adapt';
  const solo = groups.length === 1 && !hasDisabledBrands;
  // Older ideas can have two saved texts. Edit the effective source in place,
  // keeping the original shared text available without silently overwriting it.
  const override = () => solo && !!idea.brandPost?.trim();
  const savedMain = () => (override() ? idea.brandPost : idea.mainPost) ?? '';
  const rows = [];
  let defaults = 0;
  const sections = [];
  let pending = false;
  let batch;
  let saving = false;
  const original = node('details', null, 'original-idea');
  original.open = previous?.editing ?? false;
  original.append(node('summary', 'Edit idea'),
    node('p', solo ? 'Editing the idea leaves saved channel drafts unchanged.' : 'The title and brief are shared across these brands. Existing channel drafts stay unchanged.', 'subtle'));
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
  const title = node('label', solo ? 'Main post for ' + groups[0].brand.name : 'Shared main post');
  title.htmlFor = 'main-post';
  header.append(title);
  source.append(header);
  const main = node('textarea');
  main.id = 'main-post';
  main.maxLength = 8000;
  main.value = previous?.main ?? savedMain();
  main.placeholder = solo ? 'Write your post here, then adapt it for each channel.' : 'Write once for all selected brands. Include the facts and links you want to keep.';
  source.append(main);
  const useBrief = button('Use idea brief', () => {
    if (main.value && !window.confirm(solo ? 'Replace the main post with the brief?' : 'Replace the shared main post with the brief? Brand posts will stay as they are.')) return;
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
  const rewrite = { writer, title: ideaTitle, active, generate, setPending, node, button };
  const syncMain = rewriteTools({ ...rewrite, input: main, brief,
    guidance: solo ? () => postPrompt(sections[0]) : undefined });
  if (override() && idea.mainPost?.trim()) {
    const saved = node('details', null, 'saved-source');
    saved.append(node('summary', 'Original shared post'), node('p', idea.mainPost, 'prose'),
      node('p', 'Clear the brand version and save to use this original again.', 'subtle'));
    source.append(saved);
  }
  const syncBrief = saveIdea ? rewriteTools({ ...rewrite, input: brief }) : null;
  if (setup && !profiles.length) {
    settings.append(node('p', 'Connect a text model to adapt your post for each channel.', 'subtle'),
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
  if (!solo) settings.append(generateAll);
  const preference = profiles.length && pagePreference ? pagePreference(settings) : null;
  const directions = node('p', '', 'subtle brand-directions');
  brandHeader.append(node('h3', 'Brand posts'), directions);
  const channelInfo = node('span', '', 'subtle');
  const overview = node('div', null, 'adapt-line adapt-overview');
  overview.append(node('h3', 'Channel drafts'), channelInfo);
  const standalone = button(workspace || !setup ? 'Single draft' : 'Single draft & images', single);
  standalone.id = 'single-draft';
  overview.append(standalone, start);
  const picker = node('div', null, 'adapt-picker');
  const board = node('div', null, 'adapt-board');
  const footer = node('div', null, 'adapt-footer');
  const stop = button('Stop generating', () => batch?.abort());
  stop.hidden = true;
  stop.title = 'Skip remaining requests and ignore the current result. The provider may still charge for work in progress.';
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
      if (solo && !override()) {
        main.value = savedMain();
        source.querySelector('.saved-source')?.remove();
      }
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
  const failedPosts = () => includedBrands().filter(s => s.failed);
  const failedDrafts = () => selected().filter(r => r.failed);
  const retryPosts = button('', () => writePosts(failedPosts()));
  const retryDrafts = button('', () => run(failedDrafts(), true));
  footer.append(summary, feedback, stop, retryPosts, retryDrafts);
  if (saveIdea) footer.append(commit);
  footer.append(save);
  form.append(lead);
  if (!solo) form.append(brandHeader, brandGrid);
  form.append(overview, picker, board, footer);
  form.addEventListener('input', () => { feedback.textContent = ''; });
  const hasChannels = groups.some(group => group.destinations.length);
  save.hidden = overview.hidden = picker.hidden = !hasChannels;
  standalone.hidden = !groups[0].destinations.length;
  if (previous?.message) form.prepend(node('p', previous.message +
    (previous.partial ? ' Finish the remaining channels here. Saved drafts are in the queue.' : ' Your skipped drafts are still here.'), 'notice'));

  const readyToSave = row => !row.saved && row.check.checked && !row.failed && !!row.copy.value.trim();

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
    if (!solo) block.append(heading);
    const panel = solo ? settings : node('section', null, 'brand-post');
    const tools = node('div', null, 'adapt-line');
    const generatePost = button('Generate', () => writePosts([section], true));
    const revise = button('Revise…', () => reviseItem(section));
    const progress = node('span', '', 'generation-state');
    const error = node('div', null, 'error generation-error');
    generatePost.dataset.generatePost = brand.id;
    tools.append(brandIdentity(brand), progress, revise, generatePost);
    if (!solo) panel.append(tools);
    const guidance = solo ? node('details', null, 'writing-guidance') : panel;
    if (solo) {
      guidance.append(node('summary', 'Writing guidance'));
      settings.insertBefore(guidance, disclosure);
    }
    const angle = textField(guidance, 'post-angle-' + index, 'Brand angle', 1000,
      { multiline: true, required: false, value: previous?.angles?.[version.id] ?? version.angle ?? '' });
    angle.className = 'adapt-angle';
    angle.placeholder = 'How should this brand tell the story?';
    if (solo) guidance.open = previous?.guidanceOpen ?? !!angle.value.trim();
    const post = solo ? main : textField(panel, 'brand-post-' + index, 'Main post for ' + brand.name, 8000,
      { multiline: true, required: false, value: previous?.posts?.[version.id] ?? version.brandPost ?? '' });
    if (!solo) post.placeholder = 'Leave blank to use the shared main post.';
    const postStatus = node('p', '', 'subtle');
    postStatus.setAttribute('role', 'status');
    if (!solo) {
      panel.append(postStatus, error);
      brandGrid.append(panel);
    }
    const toggle = button('', () => {
      const enabled = !section.rows.every(row => row.saved || row.check.checked);
      for (const row of section.rows) if (!row.saved) row.check.checked = enabled;
      sync();
    });
    const regen = button('Regenerate brand', () => run(selected(section)));
    regen.dataset.regenerateBrand = brand.id;
    if (!solo) heading.append(toggle, regen);
    const section = { brand, version, angle, post, basis: previous?.postBasis?.[version.id], generatePost, postStatus, toggle, regen, revise, progress, error, rows: [] };
    sections.push(section);
    post.addEventListener('input', () => { section.basis = null; postStatus.textContent = ''; });
    if (!destinations.length) {
      block.hidden = true;
      panel.append(node('p', 'No enabled channels yet.', 'subtle'));
      if (chooseChannels) {
        section.connect = button('Choose channels', () => {
          if (!pending && active()) chooseChannels(brand.id, { ...snapshot(), profileId: profile.value });
        });
        panel.append(section.connect);
      }
      return;
    }
    const strip = node('div', null, 'adapt-strip');
    if (!solo) strip.append(brandIdentity(brand));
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
      if (row.saved || row.hasDraft) jump.textContent += ' · Saved';
      strip.append(chip);
    }
    if (solo && destinations.length > 1) strip.append(toggle);
    if (solo && destinations.length === 1) picker.hidden = true;
  }

  const savedLinks = new Map();
  function addCard(section, destination) {
    const key = section.version.id + '/' + destination.id;
    const attached = existing.get(key) || [];
    const retained = previous?.values?.[key];
    // Only restore a saved card over fresh server data when the user was editing it.
    const initial = retained?.saved && !retained.editing && attached.length ? undefined : retained;
    const saved = initial?.saved ?? !!attached.length;
    const draft = initial?.editing ?? attached[0];
    const card = node('section', null, 'adapt-card');
    const heading = node('div', null, 'adapt-line');
    card.tabIndex = -1;
    const network = networkName(destination);
    const check = node('input');
    check.type = 'checkbox';
    check.setAttribute('role', 'switch');
    check.setAttribute('aria-label', 'Include ' + section.brand.name + ' · ' + destinationLabel(destination));
    const hasDraft = !!attached.length;
    const defaultOn = !hasDraft && defaults++ < 32;
    check.checked = initial?.enabled ?? defaultOn;
    check.disabled = saved;
    const label = node('label', null, 'adapt-choice');
    label.append(check, node('strong', network));
    const state = node('span', '', 'subtle');
    label.append(state);
    const progress = node('span', '', 'generation-state');
    heading.append(label, progress, brandIdentity(section.brand));
    const detail = node('div', null, 'adapt-content');
    const caption = destinationLabel(destination).split(' · ').filter(s => s !== network).join(' · ') || network;
    const copy = textField(detail, 'variant-' + rows.length, caption, 8000,
      { multiline: true, required: false, value: initial?.text ?? attached[0]?.text ?? '' });
    copy.placeholder = 'Draft for ' + network + '…';
    const count = liveUsage(detail, copy, () => destination, initial ? initial.mentions : draft?.mentions);
    if (saved && draft?.status === 'buffer_draft') {
      const help = node('p', 'Already sent to Buffer. Edit it in ', 'subtle buffer-edit-hint');
      const link = node('a', 'Buffer drafts ↗');
      link.href = 'https://publish.buffer.com/';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      help.append(link, ' or start a separate draft here.');
      detail.append(help);
    }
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
    const error = node('div', null, 'error generation-error');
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
      count.reset(row.before.mentions);
      row.basis = row.before.basis;
      row.linked = row.before.linked === undefined ? undefined : row.before.linked && sourceText(section) === row.before.text;
      row.before = undefined;
      undo.hidden = true;
      edited();
    });
    undo.hidden = saved || !initial?.before;
    if (!undo.hidden) undo.textContent = initial.undoLabel;
    const revise = button('Revise…', () => reviseItem(row));
    actions.append(revise, regen, reuse, undo);
    detail.append(notes, error, actions);
    card.append(heading, detail);
    const row = { section, key, saved, draft, hasDraft, defaultOn, destination, network, card, check, state, detail, copy, count, note, notes,
      error, regen, revise, progress, reuse, undo, clear, before: initial?.before, basis: initial?.basis, linked: initial?.linked };
    if (attached.length) {
      const links = node('div', null, 'actions saved-drafts');
      for (const [index, draft] of attached.entries()) {
        const label = statusLabel(draft) + (index ? ' · ' + draft.text.slice(0, 48) : '');
        const link = button(!index && draft.status === 'draft' ? 'Open draft' : 'Open draft · ' + label, () => openDraft(draft.id), 'saved-draft-link');
        savedLinks.set(draft.id, { link, index });
        links.append(link);
      }
      if (saved) {
        row.open = links.firstChild;
        row.commit = button('Save changes', () => saveEdits([row]), 'primary');
        row.cancel = button('Cancel edits', () => {
          copy.value = row.draft.text;
          count.reset(row.draft.mentions);
          count();
          row.error.replaceChildren();
          row.before = undefined;
          undo.hidden = true;
          sync();
          copy.focus();
        });
        links.prepend(row.commit, row.cancel);
        const another = button('Create another draft', () => {
          row.saved = false;
          row.linked = false;
          row.basis = row.before = undefined;
          row.check.disabled = row.pick.disabled = false;
          row.check.checked = true;
          undo.hidden = true;
          detail.querySelector('.buffer-edit-hint')?.remove();
          another.remove();
          sync();
          copy.focus();
        });
        row.another = another;
        links.append(another);
      }
      card.append(links);
    }
    if (initial?.failure) showFailure(row, initial.failure);
    function edited() {
      resetFailure(row);
      count();
      sync();
    }
    copy.addEventListener('input', () => {
      row.linked = false;
      row.basis = undefined;
      undo.hidden = true;
      row.before = undefined;
      resetFailure(row);
    });
    return row;
  }

  function basis(row) {
    return [sourceText(row.section), row.section.angle.value, row.note.value];
  }

  function apply(row, value, generated = true, pages) {
    row.before = { text: row.copy.value, mentions: row.count.mentions(), basis: row.basis, linked: row.linked };
    row.basis = generated ? basis(row) : undefined;
    row.linked = !generated;
    row.undo.textContent = generated ? 'Undo generation' : 'Undo copy';
    row.undo.hidden = false;
    if (generated) row.count.generated(value, pages, !!preference?.box.checked);
    else {
      row.copy.value = value;
      row.count();
    }
    resetFailure(row);
  }

  function sourceText(section) {
    if (solo) return override() && !main.value.trim() ? idea.mainPost ?? '' : main.value;
    return section.post.value.trim() ? section.post.value : main.value;
  }

  function ideaChanged() {
    return ideaTitle.value !== idea.title || brief.value !== (idea.body ?? '') || main.value !== savedMain() ||
      sections.some(s => s.angle.value !== (s.version.angle || '') || (!solo && s.post.value !== (s.version.brandPost || '')));
  }

  function ideaEdit() {
    if (!saveIdea || !ideaChanged()) return;
    return { ideaRevision: idea.ideaRevision, title: ideaTitle.value, body: brief.value, mainPost: override() ? idea.mainPost ?? '' : main.value,
      versions: sections.map(s => ({ id: s.version.id, angle: s.angle.value, brandPost: solo && !override() ? '' : s.post.value })) };
  }

  function editedDraft(row) {
    return row.saved && row.draft?.allowedActions.includes('edit') &&
      (row.copy.value !== row.draft.text || JSON.stringify(row.count.mentions()) !== JSON.stringify(row.draft.mentions));
  }

  // Reuse the versioned edit action for each saved card. A conflict leaves that
  // card and the rest of the unsaved work in place. Never retry an edit as a create.
  async function saveEdits(edits = rows.filter(editedDraft)) {
    if (!active() || pending || !edits.length || edits.some(r => !editedDraft(r) || !r.copy.value.trim())) return;
    const resets = edits.filter(r => r.draft.status !== 'draft');
    if (resets.length && !window.confirm('Return ' + resets.map(r => r.section.brand.name + ' · ' + r.network).join(', ') +
        ' to draft? Saving clears any approval and scheduled time.')) return;
    saving = true;
    setPending(true);
    feedback.textContent = 'Saving changes…';
    try {
      for (const row of edits) {
        if (!active()) return;
        row.error.replaceChildren();
        try {
          row.draft = await saveDraft(row.draft, { text: row.copy.value, mentions: row.count.mentions() });
          row.open.textContent = 'Open draft';
          row.undo.hidden = true;
          row.before = undefined;
        } catch (error) {
          row.error.textContent = error.message || 'Could not confirm this edit. Check the draft before retrying.';
          feedback.textContent = 'Review the unsaved changes.';
          row.card.scrollIntoView({ block: 'center' });
          return;
        }
      }
      feedback.textContent = edits.length === 1 ? 'Draft updated' : edits.length + ' drafts updated';
    } finally {
      saving = false;
      if (active()) setPending(false);
    }
  }

  function changed() {
    return ideaChanged() || rows.some(editedDraft) || rows.some(r => !r.saved && ((!r.linked && r.copy.value) || r.note.value ||
      r.check.checked !== r.defaultOn || (r.linked && r.copy.value !== sourceText(r.section))));
  }

  function includedBrands() {
    return sections.filter(s => !s.rows.length || selected(s).length);
  }

  function postBasis(section) {
    return [ideaTitle.value, main.value.trim() ? main.value : brief.value, section.angle.value];
  }

  function setPending(value, controller) {
    pending = value;
    batch = controller;
    stop.hidden = !batch;
    profile.disabled = standalone.disabled = value;
    original.inert = lead.inert = brandHeader.inert = brandGrid.inert = overview.inert = picker.inert = board.inert = value && !batch;
    form.dataset.busy = String(value);
    sync();
  }

  function sourceKey(item) {
    return item.section ? [...basis(item), item.copy.value, item.linked, JSON.stringify(item.count.mentions())] :
      [...postBasis(item), item.post.value];
  }

  function matches(item, key) {
    return sourceKey(item).every((part, i) => part === key[i]);
  }

  function resetFailure(item) {
    item.error.replaceChildren();
    item.failed = null;
    item.failure = null;
  }

  function failed(item, message, provider, began) {
    const duration = ((performance.now() - began) / 1000).toFixed(1);
    showFailure(item, { message, info: provider.name + ' · ' + provider.textModel + ' · ' + duration + 's' });
  }

  function showFailure(item, failure) {
    const { message, info } = failure;
    item.failed = sourceKey(item);
    item.failure = failure;
    const details = node('details');
    details.append(node('summary', 'Details'), node('span', info));
    item.error.replaceChildren(node('span', message), details);
  }

  function postPrompt(s) {
    return ['Write one standalone social post for ' + s.brand.name + ' about ' + ideaTitle.value + '.',
      'Preserve facts, dates, links and any named call to action target for later channel adaptation. Do not invent details. Return only the plain text post.',
      'Speak as this brand. For a follow request about yourself, say “follow us” or “follow me”. If introducing another brand, use its supplied name where relevant.',
      s.angle.value.trim() && 'Use this brand angle as direction, without quoting it: ' + s.angle.value.trim()].filter(Boolean).join('\n');
  }

  function channelPrompt(job) {
    const { brand, angle } = job[0].section;
    return adaptationPrompt(brand.name, angle.value, job.map(r => ({
      network: r.network, destination: r.destination, note: r.note.value.trim(),
    })));
  }

  async function reviseItem(item) {
    const provider = writer();
    const input = item.copy ?? item.post;
    if (!active() || pending || !provider || !input.value.trim()) return;
    const before = input.value;
    setPending(true);
    try {
      const copy = await reviewCopy({ input, label: 'Original', source: before,
        field: item.section ? item.section.brand.name + ' · ' + item.network : item.brand.name,
        prompt: item.section ? channelPrompt([item]) : postPrompt(item), provider, generate, node, button });
      if (!active() || !copy || input.value !== before) return;
      const pages = item.section && preference?.box.checked ? await item.count.loadPages() : undefined;
      if (!active() || input.value !== before) return;
      resetFailure(item);
      if (item.section) {
        const oldBasis = item.basis;
        apply(item, copy, true, pages);
        // Feedback edits the visible version, so preserve any stale-source warning.
        item.basis = oldBasis;
      } else {
        item.post.value = copy;
      }
    } finally {
      if (active()) {
        setPending(false);
        item.revise.focus({ preventScroll: true });
      }
    }
  }

  function writePosts(targets, individual = false) {
    if (!ideaTitle.value.trim() || pending || !targets.length) return;
    if (targets.some(s => s.post.value.trim()) && !window.confirm(
      'Replace the main posts for ' + targets.map(s => s.brand.name).join(', ') + '? Channel edits will stay in place.')) return;
    return runJobs(targets.map(s => [s]), individual);
  }

  function run(queue, retry = false) {
    if (pending || !active() || !queue.every(r => sourceText(r.section).trim()) || !queue.length || queue.length > 32) return;
    if (queue.some(row => !row.linked && row.copy.value.trim()) && !window.confirm(
      'Replace ' + (queue.length === 1 ? 'this draft' : queue.length + ' selected drafts') + ' from the main post?')) return;
    return runJobs(retry ? queue.map(row => [row]) : batches(queue));
  }

  async function runJobs(jobs, individual = false) {
    const provider = writer();
    if (!active() || pending || !provider) return;
    const controller = new AbortController();
    const running = () => active() && !controller.signal.aborted;
    const items = jobs.flat();
    const cache = new Map();
    const snapshots = new Map(items.map(item => [item, sourceKey(item)]));
    const unchanged = item => matches(item, snapshots.get(item)) &&
      (item.section ? item.check.checked : individual || includedBrands().includes(item));
    let done = 0, skipped = 0, errors = 0;
    function skip(item) {
      skipped++;
      item.progress.textContent = 'Skipped';
    }
    function progress(brand) {
      status.textContent = [done + ' of ' + items.length + ' ready', errors && errors + ' failed',
        skipped && skipped + ' skipped', 'Writing for ' + brand].filter(Boolean).join(' · ');
    }
    for (const item of items) item.progress.textContent = 'Waiting';
    feedback.textContent = '';
    setPending(true, controller);
    try {
      for (const targets of jobs) {
        if (!running()) return;
        const job = targets.filter(item => {
          if (unchanged(item)) return true;
          skip(item);
          return false;
        });
        if (!job.length) continue;
        const first = job[0];
        const section = first.section ?? first;
        progress(section.brand.name);
        const began = performance.now();
        for (const item of job) {
          item.progress.textContent = 'Writing…';
        }
        const matches = job.map(item => item.section && preference?.box.checked ? item.count.loadPages(cache) : undefined);
        let copies, reason;
        try {
          const result = await generate({
            id: provider.id, kind: 'text',
            text: first.section ? sourceText(section) : postBasis(section)[1],
            prompt: first.section ? channelPrompt(job) : postPrompt(section),
          }, controller.signal);
          copies = readCopies(result.text, job.length);
          reason = job.length > 1 ? 'The model omitted this draft or returned an invalid batch. Retry this channel on its own.' :
            'The model returned empty, oversized or invalid copy. Shorten the input or try another model.';
        } catch (cause) {
          reason = cause.status ? cause.message : 'Could not reach Postbox. Check your connection and try again.';
        }
        const pages = await Promise.all(matches);
        if (!running()) return;
        job.forEach((item, index) => {
          if (!unchanged(item)) return skip(item);
          const copy = copies?.[index];
          if (!copy) {
            failed(item, reason, provider, began);
            item.progress.textContent = 'Failed';
            errors++;
            return;
          }
          resetFailure(item);
          if (item.section) apply(item, copy, true, pages[index]);
          else {
            item.post.value = copy;
            item.basis = postBasis(item);
          }
          item.progress.textContent = 'Ready';
          done++;
        });
        sync();
      }
    } finally {
      if (active()) {
        for (const item of items) item.progress.textContent = '';
        setPending(false);
        if (controller.signal.aborted) feedback.textContent = 'Stopped. Completed work kept.';
        else if (skipped) feedback.textContent = 'Kept your edits. Regenerate when ready.';
      }
    }
  }

  function snapshot(saving = false) {
    const values = {};
    for (const row of rows) {
      const saved = row.saved || (saving && readyToSave(row));
      values[row.key] = { saved, mentions: row.count.mentions(), editing: editedDraft(row) ? row.draft : undefined,
        failure: row.failure, enabled: !saved && row.check.checked, text: row.copy.value, note: row.note.value,
        linked: row.linked, basis: row.basis, before: row.before, undoLabel: row.undo.textContent };
    }
    return { guidanceOpen: form.querySelector('.writing-guidance')?.open,
      partial: selected().some(r => !readyToSave(r)), main: saving && solo && saveIdea ? savedMain() : main.value,
      title: ideaTitle.value, brief: brief.value, editing: original.open,
      postBasis: Object.fromEntries(sections.map(s => [s.version.id, s.basis])),
      posts: Object.fromEntries(sections.map(s => [s.version.id, s.post.value])),
      values, changed: changed(), profileId: saving ? profile.value : undefined,
      angles: Object.fromEntries(sections.map(s => [s.version.id, s.angle.value])) };
  }

  function sync() {
    for (const item of [...sections, ...rows]) {
      if (item.failed && !matches(item, item.failed)) resetFailure(item);
      item.revise.hidden = !writer() || !(item.copy ?? item.post).value.trim();
      item.revise.disabled = pending;
    }
    syncMain(pending);
    syncBrief?.(pending);
    const chosen = selected();
    const n = chosen.length;
    const brandCount = new Set(chosen.map(r => r.section)).size;
    const p = writer();
    if (preference) {
      preference.group.hidden = !p;
      preference.box.disabled = pending;
    }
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
    if (override() && idea.mainPost?.trim()) {
      main.placeholder = 'The original shared post will be used. Type here to replace it.';
    }
    const valid = !!ideaTitle.value.trim();
    const ready = !pending && chosen.every(row => sourceText(row.section).trim());
    const included = includedBrands();
    for (const [control, failed, noun] of [[retryPosts, failedPosts(), 'brand'], [retryDrafts, failedDrafts(), 'channel']]) {
      control.hidden = !p || pending || !failed.length;
      control.disabled = control === retryPosts ? !valid : failed.length > 32;
      control.textContent = 'Retry ' + failed.length + ' failed ' + noun + (failed.length === 1 ? '' : 's');
    }
    useBrief.hidden = !brief.value.trim();
    commit.disabled = pending || !valid || !ideaChanged();
    generateAll.hidden = !p;
    generateAll.disabled = pending || !valid || !included.length;
    generateAll.textContent = (included.some(s => s.post.value.trim()) ? 'Regenerate ' : 'Generate ') +
      included.length + (included.length === 1 ? ' brand post' : ' brand posts');
    directions.textContent = 'Channel drafts use the brand post when filled, otherwise the shared post.' +
      (saveIdea ? '' : ' Changes here last only until you close the composer.');
    disclosure.textContent = solo
      ? (p ? 'Generation and channel adaptation use your brand angle.' : 'Linked drafts follow the main post until you edit them.') +
        (saveIdea ? '' : ' Changes to the main post and guidance last until you close the editor.')
      : p ? 'Uses the title, ' + (main.value.trim() ? 'shared post' : 'brief') +
      ' and each brand’s own angle.' :
      'Linked drafts follow the main post until you edit them. Angles guide generation with a writing profile.';
    channelInfo.textContent = rows.some(row => row.saved)
      ? 'Edit draft text here. Open a draft to review or send it.'
      : 'Switch off a channel to skip it and keep edits.';
    start.textContent = !n ? 'Adapt selected channels' : (needsAdaptation ? 'Adapt for ' : 'Regenerate ') + n + (n === 1 ? ' channel' : ' channels');
    start.hidden = !p || !hasChannels;
    generateAll.classList.toggle('primary', !ready || !hasChannels);
    start.classList.toggle('primary', !!needsAdaptation && ready);
    const filled = chosen.filter(readyToSave).length;
    save.classList.toggle('primary', !needsAdaptation && !!filled);
    start.disabled = !ready || !n || n > 32;
    for (const section of sections) {
      const enabled = selected(section);
      const count = enabled.length;
      const sectionReady = !pending && !!sourceText(section).trim();
      section.generatePost.hidden = !p;
      if (section.connect) section.connect.disabled = pending;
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
      row.pick.hidden = row.check.hidden = row.saved;
      row.pick.checked = row.check.checked;
      row.clear.hidden = !row.note.value;
      const editing = editedDraft(row);
      row.state.textContent = row.saved ? (editing ? 'Unsaved changes' : statusLabel(row.draft) || 'Saved') : row.hasDraft ? (row.check.checked ? 'Another draft' : 'In queue') : !row.check.checked ? 'Skipped' :
        stale(row) ? 'Out of date' : !row.linked ? '' : p ? 'Copy of main post' : 'Linked';
      row.state.classList.toggle('outdated', !!stale(row) && row.check.checked);
      row.pick.parentElement.classList.toggle('is-skipped', !row.saved && !row.check.checked);
      row.detail.inert = !row.saved && !row.check.checked;
      row.copy.readOnly = row.saved && !row.draft?.allowedActions.includes('edit');
      row.reuse.hidden = row.saved;
      if (row.copy.readOnly) row.revise.hidden = true;
      if (row.commit) {
        row.commit.hidden = row.cancel.hidden = !editing;
        row.commit.disabled = pending || !row.copy.value.trim();
        row.cancel.disabled = pending;
        row.another.hidden = editing;
      }
      row.card.classList.toggle('is-saved', row.saved);
      row.card.classList.toggle('is-skipped', !row.saved && !row.check.checked);
      row.notes.hidden = row.regen.hidden = !p || row.saved;
      row.regen.disabled = row.reuse.disabled = pending || !sourceText(row.section).trim();
      row.regen.textContent = row.failed ? 'Retry this request' : row.copy.value && !row.linked ?
        (row.note.value.trim() ? 'Regenerate with note' : 'Regenerate') : 'Generate';
    }
    const edits = rows.filter(editedDraft);
    save.textContent = edits.length ? (edits.length === 1 ? 'Save draft changes' : 'Update ' + edits.length + ' drafts') : !filled ? 'Save drafts' : 'Save ' + filled + (filled === 1 ? ' draft' : ' drafts');
    save.disabled = pending || (edits.length ? edits.some(r => !r.copy.value.trim()) : !valid || filled > 32 || !filled);
    if (edits.length) save.classList.add('primary');
    const over = chosen.filter(r => r.card.querySelector('.over-limit')).length;
    const outdated = chosen.filter(stale).length;
    if (!pending) status.textContent = edits.length ? 'Editing saved drafts' + (filled ? ' · Save new drafts separately' : '') : !valid ? 'Give your idea a title.' : !hasChannels ? 'Choose channels to create drafts. Your edits will stay here.' : !n ? (skipped ? 'Turn on a channel to continue.' : 'All channels saved.') : filled > 32 ? 'Choose up to 32 destinations per save.' :
      [brandCount + (brandCount === 1 ? ' brand' : ' brands'), filled < n ? (n - filled) + ' unfinished' : n + ' filled',
        p && copies && copies + ' unadapted', skipped && skipped + ' skipped', outdated && outdated + ' out of date', over && over + ' over limit', ideaEdit() ? 'Also saves idea edits' : 'Drafts only'].filter(Boolean).join(' · ');
    onGuardChange();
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
      const saved = row.saved || readyToSave(row);
      card.append(brandIdentity(row.section.brand), node('h3', destinationLabel(row.destination)),
        node('strong', saved ? 'Saved' : 'Skipped'));
      showText(card, 'Draft copy', row.copy.value);
      if (!saved) {
        showText(card, 'Generation note', row.note.value);
        showText(card, 'Brand angle', row.section.angle.value);
        if (!solo) showText(card, 'Brand post', row.section.post.value);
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
    updateReleases(fresh) {
      for (const [id, { link, index }] of savedLinks) {
        const latest = fresh.get(id);
        if (latest) link.textContent = 'Open draft · ' + statusLabel(latest) + (index ? ' · ' + latest.text.slice(0, 48) : '');
      }
      for (const row of rows) {
        const latest = fresh.get(row.draft?.id);
        if (!latest || !row.saved || latest.version === row.draft.version) continue;
        // Never rebase an unsaved edit onto a newer revision.
        if (editedDraft(row) || latest.text !== row.draft.text ||
            JSON.stringify(latest.mentions) !== JSON.stringify(row.draft.mentions)) {
          row.error.textContent = 'Status changed to ' + statusLabel(latest) + '. Keep a copy of your edits and reopen this draft.';
        } else row.draft = latest;
      }
      sync();
    },
    hasEdits: () => rows.some(editedDraft), saveEdits,
    isPending: () => pending, isSaving: () => saving, isDirty: changed, showRecovery, ideaEdit,
    drafts: () => !pending && !save.disabled ? selected().filter(readyToSave).map(r => ({
      ideaId: r.section.version.id, channel: r.destination.id, text: r.copy.value, mentions: r.count.mentions(),
    })) : null,
    afterSave: () => rows.some(r => !r.saved && !readyToSave(r) && (r.check.checked || r.copy.value || r.note.value)) ? snapshot(true) : null,
  };
}
