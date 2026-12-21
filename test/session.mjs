import assert from 'node:assert/strict';

export function fixtureAdmin(config, admin) {
  return {
    claimed: () => true, getToken: () => undefined,
    saveUsers(users) { config.users = users; }, ...admin,
  };
}

export async function ownerSession(base, token) {
  const res = await fetch(base + '/api/v1/auth/' + (token ? 'account' : 'login'), {
    method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
    body: JSON.stringify({ email: 'local-owner@example.test', password: 'Fictional studio owner passphrase' }),
  });
  assert.equal(res.status, 200, 'Owner password session');
  const { sessionId } = await res.json();
  assert.ok(sessionId);
  return { cookie: res.headers.get('set-cookie').split(';')[0], 'x-postbox-session': sessionId };
}
