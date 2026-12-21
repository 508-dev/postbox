export async function passkeyRequest(api, registration) {
  const data = registration || await api('/auth/passkey-options', {});
  if (!window.PublicKeyCredential?.parseRequestOptionsFromJSON) throw new Error('Use a current browser over HTTPS or localhost for passkeys.');
  const publicKey = registration ? PublicKeyCredential.parseCreationOptionsFromJSON(data.options)
    : PublicKeyCredential.parseRequestOptionsFromJSON(data.options);
  const credential = registration ? await navigator.credentials.create({ publicKey }) : await navigator.credentials.get({ publicKey });
  return { id: data.id, credential: credential.toJSON() };
}

export function securityPanel({ api, remember, done, exit, get, node, button, field }) {
  const dialog = get('security-panel');
  const body = get('security-body');
  const error = get('security-error');
  const close = get('security-close');
  let required, busy, unsaved;
  const update = payload => api('/auth/security', payload);

  async function run(task) {
    if (busy) return;
    error.textContent = '';
    busy = true;
    body.inert = close.disabled = true;
    try { await task(); }
    catch (e) { error.textContent = e.message; dialog.scrollTop = 0; }
    finally { body.inert = close.disabled = busy = false; }
  }

  function leave() {
    if (busy || (unsaved && !confirm('Leave without saving your recovery codes?'))) return;
    dialog.close();
    body.replaceChildren();
    if (required) exit();
    else done();
  }
  close.onclick = leave;
  dialog.oncancel = event => { event.preventDefault(); leave(); };
  dialog.addEventListener('click', event => {
    if (event.target === dialog && event.clientX < dialog.getBoundingClientRect().left) leave();
  });
  dialog.onclose = () => { body.replaceChildren(); unsaved = false; };

  function showCodes(codes) {
    unsaved = true;
    const list = node('pre', codes.join('\n'), 'recovery-list');
    const copy = button('Copy codes', async () => {
      try { await navigator.clipboard.writeText(codes.join('\n')); copy.textContent = 'Copied'; }
      catch { error.textContent = 'Select the codes and copy them manually.'; }
    });
    body.replaceChildren(node('h3', 'Save your recovery codes'), node('p',
      'Keep these in your password manager. Each works once with your password if you lose your device. Previous codes no longer work.'),
      list, copy, button('I saved my codes', () => { unsaved = false; run(() => show()); }, 'primary'));
  }

  async function show(message = '') {
    const info = await update();
    const enabled = info.totp || info.passkey;
    required = info.required && !enabled;
    close.textContent = required ? 'Sign out' : 'Close';
    body.replaceChildren();
    if (message) body.append(node('p', message, 'notice'));
    body.append(node('p', required ? 'Your workspace requires two-factor sign-in. Set up a method to continue.'
      : enabled ? 'Two-factor protection is on. Use a passkey directly, or enter your password and a code.'
      : 'Recommended for everyone. Add a second step to protect your drafts and connected accounts.'));
    function section(title, detail, choices) {
      const card = node('section', null, 'account-card');
      card.append(node('h3', title), node('p', detail, 'subtle'));
      for (const [label, action, params] of choices) {
        const control = button(label, () => start(label, action, params));
        control.dataset.security = action;
        card.append(control);
      }
      body.append(card);
    }
    section('Passkey', info.passkey ? 'Ready to use with this site. Replacing it invalidates the old credential.'
      : 'Sign in with your device PIN, fingerprint or face. Your device verifies you.',
      [[info.passkey ? 'Replace passkey' : 'Add passkey', 'passkey'], ...(info.passkey ? [['Remove passkey', 'remove-passkey']] : [])]);
    section('Authenticator app', info.totp ? 'Enter a six-digit code after your password.'
      : 'Scan a QR code in your authenticator app to use rotating six-digit codes.',
      [[info.totp ? 'Replace authenticator' : 'Set up authenticator', 'totp'], ...(info.totp ? [['Remove authenticator', 'remove-totp']] : [])]);
    if (enabled) section('Recovery codes', info.remaining + ' unused. Making new codes replaces the old set.', [['Generate new codes', 'codes']]);
    if (!required) section('Password recovery', !info.smtp ? 'Email delivery is off. The server operator can configure SMTP.'
      : info.emailVerified ? 'Verified. You can request a password reset at sign-in. Your second factor stays active.'
      : 'Confirm your email before using it to reset your password.', info.smtp && !info.emailVerified ? [['Verify email', 'verify-email']] : []);
    if (!required) section('Signed-in devices', 'End all other sessions, including remembered devices. This tab will stay signed in for up to 12 hours.',
      [['Sign out other devices', 'sign-out-others']]);
    if (info.owner) section('Workspace policy', info.required
      ? 'Everyone needs two-factor sign-in. Scoped editor tokens are blocked.'
      : 'Optional for now. Require a passkey or authenticator for every member, including yourself. This blocks editor token access. Agent and reader integrations stay active.',
      enabled ? [[info.required ? 'Make optional' : 'Require two-factor sign-in', 'policy', { required: !info.required }]] : []);
    dialog.scrollTop = 0;
  }

  function start(label, action, params) {
    error.textContent = '';
    const form = node('form');
    body.replaceChildren(node('h3', label), form);
    const password = field(form, 'security-password', 'Current password', node('input'));
    password.type = 'password';
    password.autocomplete = 'current-password';
    password.required = true;
    const submit = node('button', action === 'totp' ? 'Get setup code' : label, 'primary');
    const cancel = button('Back', () => run(() => show()));
    form.append(submit, cancel);
    let challenge, code;
    form.onsubmit = event => {
      event.preventDefault();
      run(async () => {
        let result = await update({ ...params, action: challenge ? 'confirm-totp' : action, currentPassword: password.value,
          id: challenge, code: code?.value });
        if (action === 'passkey') result = await update({ action: 'confirm-passkey', ...await passkeyRequest(api, result) });
        if (result.image || result.sent) {
          if (result.image) {
            challenge = result.id;
            const image = node('img');
            image.src = result.image;
            image.alt = 'Scan this code in your authenticator app';
            form.replaceChildren(node('p', 'Scan this QR code, or enter the setup key manually.'), image, node('code', result.secret));
          } else form.append(node('p', 'Enter the verification code sent to your email.'));
          code = field(form, 'security-code', result.image ? 'Six-digit code' : 'Email code', node('input'));
          code.required = true;
          code.autocomplete = 'one-time-code';
          if (challenge) { code.inputMode = 'numeric'; code.pattern = '[0-9]{6}'; }
          submit.textContent = 'Verify code';
          form.append(submit, cancel);
          return;
        }
        if (result.sessionId) remember(result);
        required = false;
        close.textContent = 'Close';
        if (result.codes) showCodes(result.codes);
        else await show('Security settings saved.');
      });
    };
    password.focus();
  }

  return (force = false) => {
    required = force;
    close.textContent = force ? 'Sign out' : 'Close';
    body.replaceChildren();
    dialog.showModal();
    run(() => show());
  };
}
