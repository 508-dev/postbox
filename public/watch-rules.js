// These are the only shortcuts that can target origins outside Supported sites.
// Both the composer and the server use the same listing rules.
export const presets = {
  chrome: { name: 'Chrome Web Store', label: 'Extension version', host: 'chromewebstore.google.com',
    pattern: /^https:\/\/chromewebstore\.google\.com\/detail\/([a-zA-Z0-9_-]{1,160}\/[a-p]{32})\/?(?:\?hl=en)?$/,
    endpoint: slug => 'https://chromewebstore.google.com/detail/' + slug + '?hl=en' },
  firefox: { name: 'Firefox Add-ons', label: 'Add-on version', host: 'addons.mozilla.org',
    pattern: /^https:\/\/addons\.mozilla\.org\/(?:(?:[a-zA-Z-]{2,12}\/)?firefox\/addon\/([a-zA-Z0-9_-]{1,200})|api\/v5\/addons\/addon\/([a-zA-Z0-9_-][a-zA-Z0-9_@.-]{0,199}))\/?$/,
    endpoint: slug => 'https://addons.mozilla.org/api/v5/addons/addon/' + slug + '/', path: 'current_version.version' },
  github: { name: 'GitHub Releases', label: 'Latest release tag', host: 'github.com',
    pattern: /^https:\/\/github\.com\/([a-zA-Z0-9_-]{1,39}\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99})(?:\/releases(?:\/latest)?)?\/?$/,
    endpoint: slug => 'https://api.github.com/repos/' + slug + '/releases/latest', path: 'tag_name' },
  npm: { name: 'npm', label: 'Latest package version', host: 'www.npmjs.com',
    pattern: /^https:\/\/www\.npmjs\.com\/package\/((?:@[a-z0-9_-]+\/)?[a-z0-9_-][a-z0-9_.-]{0,213})\/?$/,
    endpoint: slug => 'https://registry.npmjs.org/' + slug.replaceAll('/', '%2F'), path: 'dist-tags.latest' },
};

export const modes = {
  page: 'Page is available (HTTP 200)',
  contains: 'Page contains text',
  element: 'Element text matches',
  json: 'JSON field matches',
};
export const normalizeText = value => value.replace(/\s+/gu, ' ').trim();
export const validPresets = list => Array.isArray(list) && list.length <= Object.keys(presets).length &&
  list.every(id => typeof id === 'string' && Object.hasOwn(presets, id)) && new Set(list).size === list.length;

export function presetFor(url) {
  const hostname = URL.parse(url)?.hostname;
  return Object.keys(presets).find(id => presets[id].host === hostname);
}

export function endpointFor(rule) {
  if (!rule.preset) return rule.url;
  const preset = presets[rule.preset];
  const match = preset.pattern.exec(rule.url);
  return match && preset.endpoint(match[1] ?? match[2]);
}

export function normalizeChecks(checks, { publicSites = [], watchPresets = [] }) {
  if (!Array.isArray(checks) || !checks.length || checks.length > 5) throw new Error('Choose one to five conditions.');
  const seen = new Set();
  let extensionVersion;
  return checks.map(input => {
    if (!input || Object.keys(input).some(key => !['url','kind','field','target'].includes(key))) throw new Error('Check the condition fields.');
    const { url, kind, target, field } = input;
    if (typeof url !== 'string' || url.length > 1600 || !/^https:\/\/[^/@?#]+(?:\/|$)/i.test(url) || /[\\#\s\p{Cc}]/u.test(url)) {
      throw new Error('Use a final public HTTPS URL without a fragment or credentials.');
    }
    const parsed = URL.parse(url);
    if (!parsed || parsed.href.length > 1600 || parsed.port || parsed.username || parsed.password) throw new Error('Check the HTTPS URL.');
    const preset = presetFor(url);
    const rule = { url: parsed.href, kind };
    if (preset && (kind === 'preset' || ['chrome','firefox'].includes(preset))) {
      if (kind !== 'preset' || !watchPresets.includes(preset)) throw new Error('Enable the matching preset in Settings → Supported sites.');
      rule.preset = preset;
      if (!presets[preset].pattern.test(url)) throw new Error('Paste the full public ' + presets[preset].name + ' listing URL.');
      if (preset === 'chrome' || preset === 'firefox') {
        if (typeof target !== 'string' || !/^[0-9][0-9a-zA-Z._+-]{0,63}$/.test(target) ||
            (extensionVersion && extensionVersion !== target)) throw new Error('Use the same exact version for both extension stores.');
        extensionVersion = target;
        rule.url = endpointFor(rule);
      }
    } else {
      if (typeof kind !== 'string' || !Object.hasOwn(modes, kind)) throw new Error('Choose a supported check.');
      if (!publicSites.includes(parsed.origin) || url.includes('?')) throw new Error('Choose a site from Settings → Supported sites and omit query strings.');
    }
    if (kind === 'element') {
      if (typeof field !== 'string' || !/^#?[a-zA-Z][a-zA-Z0-9_-]{0,79}$/.test(field)) throw new Error('Enter an element ID such as #release.');
      rule.field = field.replace(/^#/, '');
    } else if (kind === 'json') {
      if (typeof field !== 'string' || field.length > 160 || !/^[\w-]+(?:\.[\w-]+){0,9}$/.test(field)) throw new Error('Enter a field such as release.version.');
      rule.field = field;
    } else if (field !== undefined) throw new Error('This check does not use a field.');
    if (kind !== 'page') {
      if (typeof target !== 'string' || !target.trim() || target.length > 100) throw new Error('Enter the expected text (up to 100 characters).');
      rule.target = ['contains','element'].includes(kind) ? normalizeText(target) : target;
    } else if (target !== undefined) throw new Error('Page availability only checks for HTTP 200 HTML.');
    const key = JSON.stringify([endpointFor(rule), kind, rule.field, kind === 'contains' && rule.target]);
    if (seen.has(key)) throw new Error('Remove the duplicate condition.');
    seen.add(key);
    return rule;
  });
}
