import { randomUUID } from 'node:crypto';

const roles = ['writer', 'reviewer', 'publisher', 'administrator'];

// Team roles apply only to local, signed-in people. API clients and connected
// workspaces continue to use their own permissions and cannot join a team.
export function validateTeams(config) {
  const teams = config.teams ?? [];
  const ids = new Set();
  const names = new Set();
  const brands = new Set(config.brands.map(b => b.id));
  if (!Array.isArray(teams)) throw new Error('Invalid team list.');
  for (const team of teams) {
    if (!team || typeof team.id !== 'string' || !/^[0-9a-f-]{36}$/.test(team.id) || ids.has(team.id) ||
        !roles.includes(team.role)) throw new Error('Invalid team or role.');
    if (typeof team.name !== 'string' || !team.name.trim() || team.name.length > 80 || /\p{Cc}/u.test(team.name)) {
      throw new Error('Enter a team name of up to 80 characters.');
    }
    const name = team.name.trim().normalize('NFKC').toLowerCase();
    if (names.has(name)) throw new Error('A team already uses that name.');
    if (!Array.isArray(team.brandIds) || !team.brandIds.length ||
        team.brandIds.length !== new Set(team.brandIds).size || team.brandIds.some(id => !brands.has(id))) {
      throw new Error('Choose one or more distinct brands.');
    }
    if (team.role === 'administrator' && team.brandIds.length !== brands.size) {
      throw new Error('An administrator manages integrations for all brands. Select every brand.');
    }
    ids.add(team.id);
    names.add(name);
  }
  for (const user of config.users) {
    if (user.teamId === undefined) continue;
    const team = teams.find(t => t.id === user.teamId);
    if (!team || user.role !== 'editor' || !user.login ||
        user.brandIds.length !== team.brandIds.length || team.brandIds.some(id => !user.brandIds.includes(id))) {
      throw new Error('Invalid team membership.');
    }
  }
}

export const canManage = user => !user.delegated && (user.role === 'owner' || user.teamRole === 'administrator');
export const canDeliver = user => !user.delegated && (canManage(user) || user.teamRole === 'publisher');
export const canReview = user => !user.delegated && (canDeliver(user) || user.teamRole === 'reviewer');

export function createTeams({ config, admin, logins, HttpError }) {
  const denied = () => { throw new HttpError(403, 'forbidden', 'This team change requires the owner.'); };
  const invalid = message => { throw new HttpError(400, 'invalid_input', message); };
  const conflict = message => { throw new HttpError(409, 'team_changed', message); };
  const find = id => config.teams?.find(team => team.id === id);

  // The config and the resolved scope for all its members change in one write.
  // Expire device proofs as well as in-memory sessions before any role change
  // can give an old device additional access.
  function store(teams, changes) {
    const revoked = [];
    const users = config.users.map(user => {
      const team = changes(user);
      if (!team) return user;
      revoked.push(user);
      return { ...user, teamId: team.id, brandIds: team.brandIds, login: { ...user.login, devices: undefined } };
    });
    try { validateTeams({ ...config, teams, users }); }
    catch (error) { invalid(error.message); }
    admin.saveTeams(teams, users);
    for (const user of revoked) logins.revoke(user);
  }

  async function list() {
    const teams = (config.teams ?? []).map(({ id, name, role, brandIds }) => ({ id, name, role, brandIds }));
    return { ...await logins.team(), teams };
  }

  return async (actor, body, request) => {
    if (!canManage(actor)) denied();
    if (!body) return list();
    const teams = config.teams ?? [];
    const { action, name, teamId, id } = body;
    const owner = actor.role === 'owner';
    if (action === 'saveTeam' || action === 'deleteTeam') {
      const old = find(id);
      if ((id !== undefined || action === 'deleteTeam') && !old) conflict('Team not found. Refresh the team list.');
      if (!owner && (old?.role === 'administrator' || body.role === 'administrator')) denied();
      if (action === 'deleteTeam') {
        if (config.users.some(u => u.teamId === id)) conflict('Move or revoke all members before deleting this team.');
        store(teams.filter(t => t !== old), () => null);
        return list();
      }
      const team = { id: old?.id ?? randomUUID(), name: typeof name === 'string' ? name.trim() : '',
        role: body.role, brandIds: body.brandIds };
      const updated = old ? teams.map(t => t === old ? team : t) : [...teams, team];
      store(updated, u => u.teamId === team.id && team);
      return { ...await list(), team };
    }
    const team = find(teamId);
    if ((action === 'assign' || teamId !== undefined) && !team) invalid('Choose an existing team.');
    if (!owner && team?.role === 'administrator') denied();
    if (action === 'invite') {
      if (team && body.brandIds !== undefined) invalid('Choose a team or individual brands.');
      return logins.team(team ? { ...body, brandIds: team.brandIds } : body, request);
    }
    if (!['assign', 'revoke'].includes(action)) invalid('Unknown team action.');
    const member = config.users.find(u => u.name === name && u.role === 'editor' && u.login);
    if (!member) conflict('Member not found. Refresh the team list.');
    if (!owner && find(member.teamId)?.role === 'administrator') denied();
    if (action === 'assign') {
      store(teams, user => user === member && team);
    } else {
      await logins.team(body, request);
    }
    return list();
  };
}
