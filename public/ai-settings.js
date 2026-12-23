const choices = [
  ['catalog', 'See brands and enabled channels'],
  ['read', 'Read shared ideas and drafts'],
  ['create', 'Create ideas and channel drafts'],
  ['edit_ideas', 'Edit main posts and brand angles'],
  ['edit_drafts', 'Edit shared drafts'],
  ['edit_review', 'Edit posts in review and return them to Draft'],
];

export function mountKeys({ root, node, button, brands, links, api, back, error, changed }) {
  const intro = node('p', 'Use one key per device. AI can help write posts. Only people can approve, schedule or publish them.', 'subtle');
  const list = node('div');
  const actions = node('div', null, 'actions');
  const add = button('New API key', start, 'primary');
  add.id = 'ai-add';
  const home = button('← Settings', back);
  actions.append(add, home);
  root.append(intro, actions, list);
  let dirty = false, pending = false;

  function guard(value) { dirty = value; changed(); }
  async function run(fn) {
    if (pending) return;
    pending = true;
    changed();
    error('');
    try { await fn(); } catch (e) { error(e.message); }
    finally { pending = false; changed(); }
  }
  async function refresh() {
    const { keys } = await api('/ai-access');
    list.replaceChildren();
    add.hidden = false;
    if (!keys.length) list.append(node('p', 'No devices connected yet.', 'empty'));
    for (const key of keys) {
      const row = node('section', null, 'ai-record');
      const expired = key.expiresAt !== null && Date.parse(key.expiresAt) <= Date.now();
      const label = key.revokedAt ? 'Revoked' : expired ? 'Expired' : 'Active';
      const top = node('div', null, 'actions');
      top.append(node('strong', key.name), node('span', label, 'badge'));
      row.append(top, node('span', [...key.brandIds.map(id => brands.find(b => b.id === id)?.name ?? id),
        ...(key.workspace ? [key.workspace] : [])].join(' · ')));
      const date = value => new Date(value).toLocaleDateString();
      row.append(node('small', (key.lastUsed ? 'Last used ' + date(key.lastUsed) : 'Never used') +
        (key.revokedAt ? ' · Revoked ' + date(key.revokedAt) : key.expiresAt ? ' · Expires ' + date(key.expiresAt) : ' · Never expires'), 'subtle'));
      const details = node('details');
      details.append(node('summary', 'Permissions & recent activity'));
      const rights = node('ul');
      for (const [id, text] of choices) if (key.permissions.includes(id)) rights.append(node('li', text));
      details.append(rights);
      for (const item of key.history) details.append(node('p', new Date(item.at).toLocaleString() + ' · ' +
        item.action.replaceAll('_', ' ') + (item.workspace === 'local' ? '' : ' · Connected workspace'), 'subtle'));
      row.append(details);
      const actions = node('div', null, 'actions');
      row.append(actions);
      if (!expired && !key.revokedAt) {
        if (key.expiresAt) {
          const renew = days => {
            const prompt = days ? 'Refresh this key for one year from today?' : 'Keep this key active until you revoke it?';
            if (window.confirm(prompt + ' Devices keep the same key. Connected workspace keys have their own expiry.')) {
              run(async () => {
                await api('/ai-access', { action: 'renew', id: key.id, days });
                await refresh();
              });
            }
          };
          actions.append(button('Renew for a year', () => renew(365)));
          details.append(button('Remove expiry', () => renew(null)));
        }
        if (key.workspace) {
          const status = node('small', null, 'subtle');
          actions.append(button('Check ' + key.workspace + ' expiry', () => run(async () => {
            const result = await api('/ai-access', { action: 'check', id: key.id });
            status.textContent = key.workspace + (result.expiresAt ? ' · Expires ' + date(result.expiresAt) + ' · Renew there separately.' : ' · Never expires');
          })));
          row.append(status);
        }
      }
      if (!key.revokedAt) actions.append(button('Revoke key', () => {
        if (window.confirm('Stop access for ' + key.name + '? Saved drafts will stay in Postbox.' +
          (key.workspace ? ' Revoke the separate key on ' + key.workspace + ' as well.' : ''))) {
          run(async () => { await api('/ai-access', { action: 'revoke', id: key.id }); await refresh(); });
        }
      }));
      list.append(row);
    }
  }

  function start() {
    if (pending) return;
    add.hidden = true;
    const form = node('form', null, 'ai-form');
    list.replaceChildren(form);
    const field = (tag, caption, id) => {
      const label = node('label', caption);
      const input = node(tag);
      input.id = id;
      label.htmlFor = id;
      form.append(label, input);
      return input;
    };
    const name = field('input', 'Device name', 'ai-name');
    name.required = true;
    name.maxLength = 48;
    name.placeholder = 'e.g. Tokyo writing desk';
    const days = field('select', 'Key lifetime', 'ai-days');
    for (const d of [30,90,180,365]) days.add(new Option(d === 365 ? '1 year' : d + ' days', d, d === 365, d === 365));
    days.add(new Option('Never expires', 'never'));
    function checks(label, items, initial) {
      const group = node('fieldset');
      group.append(node('legend', label));
      for (const [id, text] of items) {
        const box = node('input');
        box.type = 'checkbox';
        box.value = id;
        box.checked = initial.includes(id);
        const row = node('label', null, 'check-row');
        row.append(box, text);
        group.append(row);
      }
      form.append(group);
      return () => Array.from(group.querySelectorAll(':checked'), box => box.value);
    }
    const brandsChosen = checks('Local brands', brands.map(b => [b.id, b.name]), []);
    const rights = checks('Writing permissions', choices, ['catalog', 'read', 'create']);
    let link, secret;
    if (links.length) {
      link = field('select', 'Connected workspace (optional)', 'ai-workspace');
      link.add(new Option('Local brands only', ''));
      for (const item of links) link.add(new Option(item.name + ' · ' + item.origin, item.id));
      secret = field('input', 'Separate API key from that workspace', 'ai-remote');
      secret.type = 'password';
      secret.autocomplete = 'new-password';
      const note = node('p', 'Create a dedicated key there first. Its brand choices apply there. Both keys must allow each action.', 'subtle');
      form.append(note);
      link.onchange = () => {
        secret.value = '';
        secret.required = !!link.value;
        note.hidden = secret.labels[0].hidden = secret.hidden = !link.value;
      };
      link.onchange();
    }
    const controls = node('div', null, 'actions');
    const submit = node('button', 'Create key', 'primary');
    controls.append(submit, button('Cancel', () => {
      if (!pending) { guard(false); run(refresh); }
    }));
    form.append(controls);
    form.oninput = () => guard(true);
    form.onsubmit = event => {
      event.preventDefault();
      if (!brandsChosen().length || !rights().length) return error('Select at least one brand and one permission.');
      run(async () => {
        const body = { action: 'issue', name: name.value, days: days.value === 'never' ? null : Number(days.value), brandIds: brandsChosen(), permissions: rights() };
        if (link?.value) Object.assign(body, { workspace: link.value, remoteToken: secret.value.trim() });
        const { token } = await api('/ai-access', body);
        const value = node('input');
        value.readOnly = true;
        value.type = 'password';
        value.value = token;
        value.setAttribute('aria-label', 'New API key');
        const copy = button('Copy key', async () => {
          try { await navigator.clipboard.writeText(value.value); copy.textContent = 'Copied'; }
          catch { value.type = 'text'; value.select(); }
        });
        list.replaceChildren(node('h3', 'Key created'), node('p', 'Save this key in your device’s private configuration now. It appears only once. Keep it out of chat.'), value, copy,
          button('I saved it', () => { value.value = ''; guard(false); run(refresh); }, 'primary'));
        guard(true);
        value.scrollIntoView({ block: 'center' });
      });
    };
    name.focus();
  }
  run(refresh);
  return { isPending: () => pending, isDirty: () => dirty };
}
