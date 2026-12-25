const roles = {
  writer: ['Writer', 'Create and edit your own drafts and submit them for review.'],
  reviewer: ['Reviewer', 'Work on brand drafts, approve them, request changes and schedule.'],
  publisher: ['Publisher', 'Review drafts, send to Buffer, queue and publish for these brands.'],
  administrator: ['Administrator', 'Publish for all brands and manage teams, brands and integrations.'],
};

export function brandChoices(form, brands, selected = []) {
  const box = document.createElement('fieldset');
  box.className = 'account-card';
  const title = document.createElement('legend');
  title.textContent = 'Brand access';
  box.append(title);
  for (const brand of brands) {
    const label = document.createElement('label');
    label.className = 'check-row';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = brand.id;
    input.checked = selected.includes(brand.id);
    label.append(input, brand.name);
    box.append(label);
  }
  form.append(box);
  return box;
}

export function showTeam({ teams = [], members, brands, owner, context, node, button, field, textField,
  options, show, makeForm, save, done, invite, back, error, message }) {
  const names = ids => ids.map(id => brands.find(b => b.id === id)?.name ?? id).join(', ');
  const eligible = teams.filter(t => owner || t.role !== 'administrator');
  const find = id => teams.find(t => t.id === id);
  const describe = t => roles[t.role][0] + ' · ' + names(t.brandIds);
  const count = t => members.filter(m => m.teamId === t.id).length;
  const previous = () => context.append(button('← Team', () => done(), 'catalog-back'));

  function edit(team) {
    if (!show(team ? 'Edit team' : 'New team')) return;
    previous();
    const affected = team ? count(team) : 0;
    if (affected) context.append(node('p', 'Saving signs out ' + affected +
      (affected === 1 ? ' member.' : ' members.') + ' New permissions apply on their next login.', 'notice'));
    const { form, finish } = makeForm(team ? 'Save team' : 'Create team', () => {
      const brandIds = [...box.querySelectorAll('input:checked')].map(el => el.value);
      if (!brandIds.length) return error('Choose at least one brand.');
      if (role.value === 'administrator' &&
          !window.confirm('Allow this team to publish for all brands and manage integrations and members?')) return;
      save({ action: 'saveTeam', id: team?.id, name: name.value.trim(), role: role.value, brandIds },
        () => done(name.value.trim() + (team ? ' updated.' : ' created.')));
    });
    const name = textField(form, 'team-name', 'Team name', 80, { value: team?.name ?? '' });
    const role = field(form, 'team-role', 'Role', node('select'));
    options(role, Object.entries(roles).filter(([id]) => owner || id !== 'administrator')
      .map(([id, [title]]) => [id, title]), team?.role);
    const hint = node('p', '', 'subtle');
    form.append(hint);
    const box = brandChoices(form, brands, team?.brandIds);
    let selection = team?.brandIds ?? [];
    const update = () => {
      hint.textContent = roles[role.value][1];
      const all = role.value === 'administrator';
      if (all) selection = [...box.querySelectorAll('input:checked')].map(input => input.value);
      for (const input of box.querySelectorAll('input')) {
        if (all || input.disabled) input.checked = all || selection.includes(input.value);
        input.disabled = all;
      }
    };
    role.onchange = update;
    update();
    finish();
    if (team && !affected) form.append(button('Delete empty team', () => {
      if (window.confirm('Delete ' + team.name + '?')) save({ action: 'deleteTeam', id: team.id }, () => done('Team deleted.'));
    }));
  }

  function assign(member) {
    if (!show('Change team')) return;
    previous();
    context.append(node('strong', member.email), node('p',
      'This replaces current permissions and ends active sessions. The member keeps the same login.', 'subtle'));
    const { form, finish } = makeForm('Save access', () => {
      const team = find(choice.value);
      if (!team || team.id === member.teamId) return error('Choose another team.');
      if (team.role === 'administrator' && !window.confirm('Give ' + member.email + ' administrator access to all brands?')) return;
      save({ action: 'assign', name: member.name, teamId: team.id }, () => done(member.email + ' moved to ' + team.name + '.'));
    });
    const choice = field(form, 'access-team', 'Team', node('select'));
    options(choice, [['', 'Choose a team'], ...eligible.map(t => [t.id, t.name])], member.teamId);
    choice.required = true;
    const hint = node('p', '', 'subtle');
    form.append(hint);
    choice.onchange = () => {
      const team = find(choice.value);
      hint.textContent = team ? describe(team) + '. ' + roles[team.role][1] : '';
    };
    choice.onchange();
    finish();
  }

  context.append(button('← Settings', back, 'catalog-back'));
  if (message) {
    const status = node('p', message, 'notice');
    status.setAttribute('role', 'status');
    context.append(status);
  }
  const section = title => {
    const box = node('section', null, 'catalog-section');
    const top = node('div', null, 'section-heading');
    top.append(node('h3', title));
    box.append(top);
    context.append(box);
    return { box, top };
  };
  const groups = section('Teams');
  const create = button('New team', () => edit());
  create.disabled = !brands.length;
  groups.top.append(create);
  if (!teams.length) groups.box.append(node('p', brands.length
    ? 'Create a team to give people the same role on selected brands.' : 'Add a brand before creating a team.', 'subtle'));
  for (const team of teams) {
    const row = node('article', null, 'account-card team-row');
    const info = node('div');
    info.append(node('strong', team.name), node('p', describe(team), 'subtle'),
      node('small', count(team) + (count(team) === 1 ? ' member' : ' members')));
    row.append(info);
    if (eligible.includes(team)) {
      const change = button('Edit', () => edit(team));
      change.setAttribute('aria-label', 'Edit team ' + team.name);
      row.append(change);
    }
    groups.box.append(row);
  }
  const people = section('Members');
  const add = button('Invite editor', () => invite(eligible), 'primary');
  add.disabled = !brands.length;
  people.top.append(add);
  if (!members.length) people.box.append(node('p', 'No members yet. Invite someone to start drafting.', 'subtle'));
  for (const m of members) {
    const team = find(m.teamId);
    const status = m.sso ? 'SSO' : !m.expiresAt ? 'Active' : m.expiresAt <= Date.now() ? 'Expired' : 'Invited';
    const row = node('article', null, 'account-card team-member');
    row.append(node('strong', m.email), node('span', status + ' · ' + (team ? team.name + ' · ' + describe(team) :
      'Editor · ' + names(m.brandIds))), node('small', 'Activity name · ' + m.name, 'subtle'));
    if (owner || team?.role !== 'administrator') {
      const buttons = node('div', null, 'actions');
      if (eligible.some(t => t !== team)) buttons.append(button('Change team', () => assign(m)));
      buttons.append(button('Revoke access', () => {
        if (window.confirm('End access for ' + m.email + '? Existing drafts stay in Postbox.')) {
          save({ action: 'revoke', name: m.name }, () => done('Access revoked.'));
        }
      }));
      row.append(buttons);
    }
    people.box.append(row);
  }
}
