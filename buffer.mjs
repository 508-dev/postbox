import { measureText } from './public/text-length.js';
export { countText } from './public/text-length.js';

export const networks = [
  { id: 'instagram', name: 'Instagram', limit: 2200, unit: 'characters', buffer: false },
  { id: 'threads', name: 'Threads', limit: 500, unit: 'bytes', buffer: true, bufferUnit: 'UTF-16 units' },
  { id: 'facebook_page', name: 'Facebook Pages', limit: 5000, unit: 'UTF-16 units', buffer: true },
  { id: 'linkedin', name: 'LinkedIn', limit: 3000, unit: 'UTF-16 units', buffer: true },
  { id: 'facebook_group', name: 'Facebook Groups', limit: 5000, unit: 'UTF-16 units', buffer: false },
  { id: 'reddit', name: 'Reddit', limit: null, unit: 'characters', buffer: false },
  { id: 'email', name: 'Email', limit: null, unit: 'characters', buffer: false },
  { id: 'bluesky', name: 'Bluesky', limit: 300, unit: 'graphemes', buffer: true, maxBytes: 3000 },
  { id: 'twitter', name: 'X (Twitter)', limit: 280, unit: 'characters', buffer: false },
  { id: 'mastodon', name: 'Mastodon', limit: 500, unit: 'characters', buffer: true, bufferUnit: 'UTF-16 units' },
  { id: 'custom', name: 'Custom', limit: null, unit: 'characters', buffer: false },
];

const BUFFER_URL = 'https://api.buffer.com';
const FIND_CHANNELS = `
  query FindChannels($input: ChannelsInput!) {
    channels(input: $input) {
      id
      name
      displayName
      service
      type
      isLocked
      isDisconnected
      metadata { ... on MastodonMetadata { maxCharacters } }
    }
  }
`;

function bufferRequest(token, query, variables) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, variables }),
  };
}

function supportsBuffer(network) {
  return networks.some(entry => entry.id === network && entry.buffer);
}

function discoveryError() {
  return new Error('Provider did not return a valid destination list.');
}

export async function readBufferPages({ token, channelId, organizationId, network, fetchImpl = globalThis.fetch }) {
  // Request annotation labels only. Never request the post body or follow a returned URL.
  const linkedin = network === 'linkedin';
  const fragment = linkedin ? 'LinkedInPostMetadata { annotations { type content text url } }' :
    'FacebookPostMetadata { annotations { type content text } }';
  const query = `query DraftMentions($input: PostsInput!) {
    posts(input: $input, first: 20) {
      edges { node { channelId metadata { ... on ${fragment} } } }
    }
  }`;
  const input = { organizationId, filter: { channelIds: [channelId], status: ['draft'] } };
  const result = await discoverJson(fetchImpl, BUFFER_URL, bufferRequest(token, query, { input }));
  const edges = result?.data?.posts?.edges;
  if (result?.errors || !Array.isArray(edges)) throw discoveryError();
  const pages = new Map();
  for (const edge of edges) {
    const post = edge?.node;
    if (post?.channelId !== channelId || !Array.isArray(post.metadata?.annotations)) continue;
    for (const tag of post.metadata.annotations) {
      if (typeof tag?.content !== 'string' || typeof tag.text !== 'string' || !tag.text.trim() ||
          tag.text.length > 160 || /\p{Cc}/u.test(tag.text) || tag.text.includes(token)) continue;
      const name = tag.text.trim();
      if (linkedin) {
        const id = /^urn:li:organization:([1-9]\d{0,29})$/.exec(tag.content)?.[1];
        const vanityName = typeof tag.url === 'string' &&
          /^https:\/\/(?:www\.)?linkedin\.com\/company\/([a-zA-Z0-9_-]{1,150})\/?$/.exec(tag.url)?.[1];
        if (tag.type !== 'annotation' || !id || !vanityName || vanityName.includes(token) || pages.has(id)) continue;
        pages.set(id, { id, name, vanityName });
      } else {
        if (tag.type !== 'mention' || !/^[1-9]\d{0,29}$/.test(tag.content) || pages.has(tag.content)) continue;
        pages.set(tag.content, { id: tag.content, name });
      }
      if (pages.size === 100) return [...pages.values()];
    }
  }
  return [...pages.values()];
}

export async function readBufferStatus({ token, channelId, bufferId, fetchImpl = globalThis.fetch }) {
  const reply = await discoverJson(fetchImpl, BUFFER_URL, bufferRequest(token,
    'query PostStatus($input: PostInput!) { post(input: $input) { id channelId status sentAt externalLink dueAt } }',
    { input: { id: bufferId } }));
  const post = reply.data?.post;
  if (reply.errors || !post || post.id !== bufferId || post.channelId !== channelId ||
      !['draft', 'error', 'needs_approval', 'scheduled', 'sending', 'sent'].includes(post.status)) {
    throw new Error('Buffer status unavailable.');
  }
  const { status, sentAt, externalLink, dueAt } = post;
  return { status, sentAt, externalLink, dueAt };
}

export async function discoverTargets({ provider, token, remoteId, organizations = false, reportIssue, fetchImpl = globalThis.fetch } = {}) {
  try {
    if (typeof token !== 'string' || !token.trim()) throw discoveryError();
    if (provider === 'buffer' && organizations) {
      const payload = await discoverJson(fetchImpl, BUFFER_URL,
        bufferRequest(token, 'query Organizations { account { organizations { id name } } }', {}));
      const rows = payload.data?.account?.organizations;
      if (payload.errors || !Array.isArray(rows)) throw discoveryError();
      return rows.map(({ id, name }) => {
        if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || typeof name !== 'string' ||
          !name.trim() || name.includes(token) || id.includes(token)) throw discoveryError();
        return { id, name: name.trim() };
      });
    }
    if (provider === 'buffer' && typeof remoteId === 'string' && remoteId.trim()) {
      const options = bufferRequest(token, FIND_CHANNELS, {
        input: { organizationId: remoteId, ...(!reportIssue && { filter: { isLocked: false } }) },
      });
      const payload = await discoverJson(fetchImpl, BUFFER_URL, options);
      if (Object.hasOwn(payload, 'errors') || !Array.isArray(payload.data?.channels)) throw discoveryError();
      return payload.data.channels.flatMap(channel => {
        if (channel?.isLocked !== false || channel.isDisconnected !== false) {
          if (channel?.isLocked === true) reportIssue?.(channel.id, 'locked');
          else if (channel?.isDisconnected === true) reportIssue?.(channel.id, 'disconnected');
          return [];
        }
        const network = channel.service === 'facebook' && channel.type === 'page'
          ? 'facebook_page'
          : channel.service;
        if (channel.service === 'facebook_page' || !supportsBuffer(network)) return [];
        const entry = target(channel.id, channel.displayName?.trim() || channel.name?.trim(), network, token);
        const max = channel.metadata?.maxCharacters;
        // Buffer reads the instance limit. Postbox stores up to 8,000 units per draft.
        if (network === 'mastodon' && Number.isSafeInteger(max) && max > 0) entry.limit = Math.min(8000, max);
        return [entry];
      });
    }
    if (provider === 'metricool' && /^\d+$/.test(String(remoteId))) {
      const url = new URL('https://app.metricool.com/api/admin/simpleProfiles');
      url.searchParams.set('userId', remoteId);
      const payload = await discoverJson(fetchImpl, url.href, {
        method: 'GET',
        headers: { 'X-Mc-Auth': token },
      });
      if (!Array.isArray(payload)) throw discoveryError();
      return payload.map(brand => {
        const id = brand.blogId ?? brand.id;
        if (!(typeof id === 'string' || Number.isSafeInteger(id)) || !/^\d+$/.test(String(id))) {
          throw discoveryError();
        }
        return target(String(id), brand.label?.trim() || brand.name?.trim() || `Brand ${id}`, null, token);
      });
    }
    throw discoveryError();
  } catch {
    throw discoveryError();
  }
}

function target(id, name, network, token) {
  if (![id, name].every(value => typeof value === 'string' && value.trim() && !value.includes(token))) {
    throw discoveryError();
  }
  return { id, name, network };
}

function discoverJson(fetchImpl, url, options) {
  return withDeadline(async signal => {
    const response = await fetchImpl(url, { ...options, redirect: 'error', signal });
    if (response.redirected || response.status !== 200) throw discoveryError();
    return response.json();
  });
}

const createMutation = queue => `
  mutation ${queue ? 'QueuePost' : 'CreateDraftPost'}($input: CreatePostInput!) {
    createPost(input: $input) {
      __typename
      ... on PostActionSuccess {
        post { id ${queue ? 'channelId status dueAt schedulingType' : ''} }
      }
      ... on MutationError {
        message
      }
    }
  }
`;

function uncertain() {
  return { status: 'uncertain', message: 'Buffer did not confirm the draft outcome. Check Buffer before retrying.' };
}

// Only the explicit queue entry point can produce a public mutation. Never
// take saveToDraft or scheduling options from a caller's draft payload.
export const sendBufferDraft = input => sendPost(input, false);
export const queueBufferPost = input => sendPost(input, true);

async function sendPost({ token, channelId, text, network, limit, annotations = [], fetchImpl = globalThis.fetch } = {}, queue) {
  if (![token, channelId, text].every(value => typeof value === 'string' && value.trim())) {
    return { status: 'rejected', message: 'Buffer token, channel, and draft text are required.' };
  }

  const destination = networks.find(entry => entry.id === network && entry.buffer);
  if (!destination) {
    return { status: 'rejected', message: 'This network does not support Buffer draft handoff.' };
  }
  const { count, bytes } = measureText(text, {
    network,
    provider: 'buffer', unit: destination.bufferUnit ?? destination.unit,
  });
  const max = network === 'mastodon' && Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 8000) : destination.limit;
  if (count > max) {
    return { status: 'rejected', message: 'Draft text exceeds the network limit.' };
  }
  if (destination.maxBytes !== undefined && bytes > destination.maxBytes) {
    return { status: 'rejected', message: 'Draft text exceeds the network byte limit.' };
  }

  async function request(signal) {
    const input = {
      channelId,
      text,
      schedulingType: 'automatic',
      mode: 'addToQueue',
      saveToDraft: !queue,
      // See https://developers.buffer.com/types/CreatePostInput.html
      assets: [],
      needsApproval: false,
    };
    if (network === 'facebook_page') {
      input.metadata = { facebook: { type: 'post', annotations } };
    } else if (network === 'linkedin' && annotations.length) {
      input.metadata = { linkedin: { annotations: annotations.map(({ content: id, text: localizedName,
        indices: [start, end], url: link, vanityName }) => ({
        id, entity: 'urn:li:organization:' + id, start, length: end - start, link, localizedName, vanityName,
      })) } };
    }
    const response = await fetchImpl(BUFFER_URL, {
      ...bufferRequest(token, createMutation(queue), { input }),
      redirect: 'error',
      signal,
    });

    if (response.redirected) return uncertain();
    if ([401, 403].includes(response.status)) {
      return { status: 'rejected', message: 'Buffer denied access. Check the token and channel permissions.' };
    }
    if (response.status !== 200) return uncertain();

    const payload = await response.json();
    if (Object.hasOwn(payload, 'errors')) return uncertain();

    const result = payload.data?.createPost;
    if (result?.__typename === 'PostActionSuccess') {
      const id = result.post?.id;
      if (typeof id === 'string' && id.trim() && !id.includes(token)) {
        if (queue) {
          const post = result.post;
          if (post.channelId !== channelId) return uncertain();
          if (['draft', 'needs_approval'].includes(post.status)) return { status: 'draft', id };
          if (post.schedulingType !== 'automatic' || !['scheduled', 'sending', 'sent'].includes(post.status) ||
              typeof post.dueAt !== 'string' || !Number.isFinite(Date.parse(post.dueAt))) return uncertain();
          return { status: 'queued', id, dueAt: new Date(post.dueAt).toISOString() };
        }
        return { status: 'success', id };
      }
      return uncertain();
    }
    const explicitRejection = ['InvalidInputError', 'LimitReachedError', 'NotFoundError', 'UnauthorizedError'];
    if (explicitRejection.includes(result?.__typename) && typeof result.message === 'string' && !Object.hasOwn(result, 'post')) {
      return { status: 'rejected', message: 'Buffer rejected the draft. Check the channel settings and draft text.' };
    }
    return uncertain();
  }

  try {
    return await withDeadline(request);
  } catch {
    return uncertain();
  }
}

async function withDeadline(request) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('Provider request timed out'));
    }, 10_000);
  });

  try {
    return await Promise.race([deadline, request(controller.signal)]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
