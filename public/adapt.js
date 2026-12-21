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

export function adaptationPrompt(network, destination, angle) {
  const { limit, unit, maxBytes } = destination;
  return [
    'Adapt the main post for ' + network + '. Use the format, tone and pacing readers expect there.',
    'Preserve facts, dates and links. Do not invent details. Return only the finished copy, without instructions or commentary.',
    limit && 'Stay within ' + limit + ' ' + unit + '.',
    maxBytes && 'Also stay within ' + maxBytes + ' UTF-8 bytes.',
    angle.trim() && 'Brand angle (use as direction, do not quote): ' + angle.trim(),
  ].filter(Boolean).join('\n');
}

// Generation is sequential and stays in the browser until the owner saves the reviewed set.
export function mountAdaptation({ form, save, brand, idea, destinations, previous, profiles, networkName, active, generate,
  setup, onGuardChange, ui }) {
  const { node, button, textField, field, options, destinationLabel, liveUsage } = ui;
  form.className = 'adapt';
  const source = node('section', null, 'idea-brief');
  source.append(node('h3', brand.name), node('p', idea.title, 'subtle'));
  const main = textField(source, 'main-post', 'Main post', 8000, { multiline: true });
  main.value = previous?.main ?? '';
  main.placeholder = 'Write once. Include the facts and links you want to keep.';
  if (idea.body) source.append(button('Use idea brief', () => {
    if (main.value && !window.confirm('Replace the main post with the idea brief?')) return;
    main.value = idea.body;
    main.dispatchEvent(new Event('input', { bubbles: true }));
    main.focus();
  }));
  const angle = textField(source, 'post-angle', 'Brand angle for the assistant', 1000,
    { multiline: true, required: false, value: previous?.angle ?? idea.angle ?? '' });
  angle.placeholder = 'What matters to this audience?';
  source.append(node('p', 'Changes here apply to this batch only.', 'subtle'));

  const choices = node('section');
  choices.append(node('h3', 'Destinations'), node('p', 'Choose where you want a draft.', 'subtle'));
  const targets = destinations.map((destination, index) => {
    const label = node('label', null, 'adapt-choice');
    const check = node('input');
    check.type = 'checkbox';
    check.checked = previous ? previous.selected.includes(destination.id) : index < 32;
    check.value = destination.id;
    label.append(check, node('span', destinationLabel(destination)));
    choices.append(label);
    return { destination, check };
  });

  const profile = field(choices, 'adapt-profile', 'Writing profile', node('select'));
  options(profile, [...profiles.map(p => [p.id, p.name + ' · ' + p.textModel]), ['', 'Manual copies']]);
  const disclosure = node('p', '', 'subtle');
  if (setup && !profiles.length) {
    choices.append(node('p', 'Connect a text model to tailor the wording and length for each channel.', 'subtle'),
      button('Set up writing & images', () => setup({
        main: main.value, angle: angle.value, selected: selected().map(t => t.destination.id), changed: changed(),
      })));
  }
  choices.append(disclosure);
  const footer = node('div', null, 'idea-footer');
  const status = node('span');
  status.setAttribute('role', 'status');
  const start = button('', prepare, 'primary');
  start.id = 'adapt-preview';
  footer.append(status, start);
  form.append(source, choices, footer);
  footer.append(save);
  save.hidden = true;
  const selected = () => targets.filter(t => t.check.checked);
  const writer = () => profiles.find(p => p.id === profile.value);
  let pending = false;
  let reviewing = false;
  const rows = [];
  function sync() {
    if (reviewing) return;
    const count = selected().length;
    const p = writer();
    disclosure.textContent = p ? 'Sends the main post, angle and channel instructions to ' + new URL(p.baseUrl).host +
      ' in ' + count + (count === 1 ? ' request.' : ' requests.') + ' Provider charges may apply.' :
      'Start each draft with the same text and edit it yourself. No provider requests.';
    status.textContent = count > 32 ? 'Select up to 32 destinations per batch.' : count + ' selected · Drafts only';
    start.textContent = p ? 'Adapt for ' + count + (count === 1 ? ' channel' : ' channels') : 'Preview copies';
    start.disabled = !main.value.trim() || !count || count > 32;
  }
  form.addEventListener('input', sync);
  form.addEventListener('change', onGuardChange);
  form.addEventListener('change', sync);
  sync();

  function progress() {
    const missing = rows.filter(row => !row.copy.value.trim()).length;
    status.textContent = missing ? 'Finish ' + missing + (missing === 1 ? ' empty draft.' : ' empty drafts.') :
      'Review before saving. Nothing will be published.';
    save.disabled = pending || !!missing;
  }

  async function run(queue) {
    if (pending || !active()) return;
    pending = true;
    save.disabled = true;
    onGuardChange();
    for (const row of rows) row.card.inert = true;
    const headingControl = form.querySelector('.adapt-heading');
    headingControl.inert = true;
    try {
      for (const [index, row] of queue.entries()) {
        if (!active()) return;
        const { destination, copy, error, retry, reuse } = row;
        status.textContent = 'Adapting ' + (index + 1) + ' of ' + queue.length + '…';
        try {
          const result = await generate({
            id: profile.value, kind: 'text', text: main.value,
            prompt: adaptationPrompt(networkName(destination), destination, angle.value),
          });
          if (!active()) return;
          if (typeof result.text !== 'string' || !result.text.trim() || result.text.length > 8000) {
            throw new Error('The provider returned invalid copy.');
          }
          copy.value = result.text;
          row.count();
          error.hidden = retry.hidden = reuse.hidden = true;
        } catch (cause) {
          if (!active()) return;
          error.textContent = cause.message || 'Could not adapt this draft.';
          error.hidden = retry.hidden = reuse.hidden = false;
        }
      }
    } finally {
      for (const row of rows) row.card.inert = false;
      headingControl.inert = false;
      pending = false;
      progress();
      if (active()) onGuardChange();
    }
  }

  async function prepare() {
    if (start.disabled || reviewing || !active()) return;
    reviewing = true;
    source.hidden = choices.hidden = start.hidden = true;
    main.disabled = angle.disabled = true;
    save.hidden = false;
    const heading = node('section', null, 'adapt-heading');
    const back = button('← Main post', () => {
      if (pending || !window.confirm('Discard these previews and return to the main post?')) return;
      for (const row of rows) row.card.remove();
      rows.length = 0;
      heading.remove();
      source.hidden = choices.hidden = start.hidden = reviewing = false;
      main.disabled = angle.disabled = false;
      save.hidden = true;
      sync();
      onGuardChange();
      main.focus();
    }, 'catalog-back');
    heading.append(back, node('h3', 'Review drafts for ' + brand.name), node('p', idea.title, 'subtle'));
    footer.before(heading);
    for (const { destination } of selected()) {
      const card = node('section', null, 'adapt-card');
      const copy = textField(card, 'variant-' + rows.length, destinationLabel(destination), 8000,
        { multiline: true, value: writer() ? '' : main.value });
      const count = liveUsage(card, copy, () => destination);
      const error = node('p', '', 'error');
      const retry = button('Retry this request', () => {
        if (!copy.value.trim() || window.confirm('Replace this text with a new provider request?')) run([row]);
      });
      const reuse = button('Use main post', () => {
        copy.value = main.value;
        copy.dispatchEvent(new Event('input', { bubbles: true }));
      });
      error.hidden = retry.hidden = reuse.hidden = true;
      const row = { card, destination, copy, count, error, retry, reuse };
      rows.push(row);
      copy.addEventListener('input', () => {
        error.hidden = retry.hidden = reuse.hidden = !!copy.value.trim() || !error.textContent;
        progress();
      });
      card.append(error, retry, reuse);
      footer.before(card);
    }
    save.textContent = rows.length === 1 ? 'Save draft' : 'Save ' + rows.length + ' drafts';
    heading.scrollIntoView({ block: 'start' });
    progress();
    onGuardChange();
    if (writer()) await run(rows);
  }

  function changed() {
    return reviewing || !!main.value || angle.value !== (idea.angle || '') ||
      targets.some(({ check }, i) => check.checked !== (i < 32));
  }

  return {
    isPending: () => pending,
    isDirty: changed,
    drafts: () => reviewing && !pending && !save.disabled ?
      rows.map(({ destination, copy }) => ({ channel: destination.id, text: copy.value })) : null,
  };
}
