// Count Unicode code points in both the browser and the service.
export function passwordProblem(value) {
  if (typeof value !== 'string' || !value) return 'Use 15–256 characters.';
  const length = [...value].length;
  if (!value.trim()) return 'Include something other than spaces.';
  if (length < 15) return 'Add ' + (15 - length) + ' more character' + (length === 14 ? '' : 's') + ' to reach 15.';
  if (length > 256) return 'Remove ' + (length - 256) + ' characters to stay within 256.';
  return '';
}

export function passwordPair(password, confirmation) {
  const status = (field) => {
    const hint = document.createElement('small');
    hint.className = 'password-hint';
    hint.setAttribute('aria-live', 'polite');
    hint.id = field.id + '-hint';
    field.setAttribute('aria-describedby', hint.id);
    field.after(hint);
    return hint;
  };
  const rule = status(password);
  const match = status(confirmation);
  function show(field, hint, error, message) {
    hint.hidden = field.disabled;
    hint.textContent = message;
    hint.dataset.state = !field.value ? '' : error ? 'error' : 'ok';
    field.setAttribute('aria-invalid', String(!!field.value && !!error));
    field.setCustomValidity(field.disabled ? '' : error);
  }
  function refresh() {
    if (confirmation.disabled) {
      show(password, rule, '', '');
      rule.hidden = match.hidden = true;
      return true;
    }
    const problem = passwordProblem(password.value);
    const mismatch = password.value !== confirmation.value;
    show(password, rule, problem, problem || '✓ Password meets the requirements.');
    show(confirmation, match, mismatch ? 'Passwords do not match.' : '',
      !confirmation.value ? '' : mismatch ? 'Passwords do not match.' : '✓ Passwords match.');
    return !problem && !mismatch;
  }
  for (const field of [password, confirmation]) {
    field.addEventListener('input', refresh);
    field.addEventListener('change', refresh);
  }
  refresh();
  return refresh;
}
