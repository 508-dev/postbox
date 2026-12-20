import { randomBytes, randomUUID } from 'node:crypto';
import { request } from 'node:https';
import { ProtobufTraceSerializer } from '@opentelemetry/otlp-transformer';

// Only trusted operator files can supply endpoints and headers. Never follow redirects.
export function deliver({ url, headers, auth, body, method = 'POST' }) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.username || target.password || target.hash) return reject();
    const req = request(target, { method, auth, headers, signal: AbortSignal.timeout(5000) }, response => {
      response.destroy();
      resolve(response.statusCode >= 200 && response.statusCode < 300);
    });
    req.on('error', reject);
    req.end(body);
  });
}

const hr = ms => [Math.floor(ms / 1000), (ms % 1000) * 1e6];
const names = ['langfuse', 'langsmith', 'otlp'];
export function traceRequest(type, profile, { provider, model, operation, start, end, success, usage = {} }) {
  if (!names.includes(type)) throw new Error('Unknown trace destination');
  const traceId = randomBytes(16).toString('hex');
  const attributes = {
    'gen_ai.operation.name': operation,
    'gen_ai.provider.name': provider,
    'gen_ai.system': provider,
    'gen_ai.request.model': model,
    'gen_ai.response.model': model,
  };
  for (const [key, value] of Object.entries({
    input_tokens: usage.input_tokens ?? usage.prompt_tokens,
    output_tokens: usage.output_tokens ?? usage.completion_tokens,
  })) {
    if (Number.isSafeInteger(value) && value >= 0) attributes['gen_ai.usage.' + key] = value;
  }
  if (typeof usage.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0) {
    attributes['postbox.reported_cost'] = usage.cost;
  }
  const headers = { ...profile.headers, 'Content-Type': 'application/x-protobuf' };
  let auth;
  if (type === 'langfuse') {
    auth = profile.publicKey + ':' + profile.secretKey;
    attributes['langfuse.observation.type'] = 'generation';
    attributes['langfuse.observation.model.name'] = model;
  }
  if (type === 'langsmith') {
    headers['x-api-key'] = profile.apiKey;
    headers['Langsmith-Project'] = profile.project || 'postbox';
    attributes['langsmith.span.kind'] = 'llm';
  }
  const span = {
    resource: { attributes: { 'service.name': 'postbox' } },
    instrumentationScope: { name: 'postbox' }, name: 'postbox.' + operation,
    spanContext: () => ({ traceId, spanId: randomBytes(8).toString('hex'), traceFlags: 1 }),
    kind: 2, startTime: hr(start), endTime: hr(Math.max(end, start + 1)),
    attributes, status: { code: success ? 1 : 2 }, events: [], links: [],
  };
  return { traceId, url: profile.url, headers, auth, body: ProtobufTraceSerializer.serializeRequest([span]) };
}

export function notification(target, message) {
  const headers = { 'Content-Type': 'application/json' };
  const text = 'Postbox · ' + message;
  let body, url = target.url;
  switch (target.type) {
    case 'slack': body = { text }; break;
    case 'discord': body = { content: text, allowed_mentions: { parse: [] } }; break;
    case 'gotify': headers['X-Gotify-Key'] = target.token; body = { title: 'Postbox', message }; break;
    case 'ntfy':
      if (target.token) headers.Authorization = 'Bearer ' + target.token;
      return { url, headers: { ...headers, 'Content-Type': 'text/plain' }, body: text };
    case 'email':
      url = 'https://api.resend.com/emails';
      headers.Authorization = 'Bearer ' + target.token;
      body = { from: target.from, to: [target.to], subject: 'Postbox health update', text };
      break;
    case 'webhook':
      if (target.token) headers.Authorization = 'Bearer ' + target.token;
      body = { text };
      break;
    default: throw new Error('Unknown notification type');
  }
  return { url, headers, body: JSON.stringify(body) };
}

// Server-side milestones only. Never send the request, identity, brand, channel or draft.
export function analyticsRequest(target, event) {
  if (!['idea_created', 'draft_created', 'approved', 'scheduled', 'handed_off', 'buffer_draft', 'published'].includes(event)) return;
  return {
    url: target.url, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: target.token, event, properties: {
      distinct_id: randomUUID(), $process_person_profile: false, $geoip_disable: true,
    } }),
  };
}
