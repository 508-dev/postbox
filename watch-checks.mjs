import { parse } from 'parse5';
import { endpointFor, normalizeText, presets } from './public/watch-rules.js';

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

function jsonField(body, path, stringsOnly) {
  // Never approve a rounded value. Accept canonical, safe JSON integers only.
  const parsed = JSON.parse(body, (_, value, context) => {
    if (typeof value !== 'number') return value;
    return Number.isSafeInteger(value) && context.source === String(value) ? value : null;
  });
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
  let value = parsed;
  for (const part of path.split('.')) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, part)) return null;
    value = value[part];
  }
  if (typeof value === 'string') return value;
  return !stringsOnly && (typeof value === 'boolean' || Number.isSafeInteger(value)) ? String(value) : null;
}

function pageText(html, id) {
  const root = parse(html);
  const skip = new Set(['script', 'style', 'template', 'noscript', 'head', '#comment']);
  let start;
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (id ? node.attrs?.some(a => a.name === 'id' && a.value === id) : node.tagName === 'body') {
      if (start) return null;
      start = node;
    }
    for (const child of node.childNodes ?? []) stack.push(child);
  }
  if (!start || skip.has(start.nodeName)) return null;
  const parts = [];
  function collect(node) {
    if (skip.has(node.nodeName)) return;
    if (node.nodeName === '#text') parts.push(node.value);
    const block = ['p','div','section','li','br','h1','h2','h3','h4','article','header','footer'].includes(node.tagName);
    if (block) parts.push(' ');
    for (const child of node.childNodes ?? []) collect(child);
    if (block) parts.push(' ');
  }
  collect(start);
  return normalizeText(parts.join('')) || null;
}

function compare(rule, response) {
  if (response === 'draft') return { value: '404', matches: false };
  if (rule.kind === 'page' && response === 'live') return { value: '200', matches: true };
  if (typeof response?.body !== 'string') return { value: null, matches: false };
  const { body } = response;
  if (rule.kind === 'contains') {
    const text = pageText(body);
    const matches = !!text?.includes(rule.target);
    return { value: !text ? null : matches ? 'Found' : 'Not found', matches };
  }
  const field = rule.preset ? presets[rule.preset].path : rule.field;
  let value;
  if (rule.preset === 'chrome') value = chromeVersion(body);
  else if (rule.kind === 'element') value = pageText(body, field);
  else value = jsonField(body, field, !!rule.preset);
  if (!value || value.length > 100 || (['chrome', 'firefox'].includes(rule.preset) && !/^[0-9][\w.+-]{0,63}$/.test(value))) value = null;
  return { value, matches: value !== null && value === rule.target };
}

export async function checkRelease(checks, request) {
  const reads = new Map();
  const results = await Promise.all(checks.map(async rule => {
    const url = endpointFor(rule);
    const format = rule.kind === 'page' ? undefined : rule.kind === 'json' || presets[rule.preset]?.path ? 'json' : 'html';
    const key = JSON.stringify([url, format]);
    try {
      if (!reads.has(key)) reads.set(key, request(new URL(url), { format }));
      return compare(rule, await reads.get(key));
    } catch {
      return { value: null, matches: false };
    }
  }));
  return { results, matches: results.length > 0 && results.every(r => r.matches) };
}
