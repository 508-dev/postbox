// Use the channel type for guidance. Keep private account and target labels out of batch requests.
export function ctaGuidance(destination) {
  const { network, name, provider } = destination;
  const profile = provider === 'manual' && /\bfacebook\b/i.test(name) && /\b(personal|profile)\b/i.test(name);
  if (profile && (network === 'custom' || network === 'facebook_page')) {
    return 'Personal Facebook profile. If asking readers to follow a named Page, use @ followed by the exact Page name supplied. Never say “follow this page”.';
  }
  if (network === 'facebook_page') {
    return 'For a follow request on the promoted brand’s own Facebook Page, say “follow this page”. When introducing another Page, use @ with its supplied name. Never tag this Page itself.';
  }
  if (['linkedin', 'threads', 'bluesky'].includes(network)) {
    const mention = network === 'linkedin'
      ? 'For a relevant cross-promotion, name the other company Page as supplied. Never @mention the author or their own posting Page.'
      : 'Use only supplied handles for other accounts. Never tag the speaker.';
    return mention + ' For a general invitation to learn more, prefer the supplied main website URL over a Facebook tag. Keep the speaker’s perspective.';
  }
  return '';
}

// A hint for the writer, never a transformation of approved copy.
export function markdownExample(text) {
  const link = text.match(/!?\[[^\]\n]{1,300}\]\([^\s)]+\)/u);
  if (link) return link[0];
  for (const line of text.split('\n')) {
    const block = line.match(/^ {0,3}(?:#{1,6}\s+|>\s+|\*\s+|```|~~~)/u);
    if (block) return line.trim();
    // Skip markers inside a URL query or path without changing the quoted excerpt.
    const marks = /(?<![\p{L}\p{N}_@/])(\*{1,3}|_{1,3}|~~|`)(?![\s*_`~]).{1,500}?(?<!\s)\1(?![\p{L}\p{N}_])/gu;
    for (const match of line.matchAll(marks)) {
      const token = line.slice(0, match.index).split(/\s/u).at(-1);
      if (!/(?:https?:\/\/|www\.)/i.test(token)) return match[0];
    }
  }
  return '';
}
