import { parse } from 'parse5';

// Only canonical store endpoints may be fetched. No caller-supplied hosts,
// request options, selectors, script execution or redirect following.
const chrome = /^https:\/\/chromewebstore\.google\.com\/detail\/(?:[a-zA-Z0-9_-]{1,160}\/)?[a-p]{32}\/?(?:\?hl=en)?$/;
const firefox = /^https:\/\/addons\.mozilla\.org\/api\/v5\/addons\/addon\/[a-zA-Z0-9_-][a-zA-Z0-9_@.-]{0,199}\/?$/;
const addonPage = /^https:\/\/addons\.mozilla\.org\/(?:[a-zA-Z-]{2,12}\/)?firefox\/addon\/([a-zA-Z0-9_-]{1,200})\/?$/;
export const validVersion = value => typeof value === 'string' && /^[0-9][0-9a-zA-Z._+-]{0,63}$/.test(value);

export function listings(urls) {
  if (!Array.isArray(urls) || !urls.length || urls.length > 2) return;
  const stores = [];
  for (let url of urls) {
    if (typeof url !== 'string' || /\s/.test(url)) return;
    const slug = addonPage.exec(url)?.[1];
    if (slug) url = 'https://addons.mozilla.org/api/v5/addons/addon/' + slug + '/';
    const store = chrome.test(url) ? 'Chrome' : firefox.test(url) ? 'Firefox' : null;
    if (!store || stores.some(item => item.store === store)) return;
    stores.push({ store, url: store === 'Chrome' ? url.split('?')[0] + '?hl=en' : url.replace(/\/?$/, '/') });
  }
  return stores;
}

function chromeVersion(html) {
  const labels = [];
  const skip = new Set(['script', 'style', 'template', 'noscript', '#comment']);
  function text(node) {
    if (skip.has(node.nodeName)) return '';
    if (node.nodeName === '#text') return node.value.trim();
    return (node.childNodes ?? []).map(text).filter(Boolean).join(' ');
  }
  const stack = [parse(html)];
  while (stack.length) {
    const node = stack.pop();
    if (skip.has(node.nodeName)) continue;
    if (node.nodeName === '#text' && node.value.trim() === 'Version') {
      // The label may be a span inside a dt/div. Only climb wrappers
      // containing the label alone, never search for a nearby number.
      if (labels.length) return null;
      let label = node;
      while (label.parentNode) {
        const siblings = label.parentNode.childNodes;
        const adjacent = siblings.slice(siblings.indexOf(label) + 1).find(n =>
          n.nodeName !== '#comment' && (n.nodeName !== '#text' || n.value.trim()));
        if (adjacent) {
          labels.push(text(adjacent));
          break;
        }
        if (text(label.parentNode) !== 'Version') { labels.push(null); break; }
        label = label.parentNode;
      }
    }
    for (const child of node.childNodes ?? []) stack.push(child);
  }
  return labels.length === 1 ? labels[0] : null;
}

function firefoxVersion(body) {
  const parsed = JSON.parse(body);
  // JSON.parse keeps the last duplicate key. Reject ambiguous objects
  // rather than trusting a later version over the first one.
  const stack = [];
  for (const [token] of body.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    if (token === '{') stack.push(new Set());
    else if (token === '}') stack.pop();
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1));
      if (stack.at(-1).has(key)) return null;
      stack.at(-1).add(key);
    }
  }
  return parsed?.current_version?.version;
}

async function read({ store, url }, request) {
  const limit = 2 * 1024 * 1024;
  const signal = AbortSignal.timeout(10000);
  const response = await request(url, {
    redirect: 'error', signal, cache: 'no-store', headers: { 'Accept-Language': 'en' },
  });
  const reader = response.body?.getReader();
  try {
    if (!reader || response.status !== 200 || response.redirected || Number(response.headers.get('content-length')) > limit) return null;
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (mime !== (store === 'Chrome' ? 'text/html' : 'application/json')) return null;
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) return null;
      chunks.push(value);
    }
    const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    return store === 'Chrome' ? chromeVersion(body) : firefoxVersion(body);
  } finally {
    void reader?.cancel().catch(() => {});
  }
}

export async function checkListings(urls, target, request = fetch) {
  const stores = listings(urls);
  if (!stores || !validVersion(target)) throw new Error('Invalid listing configuration');
  const results = await Promise.all(stores.map(async item => {
    const value = await read(item, request).catch(() => null);
    return { store: item.store, version: validVersion(value) ? value : null };
  }));
  return { results, matches: results.every(r => r.version === target) };
}
