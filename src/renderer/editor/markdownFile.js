// `.md` files: standard Markdown (CommonMark + GitHub tables, strikethrough, check lists) <-> ProseMirror JSON.
// (serialize.js keeps the Discord flavour used by « Copier / Coller en Markdown ».)
//
// Reading: every blank line is an empty paragraph and every hard line break starts a new one, so the document shows
// the lines of the file. What Carnet cannot show as formatting (HTML, front matter, link definitions) is a code
// block with `verbatim: true`, written back as it is.
//
// Writing: each block remembers its source lines. Blocks left untouched are written back exactly as they were; only
// the changed ones are generated, and each generated line is read again to check that it gives the same text.
//
// Pure module: no DOM, no bridge.
import MarkdownIt from 'markdown-it';
import { inlineFromText, tableGrid, columnAlign } from './serialize.js';
import { POSIX_ROOT } from './ext/smartlink.js';
import { IS_POSIX } from '../platform.js';

// ---------------------------------------------------------------------------------------------
// Parser: markdown-it + ||spoiler|| + ==highlight==
// ---------------------------------------------------------------------------------------------

const PAIRS = { '|': 'spoiler', '=': 'highlight' };
const TEXT_STOP = new Set('\n!#$%&*+-:<=>@[\\]^_`{|}~'); // markdown-it's own list, plus "|"

function pairTokenize(state, silent) {
  const ch = state.src[state.pos];
  if (silent || !PAIRS[ch]) return false;
  const scanned = state.scanDelims(state.pos, false);
  if (scanned.length !== 2) return false;
  state.push('text', '', 0).content = ch + ch;
  state.delimiters.push({
    marker: ch.charCodeAt(0), length: 0, token: state.tokens.length - 1, end: -1, open: scanned.can_open, close: scanned.can_close,
  });
  state.pos += 2;
  return true;
}

function pairPostProcess(state) {
  const run = (delimiters) => {
    for (const d of delimiters || []) {
      const name = PAIRS[String.fromCharCode(d.marker)];
      if (!name || d.end === -1) continue;
      const close = delimiters[d.end];
      Object.assign(state.tokens[d.token], { type: `${name}_open`, nesting: 1, content: '' });
      Object.assign(state.tokens[close.token], { type: `${name}_close`, nesting: -1, content: '' });
    }
  };
  run(state.delimiters);
  for (const meta of state.tokens_meta || []) if (meta?.delimiters) run(meta.delimiters);
  return false;
}

function makeParser() {
  const md = new MarkdownIt({ html: true, linkify: false, typographer: false });
  // Targets are kept exactly as written; the unsafe ones never become links (linkAttrs).
  md.normalizeLink = (url) => url;
  md.normalizeLinkText = (url) => url;
  md.validateLink = () => true;
  md.inline.ruler.at('text', (state, silent) => {
    let { pos } = state;
    while (pos < state.posMax && !TEXT_STOP.has(state.src[pos])) pos++;
    if (pos === state.pos) return false;
    if (!silent) state.pending += state.src.slice(state.pos, pos);
    state.pos = pos;
    return true;
  });
  // "[^1]: text" is a footnote, never the definition of a link named "^1".
  const reference = md.block.ruler.__rules__.find((rule) => rule.name === 'reference').fn;
  md.block.ruler.at('reference', (state, line, end, silent) => (
    state.src.startsWith('[^', state.bMarks[line] + state.tShift[line]) ? false : reference(state, line, end, silent)));
  md.inline.ruler.before('emphasis', 'carnet_pairs', pairTokenize);
  md.inline.ruler2.before('emphasis', 'carnet_pairs', pairPostProcess);
  return md;
}

let parser = null;
const getParser = () => (parser ??= makeParser());

// ---------------------------------------------------------------------------------------------
// Sources known by what they show. Two places can show the same thing with different sources (a link and an image,
// two code blocks…): the one whose surroundings look the most like the text being written is used.
// ---------------------------------------------------------------------------------------------

const wordsOf = (text) => new Set(String(text).split(/[^\p{L}\p{N}_]+/u).filter(Boolean));

class Variants {
  constructor() { this.map = new Map(); }

  /** `around`: () => text near the place this source comes from. */
  add(key, source, around) {
    const list = this.map.get(key);
    if (!list) this.map.set(key, [{ source, around }]);
    else if (list.length < 200) list.push({ source, around });
  }

  /** `sure`: only when the surroundings look alike. */
  get(key, around, sure = false) {
    const list = this.map.get(key);
    if (!list) return undefined;
    if (!sure && list.every((x) => x.source === list[0].source)) return list[0].source;
    const here = wordsOf(around());
    let best = null;
    for (const x of list) {
      x.words ??= wordsOf(x.around());
      let common = 0;
      for (const w of here) if (x.words.has(w)) common++;
      const score = common / Math.max(1, here.size, x.words.size);
      if (!best || score > best.score) best = { score, source: x.source };
    }
    return sure && best.score < 0.4 && !(!here.size && list.length === 1) ? undefined : best.source;
  }
}

// ---------------------------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------------------------

const linkKey = (a) => `${a.kind}\n${a.href}\n${a.customLabel ? a.label : ''}`;
const RE_FILE_TARGET = /^(?:[A-Za-z]:[\\/]|\\\\[^\\\s]|file:\/\/)/i;

/** Absolute path of a target relative to the folder of the document, null when it leaves the drive. */
export function resolveRelative(dir, target) {
  let rel = target.replace(/[?#].*$/s, '');
  try { rel = decodeURIComponent(rel); } catch { /* a lone "%": kept */ }
  if (!rel || /[\u0000-\u001f]/.test(rel)) return null;
  const windows = /^(?:[A-Za-z]:|[\\/]{2})/.test(dir);
  const sep = windows ? '\\' : '/';
  const split = (s) => s.split(windows ? /[\\/]+/ : /\/+/).filter(Boolean);
  const root = windows ? (/^[\\/]{2}[^\\/]+[\\/]+[^\\/]+/.exec(dir)?.[0] ?? dir.slice(0, 2)) : '';
  const parts = split(dir.slice(root.length));
  for (const part of split(rel)) {
    if (part === '.') continue;
    if (part !== '..') { parts.push(part); continue; }
    if (!parts.length) return null;
    parts.pop();
  }
  return root + sep + parts.join(sep);
}

/** Smart link attributes for a Markdown target, null when it cannot be opened (javascript:, unknown schemes…). */
function linkAttrs(target, label, dir) {
  let href = String(target ?? '').trim();
  let kind = 'url';
  if (!href) return null;
  if (/^\/\/[^/]/.test(href)) href = `https:${href}`;
  if (RE_FILE_TARGET.test(href)) kind = 'file';
  else if (IS_POSIX && POSIX_ROOT.test(href)) { // absolute path written by Carnet on macOS or Linux
    kind = 'file';
    try { href = decodeURIComponent(href); } catch { /* a lone "%": kept */ }
  } else if (!/^(?:https?:\/\/|mailto:|www\.|#.)/i.test(href)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || !dir) return null;
    href = resolveRelative(dir, href);
    kind = 'file';
    if (!href) return null;
  }
  const text = String(label ?? '').replace(/\s+/g, ' ').trim();
  const custom = !!text && text !== href;
  return { kind, href, label: custom ? text : null, customLabel: custom };
}

// ---------------------------------------------------------------------------------------------
// Reading: inline
// ---------------------------------------------------------------------------------------------

const TOKEN_MARK = { strong: 'bold', em: 'italic', s: 'strike', spoiler: 'spoiler', highlight: 'highlight' };
const TAG_MARK = {
  b: 'bold', strong: 'bold', i: 'italic', em: 'italic', u: 'underline', ins: 'underline',
  s: 'strike', del: 'strike', strike: 'strike', mark: 'highlight', spoiler: 'spoiler', code: 'code', kbd: 'code', samp: 'code', tt: 'code',
};
const RE_TAG = /^<(\/?)([a-z][a-z0-9]*)((?:\s[^>]*)?)>$/i;
const tagAttr = (tag, name) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
  return m ? getParser().utils.unescapeAll((m[1] ?? m[2] ?? m[3]).replace(/\\/g, '\\\\')) : null;
};

/** Index of the closing tag of each HTML opening tag Carnet understands. */
function pairTags(tokens) {
  const pairs = new Map();
  const open = [];
  tokens.forEach((tok, i) => {
    const m = tok.type === 'html_inline' ? RE_TAG.exec(tok.content) : null;
    if (!m) return;
    const tag = m[2].toLowerCase();
    if (!m[1]) {
      if ((TAG_MARK[tag] && !m[3].trim()) || tag === 'a') open.push({ tag, i, level: tok.level });
      return;
    }
    const k = open.findLastIndex((o) => o.tag === tag && o.level === tok.level);
    if (k < 0) return;
    pairs.set(open[k].i, i);
    open.length = k;
  });
  return pairs;
}

function plainText(tokens) {
  let s = '';
  for (const tok of tokens) {
    if (tok.type === 'text' || tok.type === 'code_inline') s += tok.content;
    else if (tok.type === 'image') s += plainText(tok.children || []) || targetName(tok.attrGet('src'));
    else if (tok.type === 'softbreak' || tok.type === 'hardbreak') s += ' ';
    else if (tok.type === 'html_inline' && /^<img\s/i.test(tok.content)) s += tagAttr(tok.content, 'alt') || targetName(tagAttr(tok.content, 'src'));
  }
  return s;
}

/** "img/logo.png?raw=1" -> "logo.png" (label of an image without a description). */
function targetName(target) {
  const s = String(target ?? '').replace(/[?#].*$/s, '').replace(/[\\/]+$/, '');
  let name = s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1);
  try { name = decodeURIComponent(name); } catch { /* kept */ }
  return name;
}

const unbalanced = (href) => {
  let depth = 0;
  for (const c of href) { if (c === '(') depth++; else if (c === ')' && --depth < 0) return true; }
  return depth !== 0;
};
const linkTarget = (href) => (/^$|[\s<>\\]/.test(href) || unbalanced(href)
  ? `<${href.replace(/([\\<>])/g, '\\$1').replace(/\n/g, ' ')}>` : href);
const linkTitle = (title) => (title ? ` "${title.replace(/(["\\])/g, '\\$1')}"` : '');

/** Markdown source of simple inline tokens (link texts). */
function tokensSource(tokens) {
  return tokens.map((tok) => {
    switch (tok.type) {
      case 'text': return escapeText(tok.content, null, true);
      case 'code_inline': return codeSpan(tok.content);
      case 'softbreak': case 'hardbreak': return ' ';
      case 'image': return `![${tokensSource(tok.children || [])}](${linkTarget(tok.attrGet('src') || '')}${linkTitle(tok.attrGet('title'))})`;
      case 'spoiler_open': case 'spoiler_close': return '||';
      case 'highlight_open': case 'highlight_close': return '==';
      case 'html_inline': return tok.content;
      default: return tok.markup || '';
    }
  }).join('');
}

/** Inline tokens -> [{ text, marks } | { node, marks } | { br: 'soft' | 'hard' | 'tag', open }] */
function readInline(tokens, ctx) {
  const items = [];
  const marks = [];
  const pairs = pairTags(tokens);
  const closers = new Set(pairs.values());
  const text = (value, extra) => { if (value) items.push({ text: value, marks: extra ? [...marks, extra] : [...marks] }); };
  const verbatim = (value) => { ctx.raw.add(value); text(value); };
  const link = (attrs, source) => {
    if (!attrs) { verbatim(source); return; }
    ctx.links.add(linkKey(attrs), source, () => plainText(tokens));
    items.push({ node: { type: 'smartLink', attrs }, marks: marks.filter((m) => m !== 'code') });
  };
  const image = (src, alt, source) => link(linkAttrs(src, alt || targetName(src), ctx.dir), source);

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const base = tok.type.replace(/_(?:open|close)$/, '');
    if (TOKEN_MARK[base]) {
      if (tok.nesting > 0) marks.push(TOKEN_MARK[base]);
      else marks.splice(marks.lastIndexOf(TOKEN_MARK[base]), 1);
      continue;
    }
    switch (tok.type) {
      case 'text': text(tok.content); break;
      case 'code_inline': text(tok.content, 'code'); break;
      case 'softbreak': items.push({ br: 'soft', open: marks.length > 0 }); break;
      case 'hardbreak': items.push({ br: 'hard', open: marks.length > 0 }); break;
      case 'image':
        image(tok.attrGet('src'), plainText(tok.children || []), tokensSource([tok]));
        break;
      case 'link_open': {
        let j = i + 1;
        while (tokens[j].type !== 'link_close') j++;
        const inner = tokens.slice(i + 1, j);
        const href = tok.attrGet('href') || '';
        const source = tok.markup === 'autolink' ? `<${inner[0]?.content ?? href}>`
          : `[${tokensSource(inner)}](${linkTarget(href)}${linkTitle(tok.attrGet('title'))})`;
        link(linkAttrs(href, plainText(inner), ctx.dir), source);
        i = j;
        break;
      }
      case 'html_inline': {
        const m = RE_TAG.exec(tok.content);
        const tag = m?.[2].toLowerCase();
        if (tag === 'br' && !m[1]) { items.push({ br: 'tag', open: marks.length > 0 }); break; }
        if (tag === 'img' && !m[1] && tagAttr(tok.content, 'src')) {
          image(tagAttr(tok.content, 'src'), tagAttr(tok.content, 'alt'), tok.content);
          break;
        }
        if (pairs.has(i)) {
          const end = pairs.get(i);
          if (tag === 'a') {
            const inner = tokens.slice(i + 1, end);
            const href = tagAttr(tok.content, 'href');
            if (!href || !plainText(inner).trim()) { verbatim(tok.content); closers.delete(end); break; }
            link(linkAttrs(href, plainText(inner), ctx.dir), tokensSource(tokens.slice(i, end + 1)));
            i = end;
          } else {
            if (tag === 'kbd') ctx.kbd.add(plainText(tokens.slice(i + 1, end)));
            marks.push(TAG_MARK[tag]);
          }
          break;
        }
        if (closers.has(i) && marks.includes(TAG_MARK[tag])) { marks.splice(marks.lastIndexOf(TAG_MARK[tag]), 1); break; }
        verbatim(tok.content);
        break;
      }
      default: if (tok.content) text(tok.content);
    }
  }
  return items;
}

const markJSON = (name) => (name === 'highlight' ? { type: 'highlight', attrs: { color: 'yellow' } } : { type: name });

/** Items without line breaks -> PM inline JSON (addresses and paths typed in the text become smart links). */
function inlineJSON(items) {
  const merged = [];
  for (const it of items) {
    const marks = [...new Set(it.marks)].sort();
    const prev = merged[merged.length - 1];
    if (it.text !== undefined && prev?.text !== undefined && prev.marks.join() === marks.join()) prev.text += it.text;
    else merged.push({ ...it, marks });
  }
  const out = [];
  for (const it of merged) {
    const nodes = it.node ? [it.node] : it.marks.includes('code') ? [{ type: 'text', text: it.text }] : inlineFromText(it.text);
    for (const node of nodes) out.push(it.marks.length ? { ...node, marks: it.marks.map(markJSON) } : node);
  }
  return out;
}

/** Cuts items at the line breaks for which `cut(item)` is true; the other ones become a space. */
function splitItems(items, cut) {
  const lines = [{ items: [], end: null }];
  for (const it of items) {
    const line = lines[lines.length - 1];
    if (it.br && cut(it)) { line.end = it; lines.push({ items: [], end: null }); continue; }
    if (it.br === 'soft' && !line.items.length) continue; // "<br>" then the end of the line: one break
    line.items.push(it.br ? { text: ' ', marks: [] } : it);
  }
  for (const line of lines) {
    // Spaces at both ends of a line do not count.
    const own = line.items;
    while (own.length && own[0].text !== undefined && !own[0].marks.includes('code')) {
      own[0] = { ...own[0], text: own[0].text.replace(/^[ \t\n]+/, '') };
      if (own[0].text) break;
      own.shift();
    }
    while (own.length && own.at(-1).text !== undefined && !own.at(-1).marks.includes('code')) {
      own[own.length - 1] = { ...own.at(-1), text: own.at(-1).text.replace(/[ \t\n]+$/, '') };
      if (own.at(-1).text) break;
      own.pop();
    }
  }
  return lines;
}

const block = (type, content, attrs) => ({ type, ...(attrs ? { attrs } : null), ...(content?.length ? { content } : null) });

// ---------------------------------------------------------------------------------------------
// Reading: blocks
// ---------------------------------------------------------------------------------------------

const RE_TASK = /^\[([ xX])\](?:\s+|$)/;
const RE_TITLED_DIVIDER = /^\s*─{2,}\s*(.*?)\s*─{2,}\s*$/;
const RE_SUBTEXT = /^\s*-# +/;
const RE_CALLOUT = /^\[![\w-]+\][+-]?$/;
const RE_FRONT_MATTER = /^---[ \t]*\n(?=[^\n]*:|#)(?:[^\n]*\n)*?(?:---|\.\.\.)[ \t]*(?:\n|$)/;
const RE_DETAILS = /^\s*<details(\s+open(?:\s*=\s*(?:""|"open"|"true"))?)?\s*>\s*(?:<summary>([\s\S]*?)<\/summary>)?\s*$/i;

/** Prefix of the lines of a block inside its containers. `of(line, n)`: line `n` without it. */
const NO_PREFIX = { quote: false, of: (line) => line };
const quotePrefix = (outer) => ({ quote: true, of: (line, n) => outer.of(line, n).replace(/^\s{0,3}>?\s?/, '') });

/** Prefix of a list item whose marker is on line `first`. */
function itemPrefix(outer, first, firstLine) {
  const [all, marker, gap] = /^(\s*(?:[-*+]|\d{1,9}[.)]))([ \t]*)/.exec(outer.of(firstLine, first)) ?? ['', '', ''];
  const rest = gap.length > 4 ? marker.length + 1 : all.length; // more than 4 spaces: indented code after the marker
  const width = gap ? rest : marker.length + 1;
  return {
    quote: outer.quote,
    of(line, n) {
      const s = outer.of(line, n);
      if (n === first) return s.slice(rest);
      let i = 0;
      let col = 0;
      while (col < width && (s[i] === ' ' || s[i] === '\t')) { col = s[i] === '\t' ? (col - (col % 4)) + 4 : col + 1; i++; }
      return ' '.repeat(Math.max(0, col - width)) + s.slice(i);
    },
  };
}

/** End of the token group opened at `i` (index of its closing token). */
function closing(tokens, i) {
  if (tokens[i].nesting !== 1) return i;
  let depth = 0;
  for (let j = i; j < tokens.length; j++) {
    depth += tokens[j].nesting;
    if (!depth) return j;
  }
  return tokens.length - 1;
}

const dividerTitle = (line) => (line.length <= 1000 && /─{2}\s*$/.test(line.slice(-64)) ? RE_TITLED_DIVIDER.exec(line)?.[1] : undefined);

class Reader {
  constructor(lines, ctx) {
    this.lines = lines;
    this.ctx = ctx;
  }

  /** A paragraph token -> one block per line shown, with its source lines when it can stand alone. */
  paragraph(tok, inline, from, to, inQuote) {
    const { ctx } = this;
    const source = inline.content.split('\n');
    if (source.length && source.every((l) => RE_SUBTEXT.test(l))) {
      return source.map((l, i) => ({
        json: block('subtext', inlineJSON(this.parseLine(l.replace(RE_SUBTEXT, '')))), from: from + i, to: from + i + 1,
      }));
    }
    if (source.length === 1) {
      const title = dividerTitle(source[0]);
      if (title !== undefined) {
        const text = title.replace(/─+$/, '').trim();
        return [{ json: block('divider', text ? [{ type: 'text', text }] : null), from, to }];
      }
    }
    const items = readInline(inline.children || [], ctx);
    const callout = inQuote && RE_CALLOUT.test(source[0].trim());
    const firstSoft = callout ? items.find((it) => it.br) : null;
    const parts = splitItems(items, (it) => it.br !== 'soft' || it === firstSoft);
    // Source lines of each part: known when every "\n" of the source is a break seen here.
    const breaks = items.filter((it) => it.br === 'soft' || it.br === 'hard').length;
    const known = breaks === source.length - 1 && to - from === source.length;
    let line = from;
    let alone = true; // no break inside **bold**
    const out = parts.map((part, i) => {
      const start = line;
      const lastOne = i === parts.length - 1;
      line += part.items.length ? this.softIn(items, parts, i) : 0;
      const own = alone && !(part.end?.open);
      alone = !(part.end?.open);
      const tag = part.end?.br === 'tag' || parts[i - 1]?.end?.br === 'tag';
      const res = { json: block('paragraph', inlineJSON(part.items)), from: start, to: line + 1 };
      if (!known || !own || tag) res.noSource = true;
      if (!lastOne) res.brk = part.end.br === 'soft' ? '' : /(?:\\| +)$/.exec(this.lines[line] ?? '')?.[0] ?? '  ';
      if (part.end && part.end.br !== 'tag') line += 1;
      return res;
    });
    if (out.length === 1) return [{ json: out[0].json, from, to }];
    if (out.some((p) => p.noSource)) {
      // The source belongs to the whole paragraph: written back only while all its lines are untouched.
      const group = { from, to, size: out.length };
      out.forEach((p, i) => { p.from = from; p.to = to; p.noSource = true; p.group = group; p.part = i; });
    }
    return out;
  }

  /** Number of joined line ends inside part `i`. */
  softIn(items, parts, i) {
    let part = 0;
    let n = 0;
    for (const it of items) {
      if (!it.br) continue;
      if (parts[part].end === it) { if (part === i) return n; part++; n = 0; } else n++;
    }
    return n;
  }

  parseLine(text) {
    const tokens = getParser().parseInline(text, this.ctx.env);
    return readInline(tokens[0]?.children || [], this.ctx).filter((it) => !it.br);
  }

  verbatim(lines, language, from, to, collapsed = false) {
    return { json: block('codeBlock', lines.length ? [{ type: 'text', text: lines.join('\n') }] : null, { language, collapsed, verbatim: true }), from, to };
  }

  /** Blocks of tokens[i, end) covering the source lines [from, to). `prefix`: containers of these lines. */
  blocks(tokens, i, end, from, to, prefix) {
    const out = [];
    const content = (n) => prefix.of(this.lines[n] ?? '', n);
    let line = from;
    const gap = (until) => {
      while (line < until) {
        if (!content(line).trim()) { out.push({ json: block('paragraph'), from: line, to: line + 1 }); line++; continue; }
        // Lines without a token: link definitions.
        const start = line;
        while (line < until && content(line).trim()) line++;
        const defs = [];
        for (let k = start; k < line; k++) defs.push(content(k).trimEnd());
        out.push(this.verbatim(defs, 'markdown', start, line, defs.length > 3));
      }
    };
    while (i < end) {
      const tok = tokens[i];
      const close = closing(tokens, i);
      const [a, mapEnd] = tok.map || [line, line];
      let b = Math.min(mapEnd, to);
      if (tok.type !== 'fence') while (b > a + 1 && !content(b - 1).trim()) b--;
      gap(a);
      let next = close + 1;
      switch (tok.type) {
        case 'heading_open': {
          const items = readInline(tokens[i + 1].children || [], this.ctx);
          out.push({ json: block('heading', inlineJSON(splitItems(items, () => false)[0].items), { level: Number(tok.tag[1]) }), from: a, to: b });
          break;
        }
        case 'paragraph_open': out.push(...this.paragraph(tok, tokens[i + 1], a, b, prefix.quote)); break;
        case 'fence':
        case 'code_block': {
          const text = tok.content.replace(/\n$/, '');
          const info = tok.info.trim();
          const language = info.split(/\s+/)[0] || null;
          if (language && !info.includes('`')) this.ctx.infos.add(language, info, () => text); // "js title="a.js" {1,3}"
          out.push({ json: block('codeBlock', text ? [{ type: 'text', text }] : null, { language }), from: a, to: b });
          break;
        }
        case 'hr': out.push({ json: block('divider'), from: a, to: b }); break;
        case 'blockquote_open': {
          const inner = this.blocks(tokens, i + 1, close, a, b, quotePrefix(prefix));
          out.push({ json: block('blockquote', inner.length ? inner.map((x) => x.json) : [block('paragraph')]), from: a, to: b });
          break;
        }
        case 'bullet_list_open':
        case 'ordered_list_open': out.push(...this.list(tokens, i, close, b, prefix)); break;
        case 'table_open': out.push({ json: this.table(tokens, i, close), from: a, to: b }); break;
        case 'html_block': {
          const group = this.details(tokens, i, end, a, prefix);
          if (group) {
            out.push(group.block);
            next = group.next;
            b = group.block.to;
          } else {
            out.push(this.verbatim(tok.content.split('\n').slice(0, b - a), 'html', a, b)); // without the containers' prefix
          }
          break;
        }
        default: {
          const src = [];
          for (let k = a; k < b; k++) src.push(content(k));
          if (src.length) out.push(this.verbatim(src, 'markdown', a, b));
        }
      }
      line = Math.max(line, b);
      i = next;
    }
    gap(to);
    return out;
  }

  /** <details><summary>…</summary> blocks </details> -> a group, null when it is anything else. */
  details(tokens, i, end, from, prefix) {
    const m = RE_DETAILS.exec(tokens[i].content);
    if (!m) return null;
    let depth = 1;
    let j = i + 1;
    for (; j < end; j = closing(tokens, j) + 1) {
      if (tokens[j].type !== 'html_block') continue;
      const html = tokens[j].content;
      depth += (html.match(/<details[\s>]/gi) || []).length - (html.match(/<\/details>/gi) || []).length;
      if (depth <= 0) break;
    }
    if (j >= end || !/^\s*<\/details>\s*$/i.test(tokens[j].content)) return null;
    const title = (m[2] ?? '').replace(/^\s*<h[1-6]>([\s\S]*)<\/h[1-6]>\s*$/i, '$1').replace(/\s+/g, ' ').trim();
    const parts = title ? getParser().parseInline(title, this.ctx.env)[0].children : [];
    if (parts.some((tok) => tok.type === 'image' || (tok.type === 'html_inline' && !TAG_MARK[RE_TAG.exec(tok.content)?.[2].toLowerCase()]))) return null;
    const text = plainText(parts).trim();
    const last = tokens[j].map;
    const start = tokens[i].map[0] + tokens[i].content.replace(/\s+$/, '').split('\n').length;
    const inner = this.blocks(tokens, i + 1, j, start, last[0], prefix).map((x) => x.json);
    const blank = (n) => n && n.type === 'paragraph' && !n.content;
    const words = (n) => n.text ?? (n.content || []).map(words).join(' ');
    this.ctx.summaries.add(text, tokens[i].content.trimEnd(), () => inner.map(words).join(' '));
    if (inner.length > 1 && blank(inner[0])) inner.shift();
    if (inner.length > 1 && blank(inner[inner.length - 1])) inner.pop();
    return {
      block: {
        json: block('group', [block('groupTitle', text ? [{ type: 'text', text }] : null), ...(inner.length ? inner : [block('paragraph')])], { collapsed: !m[1] }),
        from, to: last[0] + 1,
      },
      next: j + 1,
    };
  }

  /** One list per run of items of the same kind (a Carnet list holds only check items or none). */
  list(tokens, i, close, to, prefix) {
    const ordered = tokens[i].type === 'ordered_list_open';
    const out = [];
    let number = ordered ? Number(tokens[i].attrGet('start') ?? 1) : 0;
    for (let k = i + 1; k < close;) {
      const itemClose = closing(tokens, k);
      const a = tokens[k].map[0];
      const next = itemClose + 1 < close ? tokens[itemClose + 1].map[0] : to;
      const first = tokens[k + 1];
      const inline = first?.type === 'paragraph_open' ? tokens[k + 2] : null;
      const task = !ordered && inline ? RE_TASK.exec(inline.content) : null;
      if (task && inline.children[0]?.type === 'text' && RE_TASK.test(`${inline.children[0].content} `)) {
        inline.content = inline.content.slice(task[0].length);
        inline.children[0].content = inline.children[0].content.replace(RE_TASK, '');
      }
      const inside = itemPrefix(prefix, a, this.lines[a] ?? '');
      const textAt = (n) => inside.of(this.lines[n] ?? '', n).trim();
      const start = textAt(a) ? a : first?.map && k + 1 < itemClose ? first.map[0] : a + 1;
      let last = next;
      while (last > start && !textAt(last - 1)) last--;
      const content = this.blocks(tokens, k + 1, itemClose, start, last, inside).map((x) => x.json);
      if (content[0]?.type !== 'paragraph') content.unshift(block('paragraph'));
      const type = task ? 'taskList' : ordered ? 'orderedList' : 'bulletList';
      const item = task ? block('taskItem', content, { checked: task[1] !== ' ' }) : block('listItem', content);
      let list = out[out.length - 1];
      if (list?.json.type !== type) {
        list = { json: block(type, null, ordered ? { start: number } : null), from: a, to: next, items: [] };
        list.json.content = [];
        out.push(list);
      }
      list.json.content.push(item);
      list.items.push({ from: a, to: next });
      list.to = next;
      number++;
      k = itemClose + 1;
    }
    return out;
  }

  table(tokens, i, close) {
    const rows = [];
    for (let k = i; k < close; k++) {
      const tok = tokens[k];
      if (tok.type === 'tr_open') { rows.push([]); continue; }
      if (tok.type !== 'th_open' && tok.type !== 'td_open') continue;
      const align = /text-align:\s*(center|right)/.exec(tok.attrGet('style') || '')?.[1];
      const lines = splitItems(readInline(tokens[k + 1].children || [], this.ctx), (it) => it.br !== 'soft');
      rows[rows.length - 1].push(block(tok.type === 'th_open' ? 'tableHeader' : 'tableCell',
        lines.map((l) => block('paragraph', inlineJSON(l.items), align ? { textAlign: align } : null))));
    }
    return block('table', rows.map((cells) => block('tableRow', cells)));
  }
}

/** Empty reading context: what the writer needs to give links, HTML tags… back as they were. */
const newContext = (dir) => ({ dir: dir || null, links: new Variants(), raw: new Set(), kbd: new Set(), summaries: new Variants(), infos: new Variants(), env: {} });

/**
 * Text of a `.md` file ('\n' line endings) -> { doc, ctx, blocks, tail }.
 * `doc`: PM JSON; `blocks[i]`: { json, src, brk, items } of its i-th block (`src`: its source, null when it cannot
 * be written alone); `tail`: the end of the file after the last line.
 */
export function parseMarkdownFile(source, { dir } = {}) {
  const text = String(source ?? '').replace(/\u0000/g, '\ufffd');
  const tail = /\n*$/.exec(text)[0];
  const body = text.slice(0, text.length - tail.length);
  const lines = body.split('\n');
  const ctx = newContext(dir);
  const front = RE_FRONT_MATTER.exec(`${body}\n`)?.[0].replace(/\n$/, '').split('\n') ?? null;
  const skip = front?.length ?? 0;
  const tokens = getParser().parse(skip ? '\n'.repeat(skip) + lines.slice(skip).join('\n') : body, ctx.env);
  const reader = new Reader(lines, ctx);
  const found = body ? reader.blocks(tokens, 0, tokens.length, skip, lines.length, NO_PREFIX) : [];
  if (front) found.unshift(reader.verbatim(front, 'yaml', 0, skip));
  if (!found.length) found.push({ json: block('paragraph'), from: 0, to: 1 });
  const slice = (x) => lines.slice(x.from, x.to).join('\n');
  for (const x of found) if (x.group && !x.part) x.group.src = slice(x);
  const blocks = found.map((x, i) => {
    let src = x.noSource ? null : slice(x);
    if (src !== null && x.brk !== undefined) src = src.replace(/(?:\\| +)$/, '');
    if (src !== null && x.json.type === 'paragraph' && found[i - 1]?.brk !== undefined) {
      src = src.trimStart();
      if (LINE_START_HAZARD.test(src)) src = null; // text only because of the line above
    }
    return { json: x.json, src, brk: x.brk, group: x.group, part: x.part, items: x.items?.map((it) => slice(it)) };
  });
  return { doc: { type: 'doc', content: blocks.map((x) => x.json) }, ctx, blocks, tail, source: text };
}

// ---------------------------------------------------------------------------------------------
// Writing: inline
// ---------------------------------------------------------------------------------------------

const PUNCT = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
const isPunct = (c) => c !== undefined && c !== '' && PUNCT.includes(c);
const isWord = (c) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
const isBlank = (c) => c === undefined || /\s/.test(c);

function codeSpan(text) {
  let longest = 0;
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  const fence = '`'.repeat(longest + 1);
  const pad = /^`|`$/.test(text) || (/^ .* $/.test(text) && text.trim()) ? ' ' : '';
  return fence + pad + text + pad + fence;
}

/** Is text[i] part of a "||" or "==" that could open or close something? Not in "a || b" nor in "x==1". */
function pairSign(text, i, strict) {
  const c = text[i];
  const start = text[i - 1] === c ? i - 1 : text[i + 1] === c ? i : -1;
  if (start < 0) return false;
  const before = text[start - 1];
  const after = text[start + 2];
  return strict || !((isBlank(before) && isBlank(after)) || (isWord(before) && isWord(after)));
}

/** Escapes what would be read as Markdown. `strict`: every character that can mean something. */
function escapeText(text, ctx, strict = false, inCell = false) {
  if (ctx?.raw.size) {
    // HTML tags read as text: back as they were.
    for (const raw of ctx.raw) {
      const at = text.indexOf(raw);
      if (at >= 0) return escapeText(text.slice(0, at), ctx, strict, inCell) + raw + escapeText(text.slice(at + raw.length), ctx, strict, inCell);
    }
  }
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const prev = text[i - 1];
    const next = text[i + 1];
    let escape = false;
    switch (c) {
      case '\\': escape = strict || next === undefined || isPunct(next); break;
      case '`': escape = true; break;
      case '*': escape = strict || !(isBlank(prev) && isBlank(next)); break;
      case '_': escape = strict || !((isBlank(prev) && isBlank(next)) || (isWord(prev) && isWord(next))); break;
      case '~': escape = strict || prev === c || next === c; break;
      case '|':
        if (inCell) { if (prev === c || next === c) { out += '&#124;'; continue; } break; }
        escape = strict || pairSign(text, i, strict);
        break;
      case '=': escape = pairSign(text, i, strict); break;
      case '<': escape = next !== undefined && /[A-Za-z/!?]/.test(next); break;
      case '&': escape = /^&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/i.test(text.slice(i, i + 40)); break;
      case '[': escape = strict || /^\[[^\]]*\](?:\(|\[)/.test(text.slice(i, i + 2048)) || isReference(text.slice(i, i + 1024), ctx); break;
      case ']': escape = strict; break;
      default:
    }
    out += escape ? `\\${c}` : c;
  }
  return out;
}

function isReference(text, ctx) {
  const refs = ctx?.env.references;
  if (!refs) return false;
  const label = /^\[([^\]]+)\]/.exec(text)?.[1];
  return !!label && getParser().utils.normalizeReference(label) in refs;
}

function relativeTo(dir, path) {
  if (!dir) return null;
  const root = dir.replace(/[\\/]+$/, '');
  if (path.length <= root.length + 1 || path.slice(0, root.length).toLowerCase() !== root.toLowerCase() || !/[\\/]/.test(path[root.length])) return null;
  return path.slice(root.length + 1).replace(/\\/g, '/').replace(/%/g, '%25').replace(/#/g, '%23').replace(/\?/g, '%3F').replace(/ /g, '%20');
}

function linkSource(attrs, ctx, strict, around) {
  const known = ctx.links.get(linkKey(attrs), around);
  if (known) return known;
  const { href, label } = attrs;
  if (attrs.customLabel && label && label !== href) {
    const target = attrs.kind === 'file' ? relativeTo(ctx.dir, href) ?? href : href;
    return `[${escapeText(label.replace(/\s+/g, ' '), null, true)}](${linkTarget(target)})`;
  }
  if (attrs.kind !== 'file') return strict && /^[a-z][a-z\d+.-]*:/i.test(href) ? `<${href}>` : href;
  return strict ? `[${escapeText(href, null, true)}](${linkTarget(href)})` : escapeText(href, null);
}

const MARKS = ['spoiler', 'highlight', 'underline', 'strike', 'bold', 'italic', 'code']; // outer -> inner
const DELIMS = { spoiler: ['||', '||'], highlight: ['==', '=='], underline: ['<u>', '</u>'], strike: ['~~', '~~'], bold: ['**', '**'], italic: ['*', '*'] };
/** Where the signs would not be read (inside a word…). */
const PAIR_TAGS = { ...DELIMS, spoiler: ['<spoiler>', '</spoiler>'], highlight: ['<mark>', '</mark>'] };
const TAGS = { ...PAIR_TAGS, strike: ['<del>', '</del>'], bold: ['<strong>', '</strong>'], italic: ['<em>', '</em>'] };

/** Inline nodes of one line -> Markdown. `strict`: every special character escaped. `table`: signs of the marks. */
function renderLine(nodes, ctx, inCell, strict, table) {
  const around = () => nodes.map((n) => (n.isText ? n.text : n.attrs.label ?? '')).join('');
  let out = '';
  let space = '';
  const stack = [];
  const close = (keep) => { while (stack.length > keep) out += stack.pop()[1]; };
  for (const [index, node] of nodes.entries()) {
    const names = node.marks.map((m) => m.type.name);
    const code = names.includes('code') && node.isText;
    const wanted = MARKS.filter((m) => m !== 'code' && names.includes(m));
    let lead = '';
    let body;
    let trail = '';
    if (node.type.name === 'smartLink') body = linkSource(node.attrs, ctx, strict, around);
    else {
      const text = node.isText ? node.text : node.textContent;
      if (code) body = ctx.kbd.has(text) ? `<kbd>${escapeText(text, null, true)}</kbd>` : codeSpan(text);
      else {
        const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
        [, lead, , trail] = m;
        body = m[2];
      }
    }
    let keep = 0;
    while (keep < stack.length && wanted.includes(stack[keep][2])) keep++;
    close(keep);
    // Marks to open: the one going the furthest is the outer one.
    const run = (mark) => { let k = index; while (k < nodes.length && nodes[k].marks.some((m) => m.type.name === mark)) k++; return k; };
    const target = wanted.filter((m) => !stack.some((s) => s[2] === m)).sort((x, y) => run(y) - run(x));
    out += space;
    space = '';
    if (!code && node.isText && !body) { space = node.text; continue; }
    out += lead;
    for (const mark of target) {
      const pair = mark === 'italic' && !strict && /\*$/.test(out) ? ['_', '_'] : table[mark];
      out += pair[0];
      stack.push([...pair, mark]);
    }
    out += code || !node.isText ? body : escapeText(body, ctx, strict, inCell);
    space = trail;
  }
  close(0);
  return out + space;
}

/** What a line shows, to compare what is written with what is meant. */
function signature(json) {
  const parts = []; // [marks, pieces, is a link]
  // Addresses and paths still being typed become links once read.
  const nodes = json.flatMap((node) => (node.type !== 'text' || node.marks?.some((m) => m.type === 'code') ? [node]
    : inlineFromText(node.text).map((n) => (node.marks ? { ...n, marks: node.marks } : n))));
  for (const node of nodes) {
    const marks = (node.marks || []).map((m) => m.type).sort().join('+');
    if (node.type === 'smartLink') { parts.push([marks, [`\ufffc${linkKey(node.attrs)}`], true]); continue; }
    const text = (node.text ?? '').replace(/\u00a0/g, ' ');
    // Marks on spaces do not show, and "**a** **b**" is written for them.
    for (const piece of text.split(/(\s+)/)) {
      if (!piece) continue;
      const key = /^\s/.test(piece) ? (marks.includes('code') ? marks : '') : marks;
      const prev = parts[parts.length - 1];
      if (prev && prev[0] === key && !prev[2]) prev[1].push(piece); else parts.push([key, [piece], false]);
    }
  }
  return JSON.stringify(parts.map((x) => [x[0], x[1].join('')])).replace(/^\[\["","\s+/, '[["","').replace(/\s+"\]\]$/, '"]]');
}

const readBack = (src, ctx) => {
  const own = { ...ctx, links: new Variants(), raw: new Set(), kbd: new Set() };
  const items = readInline(getParser().parseInline(src, ctx.env)[0]?.children || [], own);
  return items.some((it) => it.br) ? null : inlineJSON(items);
};

function lineSource(nodes, ctx, inCell = false) {
  const wanted = signature(nodes.map((n) => n.toJSON()));
  let src = '';
  for (const [strict, table] of [[false, DELIMS], [false, PAIR_TAGS], [true, TAGS]]) {
    src = renderLine(nodes, ctx, inCell, strict, table);
    const back = readBack(src, ctx);
    if (back && signature(back) === wanted) break;
  }
  return src.replace(/[ \t]+$/, '').replace(/^[ \t\u00a0]+/, (ws) => '&nbsp;'.repeat(ws.replace(/\t/g, '    ').length)); // Markdown drops an indent
}

/** Inline content cut at its line breaks. */
function nodeLines(node) {
  const lines = [[]];
  node.forEach((child) => { if (child.type.name === 'hardBreak') lines.push([]); else lines[lines.length - 1].push(child); });
  return lines;
}

const LINE_START_HAZARD = /^(?:#{1,6}(?:\s|$)|>|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$)|-#\s|`{3}|~{3}|([-*_])(?:\s*\1){2,}\s*$|=+\s*$|-+\s*$|[\s|:-]*-[\s|:-]*$|\[(?!\^)[^\]]+\]:)/;

function escapeLineStart(line) {
  if (!LINE_START_HAZARD.test(line)) return line;
  const num = /^\d{1,9}(?=[.)])/.exec(line)?.[0];
  if (num) return `${num}\\${line.slice(num.length)}`;
  return `\\${line}`;
}

// ---------------------------------------------------------------------------------------------
// Writing: blocks
// ---------------------------------------------------------------------------------------------

const isEmptyParagraph = (node) => node.type.name === 'paragraph' && !node.content.size;
const LISTS = new Set(['bulletList', 'orderedList', 'taskList']);
const isList = (node) => LISTS.has(node.type.name);
const RE_MARKER = /^(\s*)([-*+]|(\d{1,9})([.)]))( {1,4}|$)/;

function fenceFor(text) {
  let longest = 0;
  for (const m of text.matchAll(/^\s*(`{3,})/gm)) longest = Math.max(longest, m[1].length);
  return '`'.repeat(Math.max(3, longest + 1));
}

/** Page title Carnet shows on a link by itself: not a change of the document. */
const hasAutoLabel = (node) => node.type.name === 'smartLink' && node.attrs.label != null && !node.attrs.customLabel;

/** Same node without what a `.md` file does not store by nature: folded parts and automatic link titles. */
export function unfolded(node) {
  if (hasAutoLabel(node)) return node.type.create({ ...node.attrs, label: null }, null, node.marks);
  if (node.isLeaf) return node;
  let content = node.content;
  node.forEach((child, _o, i) => {
    const same = unfolded(child);
    if (same !== child) content = content.replaceChild(i, same);
  });
  if (!node.attrs.collapsed) return content === node.content ? node : node.copy(content);
  return node.type.create({ ...node.attrs, collapsed: false }, content, node.marks);
}

/** Source of the blocks of a document, found again by what they hold. */
class Sources {
  /** `older`: entries of the previous versions, for blocks an undo brings back (looked up by content only). */
  constructor(entries, older = []) {
    this.entries = entries;
    this.older = older;
    this.byNode = new Map();
    this.byText = new Map();
    this.items = new Map();
    entries.forEach((e, i) => {
      e.index = i;
      this.byNode.set(e.node, e);
      this.add(this.byText, unfolded(e.node), e);
      if (e.items) e.items.forEach((src, k) => { if (k < e.node.childCount) this.add(this.items, unfolded(e.node.child(k)), { src }); });
    });
    for (const e of older) this.add(this.byText, unfolded(e.node), e);
  }

  /** What to keep of these sources once the document is written again as `entries`. */
  past(entries) {
    const present = new Set(entries.map((e) => e.node));
    const own = this.entries.filter((e) => typeof e.src === 'string' && !e.group && !isEmptyParagraph(e.node) && !present.has(e.node));
    return [...own.map(({ node, src, brk, items }) => ({ node, src, brk, items, index: NaN })), ...this.older].slice(0, 2000);
  }

  /** Last block with text before entry `index` in the source, null when it is the first one. */
  above(index) {
    let k = index - 1;
    while (k >= 0 && isEmptyParagraph(this.entries[k].node)) k--;
    return this.entries[k] ?? null;
  }

  key(node) { return `${node.type.name}|${node.content.size}|${node.textContent.slice(0, 80)}`; }

  add(map, node, value) {
    const k = this.key(node);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push({ node, value });
  }

  find(map, node, wanted = () => true) {
    const same = unfolded(node);
    return map.get(this.key(same))?.find((x) => wanted(x.value) && x.node.eq(same))?.value ?? null;
  }

  /** `next`: entry expected here (the one after the previous block), preferred among identical blocks. */
  block(node, next) {
    const own = this.byNode.get(node) ?? null;
    if (own) return own;
    const e = this.entries[next];
    if (e && e.node.type === node.type && e.node.content.size === node.content.size && unfolded(e.node).eq(unfolded(node))) return e;
    return isEmptyParagraph(node) ? null : this.find(this.byText, node);
  }

  item(node, ordered) {
    const ofKind = ({ src }) => { const m = RE_MARKER.exec(src); return !!m && !!m[3] === ordered; };
    const found = this.find(this.items, node, ofKind);
    if (found) return found.src;
    if (node.type.name !== 'taskItem') return null;
    // Only the box changed.
    const other = this.find(this.items, node.type.create({ ...node.attrs, checked: !node.attrs.checked }, node.content), ofKind);
    return other ? other.src.replace(/^(\s*[-*+]\s+\[)[ xX](\])/, `$1${node.attrs.checked ? 'x' : ' '}$2`) : null;
  }
}

class Writer {
  constructor(ctx, sources) {
    this.ctx = ctx;
    this.sources = sources;
  }

  textLines(node) {
    return nodeLines(node).map((nodes) => lineSource(nodes, this.ctx));
  }

  cellLines(node) {
    const name = node.type.name;
    if (name === 'codeBlock') return node.textContent.split('\n').map((l) => (l ? codeSpan(l) : ''));
    if (node.isTextblock) return nodeLines(node).map((nodes) => lineSource(nodes, this.ctx, true));
    const out = [];
    node.forEach((child, _o, i) => {
      const lines = this.cellLines(child);
      if (child.type.name === 'taskItem') lines[0] = `- [${child.attrs.checked ? 'x' : ' '}] ${lines[0] ?? ''}`;
      else if (name === 'bulletList') lines[0] = `- ${lines[0] ?? ''}`;
      else if (name === 'orderedList') lines[0] = `${(node.attrs.start ?? 1) + i}. ${lines[0] ?? ''}`;
      out.push(...lines);
    });
    return out;
  }

  table(node) {
    const grid = tableGrid(node.content.content);
    const width = grid.reduce((n, line) => Math.max(n, line.length), 1);
    const cols = Array.from({ length: width }, (_, i) => i);
    const row = (cells) => `| ${cells.join(' | ')} |`;
    const out = grid.map((line) => row(cols.map((c) => (line[c] ? this.cellLines(line[c]).map((l) => l.trim()).join('<br>').replace(/\|/g, '\\|') : ''))));
    const rule = { center: ':---:', right: '---:' };
    out.splice(1, 0, row(cols.map((c) => rule[columnAlign(grid, c)] || '---')));
    return out;
  }

  /** Lines of a list; `avoid`: marker character of the list just above, which must not be continued. */
  list(node, avoid, top) {
    const ordered = node.type.name === 'orderedList';
    const known = [];
    node.forEach((item) => known.push(top ? this.sources.item(item, ordered) : null));
    const like = RE_MARKER.exec(known.find(Boolean) ?? '');
    let char = like ? (ordered ? like[4] : like[2]) : ordered ? '.' : '-';
    if (char === undefined || char === avoid) char = ordered ? (avoid === '.' ? ')' : '.') : avoid === '-' ? '*' : '-';
    const indent = like?.[1] ?? '';
    const gap = like?.[5] || ' ';
    const start = Number.isFinite(node.attrs.start) ? node.attrs.start : 1;
    const numbers = known.map((src) => RE_MARKER.exec(src ?? '')?.[3]).filter(Boolean);
    const lazy = numbers.length > 1 && numbers.every((n) => n === numbers[0]); // "1." on every line
    const loose = known.some((src, i) => i < known.length - 1 && src && /\n\s*$/.test(src));
    const items = [];
    node.forEach((item, _o, i) => {
      const number = String(lazy ? Number(numbers[0]) : start + i);
      let src = known[i];
      if (src !== null) {
        const m = RE_MARKER.exec(src);
        const same = m && (ordered ? m[4] : m[2]) === char && m[1] === indent;
        if (!same || (ordered && m[3].length !== number.length && src.includes('\n'))) src = null;
        else if (ordered && m[3] !== number) src = indent + number + src.slice(m[1].length + m[3].length);
      }
      if (src === null) {
        const box = item.type.name === 'taskItem' ? `[${item.attrs.checked ? 'x' : ' '}] ` : '';
        const marker = indent + (ordered ? number : '') + char + gap;
        const pad = ' '.repeat(marker.length);
        const children = item.content.content;
        // An item starting with something else than text: that block comes right after the marker.
        // (A marker alone followed by a blank line would end the item.)
        const from = box ? 0 : Math.max(0, children.findIndex((c) => !isEmptyParagraph(c)));
        const lines = this.join(children.slice(from));
        const text = children[from].type.name === 'paragraph';
        if (text && ordered) lines[0] = lines[0].replace(/^\\(\[[ xX]\](?:\s|$))/, '$1'); // check box of a numbered list
        else if (text && !box && /^\[[ xX]\](?:\s|$)/.test(lines[0])) lines[0] = `\\${lines[0]}`;
        if (/^([-*_])(?:\s*\1){2,}\s*$/.test(lines[0])) lines[0] = '___'; // "- ---" is a rule, not an item
        src = lines.map((l, k) => (k === 0 ? (l ? marker + box + l : (marker + box).trimEnd()) : l ? pad + l : '')).join('\n');
        if (loose) src += '\n';
      }
      if (i === node.childCount - 1) src = src.replace(/\n\s*$/, '');
      items.push(src);
    });
    return { lines: items.join('\n').split('\n'), items, marker: char };
  }

  block(node, avoid, top) {
    const name = node.type.name;
    switch (name) {
      case 'heading': return [`${'#'.repeat(node.attrs.level || 1)} ${this.textLines(node).join('<br>').replace(/(\s)(#+)$/, '$1\\$2')}`.trimEnd()];
      case 'subtext': return node.content.size ? [`-# ${this.textLines(node).join('<br>')}`] : [''];
      case 'codeBlock': {
        const text = node.textContent;
        if (node.attrs.verbatim) return text.split('\n');
        const fence = fenceFor(text);
        const language = String(node.attrs.language || '').replace(/[`\s]+/g, '');
        return [fence + (this.ctx.infos.get(language, () => text, true) ?? language), ...(text ? text.split('\n') : []), fence];
      }
      case 'divider': {
        const title = node.textContent.trim();
        return [title ? `── ${title} ──` : '---'];
      }
      case 'blockquote': return this.join(node.content.content).map((l) => (l ? `> ${l}` : '>'));
      case 'table': return this.table(node);
      case 'group': {
        const text = node.firstChild.textContent.trim();
        const title = getParser().utils.escapeHtml(text).replace(/[*_`~[\]\\]|={2}|\|{2}/g, '\\$&');
        // A title of the file keeps its own tags, whether the group is folded now or not.
        const head = this.ctx.summaries.get(text, () => node.textContent)?.split('\n') ?? [node.attrs.collapsed ? '<details>' : '<details open>', `<summary>${title}</summary>`];
        return [...head, '',
          ...this.join(node.content.content.slice(1)), '', '</details>'];
      }
      default:
        if (isList(node)) return this.list(node, avoid, top).lines;
        if (node.isTextblock) {
          const lines = this.textLines(node).map(escapeLineStart);
          return lines.map((l, i) => (i < lines.length - 1 && l ? `${l}  ` : l));
        }
        return this.join(node.content.content);
    }
  }

  /** Blocks one after the other. `top`: sources can be used; fills `this.written` with what each block gave. */
  join(nodes, top = false) {
    const out = [];
    let prev = null; // { node, entry, lines, marker }
    let above = null; // last block with text
    const nextIndex = () => (prev?.entry ? prev.entry.index + 1 : undefined);
    /** Lines of one paragraph whose source cannot be cut, all untouched: its entry, else null. */
    const together = (i) => {
      const first = top ? this.sources.block(nodes[i], nextIndex()) : null;
      if (!first?.group || first.part) return null;
      for (let k = 1; k < first.group.size; k++) {
        const e = nodes[i + k] && this.sources.block(nodes[i + k], first.index + k);
        if (e?.group !== first.group || e.part !== k) return null;
      }
      return first;
    };
    let skip = 0;
    nodes.forEach((node, i) => {
      if (skip) { skip--; return; }
      const whole = together(i);
      let gap = false; // a blank line was added above: asked again at the next save
      if (whole) {
        const lines = whole.group.src.split('\n');
        const follows = prev?.entry && whole.index === prev.entry.index + 1;
        if (prev && !prev.blank && prev.node.type.name === 'paragraph') out[out.length - 1] += prev.brk ?? '  ';
        else if (prev && !prev.blank && (!follows || whole.gap) && this.needsBlank(prev, node, lines)) { out.push(''); gap = true; }
        for (const l of lines) out.push(l);
        for (let k = 0; k < whole.group.size; k++) {
          const e = this.sources.entries[whole.index + k];
          this.written.push({ node: nodes[i + k], src: null, brk: e.brk, group: whole.group, part: k, gap: gap && !k });
          prev = { node: nodes[i + k], entry: e, lines, marker: null, blank: false, brk: undefined };
        }
        above = prev;
        skip = whole.group.size - 1;
        return;
      }
      const blank = isEmptyParagraph(node);
      let entry = top ? this.sources.block(node, nextIndex() ?? (i === 0 ? 0 : undefined)) : null;
      const known = entry;
      const follows = !!entry && !!prev?.entry && entry.index === prev.entry.index + 1;
      // Is the text above still the one that was above in the source? (Blank lines do not separate everything.)
      const settled = Number.isInteger(entry?.index) && this.sources.above(entry.index) === (above ? above.entry : null) && (!above || !!above.entry);
      const avoid = above && isList(node) && above.node.type === node.type && !settled ? above.marker : null;
      let lines = entry && typeof entry.src === 'string' ? entry.src.split('\n') : null;
      const glued = prev && !prev.blank && !follows; // would continue the paragraph above
      if (lines && !blank && /^(?: {4}|\t)/.test(lines[0]) && (glued || (above && isList(above.node) && !settled))) lines = null; // indented code
      const lead = lines && !blank && above && isList(above.node) && !settled ? /^ {1,3}(?=\S)/.exec(lines[0])?.[0].length : 0;
      if (lead) lines = lines.map((l) => l.slice(Math.min(lead, /^ */.exec(l)[0].length))); // would belong to the last item
      let marker = lines && isList(node) ? this.markerOf(lines[0]) : null;
      if (marker && marker === avoid) lines = null;
      let items = lines && !lead ? entry.items : undefined;
      if (!lines) {
        entry = null;
        if (isList(node)) ({ lines, items, marker } = this.list(node, avoid, top));
        else lines = blank ? [''] : this.block(node, avoid, top);
      }
      if (prev && !blank && !prev.blank) {
        const kept = !!entry && !!prev.entry && entry.index === prev.entry.index + 1;
        const text = (n) => n.type.name === 'paragraph';
        if (text(prev.node) && text(node)) {
          const last = out.length - 1;
          const brk = prev.brk ?? (RE_CALLOUT.test(prev.node.textContent) ? '' : '  ');
          out[last] += brk;
        } else if ((!kept || entry.gap) && this.needsBlank(prev, node, lines)) { out.push(''); gap = true; }
      }
      for (const l of lines) out.push(l);
      const brk = known?.brk;
      if (top) this.written.push({ node, src: lines.join('\n'), brk, items, gap });
      prev = { node, entry, lines, marker, blank, brk };
      if (!blank) above = prev;
    });
    return out;
  }

  markerOf(line) {
    const m = RE_MARKER.exec(line);
    return m ? m[4] ?? m[2] : null;
  }

  /** Must a blank line separate these two blocks to be read back as they are? */
  needsBlank(prev, node, lines) {
    const kindOf = (n) => {
      const name = n.type.name;
      if (name === 'divider') return n.textContent.trim() ? 'text' : 'rule';
      if (name === 'codeBlock') return n.attrs.verbatim ? 'html' : 'code';
      if (name === 'group') return 'html';
      if (name === 'paragraph' || name === 'subtext') return 'text';
      return isList(n) ? 'list' : name;
    };
    const a = kindOf(prev.node);
    const b = kindOf(node);
    if (a === 'html' || b === 'html' || a === 'table') return true;
    if (a === 'heading' || a === 'code' || a === 'rule') return false;
    const atx = b === 'heading' && /^ {0,3}#/.test(lines[0]);
    if (a === 'text') {
      if (b === 'text') return !(prev.node.type.name === 'subtext' && node.type.name === 'subtext');
      if (b === 'list') return !/^ {0,3}(?:[-*+]|1[.)]) +\S/.test(lines[0]);
      return !(atx || b === 'code' || b === 'blockquote');
    }
    return !(atx || b === 'code' || b === 'rule' || b === 'list' || (a === 'list' && b === 'blockquote'));
  }
}

/**
 * Remembers the source of an open document. `doc`: the PM document made from `parsed.doc` (the editor may have added
 * an empty last paragraph).
 */
export function markdownSource(parsed, doc) {
  const entries = [];
  parsed.blocks.forEach((b, i) => { if (i < doc.childCount) entries.push({ ...b, json: undefined, node: doc.child(i) }); });
  return { ctx: parsed.ctx, tail: parsed.tail, source: parsed.source, sources: new Sources(entries), schema: doc.type.schema };
}

/** "#title" of a link whose target is a file ("guide.md#title"), null when it has none. */
export const linkAnchor = (memory, attrs) => /\]\(<?[^)>\s]*?(#[^)>\s]+)/.exec(memory.ctx.links.get(linkKey(attrs), () => '') ?? '')?.[1] ?? null;

/** Was this link written in the file with its own limits ([text](target), <target>, <img>…)? */
export const isWrittenLink = (memory, attrs) => memory.ctx.links.map.has(linkKey(attrs));

/** Same memory for the documents of a rebuilt editor (another schema instance). */
export function markdownSourceFor(memory, schema) {
  if (memory.schema === schema) return memory;
  const entries = memory.sources.entries.map((e) => ({ ...e, node: schema.nodeFromJSON(e.node.toJSON()) }));
  const older = memory.sources.older.map((e) => ({ ...e, node: schema.nodeFromJSON(e.node.toJSON()) }));
  return { ...memory, sources: new Sources(entries, older), schema };
}

const sameDocument = (memory, doc) => {
  const { entries } = memory.sources;
  const extra = doc.childCount - entries.length;
  if (extra < 0 || extra > 1 || (extra === 1 && !isEmptyParagraph(doc.lastChild))) return false;
  return entries.every((e, i) => e.node === doc.child(i) || unfolded(e.node).eq(unfolded(doc.child(i))));
};

/**
 * PM document -> { text, memory }: the text of the `.md` file and what to remember once it is saved.
 * `memory`: from markdownSource(), or null for a document that does not come from a `.md` file.
 */
export function writeMarkdownFile(doc, memory = null, { dir } = {}) {
  if (memory && sameDocument(memory, doc)) return { text: memory.source, memory };
  const ctx = memory ? { ...memory.ctx, dir: dir ?? memory.ctx.dir } : newContext(dir);
  const writer = new Writer(ctx, memory?.sources ?? new Sources([]));
  writer.written = [];
  const nodes = [...doc.content.content];
  while (nodes.length > 1 && isEmptyParagraph(nodes[nodes.length - 1])) nodes.pop();
  const lines = writer.join(nodes, true);
  const tail = memory?.source ? memory.tail : '\n';
  const text = lines.length === 1 && !lines[0] ? '' : lines.join('\n') + tail;
  return {
    text,
    memory: { ctx, tail, source: text, sources: new Sources(writer.written, memory?.sources.past(writer.written)), schema: doc.type.schema },
  };
}

// ---------------------------------------------------------------------------------------------
// What a `.md` file cannot keep
// ---------------------------------------------------------------------------------------------

/**
 * Formatting of `doc` that Markdown has no way to write, as French labels (translated by the caller): blocks whose
 * source is known are left out.
 */
export function markdownLosses(doc, memory = null) {
  const found = new Set();
  const look = (node, inTable) => {
    const { attrs } = node;
    const name = node.type.name;
    if (name === 'codeBlock') return;
    if (attrs.textAlign && (!inTable || attrs.textAlign === 'justify')) found.add('l’alignement du texte');
    if (name === 'divider' && (attrs.color || Number(attrs.thickness ?? 1) !== DIVIDER_STYLE.thickness || (attrs.lineStyle && attrs.lineStyle !== DIVIDER_STYLE.lineStyle))) found.add('le style des séparateurs');
    if (name === 'table') {
      if (tableStyled(node)) found.add('le style des tableaux');
    } else if (name === 'tableCell' || name === 'tableHeader') {
      if ((attrs.colspan ?? 1) > 1 || (attrs.rowspan ?? 1) > 1) found.add('les cellules fusionnées');
      if (attrs.background || (attrs.valign && attrs.valign !== 'top')) found.add('le style des tableaux');
      node.forEach((child) => { if (child.type.name !== 'paragraph') found.add('les listes et les blocs dans les tableaux'); });
      node.forEach((child) => look(child, true));
      return;
    }
    if (node.isTextblock) {
      node.forEach((child) => {
        for (const mark of child.marks) {
          if (mark.type.name === 'highlight' && mark.attrs.color && mark.attrs.color !== 'yellow') found.add('la couleur du surlignage');
        }
      });
      return;
    }
    node.forEach((child) => look(child, inTable));
  };
  doc.forEach((node) => { if (!memory?.sources.block(node)?.src) look(node, false); });
  return [...found];
}

const DIVIDER_STYLE = { thickness: 1, lineStyle: 'straight' };

/** Has the table a look of its own (borders, striped rows, column widths…)? */
function tableStyled(node) {
  return Object.entries(node.type.spec.attrs || {}).some(([key, spec]) => {
    const value = node.attrs[key];
    return value !== spec.default && value !== null && value !== undefined;
  });
}
