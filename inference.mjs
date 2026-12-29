import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writePrivate } from './admin.mjs';
import { InferenceError, runInference, validateImage } from './inference-adapters.mjs';

const builtins = new Map([
  ['openai', 'https://api.openai.com/v1'],
  ['openrouter', 'https://openrouter.ai/api/v1'],
  ['anthropic', 'https://api.anthropic.com/v1'],
]);
const custom = new Set(['litellm', 'bifrost', 'compatible']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function validGateway(value) {
  if (typeof value !== 'string' || /[\s\x00-\x1f\x7f\\?#]/u.test(value) || value.endsWith('/')) return false;
  const parts = /^https?:\/\/([^/]+)(\/.*)?$/.exec(value);
  if (!parts || parts[1].includes('@')) return false;
  try {
    const path = parts[2] ?? '/';
    const url = new URL(value);
    return url.pathname === path && path.split('/').every(segment => {
      const decoded = decodeURIComponent(segment);
      return decoded !== '.' && decoded !== '..' && !/[\x00-\x1f\x7f/%\\?#]/u.test(decoded);
    });
  } catch {
    return false;
  }
}

function trustedGateways() {
  const urls = (process.env.POSTBOX_INFERENCE_GATEWAYS ?? '').split(',')
    .map(url => url.trim().replace(/\/$/, ''))
    .filter(validGateway);
  return [...new Set(urls)];
}

// An invitation has the same account identity after acceptance. Re-inviting
// the same email creates a different identity and cannot inherit access.
function grantFile(dir, user) {
  const identity = createHash('sha256').update(user.tokenHash).digest('hex');
  return join(dir, 'inference.json.writer-' + identity);
}

export function setTextAccess(dir, config, email, action) {
  const user = config.users.find(u => u.role === 'editor' && u.login?.email === email.toLowerCase());
  if (!user) throw new Error('Choose an existing editor login.');
  const path = grantFile(dir, user);
  if (action === 'revoke') {
    rmSync(path, { force: true });
    return 0;
  }
  if (action !== 'grant') throw new Error('Choose grant or revoke.');
  const { profiles } = JSON.parse(readFileSync(join(dir, 'inference.json'), 'utf8'));
  const allowed = profiles.filter(p => p.textModel).map(({ id, textModel }) => ({ id, textModel }));
  if (!allowed.length) throw new Error('Configure a text profile first.');
  writePrivate(path, JSON.stringify(allowed) + '\n');
  return allowed.length;
}

export function createInference({ dir, HttpError, observe, fetchImpl = globalThis.fetch }) {
  const path = join(dir, 'inference.json');
  let generating = false;

  function invalid(message) {
    throw new HttpError(400, 'invalid_input', message);
  }

  function inputObject(input) {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) invalid('Invalid inference request.');
    return input;
  }

  function string(value, field, max, { required = false, singleLine = false } = {}) {
    if (typeof value !== 'string' || value.length > max || value.includes('\0')
      || (required && !value.trim()) || (singleLine && /[\x00-\x1f\x7f]/u.test(value))) {
      invalid(`Invalid ${field}.`);
    }
    return singleLine ? value.trim() : value;
  }

  function read() {
    try {
      const { profiles } = JSON.parse(readFileSync(path, 'utf8'));
      if (Array.isArray(profiles)) return profiles;
    } catch (error) {
      if (error.code === 'ENOENT') return [];
    }
    throw new HttpError(500, 'inference_storage_error', 'Inference settings could not be read.');
  }

  function write(profiles) {
    writePrivate(path, JSON.stringify({ profiles }, null, 2) + '\n');
    return info(profiles);
  }

  function find(profiles, id) {
    if (typeof id !== 'string' || !uuid.test(id)) invalid('Invalid inference profile ID.');
    const profile = profiles.find(candidate => candidate.id === id);
    if (!profile) throw new HttpError(404, 'not_found', 'Inference profile not found.');
    return profile;
  }

  function endpoint(provider, baseUrl) {
    if (builtins.has(provider)) {
      const pinned = builtins.get(provider);
      if (baseUrl !== undefined && baseUrl !== pinned) invalid('This provider has a fixed endpoint.');
      return pinned;
    }
    if (!custom.has(provider)) invalid('Choose a supported inference provider.');
    if (!trustedGateways().includes(baseUrl)) invalid('Choose a trusted inference gateway.');
    return baseUrl;
  }

  function info(profiles = read()) {
    return {
      profiles: profiles.map(({ id, name, provider, baseUrl, textModel, imageModel, explicitBase64 }) => ({
        id, name, provider, baseUrl, textModel, imageModel,
        ...(custom.has(provider) && explicitBase64 === true ? { explicitBase64: true } : {}),
      })),
      gateways: trustedGateways(),
    };
  }

  function save(input) {
    const { id, name, provider, baseUrl, textModel = '', imageModel = '', apiKey, explicitBase64 } = inputObject(input);
    const profiles = read();
    const previous = id === undefined ? undefined : find(profiles, id);
    if (previous && (provider !== previous.provider || (baseUrl !== undefined && baseUrl !== previous.baseUrl))) {
      invalid('Create a new profile to change the provider or endpoint.');
    }
    const url = endpoint(provider, baseUrl === undefined ? previous?.baseUrl : baseUrl);
    const title = string(name, 'profile name', 80, { required: true, singleLine: true });
    const text = string(textModel, 'text model', 160, { singleLine: true });
    const image = string(imageModel, 'image model', 160, { singleLine: true });
    if (provider === 'anthropic' && image) invalid('Anthropic profiles support text generation only.');
    if (!text && !image) invalid('Choose at least one inference model.');
    if (explicitBase64 !== undefined && (typeof explicitBase64 !== 'boolean' || !custom.has(provider))) {
      invalid('Explicit base64 must be a boolean and is only available for custom gateways.');
    }

    const key = apiKey === undefined ? previous?.apiKey ?? '' : string(apiKey, 'API key', 4096, { singleLine: true });
    if (/[^\x20-\x7e]/u.test(key) || (builtins.has(provider) && !key)) invalid('Invalid API key.');

    const profile = {
      id: previous?.id ?? randomUUID(), name: title, provider, baseUrl: url, textModel: text, imageModel: image, apiKey: key,
      ...(explicitBase64 === true ? { explicitBase64: true } : {}),
    };
    return write(previous ? profiles.map(item => item.id === id ? profile : item) : [...profiles, profile]);
  }

  function remove(input) {
    const { id } = inputObject(input);
    const profiles = read();
    find(profiles, id);
    return write(profiles.filter(profile => profile.id !== id));
  }

  function forEditor(user, profiles) {
    if (user.role !== 'editor' || !user.login || user.delegated) return [];
    try {
      const allowed = JSON.parse(readFileSync(grantFile(dir, user), 'utf8'));
      return (profiles ?? read()).filter(p => p.textModel && allowed.some(
        entry => entry.id === p.id && entry.textModel === p.textModel
      )).map(({ id, name, provider, textModel }) => ({ id, name, provider, textModel }));
    } catch {
      // Missing or unreadable grant files must never break normal editing.
      return [];
    }
  }

  async function generate(input, editor) {
    const { id, kind, prompt, text, image } = inputObject(input);
    if (kind !== 'text' && kind !== 'image') invalid('Invalid inference kind.');
    string(prompt, 'prompt', 4000, { required: true });
    if (text !== undefined) string(text, 'context text', 8000);
    if (kind === 'text' && image !== undefined) invalid('Images are only accepted for image generation.');
    if (image !== undefined && !validateImage(image)) invalid('Invalid inference image.');

    const profiles = read();
    // Check against the same profile snapshot used to send the request.
    if (editor && (kind !== 'text' || !forEditor(editor, profiles).some(p => p.id === id))) {
      throw new HttpError(403, 'forbidden', 'This writing profile is unavailable.');
    }
    const profile = find(profiles, id);
    const { provider, apiKey } = profile;
    const baseUrl = endpoint(provider, profile.baseUrl);
    if (kind === 'image' && provider === 'anthropic') invalid('Anthropic profiles support text generation only.');
    const model = kind === 'text' ? profile.textModel : profile.imageModel;
    if (!model) invalid('Configure a model for this inference kind.');
    if (generating) throw new HttpError(409, 'conflict', 'An inference generation is already in progress.');

    generating = true;
    const start = Date.now();
    let usage, success = false;
    try {
      const explicitBase64 = custom.has(provider) && profile.explicitBase64 === true;
      const result = await runInference({
        provider, baseUrl, apiKey, kind, model, prompt, text, image, explicitBase64, fetchImpl, onUsage: value => {
          const { input_tokens, output_tokens, prompt_tokens, completion_tokens, cost } = value;
          usage = { input_tokens, output_tokens, prompt_tokens, completion_tokens, cost };
        },
      });
      if (kind === 'image' && validateImage(result?.image)) { success = true; return { image: result.image }; }
      if (kind === 'text' && typeof result?.text === 'string' && result.text.trim()
        && (!apiKey || !result.text.includes(apiKey))) { success = true; return { text: result.text }; }
    } catch (error) {
      if (error instanceof InferenceError && (!apiKey || !error.message.includes(apiKey))) {
        throw new HttpError(502, 'inference_failed', error.message);
      }
    } finally {
      generating = false;
      observe?.({ start, end: Date.now(), provider, operation: kind === 'image' ? (image ? 'edit_image' : 'generate_image') : 'chat',
        model: /^[a-zA-Z0-9._:/-]{1,128}$/.test(model) && (!apiKey || !model.includes(apiKey)) ? model : 'custom',
        usage, success });
    }
    throw new HttpError(502, 'inference_failed', 'Inference generation failed.');
  }

  return { info: () => info(), forEditor, save, remove, generate };
}
