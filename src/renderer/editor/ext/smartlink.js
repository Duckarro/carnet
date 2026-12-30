// Smart links: URLs and Windows paths rendered as clickable "pills".
//
// - `smartLink` is an inline atom node. Its `href` is ALWAYS the raw text it was detected from
//   (e.g. `www.example.com`, `C:/Users/x/a.txt`, `file:///C:/a%20b.txt`) so that plain-text
//   serialization (renderText / leafText / docToText) round-trips byte for byte. Normalisation
//   (https:// prefix, backslashes, file URI decoding) happens only when opening.
// - `tokenizeInline(text)` is the pure, synchronous detector used by serialization and paste.
import { Node, mergeAttributes } from '@tiptap/core';
import { Plugin, PluginKey, NodeSelection, TextSelection } from '@tiptap/pm/state';
import { Fragment, Slice } from '@tiptap/pm/model';
import { closeHistory } from '@tiptap/pm/history';

import { bridge } from '../../bridge.js';
import { getSetting, onSettingsChange } from '../../app/settings.js';
import { showContextMenu } from '../../ui/contextMenu.js';
import { confirmDialog, promptDialog, toast } from '../../ui/dialogs.js';
import { icon } from '../../ui/icons.js';
import { t, onLanguageChange } from '../../i18n.js';
import { IS_POSIX } from '../../platform.js';

/* ------------------------------------------------------------------------------------------ */
/* Constants                                                                                   */
/* ------------------------------------------------------------------------------------------ */

/** Extensions that run code when opened: a confirmation is asked first. */
export const RISKY_EXTENSIONS = new Set([
  'exe', 'bat', 'cmd', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'ws', 'msi', 'msp',
  'scr', 'com', 'pif', 'lnk', 'reg', 'hta', 'cpl', 'msc', 'jar', 'application', 'appref-ms', 'scf',
]);

/** Common file extensions: a path whose name ends with one of these, followed by a space, ends there. */
const KNOWN_EXT = new Set(`txt md markdown carnet pdf doc docx docm dot dotx xls xlsx xlsm xlsb csv tsv ppt pptx pps ppsx
odt ods odp odg rtf tex bib epub mobi azw3 djvu xps oxps one onepkg vsd vsdx pub msg eml pst ics vcf
json jsonc json5 xml yaml yml toml ini cfg conf config env log lock properties reg inf plist
html htm xhtml mhtml css scss sass less js mjs cjs ts tsx jsx vue svelte py pyw ipynb java class jar kt kts
c h cc cpp cxx hpp hh cs fs vb go rs rb php pl lua r dart swift m mm scala clj ex exs erl hs ml sql
sh bash zsh fish bat cmd ps1 psm1 psd1 vbs wsf ahk au3 exe msi msix appx appxbundle dll sys drv ocx cpl scr
lnk url com hta msc iso img vhd vhdx vmdk ova ovf bin dat db sqlite sqlite3 mdb accdb bak tmp old cache
zip rar 7z tar gz tgz bz2 xz zst cab lz lzma arj apk aab ipa deb rpm dmg pkg
png jpg jpeg jfif gif bmp webp avif heic heif tif tiff ico icns svg svgz eps ai psd psb xcf kra raw cr2 cr3 nef arw dng
blend fbx obj stl glb gltf dae 3ds max ma mb usd usdz abc ply step stp igs iges dwg dxf skp c4d spp sbs sbsar ztl zpr
mp3 wav flac ogg oga opus m4a aac wma aiff aif mid midi
mp4 m4v mkv avi mov wmv webm flv mpg mpeg ts m2ts 3gp vob srt ass vtt sub
ttf otf woff woff2 fon fnt torrent nfo sfv md5 sha1 sha256 sig asc pem crt cer key pfx p12 ovpn
unitypackage uasset umap pak vpk bsp nds gba sav rom ipynb pbix twbx qgz shp gpx kml kmz`.split(/\s+/).filter(Boolean));

const STOPWORDS = new Set(`et ou puis mais donc car ni est sont était sera a ont dans avec sans pour par sur sous chez vers
le la les l un une des du de au aux ce cet cette ces qui que quoi dont où mon ma mes ton ta tes son sa ses notre votre leur leurs
il elle ils elles on nous vous je tu y en ne pas plus voir aussi alors ensuite
the and or but nor is are was were be been of to in on at by for with without from into onto then also see this that these those
it its my your his her our their a an as if so`.split(/\s+/).filter(Boolean));

/** Known sites: displayed name for a hostname (most specific first). */
const KNOWN_SITES = [
  ['music.youtube.com', 'YouTube Music'], ['youtube.com', 'YouTube'], ['youtu.be', 'YouTube'],
  ['gist.github.com', 'GitHub Gist'], ['github.com', 'GitHub'], ['github.io', 'GitHub Pages'], ['gitlab.com', 'GitLab'],
  ['wikipedia.org', 'Wikipédia'], ['wiktionary.org', 'Wiktionnaire'], ['wikimedia.org', 'Wikimedia'],
  ['docs.google.com', 'Google Docs'], ['drive.google.com', 'Google Drive'], ['maps.google.com', 'Google Maps'],
  ['mail.google.com', 'Gmail'], ['translate.google.com', 'Google Traduction'], ['google.com', 'Google'], ['google.fr', 'Google'],
  ['twitter.com', 'X'], ['x.com', 'X'], ['bsky.app', 'Bluesky'], ['mastodon.social', 'Mastodon'], ['threads.net', 'Threads'],
  ['reddit.com', 'Reddit'], ['redd.it', 'Reddit'], ['discord.com', 'Discord'], ['discord.gg', 'Discord'],
  ['facebook.com', 'Facebook'], ['fb.com', 'Facebook'], ['instagram.com', 'Instagram'], ['linkedin.com', 'LinkedIn'],
  ['tiktok.com', 'TikTok'], ['twitch.tv', 'Twitch'], ['spotify.com', 'Spotify'], ['soundcloud.com', 'SoundCloud'],
  ['deezer.com', 'Deezer'], ['netflix.com', 'Netflix'], ['primevideo.com', 'Prime Video'], ['vimeo.com', 'Vimeo'],
  ['dailymotion.com', 'Dailymotion'], ['pinterest.com', 'Pinterest'], ['pinterest.fr', 'Pinterest'],
  ['stackoverflow.com', 'Stack Overflow'], ['stackexchange.com', 'Stack Exchange'], ['superuser.com', 'Super User'],
  ['developer.mozilla.org', 'MDN'], ['mozilla.org', 'Mozilla'], ['npmjs.com', 'npm'], ['pypi.org', 'PyPI'],
  ['learn.microsoft.com', 'Microsoft Learn'], ['microsoft.com', 'Microsoft'], ['office.com', 'Microsoft 365'],
  ['live.com', 'Outlook'], ['outlook.com', 'Outlook'], ['onedrive.live.com', 'OneDrive'], ['bing.com', 'Bing'],
  ['apple.com', 'Apple'], ['amazon.com', 'Amazon'], ['amazon.fr', 'Amazon'], ['amazon.de', 'Amazon'], ['amzn.to', 'Amazon'],
  ['ebay.com', 'eBay'], ['ebay.fr', 'eBay'], ['leboncoin.fr', 'leboncoin'], ['aliexpress.com', 'AliExpress'],
  ['steampowered.com', 'Steam'], ['steamcommunity.com', 'Steam'], ['epicgames.com', 'Epic Games'],
  ['notion.so', 'Notion'], ['notion.site', 'Notion'], ['figma.com', 'Figma'], ['trello.com', 'Trello'],
  ['dropbox.com', 'Dropbox'], ['medium.com', 'Medium'], ['substack.com', 'Substack'], ['archive.org', 'Internet Archive'],
  ['claude.ai', 'Claude'], ['anthropic.com', 'Anthropic'], ['openai.com', 'OpenAI'], ['chatgpt.com', 'ChatGPT'],
  ['huggingface.co', 'Hugging Face'], ['artstation.com', 'ArtStation'], ['blendermarket.com', 'Blender Market'],
  ['superhivemarket.com', 'Superhive'], ['blender.org', 'Blender'], ['sketchfab.com', 'Sketchfab'],
  ['lemonde.fr', 'Le Monde'], ['lefigaro.fr', 'Le Figaro'], ['liberation.fr', 'Libération'], ['francetvinfo.fr', 'franceinfo'],
  ['bbc.co.uk', 'BBC'], ['bbc.com', 'BBC'], ['nytimes.com', 'The New York Times'], ['service-public.fr', 'Service-Public.fr'],
  ['impots.gouv.fr', 'impots.gouv.fr'], ['ameli.fr', 'ameli'], ['doctolib.fr', 'Doctolib'], ['sncf-connect.com', 'SNCF Connect'],
];

/* ------------------------------------------------------------------------------------------ */
/* Pure detection (no DOM, no bridge)                                                          */
/* ------------------------------------------------------------------------------------------ */

const URL_STOP = /[\s<>"`|«»“”‹›\u0000-\u001f\u007f\ufffc]/;
const PATH_STOP = /[\n\r\t"<>|*?«»“”‹›\u0000-\u001f\ufffc]/;
// macOS and Linux: "~/…" and "/…" under a usual root folder ("/" alone is too common in ordinary text).
export const POSIX_ROOT = /^(?:~|\/(?:Users|home|Volumes|Applications|Library|System|private|opt|tmp|etc|usr|var|mnt|media|run|srv|root))\/(?=[^\s/])/;
const NEXT_ROOT = /^(?:[A-Za-z]:[\\/]|\\\\[^\\\s]|https?:\/\/|www\.|file:\/\/)/i;
const isNextRoot = (text, i) => NEXT_ROOT.test(text.slice(i, i + 9)) || (IS_POSIX && POSIX_ROOT.test(text.slice(i, i + 16)));
const TRAIL_PUNCT = '.,;:!?\'"*~’…»”›';
const START_RE = IS_POSIX
  ? /(https?:\/\/|www\.)|(file:\/\/)|([A-Za-z]:[\\/])|(\\\\)|(["'“«‹][ \u00a0\u202f]*)(?=[A-Za-z]:[\\/]|\\\\[^\\\s]|file:\/\/|~\/|\/[a-z])|(~\/|\/(?=[a-z]))/gi
  : /(https?:\/\/|www\.)|(file:\/\/)|([A-Za-z]:[\\/])|(\\\\)|(["'“«‹][ \u00a0\u202f]*)(?=[A-Za-z]:[\\/]|\\\\[^\\\s]|file:\/\/)/gi;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

const isSpace = (c) => /\s/.test(c);
const wordsOf = (s) => s.split(/\s+/).filter(Boolean);
const normWord = (w) => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
const isStopword = (w) => STOPWORDS.has(normWord(w)) || /^[ldjmnst]['’]/i.test(w);
const hasStopword = (s) => wordsOf(s).some(isStopword);
const count = (s, ch) => s.split(ch).length - 1;

/** Removes trailing punctuation and unbalanced closing brackets (URLs and paths). */
function trimTail(s, extra = '') {
  const punct = TRAIL_PUNCT + extra;
  const counts = {}; // brackets left in s.slice(0, end), counted once each (linear)
  const left = (ch) => (counts[ch] ??= count(s.slice(0, end), ch));
  let end = s.length;
  while (end > 0) {
    const last = s[end - 1];
    const open = { ')': '(', ']': '[', '}': '{' }[last];
    if (!punct.includes(last) && !(open && left(open) < left(last))) break;
    end--;
    if (last in counts) counts[last]--;
  }
  return s.slice(0, end);
}

/** Adds https:// to `www.` / bare domain URLs. Leaves other strings untouched. */
export function normalizeUrl(input) {
  const s = String(input ?? '').trim();
  if (/^www\./i.test(s)) return `https://${s}`;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
  if (/^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}(?::\d+)?(?:[/?#]|$)/u.test(s)) return `https://${s}`;
  return s;
}

/** Returns an absolute http(s)/mailto URL suitable for bridge.openExternal, or null. */
export function toOpenableUrl(href) {
  try {
    const u = new URL(normalizeUrl(href));
    if (u.protocol === 'mailto:') return u.href;
    if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname) return u.href;
  } catch { /* invalid */ }
  return null;
}

function isValidUrlText(raw) {
  if (/^www\./i.test(raw)) {
    if (!/^www\.[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/u.test(raw)) return false;
  } else if (!/^https?:\/\/[^\s/?#.][^\s/?#]*/i.test(raw)) return false;
  return toOpenableUrl(raw) !== null;
}

/** Converts a path-like href (drive path, UNC, file URI) to a Windows filesystem path. */
export function toFsPath(href) {
  let s = String(href ?? '').trim();
  if (/^file:/i.test(s)) {
    s = s.replace(/^file:/i, '');
    try { s = decodeURIComponent(s); } catch { /* keep raw */ }
    if (IS_POSIX && /^(?:\/\/)?\/(?!\/|[A-Za-z]:)/.test(s)) return s.replace(/^\/\/\//, '/');
    if (/^\/{2,3}[A-Za-z]:/.test(s)) s = s.replace(/^\/+/, '');
    else if (/^\/[A-Za-z]:/.test(s)) s = s.slice(1);
    else if (/^\/\/[^/]/.test(s)) s = `\\\\${s.slice(2)}`;
    return s.replace(/\//g, '\\');
  }
  if (/^[A-Za-z]:\//.test(s)) return s.replace(/\//g, '\\');
  return s;
}

/**
 * True for UNC / device paths (\\server\share, \\?\UNC\…, //server/…), i.e. network locations.
 * Security: such paths are NEVER accessed automatically (no stat, icon or path resolution on render,
 * load or window focus) — touching them makes Windows connect to that host over SMB and send the
 * user's NTLM credentials. They are only accessed after an explicit, confirmed user action.
 */
export function isNetworkPath(fsPath) {
  // A leftover file: prefix ("file:file://host/…") is never a path Carnet produces: treated as remote.
  return /^(?:[\\/]{2}|file:)/i.test(String(fsPath ?? '').trim());
}

/** Host name of a network path ("\\srv\share\x" → "srv"). */
export function networkHost(fsPath) {
  const rest = String(fsPath ?? '').trim().replace(/^[\\/]{2}(?:[?.][\\/](?:UNC[\\/])?)?/i, '');
  return rest.split(/[\\/]/)[0] || String(fsPath ?? '');
}

/** `file:///` URI for a Windows path (used in the HTML clipboard representation). */
export function toFileUri(href) {
  if (/^file:/i.test(href)) return href;
  const p = toFsPath(href).replace(/\\/g, '/');
  const encoded = encodeURI(p).replace(/#/g, '%23').replace(/\?/g, '%3F');
  return p.startsWith('//') ? `file:${encoded}` : `file:///${encoded.replace(/^\//, '')}`;
}

/** True when the (trimmed) string starts like a path of this system (or a Windows one). */
export function looksLikePath(text) {
  const s = String(text ?? '').trim();
  if (!s || /[\r\n]/.test(s)) return false;
  if (IS_POSIX && /^~?\/[^\s/]/.test(s)) return true;
  return /^(?:[A-Za-z]:[\\/]|\\\\[^\\\s]+\\[^\\\s]|file:\/\/)/i.test(s);
}

/** True when the whole (trimmed) string is a single URL. */
export function isUrl(text) {
  const s = String(text ?? '').trim();
  if (!s || /\s/.test(s)) return false;
  const links = findLinks(s);
  return links.length === 1 && links[0].kind === 'url' && links[0].start === 0 && links[0].end === s.length;
}

const MAX_URL_SCAN = 4096; // a longer URL stays plain text (keeps detection linear on huge lines)

/** End of the unbroken text starting at i, or -1 when it is longer than MAX_URL_SCAN. */
function urlRegionEnd(text, i) {
  const limit = Math.min(text.length, i + MAX_URL_SCAN);
  let j = i;
  while (j < limit && !URL_STOP.test(text[j])) j++;
  return j === limit && limit < text.length ? -1 : j;
}

function parseUrlAt(text, i) {
  const prev = text[i - 1];
  if (prev && (LETTER_OR_DIGIT.test(prev) || '_@.-/\\'.includes(prev))) return null;
  const j = urlRegionEnd(text, i);
  if (j < 0) return null;
  const raw = trimTail(text.slice(i, j));
  if (!isValidUrlText(raw)) return null;
  return { start: i, end: i + raw.length, kind: 'url', href: raw };
}

function parseFileUriAt(text, i) {
  const prev = text[i - 1];
  if (prev && LETTER_OR_DIGIT.test(prev)) return null;
  const j = urlRegionEnd(text, i);
  if (j < 0) return null;
  const raw = trimTail(text.slice(i, j));
  if (!/^file:\/\/(?:\/?[A-Za-z]:[\\/]|[^/\s]+\/.)/i.test(raw) && !(IS_POSIX && /^file:\/\/\/[^/\s]/i.test(raw))) return null;
  return { start: i, end: i + raw.length, kind: 'file', href: raw };
}

/** End of the text a path may extend over (line end, forbidden chars, next link root). */
const MAX_PATH_SCAN = 1024; // longest path text considered (keeps detection linear on huge lines)

function pathRegionEnd(text, from) {
  const limit = Math.min(text.length, from + MAX_PATH_SCAN);
  for (let j = from; j < limit; j++) {
    const c = text[j];
    if (PATH_STOP.test(c) || c === ':') return j;
    if (isSpace(c) && isNextRoot(text, j + 1)) return j;
  }
  return limit;
}

function isProse(s, maxWords) {
  return /[,;!?](?:\s|$)|\.\s|:\s|\s[-–—]\s/.test(s) || wordsOf(s).length > maxWords;
}

/** A segment followed by a separator: is it plausibly a directory name? */
function isDirSegment(seg) {
  if (/^\s|\s$/.test(seg)) return false;
  if (!/\s/.test(seg)) return true;
  return !isProse(seg, 5);
}

/** `.ext` candidates (ext 1–8 alnum containing a letter, followed by a boundary). */
function extCandidates(seg) {
  const out = [];
  const re = /\.([A-Za-z0-9]{1,8})(?=$|[\s,;:!?)\]}'"’”»›…*]|\.(?:$|\s))/g;
  let m;
  while ((m = re.exec(seg))) {
    const before = seg[m.index - 1];
    if (!before || isSpace(before) || before === '.') continue;
    if (!/[A-Za-z]/.test(m[1])) continue;
    out.push({ end: m.index + m[0].length, ext: m[1].toLowerCase() });
  }
  return out;
}

function isFinalPrefixProse(prefix) {
  const wc = wordsOf(prefix).length;
  return /[,;!?](?:\s|$)|\.\s|:\s/.test(prefix) || wc > 6 || (wc >= 4 && hasStopword(prefix));
}

/** Length of the name part when no extension decides: first word, or a short Capitalised folder name. */
function noExtLength(seg) {
  const first = /^\S+/.exec(seg)[0];
  const rest = seg.slice(first.length);
  const restWords = wordsOf(rest);
  let take = first;
  if (restWords.length > 0 && restWords.length <= 3
    && !/[,;:!?.]$/.test(first)
    && !/[,;!?]|\.\s|:\s/.test(rest)
    && restWords.every((w) => /^[\p{Lu}\p{N}([]/u.test(w) && !isStopword(w))) {
    take = seg.replace(/\s+$/, '');
  }
  return trimTail(take).length;
}

/** Length of the last path segment (file or folder name) within `seg`. */
function finalSegmentLength(seg) {
  if (!seg || isSpace(seg[0])) return 0;
  const cands = extCandidates(seg);
  let chosen = 0;
  for (let k = 0; k < cands.length; k++) {
    const c = cands[k];
    if (isFinalPrefixProse(seg.slice(0, c.end))) break;
    chosen = c.end;
    if (k === cands.length - 1 || KNOWN_EXT.has(c.ext)) break;
    const gap = seg.slice(c.end, cands[k + 1].end);
    if (/[,;!?]|\.\s|:\s/.test(gap) || hasStopword(gap)) break;
  }
  return chosen > 0 ? chosen : noExtLength(seg);
}

function scanPathEnd(text, rootEnd, regionEnd, isSep) {
  let pos = rootEnd;
  for (;;) {
    let j = pos;
    while (j < regionEnd && !isSep(text[j])) j++;
    const seg = text.slice(pos, j);
    if (j < regionEnd && (seg === '' || isDirSegment(seg))) { pos = j + 1; continue; }
    return pos + finalSegmentLength(seg);
  }
}

function parseDrivePathAt(text, i) {
  const prev = text[i - 1];
  if (prev && (LETTER_OR_DIGIT.test(prev) || '_\\/.-'.includes(prev))) return null;
  const slashRoot = text[i + 2] === '/';
  if (slashRoot && (i + 3 >= text.length || /[\s/]/.test(text[i + 3]))) return null;
  const rootEnd = i + 3;
  const regionEnd = pathRegionEnd(text, rootEnd);
  const isSep = slashRoot ? (c) => c === '/' || c === '\\' : (c) => c === '\\';
  const end = scanPathEnd(text, rootEnd, regionEnd, isSep);
  return { start: i, end, kind: 'file', href: text.slice(i, end) };
}

function parsePosixPathAt(text, i) {
  const prev = text[i - 1];
  if (prev && (LETTER_OR_DIGIT.test(prev) || '_\\/.-~:'.includes(prev))) return null;
  if (!POSIX_ROOT.test(text.slice(i, i + 16))) return null;
  const rootEnd = i + (text[i] === '~' ? 2 : 1);
  const end = scanPathEnd(text, rootEnd, pathRegionEnd(text, rootEnd), (c) => c === '/');
  return { start: i, end, kind: 'file', href: text.slice(i, end) };
}

function parseUncAt(text, i) {
  const prev = text[i - 1];
  if (prev && (prev === '\\' || LETTER_OR_DIGIT.test(prev))) return null;
  const m = /^\\\\(?:[\p{L}\p{N}._$-]+|\[[0-9A-Fa-f:.]+\])\\(?=[^\\\s])/u.exec(text.slice(i, i + 300));
  if (!m) return null;
  const rootEnd = i + m[0].length;
  const regionEnd = pathRegionEnd(text, rootEnd);
  const end = scanPathEnd(text, rootEnd, regionEnd, (c) => c === '\\');
  if (end <= rootEnd) return null;
  return { start: i, end, kind: 'file', href: text.slice(i, end) };
}

const CLOSERS = { '"': '"', "'": "'", '“': '”"', '«': '»', '‹': '›' };

function isWholePath(s) {
  if (/^file:\/\//i.test(s)) return !/[\r\n\t<>|]/.test(s);
  const root = /^(?:[A-Za-z]:[\\/]|\\\\[^\\\s]+\\)/.exec(s) ?? (IS_POSIX ? POSIX_ROOT.exec(s) : null);
  if (!root) return false;
  return !/[\r\n\t"<>|*?:]/.test(s.slice(root[0].length));
}

function parseQuotedPathAt(text, q, openerRun) {
  const opener = text[q];
  const closers = CLOSERS[opener];
  const innerStart = q + openerRun.length;
  const lineEnd = Math.min(text.length, innerStart + MAX_PATH_SCAN);
  let k = -1;
  for (let j = innerStart; j < lineEnd; j++) {
    if (text[j] === '\n') break;
    if (!closers.includes(text[j])) continue;
    // an apostrophe followed by a letter is part of a name (l'été), not the closing quote
    if (opener === "'" && j + 1 < lineEnd && LETTER_OR_DIGIT.test(text[j + 1])) continue;
    k = j;
    break;
  }
  if (k < 0) return null;
  const href = text.slice(innerStart, k).replace(/[\s\u00a0\u202f]+$/, '');
  if (!href || !isWholePath(href)) return null;
  return { start: innerStart, end: innerStart + href.length, kind: 'file', href };
}

/**
 * Finds URLs and paths in `text`.
 * @returns {{ start: number, end: number, kind: 'url'|'file', href: string }[]} (href === text.slice(start, end))
 */
export function findLinks(text) {
  const out = [];
  if (!text || typeof text !== 'string') return out;
  const re = new RegExp(START_RE.source, 'gi');
  let m;
  while ((m = re.exec(text))) {
    const i = m.index;
    let link = null;
    if (m[1]) link = parseUrlAt(text, i);
    else if (m[2]) link = parseFileUriAt(text, i);
    else if (m[3]) link = parseDrivePathAt(text, i);
    else if (m[4]) link = parseUncAt(text, i);
    else if (m[5]) link = parseQuotedPathAt(text, i, m[5]);
    else if (m[6]) link = parsePosixPathAt(text, i);
    if (link && link.end > link.start) {
      out.push(link);
      re.lastIndex = link.end;
    } else {
      re.lastIndex = i + 1;
    }
  }
  return out;
}

/**
 * Splits `text` into ProseMirror inline JSON nodes: text and smartLink.
 * Concatenating the text nodes and the smartLink hrefs gives back `text` exactly.
 * @param {string} text
 * @returns {Array<{type:'text', text:string} | {type:'smartLink', attrs:{kind:'url'|'file', href:string, label:null}}>}
 */
export function tokenizeInline(text) {
  if (!text || typeof text !== 'string') return [];
  const out = [];
  let last = 0;
  for (const link of findLinks(text)) {
    if (link.start > last) out.push({ type: 'text', text: text.slice(last, link.start) });
    out.push({ type: 'smartLink', attrs: { kind: link.kind, href: link.href, label: null } });
    last = link.end;
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
  return out;
}

/* ------------------------------------------------------------------------------------------ */
/* Labels                                                                                      */
/* ------------------------------------------------------------------------------------------ */

function knownSite(host) {
  const h = host.toLowerCase();
  for (const [domain, name] of KNOWN_SITES) if (h === domain || h.endsWith(`.${domain}`)) return siteName(name);
  return null;
}

/** Site names that are words rather than brands follow the UI language (« Wikipédia » → "Wikipedia"). */
function siteName(name) {
  switch (name) {
    case 'Wikipédia': return t('Wikipédia');
    case 'Wiktionnaire': return t('Wiktionnaire');
    case 'Google Traduction': return t('Google Traduction');
    case 'Google Agenda': return t('Google Agenda');
    default: return name;
  }
}

/** Hostname without `www.` (or the raw href when it can't be parsed). */
export function urlHostLabel(href) {
  try {
    const u = new URL(normalizeUrl(href));
    if (u.protocol === 'mailto:') return decodeURIComponent(u.pathname);
    return u.hostname.replace(/^www\./i, '') || href;
  } catch { return href; }
}

/** Label computed without network: known site name (+ Wikipedia article) or hostname. */
export function localUrlLabel(href) {
  try {
    const u = new URL(normalizeUrl(href));
    if (u.protocol === 'mailto:') return decodeURIComponent(u.pathname);
    const host = u.hostname.replace(/^www\./i, '');
    const site = knownSite(host);
    if (site && /wikipedia\.org$/i.test(host)) {
      const m = /^\/wiki\/([^/?#]+)/.exec(u.pathname);
      if (m) {
        let title = m[1];
        try { title = decodeURIComponent(title); } catch { /* keep */ }
        return `${site} - ${title.replace(/_/g, ' ')}`;
      }
    }
    return site || host || href;
  } catch { return href; }
}

/** File / folder name shown on a file pill ("C:" for a drive root). */
export function fileLabel(href, isDir = null) {
  const p = toFsPath(href);
  if (/^[A-Za-z]:[\\/]*$/.test(p)) return `${p[0].toUpperCase()}:`;
  const endsWithSep = /[\\/]$/.test(p);
  const trimmed = p.replace(/[\\/]+$/, '');
  const name = trimmed.split(/[\\/]/).pop() || trimmed || p;
  const folder = isDir ?? endsWithSep;
  if (folder) return name;
  const m = /^(.+?)\.([^.\s\\/]{1,10})$/.exec(name);
  return m ? m[1] : name;
}

/** Text currently displayed for a smartLink's attributes (without network). */
export function smartLinkLabel(attrs) {
  if (!attrs) return '';
  if (attrs.customLabel && attrs.label) return attrs.label;
  if (attrs.kind === 'file') return fileLabel(attrs.href);
  return attrs.label || localUrlLabel(attrs.href);
}

function extOf(path) {
  const m = /\.([^.\\/\s]+)$/.exec(path.replace(/[\\/]+$/, ''));
  return m ? m[1].toLowerCase() : '';
}

/* ------------------------------------------------------------------------------------------ */
/* Bridge helpers with caches                                                                  */
/* ------------------------------------------------------------------------------------------ */

const fetchTitlesEnabled = () => getSetting('fetchLinkTitles') !== false;

const metaCache = new Map(); // openable url -> { promise, meta (undefined while pending) }
function getLinkMeta(url, { force = false } = {}) {
  const existing = metaCache.get(url);
  if (existing && !force) return existing.promise;
  const entry = { meta: undefined, promise: null };
  entry.promise = Promise.resolve()
    .then(() => bridge.fetchLinkMeta(url, force ? { refresh: true } : undefined))
    .then((meta) => (meta && typeof meta === 'object' ? meta : null))
    .catch(() => null)
    .then((meta) => { entry.meta = meta; return meta; });
  metaCache.set(url, entry);
  return entry.promise;
}
const peekMeta = (url) => metaCache.get(url)?.meta;

const INFO_TTL = 5000;
const infoCache = new Map(); // fs path (lowercase) -> { t, promise }
function getPathInfo(path, fresh = false) {
  const key = path.toLowerCase();
  const hit = infoCache.get(key);
  if (hit && !fresh && Date.now() - hit.t < INFO_TTL) return hit.promise;
  const promise = Promise.resolve()
    .then(() => bridge.pathInfo(path))
    .then((info) => (info && typeof info === 'object' ? info : null))
    .catch(() => null);
  infoCache.set(key, { t: Date.now(), promise });
  return promise;
}

const iconCache = new Map(); // fs path (lowercase) -> Promise<dataURL|null>
function getFileIcon(path) {
  const key = path.toLowerCase();
  if (!iconCache.has(key)) {
    iconCache.set(key, Promise.resolve()
      .then(() => bridge.getFileIcon(path))
      .then((url) => (isSafeImageUrl(url) ? url : null))
      .catch(() => null));
  }
  return iconCache.get(key);
}

function isSafeImageUrl(url) {
  return typeof url === 'string' && /^data:image\/(?:png|gif|jpe?g|webp|bmp|x-icon|vnd\.microsoft\.icon|svg\+xml)[;,]/i.test(url);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

function notify(message, kind = 'info') {
  try { toast(message, { kind, timeout: kind === 'error' ? 6000 : 2500 }); } catch (err) { console.warn(message, err); }
}

/* ------------------------------------------------------------------------------------------ */
/* Opening                                                                                     */
/* ------------------------------------------------------------------------------------------ */

let lastOpen = { key: '', t: 0 };

/**
 * Asks before the first access to a network path (explicit user action only). `extra` is appended
 * to the warning (e.g. the "program" warning, to avoid two dialogs in a row). → true when confirmed.
 */
async function confirmNetworkAccess(path, extra = '') {
  // cancelText: dialogs.js default (translated there).
  const choice = await confirmDialog({
    title: t('Accéder à un emplacement réseau ?'),
    message: t("Ce lien pointe vers l'ordinateur distant « {host} ». En y accédant, Windows peut lui transmettre automatiquement vos informations de connexion.", { host: networkHost(path) })
      + `${extra ? ` ${extra}` : ''} ${t('Ne continuez que si vous faites confiance à ce serveur.')}\n\n${path}`,
    confirmText: t('Continuer'),
    danger: true,
  });
  return choice === 'confirm';
}

/** Text of a line as displayed, links included. */
export function shownText(node) {
  let text = '';
  node.forEach((n) => { text += n.type.name === 'smartLink' ? smartLinkLabel(n.attrs) : n.isText ? n.text : ' '; });
  return text;
}

/** GitHub's name for a heading, used by the "#…" links of `.md` files: "My title!" → "my-title". */
const headingSlug = (text) => text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replace(/ /g, '-');

/** "#title" link: goes to that heading of the document. */
export function goToHeading(view, href) {
  let slug = href.slice(1);
  try { slug = decodeURIComponent(slug); } catch { /* kept */ }
  const anchor = new RegExp(`<[a-z][^>]*\\s(?:name|id)\\s*=\\s*["']?${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'\\s>]`, 'i');
  slug = slug.toLowerCase();
  const seen = new Map();
  let target = null;
  view.state.doc.descendants((node, pos) => {
    if (target !== null) return false;
    if (node.type.name !== 'heading') return !node.isTextblock;
    const base = headingSlug(shownText(node));
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    if ((n ? `${base}-${n}` : base) === slug) target = pos;
    return false;
  });
  if (target === null) { // HTML of a `.md` file: <a name="title">, <h2>Title</h2>
    view.state.doc.descendants((node, pos) => {
      if (target !== null || !node.isTextblock) return target === null;
      const text = node.textContent;
      if (!text.includes('<')) return false;
      const title = node.attrs.verbatim ? [...text.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi)] : [];
      if (anchor.test(text) || title.some((m) => headingSlug(m[2].replace(/<[^>]*>/g, '')) === slug)) target = pos;
      return false;
    });
  }
  if (target === null) {
    notify(t('Titre introuvable dans ce document : {href}', { href }), 'error');
    return false;
  }
  view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(target + 1))));
  view.focus();
  const dom = view.nodeDOM(target);
  const host = view.dom.closest('.editor-host');
  if (dom?.getBoundingClientRect && host) host.scrollTop += dom.getBoundingClientRect().top - host.getBoundingClientRect().top - 12;
  return true;
}

/** (attrs, path) => true (opened in Carnet) | false (failed) | null (not for Carnet): set by the application. */
let openInCarnet = null;
export const setDocumentOpener = (fn) => { openInCarnet = fn; };

/** Opens a smart link (URL in the browser, path with its default app, "#title" in the document). Never throws. */
export async function openSmartLink(attrs, view = null) {
  if (!attrs?.href) return false;
  if (view && attrs.kind === 'url' && attrs.href.startsWith('#')) return goToHeading(view, attrs.href);
  const key = `${attrs.kind}|${attrs.href}`;
  const now = Date.now();
  if (lastOpen.key === key && now - lastOpen.t < 700) return false; // double activation guard
  lastOpen = { key, t: now };
  try {
    if (attrs.kind === 'file') {
      const path = toFsPath(attrs.href);
      const name = fileLabel(attrs.href);
      const ext = extOf(path);
      const network = isNetworkPath(path);
      if (network) {
        const risky = RISKY_EXTENSIONS.has(ext)
          ? t('« {file} » peut aussi exécuter du code sur votre ordinateur.', { file: `${name}.${ext}` }) : '';
        if (!(await confirmNetworkAccess(path, risky))) return false;
      }
      const info = await getPathInfo(path, true);
      if (info && info.exists === false) {
        notify(t('Fichier introuvable : {path}', { path }), 'error');
        return false;
      }
      const here = network ? null : await openInCarnet?.(attrs, path);
      if (typeof here === 'boolean') return here;
      // Programs, scripts, macro documents…: main asks itself (it is the authority), so no prompt here.
      const res = await bridge.openPath(path);
      if (res?.cancelled) return false; // the user said no in main's dialog
      if (!res?.ok) {
        notify(res?.error
          ? t("Impossible d'ouvrir « {name} » : {error}", { name, error: res.error })
          : t("Impossible d'ouvrir « {name} ».", { name }), 'error');
        return false;
      }
      return true;
    }
    const url = toOpenableUrl(attrs.href);
    if (!url) {
      notify(t('Adresse non valide : {href}', { href: attrs.href }), 'error');
      return false;
    }
    const res = await bridge.openExternal(url);
    if (!res?.ok) {
      notify(res?.error
        ? t("Impossible d'ouvrir le lien : {error}", { error: res.error })
        : t("Impossible d'ouvrir le lien."), 'error');
      return false;
    }
    return true;
  } catch (err) {
    notify(t("Impossible d'ouvrir : {error}", { error: err?.message || err }), 'error');
    return false;
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Document helpers                                                                            */
/* ------------------------------------------------------------------------------------------ */

const LEAF_CHAR = (node) => (node.type.name === 'hardBreak' ? '\n' : '\ufffc');
const isCodeMark = (mark) => mark.type.name === 'code' || !!mark.type.spec.code;

function canHoldLink(parent, type) {
  if (!parent || !parent.isTextblock || parent.type.spec.code) return false;
  return !!parent.type.contentMatch.matchType(type);
}

function isAtTail(str, end) {
  return /^[.,;:!?'")\]}*~’…»”›]*\s*$/.test(str.slice(end));
}

/** Text immediately following the node at `pos`, within the same textblock (text nodes only). */
function followingText(doc, pos) {
  const $pos = doc.resolve(pos);
  const parent = $pos.parent;
  let s = '';
  for (let idx = $pos.index() + 1; idx < parent.childCount && s.length < 1024; idx++) {
    const child = parent.child(idx);
    if (!child.isText) break;
    s += child.text;
  }
  return s.split('\n')[0];
}

/**
 * Builds a transaction replacing text ranges (absolute positions) by smart links, or null.
 * Ranges inside a code mark are skipped.
 */
function buildConversion(state, ranges) {
  const type = state.schema.nodes.smartLink;
  if (!type || !ranges.length) return null;
  const tr = state.tr;
  const sorted = [...ranges].sort((a, b) => b.from - a.from);
  for (const r of sorted) {
    if (state.doc.textBetween(r.from, r.to, undefined, '\ufffc') !== r.href) continue;
    let inCode = false;
    state.doc.nodesBetween(r.from, r.to, (n) => { if (n.marks.some(isCodeMark)) inCode = true; });
    if (inCode) continue;
    const marks = (state.doc.nodeAt(r.from)?.marks || []).filter((m) => !isCodeMark(m));
    tr.replaceWith(r.from, r.to, type.create({ kind: r.kind, href: r.href, label: null }, null, marks));
  }
  if (!tr.docChanged) return null;
  closeHistory(tr); // own undo step: Ctrl+Z right after brings the raw text back
  return tr;
}

/** Converts links in the line ending at the cursor (called before Enter is processed). */
function convertBeforeEnter(view) {
  const { state } = view;
  const sel = state.selection;
  const type = state.schema.nodes.smartLink;
  if (!(sel instanceof TextSelection) || !sel.empty) return;
  const { $from } = sel;
  const parent = $from.parent;
  if (!canHoldLink(parent, type)) return;
  const before = parent.textBetween(0, $from.parentOffset, undefined, LEAF_CHAR);
  const after = parent.textBetween($from.parentOffset, parent.content.size, undefined, LEAF_CHAR);
  const lineOffset = before.lastIndexOf('\n') + 1;
  const line = before.slice(lineOffset);
  if (!line.trim()) return;
  const atLineEnd = /^[ \t\u00a0]*(?:\n|$)/.test(after);
  const base = $from.start() + lineOffset;
  const ranges = findLinks(line)
    .filter((l) => (l.kind === 'file' ? atLineEnd : isAtTail(line, l.end)))
    .map((l) => ({ from: base + l.start, to: base + l.end, kind: l.kind, href: l.href }));
  const tr = buildConversion(state, ranges);
  if (tr) view.dispatch(tr);
}

/** Converts the URL just before `from` when a whitespace is typed. Returns true when handled. */
function convertOnSpace(view, from, to, text, deflt) {
  if (from !== to || !/^\s$/.test(text)) return false;
  const { state } = view;
  const $from = state.doc.resolve(from);
  const parent = $from.parent;
  if (!canHoldLink(parent, state.schema.nodes.smartLink)) return false;
  const before = parent.textBetween(0, $from.parentOffset, undefined, LEAF_CHAR);
  const wordStart = /[^\s\ufffc]*$/.exec(before).index;
  const word = before.slice(wordStart);
  if (!word || !/https?:\/\/|www\./i.test(word)) return false;
  const links = findLinks(word).filter((l) => l.kind === 'url' && isAtTail(word, l.end));
  const link = links[links.length - 1];
  if (!link) return false;
  const base = $from.start() + wordStart;
  const range = { from: base + link.start, to: base + link.end, kind: 'url', href: link.href };
  if (!buildConversion(state, [range])) return false; // e.g. inside inline code
  // 1) insert the typed character normally (merges with the typing history group)
  view.dispatch(typeof deflt === 'function' ? deflt() : state.tr.insertText(text, from, to));
  // 2) convert in a separate history step (positions before `from` are unchanged)
  const tr = buildConversion(view.state, [range]);
  if (tr) view.dispatch(tr);
  return true;
}

/** Linkifies text nodes of a fragment (skips code marks, code blocks and text-only parents). */
function linkifyFragment(fragment, type, parent) {
  let changed = false;
  const out = [];
  fragment.forEach((child) => {
    if (child.isText) {
      if (!canHoldLink(parent, type) || child.marks.some(isCodeMark)) { out.push(child); return; }
      const tokens = tokenizeInline(child.text);
      if (!tokens.some((t) => t.type === 'smartLink')) { out.push(child); return; }
      changed = true;
      for (const t of tokens) {
        if (t.type === 'text') out.push(type.schema.text(t.text, child.marks));
        else out.push(type.create(t.attrs, null, child.marks));
      }
      return;
    }
    if (child.childCount && !child.type.spec.code) {
      const inner = linkifyFragment(child.content, type, child);
      if (inner !== child.content) {
        changed = true;
        out.push(child.copy(inner));
        return;
      }
    }
    out.push(child);
  });
  return changed ? Fragment.fromArray(out) : fragment;
}

/* ------------------------------------------------------------------------------------------ */
/* Silent label updates                                                                        */
/* ------------------------------------------------------------------------------------------ */

const pendingLabels = new WeakMap(); // EditorView -> Map(href -> label)

function queueSilentLabel(view, href, label) {
  let map = pendingLabels.get(view);
  if (!map) {
    map = new Map();
    pendingLabels.set(view, map);
    setTimeout(() => flushLabels(view), 30);
  }
  map.set(href, label);
}

function flushLabels(view) {
  const map = pendingLabels.get(view);
  pendingLabels.delete(view);
  if (!map || !map.size || view.isDestroyed) return;
  const { state } = view;
  const tr = state.tr;
  state.doc.descendants((node, pos) => {
    if (node.isText) return false;
    if (node.type.name !== 'smartLink') return true;
    const { kind, href, label, customLabel } = node.attrs;
    if (kind === 'url' && !customLabel && label == null && map.has(href)) {
      tr.setNodeMarkup(pos, null, { ...node.attrs, label: map.get(href) });
    }
    return false;
  });
  if (!tr.docChanged) return;
  tr.setMeta('carnetSilent', true).setMeta('addToHistory', false);
  view.dispatch(tr);
}

/** Splits/merges a file link with its following text after resolvePathCandidate (silent). */
function applyRefinement(view, getPos, oldHref, newHref) {
  if (view.isDestroyed) return;
  const pos = getPos();
  if (typeof pos !== 'number') return;
  const { state } = view;
  const node = state.doc.nodeAt(pos);
  if (!node || node.type.name !== 'smartLink' || node.attrs.href !== oldHref) return;
  const attrs = { ...node.attrs, href: newHref, label: node.attrs.customLabel ? node.attrs.label : null };
  const linkNode = node.type.create(attrs, null, node.marks);
  const tr = state.tr;
  if (newHref.length > oldHref.length) {
    const extra = newHref.slice(oldHref.length);
    if (!newHref.startsWith(oldHref) || !followingText(state.doc, pos).startsWith(extra)) return;
    tr.replaceWith(pos, pos + 1 + extra.length, linkNode);
  } else {
    if (!oldHref.startsWith(newHref)) return;
    const remainder = oldHref.slice(newHref.length);
    tr.replaceWith(pos, pos + 1, [linkNode, state.schema.text(remainder, node.marks)]);
  }
  tr.setMeta('carnetSilent', true).setMeta('addToHistory', false);
  view.dispatch(tr);
}

const refineTried = new Set();

const nearScreen = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) VIEW_BY_DOM.get(e.target)?.wake();
}, { rootMargin: '600px 0px' }) : null;

/* ------------------------------------------------------------------------------------------ */
/* Node view                                                                                   */
/* ------------------------------------------------------------------------------------------ */

const FALLBACK_SVG = {
  globe: '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.1"><circle cx="8" cy="8" r="6.5"/><path d="M1.5 8h13M8 1.5c-2 2-2.8 4-2.8 6.5S6 12.5 8 14.5M8 1.5c2 2 2.8 4 2.8 6.5S10 12.5 8 14.5"/></svg>',
  file: '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"><path d="M4 1.5h5l3.5 3.5v9.5h-8.5z"/><path d="M9 1.5V5h3.5"/></svg>',
  folder: '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"><path d="M1.5 3.5h4.5l1.5 1.5h7v8.5h-13z"/></svg>',
  warning: '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"><path d="M8 1.8l6.6 12H1.4z"/><path d="M8 6.2v3.8M8 11.6v.4" stroke-linecap="round"/></svg>',
  // network file: document with a small "network" (three linked nodes) badge
  network: '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" stroke-linecap="round"><path d="M7 14.5H3.5V1.5h5L12 5v3"/><path d="M8.5 1.5V5H12"/><path d="M12 10v2M9.5 14.5h5M12 12l-2.5 2.5M12 12l2.5 2.5"/><circle cx="12" cy="10" r="0.9"/></svg>',
};

function svgIcon(name, alt = null) {
  let out = '';
  try { out = icon(name, 16) || ''; } catch { out = ''; }
  return out || FALLBACK_SVG[name] || (alt ? svgIcon(alt) : '');
}

const LIVE_VIEWS = new Set();
const VIEW_BY_DOM = new WeakMap();
let globalHooksInstalled = false;

function installGlobalHooks() {
  if (globalHooksInstalled) return;
  globalHooksInstalled = true;
  try {
    onSettingsChange((_settings, changed) => {
      if (changed && 'fetchLinkTitles' in changed) LIVE_VIEWS.forEach((v) => v.node.attrs.kind === 'url' && v.load());
    });
  } catch { /* settings module unavailable */ }
  // UI language switch: tooltips / aria labels are recomputed (render() only touches what changed).
  onLanguageChange(() => LIVE_VIEWS.forEach((v) => { try { v.render(); } catch { /* destroyed */ } }));
  // Files may have been created/deleted while the window was in the background.
  let focusTimer = null;
  window.addEventListener('focus', () => {
    clearTimeout(focusTimer);
    focusTimer = setTimeout(() => {
      infoCache.clear();
      LIVE_VIEWS.forEach((v) => v.node.attrs.kind === 'file' && v.load());
    }, 150);
  });
}

class SmartLinkView {
  constructor({ node, view, getPos, editor }) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;
    this.editor = editor;
    this.destroyed = false;
    this.loadToken = 0;
    this.meta = null;
    this.loading = false;
    this.info = null;
    this.iconUrl = null;
    this.rendered = {};

    const dom = document.createElement('span');
    dom.className = 'smart-link';
    dom.contentEditable = 'false';
    dom.spellcheck = false;
    dom.setAttribute('data-smart-link', '');
    dom.setAttribute('role', 'link');
    this.iconEl = document.createElement('span');
    this.iconEl.className = 'smart-link__icon';
    this.iconEl.setAttribute('aria-hidden', 'true');
    this.labelEl = document.createElement('span');
    this.labelEl.className = 'smart-link__label';
    dom.append(this.iconEl, this.labelEl);
    this.dom = dom;
    VIEW_BY_DOM.set(dom, this);

    dom.addEventListener('click', (e) => {
      if (e.button !== 0 || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (e.detail > 1) return; // double-click: already opened by the first click
      openSmartLink(this.node.attrs, this.view);
    });
    dom.addEventListener('mousedown', (e) => {
      if (e.button === 1) e.preventDefault(); // no autoscroll / selection paste
    });
    dom.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      e.stopPropagation();
      openSmartLink(this.node.attrs, this.view);
    });
    dom.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.selectSelf();
      showSmartLinkMenu(this, e.clientX, e.clientY);
    });

    installGlobalHooks();
    LIVE_VIEWS.add(this);
    this.render();
    // A link with its own text only needs an icon: asked for once it comes near the screen (a long `.md` file can
    // hold thousands of them).
    this.waiting = !!node.attrs.customLabel && !!nearScreen;
    this.load();
    if (this.waiting) nearScreen.observe(dom);
  }

  selectSelf() {
    const pos = this.getPos();
    if (typeof pos !== 'number' || this.view.isDestroyed) return;
    const { state } = this.view;
    if (state.selection instanceof NodeSelection && state.selection.from === pos) return;
    try {
      this.view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, pos)));
    } catch { /* position changed meanwhile */ }
  }

  /** Now near the screen: see the constructor. */
  wake() {
    if (!this.waiting) return;
    this.waiting = false;
    nearScreen.unobserve(this.dom);
    if (!this.destroyed) this.load();
  }

  load() {
    if (this.waiting) { this.render(); return; }
    const token = ++this.loadToken;
    const stale = () => this.destroyed || token !== this.loadToken;
    const { kind, href, label, customLabel } = this.node.attrs;
    this.loading = false;

    if (kind === 'file') {
      const path = toFsPath(href);
      if (isNetworkPath(path)) {
        // Never touched automatically (see isNetworkPath): generic network icon, no existence check.
        this.info = null;
        this.iconUrl = null;
        this.render();
        return;
      }
      getPathInfo(path).then((info) => {
        if (stale()) return;
        this.info = info;
        this.render();
        if (info?.exists === false) { this.refine(); return; }
        if (info?.exists) {
          getFileIcon(path).then((url) => {
            if (stale()) return;
            this.iconUrl = url;
            this.render();
          });
        }
      });
      return;
    }

    const url = toOpenableUrl(href);
    if (!url || !fetchTitlesEnabled()) {
      this.meta = null;
      this.render();
      return;
    }
    const known = peekMeta(url);
    if (known !== undefined) {
      this.applyMeta(known);
      return;
    }
    this.loading = !label && !customLabel;
    this.render();
    getLinkMeta(url).then((meta) => {
      if (stale()) return;
      this.loading = false;
      this.applyMeta(meta);
    });
  }

  applyMeta(meta) {
    this.meta = meta;
    const { href, label, customLabel } = this.node.attrs;
    // Only store real page titles: a bare site name / hostname is recomputed every time.
    if (meta?.title && meta.label && label == null && !customLabel && this.editor.isEditable !== false) {
      queueSilentLabel(this.view, href, String(meta.label));
    }
    this.render();
  }

  /** Missing file: ask main for the longest existing path in "href + following text". */
  refine() {
    if (this.editor.storage.smartLink?.isExact?.(this.node.attrs)) return; // its target has explicit limits in the `.md` file
    const { href, customLabel } = this.node.attrs;
    if (customLabel || /^file:/i.test(href) || !this.editor.isEditable || isNetworkPath(toFsPath(href))) return;
    const pos = this.getPos();
    if (typeof pos !== 'number') return;
    const candidate = href + followingText(this.view.state.doc, pos);
    if (isNetworkPath(toFsPath(candidate))) return;
    if (refineTried.has(candidate)) return;
    if (refineTried.size > 2000) refineTried.clear();
    refineTried.add(candidate);
    Promise.resolve()
      .then(() => bridge.resolvePathCandidate(candidate))
      .then(async (res) => {
        if (!res || typeof res.length !== 'number' || res.length <= 0) return;
        const newHref = candidate.slice(0, Math.min(res.length, candidate.length)).replace(/\s+$/, '');
        if (!newHref || newHref === href || !looksLikePath(newHref) || isNetworkPath(toFsPath(newHref))) return;
        const info = await getPathInfo(toFsPath(newHref), true);
        if (!info?.exists || this.destroyed) return;
        applyRefinement(this.view, this.getPos, href, newHref);
      })
      .catch(() => {});
  }

  render() {
    const { kind, href, label, customLabel } = this.node.attrs;
    const classes = ['smart-link'];
    let text;
    let title;
    let aria;
    let iconKey;
    if (kind === 'file') {
      const path = toFsPath(href);
      const isDir = this.info?.isDir ?? /[\\/]$/.test(path);
      const missing = this.info?.exists === false;
      text = customLabel && label ? label : fileLabel(href, this.info ? !!this.info.isDir : null);
      classes.push('smart-link--file');
      if (isNetworkPath(path)) {
        classes.push('smart-link--network');
        title = t('Emplacement réseau ({host}) : {path}', { host: networkHost(path), path });
        aria = isDir ? t('Dossier réseau {name}', { name: text }) : t('Fichier réseau {name}', { name: text });
        iconKey = 'svg:network';
      } else {
        if (missing) classes.push('smart-link--missing');
        title = missing ? t('Fichier introuvable : {path}', { path }) : path;
        if (missing) {
          aria = isDir ? t('Dossier {name} (introuvable)', { name: text }) : t('Fichier {name} (introuvable)', { name: text });
        } else {
          aria = isDir ? t('Dossier {name}', { name: text }) : t('Fichier {name}', { name: text });
        }
        iconKey = missing ? 'svg:warning' : this.iconUrl ? `img:${this.iconUrl}` : `svg:${isDir ? 'folder' : 'file'}`;
      }
    } else {
      const url = toOpenableUrl(href) || href;
      const pending = this.loading && !label && !customLabel;
      text = (customLabel && label) || label || this.meta?.label || (pending ? urlHostLabel(href) : localUrlLabel(href));
      classes.push('smart-link--url');
      if (pending) classes.push('smart-link--loading');
      title = url;
      aria = t('Lien {name}', { name: text });
      iconKey = isSafeImageUrl(this.meta?.icon) ? `img:${this.meta.icon}` : 'svg:globe';
    }
    if (customLabel && label) classes.push('smart-link--custom');
    if (this.dom.classList.contains('ProseMirror-selectednode')) classes.push('ProseMirror-selectednode');

    const r = this.rendered;
    const cls = classes.join(' ');
    if (r.cls !== cls) { this.dom.className = cls; r.cls = cls; }
    if (r.text !== text) { this.labelEl.textContent = text; r.text = text; }
    if (r.title !== title) { this.dom.title = title; r.title = title; }
    if (r.aria !== aria) { this.dom.setAttribute('aria-label', aria); r.aria = aria; }
    if (r.kind !== kind) { this.dom.dataset.kind = kind; r.kind = kind; }
    if (r.href !== href) { this.dom.dataset.href = href; r.href = href; }
    if (r.iconKey !== iconKey) {
      r.iconKey = iconKey;
      if (iconKey.startsWith('img:')) {
        const img = document.createElement('img');
        img.alt = '';
        img.draggable = false;
        img.decoding = 'async';
        img.src = iconKey.slice(4);
        img.addEventListener('error', () => {
          if (r.iconKey !== iconKey) return;
          this.iconEl.innerHTML = svgIcon(kind === 'file' ? 'file' : 'globe');
        }, { once: true });
        this.iconEl.replaceChildren(img);
      } else {
        this.iconEl.innerHTML = svgIcon(iconKey.slice(4));
      }
    }
  }

  update(node) {
    if (node.type !== this.node.type) return false;
    const prev = this.node.attrs;
    this.node = node;
    if (prev.href !== node.attrs.href || prev.kind !== node.attrs.kind) {
      this.meta = null;
      this.info = null;
      this.iconUrl = null;
      this.load();
    } else if (prev.label !== node.attrs.label && node.attrs.label == null && node.attrs.kind === 'url') {
      this.load(); // label reset: show (and store) the automatic title again
    } else {
      this.render();
    }
    return true;
  }

  selectNode() {
    this.dom.classList.add('ProseMirror-selectednode');
    this.dom.setAttribute('aria-selected', 'true');
    this.rendered.cls = null;
  }

  deselectNode() {
    this.dom.classList.remove('ProseMirror-selectednode');
    this.dom.removeAttribute('aria-selected');
    this.rendered.cls = null;
  }

  stopEvent(event) {
    const t = event.type;
    if (t === 'contextmenu' || t === 'click' || t === 'dblclick' || t === 'auxclick') return true;
    if (t === 'mousedown' || t === 'mouseup' || t === 'pointerdown' || t === 'pointerup') return event.button !== 0;
    return false;
  }

  ignoreMutation() {
    return true;
  }

  destroy() {
    this.destroyed = true;
    if (this.waiting) nearScreen.unobserve(this.dom);
    LIVE_VIEWS.delete(this);
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Context menu                                                                                */
/* ------------------------------------------------------------------------------------------ */

function currentLinkAt(nv) {
  if (nv.destroyed || nv.view.isDestroyed) return null;
  const pos = nv.getPos();
  if (typeof pos !== 'number') return null;
  const node = nv.view.state.doc.nodeAt(pos);
  return node && node.type.name === 'smartLink' ? { pos, node } : null;
}

async function renameLink(nv) {
  const target = currentLinkAt(nv);
  if (!target) return;
  const { attrs } = target.node;
  const auto = attrs.kind === 'file'
    ? fileLabel(attrs.href, nv.info ? !!nv.info.isDir : null)
    : (!attrs.customLabel && attrs.label) || nv.meta?.label || localUrlLabel(attrs.href);
  const value = await promptDialog({
    title: t('Modifier le texte affiché'),
    message: t('Texte affiché sur le bouton. Laissez vide pour revenir au nom automatique.'),
    value: attrs.customLabel && attrs.label ? attrs.label : auto,
    placeholder: auto,
    confirmText: t('Enregistrer'),
  });
  if (value === null || value === undefined) return;
  const again = currentLinkAt(nv);
  if (!again || again.node.attrs.href !== attrs.href) return;
  const trimmed = String(value).trim();
  nv.editor.chain().focus().setSmartLinkLabel(again.pos, trimmed && trimmed !== auto ? trimmed : null).run();
}

/** Path typed by the user → the href stored for a file link (quotes, file:// URI, slashes). */
export function normalizePathInput(input) {
  let s = String(input ?? '').trim()
    .replace(/^["'“«‹][\s\u00a0\u202f]*/, '').replace(/[\s\u00a0\u202f]*["'”»›]$/, '');
  if (/^file:/i.test(s)) return toFsPath(s);
  if (/^[A-Za-z]:/.test(s)) {
    s = s.replace(/\//g, '\\');
    s = `${s[0].toUpperCase()}:${s.slice(2).replace(/\\{2,}/g, '\\')}`;
  } else if (/^[\\/]{2}/.test(s)) {
    s = `\\\\${s.slice(2).replace(/\//g, '\\').replace(/\\{2,}/g, '\\')}`;
  }
  return s;
}

function pathError(value) {
  const s = normalizePathInput(value);
  if (!s) return t('Saisissez un chemin.');
  if (/[\r\n]/.test(s)) return t('Le chemin doit tenir sur une seule ligne.');
  if (!looksLikePath(s)) return t('Chemin non valide : il doit commencer par une lettre de lecteur (C:\\…) ou par \\\\serveur\\partage.');
  const rest = s.replace(/^\\\\[?.]\\/, '').replace(/^[A-Za-z]:/, '');
  if (/[<>|*?"\u0000-\u001f]/.test(rest)) return t('Le chemin contient des caractères interdits ( < > | * ? " ).');
  return null;
}

function urlError(value) {
  const s = String(value ?? '').trim();
  if (!s) return t('Saisissez une adresse.');
  if (looksLikePath(s)) return null; // a path: the link becomes a file link
  if (/\s/.test(s)) return t("L'adresse ne doit pas contenir d'espaces.");
  if (!toOpenableUrl(normalizeUrl(s))) return t('Adresse non valide. Exemple : https://exemple.fr');
  return null;
}

/** "Modifier le lien…" (URL) / "Modifier le chemin…" (file): changes the href, keeps a custom label. */
async function editHref(nv) {
  const target = currentLinkAt(nv);
  if (!target) return;
  const { attrs } = target.node;
  const isFile = attrs.kind === 'file';
  const current = isFile ? toFsPath(attrs.href) : attrs.href;
  const value = await promptDialog(isFile ? {
    title: t('Modifier le chemin'),
    message: t('Chemin complet du fichier ou du dossier.'),
    value: current,
    placeholder: IS_POSIX ? '~/Documents/document.txt' : 'C:\\Users\\…\\document.txt',
    confirmText: t('Enregistrer'),
    validate: pathError,
  } : {
    title: t('Modifier le lien'),
    message: t('Adresse de la page web (ou adresse e-mail en mailto:).'),
    value: current,
    placeholder: t('https://exemple.fr'),
    confirmText: t('Enregistrer'),
    validate: urlError,
  });
  if (value === null || value === undefined) return;
  const again = currentLinkAt(nv);
  if (!again || again.node.attrs.href !== attrs.href) return;
  const raw = String(value).trim();
  const next = isFile || looksLikePath(raw) ? normalizePathInput(raw) : normalizeUrl(raw);
  if (!next || next === attrs.href) return;
  if (looksLikePath(next)) infoCache.delete(toFsPath(next).toLowerCase()); // fresh existence check / icon
  if (!nv.editor.chain().focus().setSmartLinkHref(again.pos, next).run()) {
    notify(isFile ? t('Chemin non valide.') : t('Adresse non valide.'), 'error');
  }
}

async function refreshTitle(nv) {
  const target = currentLinkAt(nv);
  if (!target) return;
  const url = toOpenableUrl(target.node.attrs.href);
  if (!url) return;
  nv.loading = true;
  nv.render();
  const meta = await getLinkMeta(url, { force: true });
  nv.loading = false;
  if (nv.destroyed) return;
  nv.meta = meta;
  const again = currentLinkAt(nv);
  if (!again) return;
  if (!meta) {
    nv.render();
    notify(t('Impossible de récupérer le titre de la page.'), 'error');
    return;
  }
  const label = meta.title && meta.label ? String(meta.label) : null;
  const { attrs } = again.node;
  if (attrs.label !== label || attrs.customLabel) {
    const tr = nv.view.state.tr.setNodeMarkup(again.pos, null, { ...attrs, label, customLabel: false });
    nv.view.dispatch(tr);
  } else {
    nv.render();
  }
  if (!meta.title) notify(t('Aucun titre trouvé pour cette page.'));
}

function showSmartLinkMenu(nv, x, y) {
  const { attrs } = nv.node;
  const editable = nv.editor.isEditable !== false;
  const convert = {
    label: t('Convertir en texte'),
    icon: svgIcon('convertToText', 'text'),
    disabled: !editable,
    action: () => {
      const target = currentLinkAt(nv);
      if (target) nv.editor.chain().focus().smartLinkToText(target.pos).run();
    },
  };
  const rename = {
    label: t('Modifier le texte affiché…'),
    icon: svgIcon('edit'),
    disabled: !editable,
    action: () => { renameLink(nv); },
  };
  const editTarget = attrs.kind === 'file'
    ? { label: t('Modifier le chemin…'), icon: svgIcon('folderEdit', 'folder'), disabled: !editable, action: () => { editHref(nv); } }
    : { label: t('Modifier le lien…'), icon: svgIcon('linkEdit', 'link'), disabled: !editable, action: () => { editHref(nv); } };
  let items;
  if (attrs.kind === 'file') {
    const path = toFsPath(attrs.href);
    items = [
      { label: t('Ouvrir'), icon: svgIcon('open'), shortcut: t('Ctrl+Entrée'), action: () => openSmartLink(nv.node.attrs, nv.view) },
      {
        label: t("Ouvrir dans l'Explorateur"),
        icon: svgIcon('folderOpen'),
        action: async () => {
          try {
            if (isNetworkPath(path) && !(await confirmNetworkAccess(path))) return;
            const res = await bridge.showInFolder(path);
            if (res && res.ok === false) notify(t("Impossible d'afficher « {name} » dans l'Explorateur.", { name: fileLabel(attrs.href) }), 'error');
          } catch (err) {
            notify(t("Impossible d'ouvrir l'Explorateur : {error}", { error: err?.message || err }), 'error');
          }
        },
      },
      {
        label: t('Copier le chemin'),
        icon: svgIcon('copy'),
        action: async () => notify((await copyText(path)) ? t('Chemin copié.') : t('Impossible de copier le chemin.')),
      },
      'separator',
      rename,
      editTarget,
      'separator',
      convert,
    ];
  } else {
    const url = toOpenableUrl(attrs.href) || attrs.href;
    items = [
      { label: t('Ouvrir le lien'), icon: svgIcon('openExternal'), shortcut: t('Ctrl+Entrée'), action: () => openSmartLink(nv.node.attrs, nv.view) },
      {
        label: t('Copier le lien'),
        icon: svgIcon('copy'),
        action: async () => notify((await copyText(url)) ? t('Lien copié.') : t('Impossible de copier le lien.')),
      },
      'separator',
      rename,
      editTarget,
      {
        label: t('Actualiser le titre'),
        icon: svgIcon('refresh'),
        disabled: !editable || !fetchTitlesEnabled() || !toOpenableUrl(attrs.href),
        action: () => { refreshTitle(nv); },
      },
      'separator',
      convert,
    ];
  }
  showContextMenu(x, y, items);
}

/* ------------------------------------------------------------------------------------------ */
/* Extension                                                                                   */
/* ------------------------------------------------------------------------------------------ */

function sameUrlText(text, href) {
  const canon = (s) => String(s).trim().toLowerCase()
    .replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
  try { return canon(decodeURI(text)) === canon(decodeURI(href)); } catch { return canon(text) === canon(href); }
}

let suppressContextMenuUntil = 0;

export const SmartLink = Node.create({
  name: 'smartLink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: true,

  addOptions() {
    return {
      /** Automatically convert typed / pasted / dropped URLs and paths. */
      autoLink: true,
    };
  },

  /** isExact(attrs): links never corrected when their file is missing. */
  addStorage() { return { isExact: null }; },

  addAttributes() {
    return {
      kind: {
        default: 'url',
        parseHTML: (el) => {
          const k = el.getAttribute('data-kind');
          return k === 'file' || k === 'url' ? k : null;
        },
        renderHTML: (attrs) => ({ 'data-kind': attrs.kind === 'file' ? 'file' : 'url' }),
      },
      href: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-href'),
        renderHTML: (attrs) => ({ 'data-href': attrs.href || '' }),
      },
      label: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-label'),
        renderHTML: (attrs) => (attrs.label != null ? { 'data-label': attrs.label } : {}),
      },
      customLabel: {
        default: false,
        parseHTML: (el) => (el.hasAttribute('data-custom-label') ? el.getAttribute('data-custom-label') === 'true' : null),
        renderHTML: (attrs) => (attrs.customLabel ? { 'data-custom-label': 'true' } : {}),
      },
    };
  },

  // Gives node.textContent / textBetween the raw href (search, word count, PM internals).
  extendNodeSchema(extension) {
    return extension.name === 'smartLink' ? { leafText: (node) => node.attrs.href || '' } : {};
  },

  parseHTML() {
    return [
      { tag: 'a[data-smart-link]', priority: 60 },
      { tag: 'span[data-smart-link]', priority: 60 },
      {
        // Bare links from web pages (<a href="https://x">https://x</a>) become URL pills;
        // anchors with real text stay text (their words are kept).
        tag: 'a[href]',
        priority: 40,
        getAttrs: (el) => {
          const href = el.getAttribute('href') || '';
          const text = (el.textContent || '').trim();
          if (!/^https?:/i.test(href) || !text || !sameUrlText(text, href)) return false;
          return { kind: 'url', href: isUrl(text) ? text : href, label: null };
        },
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const { kind, href } = node.attrs;
    const isFile = kind === 'file';
    const link = isFile ? toFileUri(href) : (toOpenableUrl(href) || href);
    return ['a', mergeAttributes({
      'data-smart-link': '',
      class: `smart-link smart-link--${isFile ? 'file' : 'url'}`,
      href: link,
      title: isFile ? toFsPath(href) : link,
      rel: 'noopener noreferrer',
    }, HTMLAttributes), smartLinkLabel(node.attrs) || href];
  },

  renderText({ node }) {
    return node.attrs.href || '';
  },

  addNodeView() {
    return (props) => new SmartLinkView(props);
  },

  addCommands() {
    return {
      insertSmartLink: (opts = {}) => ({ tr, state, dispatch }) => {
        let href = String(opts.href ?? '').trim()
          .replace(/^["'“«‹][\s\u00a0\u202f]*/, '').replace(/[\s\u00a0\u202f]*["'”»›]$/, '');
        if (!href || /[\r\n]/.test(href)) return false;
        let kind = opts.kind === 'file' || opts.kind === 'url' ? opts.kind : (looksLikePath(href) ? 'file' : 'url');
        if (kind === 'url') {
          if (looksLikePath(href)) kind = 'file';
          else {
            href = normalizeUrl(href);
            if (!toOpenableUrl(href)) return false;
          }
        }
        if (kind === 'file' && !looksLikePath(href)) return false;
        const label = typeof opts.label === 'string' && opts.label.trim() ? opts.label.trim() : null;
        const type = state.schema.nodes.smartLink;
        const { $from, from, to } = tr.selection;
        if (dispatch) {
          if (canHoldLink($from.parent, type)) {
            const marks = $from.marks().filter((m) => !isCodeMark(m));
            tr.replaceSelectionWith(type.create({ kind, href, label, customLabel: !!label }, null, marks), false);
          } else {
            tr.insertText(href, from, to); // code block, divider title…: raw text
          }
          tr.scrollIntoView();
        }
        return true;
      },

      smartLinkToText: (pos) => ({ tr, state, dispatch }) => {
        let p = typeof pos === 'number' ? pos : null;
        if (p === null && tr.selection instanceof NodeSelection) p = tr.selection.from;
        if (p === null && tr.selection.empty && tr.selection.$from.nodeBefore?.type.name === 'smartLink') {
          p = tr.selection.from - tr.selection.$from.nodeBefore.nodeSize;
        }
        if (p === null || p < 0 || p > tr.doc.content.size) return false;
        const node = tr.doc.nodeAt(p);
        if (!node || node.type.name !== 'smartLink') return false;
        if (dispatch) {
          const text = node.attrs.href || '';
          if (text) tr.replaceWith(p, p + node.nodeSize, state.schema.text(text, node.marks));
          else tr.delete(p, p + node.nodeSize);
          tr.setSelection(TextSelection.create(tr.doc, p + text.length));
        }
        return true;
      },

      /** label null/'' → automatic label again. */
      setSmartLinkLabel: (pos, label) => ({ tr, dispatch }) => {
        const node = typeof pos === 'number' ? tr.doc.nodeAt(pos) : null;
        if (!node || node.type.name !== 'smartLink') return false;
        const value = typeof label === 'string' && label.trim() ? label.trim() : null;
        if (dispatch) {
          tr.setNodeMarkup(pos, null, { ...node.attrs, label: value, customLabel: !!value });
          tr.setSelection(NodeSelection.create(tr.doc, pos));
        }
        return true;
      },

      /**
       * New target for the link at `pos` (URL, or path → file link). A custom label is kept; an
       * automatic one is reset so the node view fetches / computes it again.
       */
      setSmartLinkHref: (pos, href) => ({ tr, dispatch }) => {
        const node = typeof pos === 'number' ? tr.doc.nodeAt(pos) : null;
        if (!node || node.type.name !== 'smartLink') return false;
        const raw = String(href ?? '').trim();
        if (!raw || /[\r\n]/.test(raw)) return false;
        let kind;
        let value;
        if (looksLikePath(raw)) {
          kind = 'file';
          value = normalizePathInput(raw);
          if (pathError(value)) return false;
        } else {
          kind = 'url';
          value = normalizeUrl(raw);
          if (!toOpenableUrl(value)) return false;
        }
        if (dispatch) {
          const custom = !!(node.attrs.customLabel && node.attrs.label);
          tr.setNodeMarkup(pos, null, {
            ...node.attrs, kind, href: value, label: custom ? node.attrs.label : null, customLabel: custom,
          });
          tr.setSelection(NodeSelection.create(tr.doc, pos));
        }
        return true;
      },

      /** Opens the selected smart link (or the one at `pos`). */
      openSmartLink: (pos) => ({ state, view }) => {
        let node = null;
        if (typeof pos === 'number') node = state.doc.nodeAt(pos);
        else if (state.selection instanceof NodeSelection) node = state.selection.node;
        if (!node || node.type.name !== 'smartLink') return false;
        openSmartLink(node.attrs, view);
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    const type = this.type;
    const options = this.options;

    const selectedLink = (state) => {
      const sel = state.selection;
      if (sel instanceof NodeSelection && sel.node.type === type) return { node: sel.node, pos: sel.from };
      if (sel.empty && sel.$from.nodeBefore?.type === type) {
        return { node: sel.$from.nodeBefore, pos: sel.from - 1 };
      }
      return null;
    };

    return [
      new Plugin({
        key: new PluginKey('smartLink'),
        props: {
          handleTextInput(view, from, to, text, deflt) {
            if (!options.autoLink || view.composing) return false;
            return convertOnSpace(view, from, to, text, deflt);
          },

          handleDOMEvents: {
            keydown(view, event) {
              if (event.isComposing || event.defaultPrevented) return false;
              const mod = event.ctrlKey || event.metaKey;
              if (event.key === 'Enter' && mod && !event.altKey && !event.shiftKey) {
                const target = selectedLink(view.state);
                if (!target) return false;
                event.preventDefault();
                openSmartLink(target.node.attrs, view);
                return true;
              }
              if ((event.key === 'F10' && event.shiftKey && !mod && !event.altKey) || event.key === 'ContextMenu') {
                const sel = view.state.selection;
                if (!(sel instanceof NodeSelection) || sel.node.type !== type) return false;
                const dom = view.nodeDOM(sel.from);
                const nv = dom && VIEW_BY_DOM.get(dom);
                if (!nv) return false;
                event.preventDefault();
                suppressContextMenuUntil = Date.now() + 800;
                const r = dom.getBoundingClientRect();
                showSmartLinkMenu(nv, r.left, r.bottom + 2);
                return true;
              }
              if (event.key === 'Enter' && !mod && !event.altKey && options.autoLink && view.editable) {
                convertBeforeEnter(view); // Enter itself is then handled normally
              }
              return false;
            },
            contextmenu(_view, event) {
              if (Date.now() < suppressContextMenuUntil) {
                suppressContextMenuUntil = 0;
                event.preventDefault();
                event.stopImmediatePropagation();
                return true;
              }
              return false;
            },
          },

          transformPasted(slice, view) {
            if (!options.autoLink) return slice;
            const content = linkifyFragment(slice.content, type, view.state.selection.$from.parent);
            return content === slice.content ? slice : new Slice(content, slice.openStart, slice.openEnd);
          },

          handleDrop(view, event, _slice, moved) {
            const files = event.dataTransfer?.files;
            if (moved || !files || !files.length || !view.editable) return false;
            const paths = [];
            for (const file of files) {
              let p = '';
              try { p = bridge.getPathForFile(file) || ''; } catch { p = ''; }
              if (p) paths.push(p);
            }
            if (!paths.length) return false;
            const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
            if (!coords) return false;
            const { state } = view;
            const $pos = state.doc.resolve(coords.pos);
            const tr = state.tr;
            let insertedEnd;
            if ($pos.parent.isTextblock && !canHoldLink($pos.parent, type)) {
              // code block / divider title: raw paths
              const text = paths.join(' ');
              tr.insertText(text, coords.pos);
              insertedEnd = coords.pos + text.length;
            } else {
              const inline = [];
              paths.forEach((p, i) => {
                if (i) inline.push(state.schema.text(' '));
                inline.push(type.create({ kind: 'file', href: p, label: null }));
              });
              const para = state.schema.nodes.paragraph.create(null, inline);
              const before = tr.doc.content.size;
              tr.replaceRange(coords.pos, coords.pos, new Slice(Fragment.from(para), 1, 1));
              const added = tr.doc.content.size - before;
              insertedEnd = tr.mapping.map(coords.pos, 1);
              if (!added) return false;
            }
            try {
              tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(insertedEnd, tr.doc.content.size)), -1));
            } catch { /* keep mapped selection */ }
            view.dispatch(tr.scrollIntoView());
            view.focus();
            return true;
          },
        },
      }),
    ];
  },
});

export default SmartLink;
