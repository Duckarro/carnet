'use strict';
// Link metadata for URL smart links: site name, page title, label ("YouTube - Me at the zoo")
// and favicon. Uses oEmbed for video/music sites, otherwise fetches the page HTML (6 s, ≤ 1 MB)
// through Chromium's network stack. Results are cached in userData/state/linkcache.json.
// getLinkMeta() never throws.

const { domainToUnicode } = require('node:url');
const { readState, writeState, writeStateSync } = require('./files');
const i18n = require('./i18n');

const PAGE_TIMEOUT_MS = 6000;
const ICON_TIMEOUT_MS = 4000;
const MAX_PAGE_BYTES = 1024 * 1024;
const MAX_ICON_BYTES = 64 * 1024;
const MAX_JSON_BYTES = 256 * 1024;
const MAX_ENTRIES = 3000;
const MAX_ICONS = 500;
const DAY = 24 * 3600 * 1000;
const TTL_OK = 30 * DAY;
const TTL_FAIL = 3600 * 1000;
const MAX_CONCURRENT = 4;
const CACHE_KEY = 'linkcache';

// ---------------------------------------------------------------------------------------------
// Known sites
// ---------------------------------------------------------------------------------------------

/** [host suffix, display name, optional path test] — first match wins. */
const KNOWN_SITES = [
  ['music.youtube.com', 'YouTube Music'],
  ['youtube.com', 'YouTube'],
  ['youtu.be', 'YouTube'],
  ['youtube-nocookie.com', 'YouTube'],
  ['gist.github.com', 'GitHub Gist'],
  ['github.com', 'GitHub'],
  ['github.io', 'GitHub Pages'],
  ['gitlab.com', 'GitLab'],
  ['bitbucket.org', 'Bitbucket'],
  ['reddit.com', 'Reddit'],
  ['redd.it', 'Reddit'],
  ['x.com', 'X'],
  ['twitter.com', 'X'],
  ['t.co', 'X'],
  ['discord.com', 'Discord'],
  ['discord.gg', 'Discord'],
  ['discordapp.com', 'Discord'],
  ['twitch.tv', 'Twitch'],
  ['wikipedia.org', 'Wikipédia'],
  ['wiktionary.org', 'Wiktionnaire'],
  ['wikimedia.org', 'Wikimedia'],
  ['docs.google.com', 'Google Sheets', (p) => p.startsWith('/spreadsheets')],
  ['docs.google.com', 'Google Slides', (p) => p.startsWith('/presentation')],
  ['docs.google.com', 'Google Forms', (p) => p.startsWith('/forms')],
  ['docs.google.com', 'Google Docs'],
  ['drive.google.com', 'Google Drive'],
  ['maps.google.com', 'Google Maps'],
  ['maps.app.goo.gl', 'Google Maps'],
  ['google.com', 'Google Maps', (p) => p.startsWith('/maps')],
  ['google.fr', 'Google Maps', (p) => p.startsWith('/maps')],
  ['mail.google.com', 'Gmail'],
  ['calendar.google.com', 'Google Agenda'],
  ['photos.google.com', 'Google Photos'],
  ['translate.google.com', 'Google Traduction'],
  ['play.google.com', 'Google Play'],
  ['google.com', 'Google'],
  ['google.fr', 'Google'],
  ['stackoverflow.com', 'Stack Overflow'],
  ['superuser.com', 'Super User'],
  ['serverfault.com', 'Server Fault'],
  ['stackexchange.com', 'Stack Exchange'],
  ['spotify.com', 'Spotify'],
  ['spotify.link', 'Spotify'],
  ['netflix.com', 'Netflix'],
  ['instagram.com', 'Instagram'],
  ['tiktok.com', 'TikTok'],
  ['facebook.com', 'Facebook'],
  ['fb.com', 'Facebook'],
  ['fb.watch', 'Facebook'],
  ['linkedin.com', 'LinkedIn'],
  ['store.steampowered.com', 'Steam'],
  ['steamcommunity.com', 'Steam'],
  ['steampowered.com', 'Steam'],
  ['notion.so', 'Notion'],
  ['notion.site', 'Notion'],
  ['figma.com', 'Figma'],
  ['artstation.com', 'ArtStation'],
  ['sketchfab.com', 'Sketchfab'],
  ['blendermarket.com', 'Blender Market'],
  ['superhivemarket.com', 'Superhive (Blender Market)'],
  ['blender.org', 'Blender'],
  ['gumroad.com', 'Gumroad'],
  ['pinterest.com', 'Pinterest'],
  ['pinterest.fr', 'Pinterest'],
  ['pin.it', 'Pinterest'],
  ['imgur.com', 'Imgur'],
  ['learn.microsoft.com', 'Microsoft Learn'],
  ['docs.microsoft.com', 'Microsoft Learn'],
  ['support.microsoft.com', 'Support Microsoft'],
  ['microsoft.com', 'Microsoft'],
  ['onedrive.live.com', 'OneDrive'],
  ['1drv.ms', 'OneDrive'],
  ['outlook.live.com', 'Outlook'],
  ['developer.mozilla.org', 'MDN'],
  ['npmjs.com', 'npm'],
  ['pypi.org', 'PyPI'],
  ['vimeo.com', 'Vimeo'],
  ['dailymotion.com', 'Dailymotion'],
  ['dai.ly', 'Dailymotion'],
  ['soundcloud.com', 'SoundCloud'],
  ['bandcamp.com', 'Bandcamp'],
  ['deezer.com', 'Deezer'],
  ['medium.com', 'Medium'],
  ['dropbox.com', 'Dropbox'],
  ['itch.io', 'itch.io'],
  ['epicgames.com', 'Epic Games'],
  ['unrealengine.com', 'Unreal Engine'],
  ['fab.com', 'Fab'],
  ['unity.com', 'Unity'],
  ['assetstore.unity.com', 'Unity Asset Store'],
  ['gog.com', 'GOG'],
  ['humblebundle.com', 'Humble Bundle'],
  ['patreon.com', 'Patreon'],
  ['ko-fi.com', 'Ko-fi'],
  ['kickstarter.com', 'Kickstarter'],
  ['behance.net', 'Behance'],
  ['dribbble.com', 'Dribbble'],
  ['deviantart.com', 'DeviantArt'],
  ['cgtrader.com', 'CGTrader'],
  ['turbosquid.com', 'TurboSquid'],
  ['polyhaven.com', 'Poly Haven'],
  ['canva.com', 'Canva'],
  ['trello.com', 'Trello'],
  ['bsky.app', 'Bluesky'],
  ['threads.net', 'Threads'],
  ['threads.com', 'Threads'],
  ['t.me', 'Telegram'],
  ['whatsapp.com', 'WhatsApp'],
  ['wa.me', 'WhatsApp'],
  ['huggingface.co', 'Hugging Face'],
  ['claude.ai', 'Claude'],
  ['chatgpt.com', 'ChatGPT'],
  ['archive.org', 'Internet Archive'],
  ['imdb.com', 'IMDb'],
  ['allocine.fr', 'AlloCiné'],
  ['letterboxd.com', 'Letterboxd'],
  ['ebay.com', 'eBay'],
  ['ebay.fr', 'eBay'],
  ['etsy.com', 'Etsy'],
  ['aliexpress.com', 'AliExpress'],
  ['leboncoin.fr', 'leboncoin'],
  ['apple.com', 'Apple'],
  ['paypal.com', 'PayPal'],
  ['deepl.com', 'DeepL'],
];

/** Display name of a known site, or null. */
function knownSite(u) {
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (/(^|\.)amazon\.(com|fr|de|co\.uk|it|es|ca|co\.jp|com\.be|nl|se|pl|com\.br|com\.mx|in|com\.au)$/.test(host) || host === 'amzn.to' || host === 'amzn.eu') {
    return 'Amazon';
  }
  for (const [suffix, name, test] of KNOWN_SITES) {
    if (host !== suffix && !host.endsWith(`.${suffix}`)) continue;
    if (test && !test(u.pathname)) continue;
    return name;
  }
  return null;
}

/**
 * Display form of a site name in the UI language. KNOWN_SITES (and the cache) keep the French names; the
 * ones that are words rather than brands are translated when a result leaves this module.
 */
function localSiteName(name) {
  switch (name) {
    case 'Wikipédia': return i18n.t('Wikipédia');
    case 'Wiktionnaire': return i18n.t('Wiktionnaire');
    case 'Google Agenda': return i18n.t('Google Agenda');
    case 'Google Traduction': return i18n.t('Google Traduction');
    default: return name;
  }
}

const isYouTube = (u) => /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i.test(u.hostname);

/** oEmbed endpoint for a URL, or null. */
function oembedEndpoint(u) {
  const host = u.hostname.toLowerCase();
  const enc = (x) => encodeURIComponent(x);
  if (isYouTube(u)) {
    let target = u.href;
    if (/^music\.youtube\.com$/i.test(host)) target = `https://www.youtube.com${u.pathname}${u.search}`;
    if (/^\/(watch|shorts\/|live\/|embed\/|playlist)/.test(u.pathname) || /youtu\.be$/i.test(host)) {
      return { url: `https://www.youtube.com/oembed?url=${enc(target)}&format=json` };
    }
    return null;
  }
  if (/(^|\.)vimeo\.com$/.test(host)) return { url: `https://vimeo.com/api/oembed.json?url=${enc(u.href)}` };
  if (/(^|\.)(dailymotion\.com|dai\.ly)$/.test(host)) return { url: `https://www.dailymotion.com/services/oembed?format=json&url=${enc(u.href)}` };
  if (/(^|\.)soundcloud\.com$/.test(host)) return { url: `https://soundcloud.com/oembed?format=json&url=${enc(u.href)}` };
  if (/^open\.spotify\.com$/.test(host)) return { url: `https://open.spotify.com/oembed?url=${enc(u.href)}` };
  if (/(^|\.)tiktok\.com$/.test(host) && /\/video\//.test(u.pathname)) return { url: `https://www.tiktok.com/oembed?url=${enc(u.href)}` };
  if (/(^|\.)sketchfab\.com$/.test(host) && /^\/(3d-models|models)\//.test(u.pathname)) {
    return { url: `https://sketchfab.com/oembed?url=${enc(u.href)}` };
  }
  if (/(^|\.)(x|twitter)\.com$/.test(host) && /^\/[^/]+\/status\/\d+/.test(u.pathname)) {
    return { url: `https://publish.twitter.com/oembed?omit_script=1&url=${enc(u.href)}`, titleFromAuthor: true };
  }
  if (/(^|\.)reddit\.com$/.test(host) && /^\/r\/[^/]+\/comments\//.test(u.pathname)) {
    return { url: `https://www.reddit.com/oembed?url=${enc(u.href)}` };
  }
  return null;
}

/** Title derived from the URL alone (used when the page gives nothing). */
function titleFromUrl(site, u) {
  const segs = u.pathname.split('/').filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { return s; }
  });
  switch (site) {
    case 'GitHub': {
      const reserved = new Set(['settings', 'orgs', 'features', 'marketplace', 'explore', 'topics', 'notifications',
        'login', 'join', 'pricing', 'about', 'sponsors', 'search', 'pulls', 'issues', 'trending', 'collections', 'new']);
      if (segs.length >= 2 && !reserved.has(segs[0].toLowerCase())) return `${segs[0]}/${segs[1].replace(/\.git$/, '')}`;
      if (segs.length === 1 && !reserved.has(segs[0].toLowerCase())) return segs[0];
      return null;
    }
    case 'Reddit':
      if (segs[0] === 'r' && segs[1]) return `r/${segs[1]}`;
      if ((segs[0] === 'u' || segs[0] === 'user') && segs[1]) return `u/${segs[1]}`;
      return null;
    case 'Wikipédia':
      if (segs[0] === 'wiki' && segs[1]) return segs.slice(1).join('/').replace(/_/g, ' ');
      return null;
    case 'X':
      if (segs.length >= 1 && !['home', 'search', 'i', 'intent', 'explore', 'settings', 'hashtag', 'share'].includes(segs[0])) {
        return `@${segs[0]}`;
      }
      return null;
    case 'Instagram':
    case 'Twitch':
    case 'TikTok':
      if (segs.length === 1 && !['p', 'reel', 'explore', 'directory', 'search'].includes(segs[0])) return segs[0].replace(/^@?/, site === 'Twitch' ? '' : '@');
      return null;
    case 'YouTube':
      if (segs[0] && segs[0].startsWith('@')) return segs[0];
      return null;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// HTML helpers
// ---------------------------------------------------------------------------------------------

// Names for U+00A0..U+00FF in order (HTML 4 Latin-1 entities).
const LATIN1_NAMES = ('nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn ' +
  'sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde ' +
  'Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde ' +
  'Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil ' +
  'egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave ' +
  'uacute ucirc uuml yacute thorn yuml').split(' ');
const ENTITIES = Object.assign(Object.create(null), {
  amp: 38, lt: 60, gt: 62, quot: 34, apos: 39, OElig: 338, oelig: 339, Scaron: 352, scaron: 353, Yuml: 376,
  fnof: 402, circ: 710, tilde: 732, ensp: 8194, emsp: 8195, thinsp: 8201, zwnj: 8204, zwj: 8205, lrm: 8206,
  rlm: 8207, ndash: 8211, mdash: 8212, lsquo: 8216, rsquo: 8217, sbquo: 8218, ldquo: 8220, rdquo: 8221,
  bdquo: 8222, dagger: 8224, Dagger: 8225, bull: 8226, hellip: 8230, permil: 8240, prime: 8242, Prime: 8243,
  lsaquo: 8249, rsaquo: 8250, euro: 8364, trade: 8482, larr: 8592, uarr: 8593, rarr: 8594, darr: 8595,
  harr: 8596, hearts: 9829, vert: 124, verbar: 124, lpar: 40, rpar: 41, colon: 58, comma: 44, period: 46,
  excl: 33, quest: 63, sol: 47, num: 35, dollar: 36, percnt: 37, ast: 42, plus: 43, equals: 61, lowbar: 95,
  commat: 64, lsqb: 91, rsqb: 93, lcub: 123, rcub: 125, grave: 96, hyphen: 8208, dash: 8208, nbhy: 8209,
  NewLine: 10, Tab: 9, star: 9734, starf: 9733, check: 10003, cross: 10007,
});
LATIN1_NAMES.forEach((n, i) => { ENTITIES[n] = 0xa0 + i; });
// HTML numeric references 0x80-0x9F are interpreted as Windows-1252.
const C1_REMAP = [0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152,
  0x8d, 0x17d, 0x8f, 0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a,
  0x153, 0x9d, 0x17e, 0x178];

function decodeEntities(s) {
  return s.replace(/&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});?/g, (m, body) => {
    let cp;
    if (body[0] === '#') {
      cp = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (cp >= 0x80 && cp <= 0x9f) cp = C1_REMAP[cp - 0x80];
      if (!cp || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '\uFFFD';
    } else {
      cp = ENTITIES[body];
      if (cp === undefined) return m;
    }
    return String.fromCodePoint(cp);
  });
}

function cleanText(s, max = 200) {
  if (typeof s !== 'string') return null;
  // Pages are untrusted: bounded input and linear patterns only (parsing blocks the main process).
  let t = decodeEntities(s.slice(0, 2000))
    .replace(/<[^<>]*>/g, ' ')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return null;
  if (t.length > max) t = `${t.slice(0, max - 1).trimEnd()}…`;
  return t;
}

function parseAttributes(tag) {
  const attrs = Object.create(null);
  const re = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(tag))) attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return attrs;
}

/** Removes every open…close block in linear time (both patterns are global); an unclosed one is kept. */
function stripBlocks(html, open, close) {
  let out = '';
  let pos = 0;
  for (;;) {
    open.lastIndex = pos;
    const o = open.exec(html);
    if (!o) break;
    close.lastIndex = open.lastIndex;
    if (!close.exec(html)) break;
    out += html.slice(pos, o.index);
    pos = close.lastIndex;
  }
  return out + html.slice(pos);
}

function titleText(html) {
  const open = /<title\b[^<>]*>/i.exec(html);
  if (!open) return '';
  const rest = html.slice(open.index + open[0].length);
  const end = rest.search(/<\/title/i);
  return end < 0 ? '' : rest.slice(0, end);
}

/** Extracts metadata from an HTML document. */
function parseHtml(html) {
  let cleaned = stripBlocks(html, /<!--/g, /-->/g);
  cleaned = stripBlocks(cleaned, /<script\b/gi, /<\/script\s*>/gi);
  cleaned = stripBlocks(cleaned, /<style\b/gi, /<\/style\s*>/gi);
  cleaned = stripBlocks(cleaned, /<svg\b/gi, /<\/svg\s*>/gi);
  const meta = Object.create(null);
  const icons = [];
  const tagRe = /<(meta|link)\b/gi;
  let m;
  while ((m = tagRe.exec(cleaned))) {
    const end = cleaned.indexOf('>', tagRe.lastIndex);
    if (end < 0) break;
    const a = parseAttributes(cleaned.slice(tagRe.lastIndex, end));
    tagRe.lastIndex = end + 1;
    if (m[1].toLowerCase() === 'meta') {
      const key = (a.property || a.name || a.itemprop || '').toLowerCase();
      if (key && typeof a.content === 'string' && !(key in meta)) meta[key] = a.content;
    } else if (a.href && /(^|\s)(icon|shortcut icon|apple-touch-icon)(\s|$)/i.test(a.rel || '')) {
      icons.push({ href: a.href, rel: (a.rel || '').toLowerCase(), sizes: a.sizes || '', type: (a.type || '').toLowerCase() });
    }
  }
  return {
    siteName: cleanText(meta['og:site_name'] || meta['application-name'] || '', 60),
    title: cleanText(meta['og:title'] || '') || cleanText(meta['twitter:title'] || '') || cleanText(titleText(cleaned)),
    icons,
  };
}

const normName = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/** Removes "… - YouTube", "GitHub - …", "… | Wikipédia" style site names from a title. */
function stripSiteFromTitle(title, names) {
  if (!title) return null;
  const variants = [...new Set(names.filter(Boolean).map(normName).filter((n) => n.length >= 1))];
  const matches = (part) => {
    const n = normName(part);
    if (!n) return false;
    if (variants.includes(n)) return true;
    // "Wikipedia, the free encyclopedia", "Amazon (France)"
    const head = /^\s*([^,(]+)[,(]/.exec(part);
    return !!head && variants.includes(normName(head[1]));
  };
  let t = title.replace(/^\(\d+\+?\)\s+/, ''); // "(3) Title" notification counters
  for (let pass = 0; pass < 2; pass++) {
    const parts = t.split(/(\s+(?:[-–—|·•»:]|::)\s+)/);
    if (parts.length < 3) break;
    if (matches(parts[parts.length - 1])) t = parts.slice(0, -2).join('');
    else if (matches(parts[0])) t = parts.slice(2).join('');
    else break;
  }
  t = t.trim();
  if (!t || variants.includes(normName(t))) return null;
  return t;
}

// ---------------------------------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------------------------------

let netSession = null;
function getSession() {
  if (netSession) return netSession;
  const { session, app } = require('electron');
  // In-memory partition: no cookies from fetched sites are persisted, and the renderer's session
  // stays untouched. Consent cookies answer "reject all" so Google/YouTube serve real pages.
  netSession = session.fromPartition('carnet-linkmeta', { cache: true });
  require('./spell').stopBuiltIn(netSession);
  // Never reach loopback / LAN / intranet hosts, whatever the URL, redirect or icon link says.
  guardRequest(netSession);
  const ua = (app.userAgentFallback || '').replace(/\s(?:Electron|carnet|Carnet)\/\S+/g, '');
  if (ua) netSession.setUserAgent(ua, 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7');
  const expirationDate = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
  for (const domain of ['youtube.com', 'google.com', 'google.fr']) {
    netSession.cookies
      .set({ url: `https://www.${domain}`, domain: `.${domain}`, name: 'SOCS', value: 'CAI', secure: true, sameSite: 'lax', expirationDate })
      .catch(() => {});
  }
  return netSession;
}

let active = 0;
const waiting = [];
async function withSlot(fn) {
  if (active >= MAX_CONCURRENT) await new Promise((resolve) => waiting.push(resolve));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    const next = waiting.shift();
    if (next) next();
  }
}

/** fetch with an overall deadline (headers + body). `consume(res)` reads the body. */
async function fetchWithin(url, ms, headers, consume) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
    }, ms);
  });
  const work = (async () => {
    const res = await getSession().fetch(url, {
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: controller.signal,
      bypassCustomProtocolHandlers: true,
    });
    return consume(res);
  })();
  work.catch(() => {}); // avoid unhandled rejection when the deadline wins
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Reads at most `limit` bytes; optionally stops once the HTML head is complete. */
async function readLimited(res, limit, stopAfterHead = false) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const ab = await res.arrayBuffer();
    return Buffer.from(ab).subarray(0, limit);
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      chunks.push(buf);
      total += buf.length;
      if (total >= limit) break;
      if (stopAfterHead && total > 4096) {
        const recent = Buffer.concat(chunks.slice(-2)).toString('latin1');
        if (/<\/head\s*>|<body[\s>]/i.test(recent)) break;
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).subarray(0, limit);
}

function charsetFrom(contentType, buf) {
  const fromHeader = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType || '');
  if (fromHeader) return fromHeader[1];
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return 'utf-8';
  if (buf[0] === 0xff && buf[1] === 0xfe) return 'utf-16le';
  if (buf[0] === 0xfe && buf[1] === 0xff) return 'utf-16be';
  const head = buf.subarray(0, 4096).toString('latin1');
  const m = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head);
  return m ? m[1] : 'utf-8';
}

function decodeHtml(buf, contentType) {
  const label = charsetFrom(contentType, buf);
  try {
    return new TextDecoder(label).decode(buf);
  } catch {
    return new TextDecoder('utf-8').decode(buf);
  }
}

/** Request headers for a page: the UI language comes first in Accept-Language (localized titles). */
function pageHeaders() {
  return {
    Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
    'Accept-Language': i18n.getLanguage() === 'en'
      ? 'en-US,en;q=0.9,fr-FR;q=0.8,fr;q=0.7'
      : 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
  };
}

async function fetchJson(url) {
  return fetchWithin(url, PAGE_TIMEOUT_MS, { Accept: 'application/json' }, async (res) => {
    if (!res.ok) return null;
    const buf = await readLimited(res, MAX_JSON_BYTES);
    try { return JSON.parse(buf.toString('utf8')); } catch { return null; }
  });
}

/** Fetches a page: { finalUrl, isHtml, siteName, title, icons } or { httpError } ; throws on network error. */
async function fetchPage(url) {
  return fetchWithin(url, PAGE_TIMEOUT_MS, pageHeaders(), async (res) => {
    const finalUrl = res.url || url;
    if (!res.ok) {
      res.body?.cancel?.().catch(() => {});
      return { finalUrl, httpError: res.status };
    }
    const type = (res.headers.get('content-type') || '').toLowerCase();
    const isHtml = !type || type.includes('html') || type.includes('xml');
    if (!isHtml) {
      res.body?.cancel?.().catch(() => {});
      return { finalUrl, isHtml: false, contentType: type };
    }
    const buf = await readLimited(res, MAX_PAGE_BYTES, true);
    const parsed = parseHtml(decodeHtml(buf, type));
    return { finalUrl, isHtml: true, ...parsed };
  });
}

function sniffImageMime(buf, declared) {
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (buf.length >= 4 && buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) return 'image/x-icon';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 6 && buf.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  const text = buf.subarray(0, 512).toString('utf8').trimStart();
  if (/^(<\?xml[\s\S]*?)?<svg[\s>]/i.test(text) || (declared.includes('svg') && text.includes('<svg'))) return 'image/svg+xml';
  return null;
}

async function fetchIcon(url) {
  try {
    return await fetchWithin(url, ICON_TIMEOUT_MS, { Accept: 'image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8' }, async (res) => {
      if (!res.ok) return null;
      const len = Number(res.headers.get('content-length') || 0);
      if (len > MAX_ICON_BYTES) {
        res.body?.cancel?.().catch(() => {});
        return null;
      }
      const buf = await readLimited(res, MAX_ICON_BYTES + 1);
      if (!buf.length || buf.length > MAX_ICON_BYTES) return null;
      const mime = sniffImageMime(buf, (res.headers.get('content-type') || '').toLowerCase());
      return mime ? `data:${mime};base64,${buf.toString('base64')}` : null;
    });
  } catch {
    return null;
  }
}

/** Orders <link rel=icon> candidates: small PNG/SVG/ICO first, apple-touch-icon last. */
function iconCandidates(icons, baseUrl) {
  const score = (i) => {
    let s = 0;
    if (i.rel.includes('apple-touch-icon')) s += 50;
    const size = parseInt((/(\d{1,5})x\d/.exec(i.sizes) || [])[1] || '0', 10);
    if (size) s += Math.abs(size - 32) / 4;
    if (i.type.includes('svg') || /\.svg(\?|$)/i.test(i.href)) s -= 5;
    return s;
  };
  const out = [];
  for (const i of [...icons].sort((a, b) => score(a) - score(b))) {
    if (out.length >= 3) break;
    try {
      const u = new URL(decodeEntities(i.href), baseUrl);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && !out.includes(u.href)) out.push(u.href);
      else if (u.protocol === 'data:' && u.href.length <= MAX_ICON_BYTES * 1.4 && /^data:image\//i.test(u.href)) out.push(u.href);
    } catch { /* ignore */ }
  }
  return out.slice(0, 3);
}

// ---------------------------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------------------------

let entries = new Map(); // key -> { s, ti, ok, t }
let icons = new Map(); // origin -> { d, t }
let loaded = null;
let saveTimer = null;
let dirty = false;
const inflight = new Map();
const iconInflight = new Map();

function loadCache() {
  if (!loaded) {
    loaded = readState(CACHE_KEY).then((data) => {
      if (!data || typeof data !== 'object' || data.version !== 1) return;
      const now = Date.now();
      for (const [k, v] of Object.entries(data.entries || {})) {
        if (v && typeof v.s === 'string' && typeof v.t === 'number' && now - v.t < (v.ok ? TTL_OK : TTL_FAIL)) entries.set(k, v);
      }
      for (const [k, v] of Object.entries(data.icons || {})) {
        if (v && typeof v.t === 'number' && now - v.t < (v.d ? TTL_OK : DAY)) icons.set(k, v);
      }
    }).catch(() => {});
  }
  return loaded;
}

function snapshot() {
  return { version: 1, entries: Object.fromEntries(entries), icons: Object.fromEntries(icons) };
}

function scheduleSave() {
  dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    dirty = false;
    writeState(CACHE_KEY, snapshot());
  }, 2000);
}

/** Synchronously persists pending cache changes (call on app quit). */
function flushLinkCache() {
  clearTimeout(saveTimer);
  if (dirty) {
    dirty = false;
    writeStateSync(CACHE_KEY, snapshot());
  }
}

function trim(map, max) {
  while (map.size > max) map.delete(map.keys().next().value);
}

function remember(key, value) {
  entries.delete(key); // re-insert to keep Map order = age order
  entries.set(key, value);
  trim(entries, MAX_ENTRIES);
  scheduleSave();
}

// ---------------------------------------------------------------------------------------------
// Main API
// ---------------------------------------------------------------------------------------------

function displayHost(u) {
  let host = u.hostname.replace(/^www\./i, '');
  try { host = domainToUnicode(host) || host; } catch { /* keep punycode */ }
  return host;
}

function fallbackFor(url) {
  try {
    const u = new URL(url);
    const host = displayHost(u);
    const known = knownSite(u);
    const title = known ? titleFromUrl(known, u) : null;
    const site = known ? localSiteName(known) : host || url;
    return { site, title, label: title ? `${site} - ${title}` : site };
  } catch {
    const s = String(url || '').slice(0, 200);
    return { site: s, title: null, label: s };
  }
}

/** Lower case, without IPv6 brackets and without the trailing dot(s) of a fully qualified name. */
function normalizeHost(hostname) {
  return String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
}

/** True for IPv4 addresses that are not publicly routable (loopback, private, link-local, CGNAT…). */
function isPrivateIPv4(a, b, c) {
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) ||
    a >= 224;
}

/** Parses an IPv6 address (optionally with a dotted IPv4 tail) into 8 numbers, or null. */
function parseIPv6(h) {
  let s = h.replace(/%.*$/, ''); // zone id
  const tail = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (tail) {
    const n = tail.slice(1).map(Number);
    if (n.some((x) => x > 255)) return null;
    s = `${s.slice(0, tail.index)}${((n[0] << 8) | n[1]).toString(16)}:${((n[2] << 8) | n[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const part = (x) => (x ? x.split(':') : []);
  const head = part(halves[0]);
  const rest = halves.length === 2 ? part(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...rest];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

/** True for IP literals (v4 or v6) that are not publicly routable. Non-IP strings → false. */
function isPrivateIp(ip) {
  const h = normalizeHost(ip);
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) return isPrivateIPv4(Number(v4[1]), Number(v4[2]), Number(v4[3]));
  if (!h.includes(':')) return false;
  const g = parseIPv6(h);
  if (!g) return true; // unparsable: do not contact
  const embedded = (hi, lo) => isPrivateIPv4(hi >> 8, hi & 0xff, lo >> 8);
  if (g.slice(0, 6).every((x) => x === 0)) return true; // ::, ::1, IPv4-compatible ::a.b.c.d
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return embedded(g[6], g[7]); // ::ffff:a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b) return embedded(g[6], g[7]); // NAT64
  if (g[0] === 0x2002) return embedded(g[1], g[2]); // 6to4
  if ((g[0] & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true; // link/site-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // discard
  return false;
}

const isIpLiteral = (h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':');

/**
 * Hosts we never contact by name: loopback, private networks, single-label intranet names.
 * Names are also resolved before every request (see guardRequest), so a public-looking name
 * that points to a private address ("127.0.0.1.nip.io") is refused too.
 */
function isPrivateHost(hostname) {
  const h = normalizeHost(hostname);
  if (!h) return true;
  if (isIpLiteral(h)) return isPrivateIp(h);
  if (h === 'localhost' || /\.(localhost|local|internal|intranet|lan|home|corp|localdomain|home\.arpa)$/.test(h)) return true;
  return !h.includes('.'); // single label ("router", "intranet"): resolved by the local network
}

/**
 * Decides whether the link-metadata session may send a request to `url`. Runs for EVERY request
 * of that session (page, oEmbed, icons, favicon.ico, and each redirect hop), through
 * webRequest.onBeforeRequest. Resolves the name with the session's own resolver (which also
 * warms the cache the request then uses) and refuses when any address is private.
 */
async function isAllowedRequest(url, resolve) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  if (isPrivateHost(u.hostname)) return false;
  const h = normalizeHost(u.hostname);
  if (isIpLiteral(h)) return true; // checked above
  const res = await resolve(h);
  const addrs = ((res && res.endpoints) || []).map((e) => e && e.address).filter(Boolean);
  return addrs.length > 0 && !addrs.some(isPrivateIp);
}

function guardRequest(ses) {
  const resolve = (host) => ses.resolveHost(host);
  ses.webRequest.onBeforeRequest((details, callback) => {
    isAllowedRequest(details.url, resolve).then(
      (ok) => callback({ cancel: !ok }),
      () => callback({ cancel: true }),
    );
  });
}

function iconOriginFor(u) {
  if (isYouTube(u)) return 'https://www.youtube.com';
  if (/(^|\.)(x|twitter)\.com$/i.test(u.hostname) || u.hostname === 't.co') return 'https://x.com';
  if (/^(redd\.it)$/i.test(u.hostname)) return 'https://www.reddit.com';
  return u.origin;
}

async function getIcon(origin, candidates) {
  const cached = icons.get(origin);
  if (cached && Date.now() - cached.t < (cached.d ? TTL_OK : DAY)) return cached.d || null;
  if (iconInflight.has(origin)) return iconInflight.get(origin);
  const p = (async () => {
    let data = null;
    for (const c of [...(candidates || []), `${origin}/favicon.ico`]) {
      data = c.startsWith('data:') ? c : await withSlot(() => fetchIcon(c));
      if (data) break;
    }
    icons.delete(origin);
    icons.set(origin, { d: data, t: Date.now() });
    trim(icons, MAX_ICONS);
    scheduleSave();
    return data;
  })().finally(() => iconInflight.delete(origin));
  iconInflight.set(origin, p);
  return p;
}

function buildResult(rawSite, title, icon) {
  const site = localSiteName(rawSite);
  const out = { site, title: title || null, label: title ? `${site} - ${title}` : site };
  if (icon) out.icon = icon;
  return out;
}

async function lookup(u) {
  const known = knownSite(u);
  const host = displayHost(u);
  const names = [known, localSiteName(known), host, u.hostname, u.hostname.replace(/^www\./, '').split('.')[0], known === 'X' ? 'Twitter' : null];
  let site = known || host;
  let title = null;
  let ok = true;
  let iconCandidatesList = [];
  let iconOrigin = iconOriginFor(u);

  const { net } = require('electron');
  if (typeof net.isOnline === 'function' && !net.isOnline()) return { offline: true };

  const oembed = oembedEndpoint(u);
  if (oembed) {
    try {
      const json = await withSlot(() => fetchJson(oembed.url));
      if (json) {
        const raw = oembed.titleFromAuthor ? json.author_name : (json.title || null);
        title = stripSiteFromTitle(cleanText(raw || ''), names);
        if (!known && json.provider_name) site = cleanText(json.provider_name, 40) || site;
      }
    } catch { /* fall through to the HTML page */ }
  }

  if (!title) {
    try {
      const page = await withSlot(() => fetchPage(u.href));
      if (page.httpError) {
        ok = page.httpError === 404 || page.httpError === 410; // permanent: cache longer
      } else {
        const final = new URL(page.finalUrl);
        const bounced = final.hostname !== u.hostname && /^(accounts|login|signin|auth|consent|sso|id)\./i.test(final.hostname);
        if (!page.isHtml) {
          const last = final.pathname.split('/').filter(Boolean).pop();
          if (last) {
            try { title = cleanText(decodeURIComponent(last), 120); } catch { title = cleanText(last, 120); }
          }
        } else if (!bounced) {
          if (!known && page.siteName && page.siteName.length <= 40) site = page.siteName;
          title = stripSiteFromTitle(page.title, [...names, page.siteName, site]);
          iconCandidatesList = iconCandidates(page.icons || [], page.finalUrl);
          if (final.origin !== u.origin && !known) iconOrigin = final.origin;
        }
      }
    } catch {
      ok = !!title;
    }
  }

  if (!title && known) title = titleFromUrl(site, u);
  // Never make the label absurdly long.
  if (title && title.length > 160) title = `${title.slice(0, 159).trimEnd()}…`;
  let icon = null;
  try { icon = await getIcon(iconOrigin, iconCandidatesList); } catch { icon = null; }
  return { site, title, ok, icon };
}

/**
 * Returns { site, title, label, icon? } for an http(s) URL. Never throws.
 */
async function getLinkMeta(url, opts = {}) {
  let u;
  try {
    u = new URL(String(url || '').trim());
  } catch {
    return fallbackFor(url);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return fallbackFor(url);
  if (u.username || u.password || isPrivateHost(u.hostname)) return fallbackFor(u.href);

  u.hash = '';
  const key = u.href;
  try {
    await loadCache();
    const hit = opts && opts.refresh ? null : entries.get(key);
    if (hit && Date.now() - hit.t < (hit.ok ? TTL_OK : TTL_FAIL)) {
      const ic = icons.get(iconOriginFor(u));
      return buildResult(hit.s, hit.ti, ic && ic.d);
    }
    if (inflight.has(key)) return await inflight.get(key);
    const p = (async () => {
      const r = await lookup(u);
      if (r.offline) return fallbackFor(u.href);
      remember(key, { s: r.site, ti: r.title || null, ok: r.ok, t: Date.now() });
      return buildResult(r.site, r.title, r.icon);
    })()
      .catch(() => fallbackFor(u.href))
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
    return await p;
  } catch {
    return fallbackFor(u.href);
  }
}

function registerLinkIpc(ipcMain) {
  ipcMain.handle('links:meta', (_e, url, opts) => getLinkMeta(url, { refresh: !!(opts && opts.refresh) }));
}

module.exports = {
  getLinkMeta,
  flushLinkCache,
  registerLinkIpc,
  // exported for tests
  _internal: { knownSite, oembedEndpoint, titleFromUrl, parseHtml, stripSiteFromTitle, decodeEntities, cleanText, isPrivateHost, isPrivateIp, isAllowedRequest, fallbackFor, iconCandidates, sniffImageMime },
};
