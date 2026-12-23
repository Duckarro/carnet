// Serialization helpers.
//
// - Plain text  <-> ProseMirror JSON (one paragraph per line, lossless round trip).
// - Rich document -> readable plain text.
// - `.carnet` file format (JSON envelope).
// - Discord-flavoured Markdown <-> ProseMirror JSON.
//
// This module is pure: it never touches the DOM and works with plain PM JSON or PM `Node`s,
// so it can be unit-tested in node.
import { APP_VERSION } from '../version.js';
import { tokenizeInline } from './ext/smartlink.js';
import { repairTables } from './ext/table.js'; // used at run time only (import cycle)
import { t } from '../i18n.js';
import { IS_POSIX } from '../platform.js';

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------

/** Lines that may contain a URL or a path (cheap pre-filter before tokenizeInline). */
const LINK_HINT = IS_POSIX ? /[:\\/]|www\./i : /[:\\]|www\./i;

const DIVIDER_FALLBACK = '─'.repeat(40);

/** Source text of a smart link: the exact original text when known, else its href. */
export function smartLinkSource(attrs) {
  if (!attrs) return '';
  if (typeof attrs.raw === 'string' && attrs.raw) return attrs.raw;
  return typeof attrs.href === 'string' ? attrs.href : '';
}

function inlineJSONSource(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'text') return typeof node.text === 'string' ? node.text : null;
  if (node.type === 'smartLink') return smartLinkSource(node.attrs);
  if (node.type === 'hardBreak') return '\n';
  return null;
}

/**
 * Inline PM JSON for one line of text: text + smart links detected by `tokenizeInline`.
 * Guarantees that the produced nodes re-serialize to exactly `line` (otherwise the line is kept
 * as a single text node), never produces empty text nodes, and never throws.
 * @param {string} line  text without '\n'
 * @returns {object[]}   inline JSON nodes ([] for an empty line)
 */
export function inlineFromText(line) {
  if (!line) return [];
  if (!LINK_HINT.test(line)) return [{ type: 'text', text: line }];
  let tokens;
  try {
    tokens = tokenizeInline(line);
  } catch (err) {
    console.warn('[serialize] tokenizeInline failed', err);
    return [{ type: 'text', text: line }];
  }
  if (!Array.isArray(tokens) || !tokens.length) return [{ type: 'text', text: line }];

  const out = [];
  let rebuilt = '';
  for (const tok of tokens) {
    const src = inlineJSONSource(tok);
    if (src === null || tok.type === 'hardBreak') return [{ type: 'text', text: line }];
    rebuilt += src;
    if (tok.type === 'text') {
      if (!tok.text) continue;
      const prev = out[out.length - 1];
      if (prev && prev.type === 'text' && !prev.marks && !tok.marks) prev.text += tok.text;
      else out.push(tok.marks ? { type: 'text', text: tok.text } : tok);
    } else {
      // smartLink: drop any marks the tokenizer might have attached (plain content)
      const { marks, ...rest } = tok; // eslint-disable-line no-unused-vars
      out.push(rest);
    }
  }
  if (rebuilt !== line) return [{ type: 'text', text: line }];
  return out;
}

function paragraphJSON(line) {
  const content = inlineFromText(line);
  return content.length ? { type: 'paragraph', content } : { type: 'paragraph' };
}

/** Plain text of an inline-content node (paragraph, heading…): smart links -> source, hard breaks -> '\n'. */
export function inlineText(node) {
  let s = '';
  const n = node.childCount;
  for (let i = 0; i < n; i++) {
    const child = node.child(i);
    if (child.isText) s += child.text;
    else if (child.type.name === 'smartLink') s += smartLinkSource(child.attrs);
    else if (child.type.name === 'hardBreak') s += '\n';
    else if (typeof child.type.spec.leafText === 'function') s += child.type.spec.leafText(child);
    else if (!child.isLeaf) s += child.textContent;
  }
  return s;
}

/** Is `node` an inline node allowed in a plain document? */
export function isPlainInline(node) {
  if (node.marks.length) return false;
  if (node.isText) return true;
  const name = node.type.name;
  if (name === 'smartLink') return !node.attrs.customLabel;
  return name === 'hardBreak';
}

/** Is `node` a block allowed directly under `doc` in a plain document? */
export function isPlainBlock(node) {
  if (node.type.name !== 'paragraph' || node.marks.length) return false;
  if (node.attrs && node.attrs.textAlign) return false; // centered / right / justified: rich only
  const n = node.childCount;
  for (let i = 0; i < n; i++) if (!isPlainInline(node.child(i))) return false;
  return true;
}

// ---------------------------------------------------------------------------------------------
// Plain text
// ---------------------------------------------------------------------------------------------

/**
 * Plain text (already '\n'-normalized) -> PM JSON doc. One paragraph per line.
 * `docToText(schema.nodeFromJSON(textToDocJSON(t))) === t` for any string `t`.
 */
export function textToDocJSON(text) {
  const src = text == null ? '' : String(text);
  const lines = src.split('\n');
  const content = new Array(lines.length);
  for (let i = 0; i < lines.length; i++) content[i] = paragraphJSON(lines[i]);
  return { type: 'doc', content };
}

/** True when the doc only holds paragraphs of unmarked text, smart links and hard breaks. */
export function isPlainCompatible(doc) {
  if (!doc) return true;
  const n = doc.childCount;
  for (let i = 0; i < n; i++) if (!isPlainBlock(doc.child(i))) return false;
  return true;
}

function dividerLine(title) {
  const t = (title || '').trim();
  return t ? `── ${t} ──` : DIVIDER_FALLBACK;
}

function prefixLines(lines, first, rest) {
  for (let i = 0; i < lines.length; i++) {
    const p = i === 0 ? first : rest;
    lines[i] = lines[i] ? p + lines[i] : p.trimEnd();
  }
  return lines;
}

// ---- Tables -------------------------------------------------------------------------------------

const isTableRow = (node) => node.type.name === 'tableRow';
const isTableCell = (node) => node.type.name === 'tableCell' || node.type.name === 'tableHeader';
const boundedSpan = (n) => (n >= 1 ? Math.min(Math.floor(n), 1000) : 1);

/**
 * Children of a container, with loose rows (copied cells) and loose cells grouped: calls `table(rows)` for a table or a
 * run of rows, `block(node)` for anything else.
 */
function forEachBlock(node, { table, block }) {
  let rows = null;
  const flush = () => { if (rows) table(rows); rows = null; };
  node.forEach((child) => {
    if (isTableRow(child)) { (rows ??= []).push(child); return; }
    flush();
    if (child.type.name === 'table') table(child.content.content);
    else block(child);
  });
  flush();
}

/** Rows on a grid: every line has one entry per column, null where a merged cell runs through. */
export function tableGrid(rows) {
  const covered = []; // column -> rows still covered by a merged cell above
  return rows.map((row) => {
    const line = [];
    const skip = () => {
      while (covered[line.length] > 0) { covered[line.length]--; line.push(null); }
    };
    row.forEach((cell) => {
      skip();
      const below = boundedSpan(cell.attrs?.rowspan) - 1;
      for (let i = boundedSpan(cell.attrs?.colspan); i > 0; i--) {
        covered[line.length] = below;
        line.push(cell);
        cell = null;
      }
    });
    skip();
    return line;
  });
}

/** The only cell of a table (array of rows), or null when there are several. */
function onlyCell(rows) {
  return rows.length === 1 && rows[0].childCount === 1 && isTableCell(rows[0].firstChild) ? rows[0].firstChild : null;
}

/** Text of a cell on one line (blocks and line breaks -> a space). `boxes`: check list items keep "[x] ". */
function cellLine(cell, boxes) {
  const parts = [];
  let box = '';
  cell.descendants((node) => {
    if (node.type.name === 'taskItem' && boxes) box = node.attrs?.checked ? '[x] ' : '[ ] ';
    if (!node.isTextblock) return true;
    const text = box + inlineText(node);
    box = '';
    if (text) parts.push(text);
    return false;
  });
  return parts.join(' ').replace(/[\t\r\n]+/g, ' ');
}

/** One line per row, cells separated by tabs: pastes into a spreadsheet. */
function tableTextLines(rows, boxes) {
  return tableGrid(rows).map((line) => line.map((cell) => (cell ? cellLine(cell, boxes) : '')).join('\t'));
}

/** Readable text lines of one block node (rich documents). */
function blockTextLines(node) {
  const name = node.type.name;
  switch (name) {
    case 'codeBlock':
      return node.textContent.split('\n');
    case 'divider':
      return [dividerLine(node.textContent)];
    case 'blockquote': {
      const lines = childrenTextLines(node);
      return lines.map((l) => (l ? `> ${l}` : '>'));
    }
    case 'bulletList':
    case 'orderedList': {
      const out = [];
      const start = Number.isFinite(node.attrs?.start) ? node.attrs.start : 1;
      node.forEach((item, _o, i) => {
        const marker = name === 'orderedList' ? `${start + i}. ` : '- ';
        const lines = item.isTextblock ? inlineText(item).split('\n') : childrenTextLines(item);
        if (!lines.length) lines.push('');
        out.push(...prefixLines(lines, marker, ' '.repeat(marker.length)));
      });
      return out;
    }
    case 'taskList': {
      // check list: "[ ] text" / "[x] text", nested content indented under the text
      const out = [];
      node.forEach((item) => {
        const marker = item.attrs?.checked ? '[x] ' : '[ ] ';
        const lines = item.isTextblock ? inlineText(item).split('\n') : childrenTextLines(item);
        if (!lines.length) lines.push('');
        out.push(...prefixLines(lines, marker, ' '.repeat(marker.length)));
      });
      return out;
    }
    case 'group': {
      const out = [];
      node.forEach((child) => {
        if (child.type.name === 'groupTitle') {
          const title = inlineText(child);
          if (title.trim()) out.push(...title.split('\n'));
        } else if (child.type.name === 'table') {
          for (const line of tableTextLines(child.content.content, true)) out.push(line);
        } else {
          out.push(...blockTextLines(child));
        }
      });
      return out;
    }
    default:
      if (node.isTextblock) return inlineText(node).split('\n');
      if (node.isLeaf) {
        if (typeof node.type.spec.leafText === 'function') return [node.type.spec.leafText(node)];
        return name === 'horizontalRule' ? [DIVIDER_FALLBACK] : [''];
      }
      return childrenTextLines(node);
  }
}

function childrenTextLines(node) {
  const out = [];
  const add = (lines) => { for (let i = 0; i < lines.length; i++) out.push(lines[i]); };
  forEachBlock(node, {
    table: (rows) => add(tableTextLines(rows, true)),
    block: (child) => add(blockTextLines(child)),
  });
  return out;
}

/**
 * PM doc -> text with '\n' line endings. Plain docs are exact (lines = paragraphs); rich docs give
 * readable text (list markers, "> " quotes, "── titre ──" dividers, group titles, tables as tab-separated lines…).
 */
export function docToText(doc) {
  if (!doc) return '';
  if (isPlainCompatible(doc)) {
    const n = doc.childCount;
    const lines = new Array(n);
    for (let i = 0; i < n; i++) lines[i] = inlineText(doc.child(i));
    return lines.join('\n');
  }
  return childrenTextLines(doc).join('\n');
}

/**
 * Text of a copied / dragged slice (the `text/plain` clipboard flavour): ONE '\n' between textblocks
 * (ProseMirror's default puts a blank line between paragraphs), so a copy of a plain document pasted
 * back — or into Notepad, Discord… — gives exactly the same lines. Code blocks keep their own line
 * breaks, smart links give their source text, hard breaks '\n'; a divider copied whole gives
 * "── titre ──" (as in docToText). List items / quotes give their text, one line per paragraph. Tables and
 * selected cells give one line per row, cells separated by tabs; a single cell gives its own lines.
 * @param {import('@tiptap/pm/model').Slice} slice
 */
export function sliceToText(slice) {
  if (!slice || !slice.content || !slice.content.size) return '';
  const lines = [];
  let inline = null; // inline nodes found outside a textblock (slice of inline content)
  const flushInline = () => {
    if (inline !== null) lines.push(inline);
    inline = null;
  };
  // openStart / openEnd: how deep the first / last node chain of this fragment is cut open.
  const walk = (fragment, openStart, openEnd) => {
    const n = fragment.childCount;
    let rows = null; // rows found outside a table (selected cells)
    const flushRows = () => {
      if (rows) addTable(rows);
      rows = null;
    };
    for (let i = 0; i < n; i++) {
      const node = fragment.child(i);
      if (isTableRow(node)) { flushInline(); (rows ??= []).push(node); continue; }
      flushRows();
      const oS = i === 0 ? openStart : 0;
      const oE = i === n - 1 ? openEnd : 0;
      if (node.isInline) {
        let s;
        if (node.isText) s = node.text;
        else if (node.type.name === 'smartLink') s = smartLinkSource(node.attrs);
        else if (node.type.name === 'hardBreak') s = '\n';
        else s = typeof node.type.spec.leafText === 'function' ? node.type.spec.leafText(node) : '';
        inline = (inline ?? '') + s;
        continue;
      }
      flushInline();
      if (node.type.name === 'table') {
        addTable(node.content.content);
      } else if (node.isTextblock) {
        const text = inlineText(node);
        // an untitled group copied whole gives no blank first line (as in docToText)
        if (node.type.name === 'groupTitle' && !text.trim() && !oS && !oE) continue;
        lines.push(node.type.name === 'divider' && !oS && !oE ? dividerLine(text) : text);
      } else if (node.isLeaf) {
        const leaf = typeof node.type.spec.leafText === 'function' ? node.type.spec.leafText(node) : '';
        if (leaf) lines.push(leaf);
      } else {
        walk(node.content, oS ? oS - 1 : 0, oE ? oE - 1 : 0);
      }
    }
    flushRows();
  };
  const addTable = (tableRows) => {
    const cell = onlyCell(tableRows);
    if (cell) walk(cell.content, 0, 0);
    else for (const line of tableTextLines(tableRows, false)) lines.push(line);
  };
  walk(slice.content, slice.openStart, slice.openEnd);
  flushInline();
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// .carnet format
// ---------------------------------------------------------------------------------------------

export const CARNET_FORMAT = 'carnet';
export const CARNET_VERSION = 1;
export const CARNET_APP = `Carnet ${APP_VERSION}`;

// User-facing messages: translated when thrown (UI language of that moment), never cached at import time.
const errDamaged = () => new Error(t('Ce fichier Carnet est endommagé ou illisible.'));
const errNotCarnet = () => new Error(t("Ce fichier n'est pas un document Carnet valide."));

const emptyDocJSON = () => ({ type: 'doc', content: [{ type: 'paragraph' }] });

/**
 * @param {object} docJSON  PM JSON (or a PM Node, converted with toJSON())
 * @param {object} [meta]   { created?, …any extra keys }; `modified` is set to now, `app` to Carnet's.
 * @returns {string} UTF-8 JSON text
 */
export function serializeCarnet(docJSON, meta = {}) {
  let doc = docJSON && typeof docJSON.toJSON === 'function' ? docJSON.toJSON() : docJSON;
  if (!doc || typeof doc !== 'object' || doc.type !== 'doc') doc = emptyDocJSON();
  const now = new Date().toISOString();
  const m = meta && typeof meta === 'object' ? meta : {};
  return JSON.stringify({
    format: CARNET_FORMAT,
    version: CARNET_VERSION,
    doc,
    meta: { ...m, created: typeof m.created === 'string' ? m.created : now, modified: now, app: CARNET_APP },
  });
}

/**
 * Parses a `.carnet` file. Throws an `Error` with a message in the UI language when the file is invalid.
 * An empty (or whitespace-only) file is accepted as an empty document.
 * @param {string} str
 * @param {import('@tiptap/pm/model').Schema} [schema]  when given, the doc is also validated against it, after
 *   malformed tables have been repaired
 * @returns {{ doc: object, meta: object }}
 */
export function parseCarnet(str, schema) {
  const text = String(str ?? '').replace(/^\uFEFF/, '');
  if (!text.trim()) return { doc: emptyDocJSON(), meta: {} };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw errDamaged();
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw errNotCarnet();
  if (data.format !== CARNET_FORMAT) throw errNotCarnet();
  const version = data.version;
  if (typeof version !== 'number' || !Number.isFinite(version) || version < 0) throw errDamaged();
  if (version > CARNET_VERSION) {
    throw new Error(t('Ce document a été créé avec une version plus récente de Carnet. Mettez Carnet à jour pour l’ouvrir.'));
  }
  const doc = data.doc;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.type !== 'doc') throw errDamaged();
  if (doc.content !== undefined && !Array.isArray(doc.content)) throw errDamaged();
  let fixedDoc = doc.content && doc.content.length ? doc : { ...doc, content: [{ type: 'paragraph' }] };
  if (schema) {
    try {
      const node = schema.nodeFromJSON(fixedDoc);
      const repaired = repairTables(node);
      repaired.check();
      if (repaired !== node) fixedDoc = repaired.toJSON();
    } catch {
      throw errDamaged();
    }
  }
  const meta = data.meta && typeof data.meta === 'object' && !Array.isArray(data.meta) ? data.meta : {};
  return { doc: fixedDoc, meta };
}

// ---------------------------------------------------------------------------------------------
// Markdown: shared lexical helpers
// ---------------------------------------------------------------------------------------------

const ASCII_PUNCT = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
const isEscapable = (c) => c !== undefined && (ASCII_PUNCT.includes(c) || c === '─');
const isWordChar = (c) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
const isSpace = (c) => c === undefined || /\s/.test(c);

// URLs and Windows paths are copied verbatim (no escaping on output, no markdown parsing on input),
// so `C:\a_b\*.txt` or `https://x.y/a_b_` survive. Both sides use the same detector.
const URL_RE = /(?:https?:\/\/|www\.|file:\/\/)[^\s<>"'`*|\\]+/iy;
const PATH_RE = /(?:[A-Za-z]:[\\/]|\\\\[^\s\\/<>"|?*]+\\)[^\s<>"|?*]*/y;
const TRAIL_PUNCT = /[.,;:!?'"\]}~_]$/;

/** End of a protected (URL / path) span starting at `i`, or -1. */
function protectedEnd(s, i) {
  const c = s[i];
  let re = null;
  if (c === 'h' || c === 'H' || c === 'w' || c === 'W' || c === 'f' || c === 'F') {
    if (isWordChar(s[i - 1])) return -1;
    re = URL_RE;
  } else if (c === '\\' || (s[i + 1] === ':' && (s[i + 2] === '\\' || s[i + 2] === '/') && /[A-Za-z]/.test(c))) {
    if (isWordChar(s[i - 1]) || s[i - 1] === '\\') return -1;
    re = PATH_RE;
  } else {
    return -1;
  }
  re.lastIndex = i;
  const m = re.exec(s);
  if (!m) return -1;
  let t = m[0];
  // trim trailing punctuation, keeping balanced closing parentheses
  for (;;) {
    if (TRAIL_PUNCT.test(t)) { t = t.slice(0, -1); continue; }
    if (t.endsWith(')')) {
      const open = (t.match(/\(/g) || []).length;
      const close = (t.match(/\)/g) || []).length;
      if (close > open) { t = t.slice(0, -1); continue; }
    }
    break;
  }
  if (re === URL_RE && /^(?:https?:\/\/|www\.|file:\/\/)$/i.test(t)) return -1;
  if (re === PATH_RE && t.length < 3) return -1;
  return i + t.length;
}

// ---------------------------------------------------------------------------------------------
// Markdown export
// ---------------------------------------------------------------------------------------------

// Outer -> inner. Code is always rendered innermost (and atomically).
const MD_MARKS = ['spoiler', 'highlight', 'underline', 'strike', 'bold', 'italic'];
const MD_DELIM = { spoiler: '||', highlight: '==', underline: '__', strike: '~~', bold: '**', italic: '*' };

const RE_BR = /<br\s{0,8}\/?>/iy;
/** Length of the "<br>" at i, 0 when there is none. */
function brLength(s, i) {
  RE_BR.lastIndex = i;
  return RE_BR.exec(s)?.[0].length ?? 0;
}
/** A pipe that is only text inside a table cell, where "\|" is already taken by the cell separator. */
const PIPE_ENTITY = '&#124;';

/** Escape plain text so that it is not misread as markdown (minimal). `inCell`: text of a table cell. */
function escapeMdText(text, inCell = false) {
  let out = '';
  let linkEnd = -1;
  const n = text.length;
  for (let i = 0; i < n; i++) {
    const c = text[i];
    const pe = protectedEnd(text, i);
    if (pe > i) {
      out += text.slice(i, pe);
      i = pe - 1;
      linkEnd = pe;
      continue;
    }
    if (inCell) {
      if (c === '|' && (text[i - 1] === c || text[i + 1] === c)) { out += i === linkEnd ? '\\|' : PIPE_ENTITY; continue; }
      if ((c === '<' && brLength(text, i)) || (c === '&' && text.startsWith(PIPE_ENTITY, i))) { out += `\\${c}`; continue; }
    }
    switch (c) {
      case '\\':
        out += isEscapable(text[i + 1]) || i === n - 1 ? '\\\\' : '\\';
        break;
      case '*':
      case '`':
        out += `\\${c}`;
        break;
      case '_':
        out += !isWordChar(text[i - 1]) || !isWordChar(text[i + 1]) ? '\\_' : '_';
        break;
      case '~':
      case '|':
      case '=':
        out += text[i - 1] === c || text[i + 1] === c ? `\\${c}` : c;
        break;
      case '[':
        out += /^\[[^\]\n]*\]\(/.test(text.slice(i, i + 2048)) ? '\\[' : '[';
        break;
      default:
        out += c;
    }
  }
  return out;
}

function codeSpan(text) {
  let longest = 0;
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') || (/^ .* $/.test(text) && text.trim()) ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function smartLinkMarkdown(node) {
  const a = node.attrs || {};
  const href = a.href || '';
  if (a.customLabel && a.label && a.label !== href) {
    const label = a.label.replace(/([\\\]\[])/g, '\\$1');
    const target = /[\s()<>]/.test(href) ? `<${href}>` : href;
    return `[${label}](${target})`;
  }
  const src = smartLinkSource(a) || href;
  // sources the bare-link detector would not read back entirely are wrapped: <C:\a b\_c.txt>
  if (src && protectedEnd(src, 0) !== src.length && !/[<>\n]/.test(src)) return `<${src}>`;
  return src;
}

/** Inline content of a textblock -> markdown (may contain '\n' for hard breaks). */
function inlineMarkdown(node, inCell = false) {
  // Segments: { text, code, marks: string[] } | { link } | { br }
  const segs = [];
  node.forEach((child) => {
    const names = child.marks.map((m) => m.type.name);
    const marks = MD_MARKS.filter((m) => names.includes(m));
    if (child.isText) segs.push({ text: child.text, code: names.includes('code'), marks });
    else if (child.type.name === 'smartLink') segs.push({ link: child, marks });
    else if (child.type.name === 'hardBreak') segs.push({ br: true, marks: [] });
    else {
      const t = typeof child.type.spec.leafText === 'function' ? child.type.spec.leafText(child) : child.textContent;
      if (t) segs.push({ text: t, code: false, marks });
    }
  });

  let out = '';
  const stack = []; // { mark, delim }
  let pendingWs = '';
  const close = (keep) => {
    let closed = '';
    while (stack.length > keep) closed += stack.pop().delim;
    return closed;
  };

  for (const seg of segs) {
    const target = seg.br ? [] : seg.marks;
    let keep = 0;
    while (keep < stack.length && keep < target.length && stack[keep].mark === target[keep]) keep++;
    const closers = close(keep);
    out += closers + pendingWs;
    pendingWs = '';

    if (seg.br) {
      out += '\n';
      continue;
    }

    let body;
    let lead = '';
    let trail = '';
    if (seg.link) body = smartLinkMarkdown(seg.link);
    else if (seg.code) body = codeSpan(seg.text);
    else {
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(seg.text);
      lead = m[1];
      body = escapeMdText(m[2], inCell);
      trail = m[3];
      if (!body) {
        // whitespace only: never wrap it in delimiters
        pendingWs = seg.text;
        continue;
      }
    }

    out += lead;
    for (let k = keep; k < target.length; k++) {
      const mark = target[k];
      let delim = MD_DELIM[mark];
      // "**a***b*" is ambiguous: use "_" for italic right after another "*" delimiter
      if (mark === 'italic' && out.endsWith('*')) delim = '_';
      stack.push({ mark, delim });
      out += delim;
    }
    out += body;
    pendingWs = trail;
  }
  out += close(0) + pendingWs;
  return out;
}

const LINE_START_HAZARD = /^(?:#{1,6}(?:\s|$)|>|[-*+](?:\s|$)|\[[ xX]?\](?:\s|$)|\d{1,9}[.)](?:\s|$)|-#\s|`{3}|~{3}|([-*_])(?:\s*\1){2,}\s*$|─{2,})/;

/** Escape constructs that would be read as block syntax at the start of a line. */
function escapeLineStart(line) {
  const m = /^(\s*)([\s\S]*)$/.exec(line);
  const [, ws, rest] = m;
  if (!rest || !LINE_START_HAZARD.test(rest)) return line;
  const num = /^(\d{1,9})([.)])/.exec(rest);
  if (num) return `${ws}${num[1]}\\${rest.slice(num[1].length)}`;
  if (rest[0] === '\\') return line; // already escaped (e.g. "\*")
  return `${ws}\\${rest}`;
}

function textblockMdLines(node, prefix = '') {
  return inlineMarkdown(node).split('\n').map((l, i) => (i === 0 ? prefix + l : escapeLineStart(l)));
}

function fenceFor(text) {
  let longest = 0;
  for (const m of text.matchAll(/^\s*(`{3,})/gm)) longest = Math.max(longest, m[1].length);
  return '`'.repeat(Math.max(3, longest + 1));
}

// ---- Tables (GitHub: "| a | b |", a "| --- | :---: |" line under the first row) -------------------

const CELL_LIST_HAZARD = /^\s*(?:[-*+]|\d{1,9}[.)])\s+\S/;

/** Lines of a cell: only inline Markdown exists there, so headings and quotes give their text; lists keep their markers. */
function cellMdLines(node) {
  const name = node.type.name;
  if (name === 'codeBlock') return node.textContent.split('\n').map((l) => (l ? codeSpan(l) : ''));
  if (node.isTextblock) {
    return inlineMarkdown(node, true).split('\n').map((l) => (CELL_LIST_HAZARD.test(l) ? escapeLineStart(l) : l));
  }
  const out = [];
  const start = Number.isFinite(node.attrs?.start) ? node.attrs.start : 1;
  node.forEach((child, _o, i) => {
    const lines = cellMdLines(child);
    if (child.type.name === 'taskItem') lines[0] = `- [${child.attrs?.checked ? 'x' : ' '}] ${lines[0] ?? ''}`;
    else if (name === 'bulletList') lines[0] = `- ${lines[0] ?? ''}`;
    else if (name === 'orderedList') lines[0] = `${start + i}. ${lines[0] ?? ''}`;
    for (const l of lines) out.push(l);
  });
  return out;
}

/** Alignment shared by every filled cell of a column: 'center' | 'right' | null. */
export function columnAlign(grid, col) {
  let align;
  for (const line of grid) {
    const cell = line[col];
    if (!cell || !cell.textContent) continue;
    const own = cell.firstChild?.attrs?.textAlign || null;
    if (align === undefined) align = own;
    else if (align !== own) return null;
  }
  return align === 'center' || align === 'right' ? align : null;
}

function tableMdLines(rows) {
  const grid = tableGrid(rows);
  const width = grid.reduce((n, line) => Math.max(n, line.length), 1);
  const line = (cells) => `| ${cells.join(' | ')} |`;
  const out = grid.map((cells) => line(Array.from({ length: width }, (_, col) => (
    cells[col] ? cellMdLines(cells[col]).map((l) => l.trim()).join('<br>').replace(/\|/g, '\\|') : ''))));
  const rule = { center: ':---:', right: '---:' };
  out.splice(1, 0, line(Array.from({ length: width }, (_, col) => rule[columnAlign(grid, col)] || '---')));
  return out;
}

/** Is the last line of this block a table row? (A group adds nothing around its content.) */
function endsWithTable(node) {
  let n = node;
  while (n && n.type.name === 'group') n = n.lastChild;
  return n?.type.name === 'table';
}

function blockMdLines(node) {
  const name = node.type.name;
  switch (name) {
    case 'paragraph':
      return inlineMarkdown(node).split('\n').map(escapeLineStart);
    case 'heading': {
      const level = Math.min(3, Math.max(1, node.attrs?.level || 1));
      return textblockMdLines(node, `${'#'.repeat(level)} `);
    }
    case 'subtext':
      return textblockMdLines(node, '-# ');
    case 'codeBlock': {
      const text = node.textContent;
      const fence = fenceFor(text);
      const lang = typeof node.attrs?.language === 'string' && node.attrs.language ? node.attrs.language : '';
      return [fence + lang, ...text.split('\n'), fence];
    }
    case 'divider':
      return [dividerLine(node.textContent)];
    case 'blockquote':
      return mdChildrenLines(node).map((l) => (l ? `> ${l}` : '>'));
    case 'bulletList':
    case 'orderedList': {
      const out = [];
      const start = Number.isFinite(node.attrs?.start) ? node.attrs.start : 1;
      node.forEach((item, _o, i) => {
        const marker = name === 'orderedList' ? `${start + i}. ` : '- ';
        const lines = item.isTextblock ? inlineMarkdown(item).split('\n') : mdChildrenLines(item);
        if (!lines.length) lines.push('');
        const pad = ' '.repeat(marker.length);
        for (let k = 0; k < lines.length; k++) out.push((k === 0 ? marker : pad) + lines[k]);
      });
      return out;
    }
    case 'taskList': {
      // GitHub task list: "- [ ] text" / "- [x] text"; nested blocks indented like bullet content
      const out = [];
      node.forEach((item) => {
        const marker = item.attrs?.checked ? '- [x] ' : '- [ ] ';
        const lines = item.isTextblock ? inlineMarkdown(item).split('\n') : mdChildrenLines(item);
        if (!lines.length) lines.push('');
        for (let k = 0; k < lines.length; k++) {
          out.push((k === 0 ? marker : '  ') + lines[k]);
        }
      });
      return out;
    }
    case 'group': {
      return mdChildrenLines(node);
    }
    case 'groupTitle': {
      const title = escapeMdText(inlineText(node).replace(/\s+/g, ' ').trim());
      return [title ? `**▸ ${title}**` : '**▸**'];
    }
    case 'horizontalRule':
      return ['---'];
    default:
      if (node.isTextblock) return inlineMarkdown(node).split('\n').map(escapeLineStart);
      if (node.isLeaf) return [''];
      return mdChildrenLines(node);
  }
}

function mdChildrenLines(node) {
  const out = [];
  const add = (lines) => { for (let i = 0; i < lines.length; i++) out.push(lines[i]); };
  // Text that looks like the "---|---" line of a table, under a line with as many cells, would come back as a table.
  const keepText = (lines) => {
    let before = out[out.length - 1];
    return lines.map((line) => {
      const rule = before?.includes('|') ? parseTableRule(line) : null;
      const text = rule && splitRow(before)?.length === rule.length ? line.replace(/\S/, '\\$&') : line;
      before = line;
      return text;
    });
  };
  let afterTable = false;
  let left = node.childCount;
  // A blank line ends a table: without it, the next line would be read as one more row. (markdownToDocJSON drops it.)
  const separate = (last) => { if (afterTable && !last) out.push(''); };
  forEachBlock(node, {
    table: (rows) => {
      separate(false);
      add(tableMdLines(rows));
      afterTable = true;
      left--;
    },
    block: (child) => {
      left--;
      separate(left === 0 && child.type.name === 'paragraph' && !child.content.size);
      const lines = blockMdLines(child);
      add(child.isTextblock && !child.type.spec.code ? keepText(lines) : lines);
      afterTable = endsWithTable(child);
    },
  });
  return out;
}

/** PM doc -> Discord-flavoured markdown (one line per paragraph, '\n' line endings). */
export function docToMarkdown(doc) {
  if (!doc) return '';
  // Text selected inside one cell is cut with the table around it (« Copier en Markdown »): only that text.
  const only = doc.childCount === 1 ? doc.firstChild : null;
  const cell = only && (only.type.name === 'table' ? onlyCell(only.content.content) : isTableRow(only) ? onlyCell([only]) : null);
  return mdChildrenLines(cell || doc).join('\n');
}

// ---------------------------------------------------------------------------------------------
// Markdown import
// ---------------------------------------------------------------------------------------------

const DELIMS = {
  '*': { 1: ['italic'], 2: ['bold'], 3: ['bold', 'italic'] },
  _: { 1: ['italic'], 2: ['underline'], 3: ['underline', 'italic'] },
  '~': { 2: ['strike'] },
  '|': { 2: ['spoiler'] },
  '=': { 2: ['highlight'] },
};
const MAX_INLINE_DEPTH = 40;

function runLength(s, i, end) {
  const c = s[i];
  let j = i;
  while (j < end && s[j] === c) j++;
  return j - i;
}

/** Code span starting at i (backtick run). Returns { text, end } or null. */
function matchCode(s, i, end) {
  const n = runLength(s, i, end);
  let j = i + n;
  while (j < end) {
    const k = s.indexOf('`', j);
    if (k < 0 || k >= end) return null;
    const m = runLength(s, k, end);
    if (m === n) {
      let text = s.slice(i + n, k);
      if (text.length > 2 && text.startsWith(' ') && text.endsWith(' ') && text.trim()) text = text.slice(1, -1);
      if (!text) return null;
      return { text, end: k + m };
    }
    j = k + m;
  }
  return null;
}

/** [label](target) starting at i. Returns { label, href, end } or null. */
function matchLink(s, i, end) {
  let j = i + 1;
  let label = '';
  while (j < end && s[j] !== ']') {
    if (s[j] === '\n' || s[j] === '[') return null;
    if (s[j] === '\\' && isEscapable(s[j + 1]) && j + 1 < end) { label += s[j + 1]; j += 2; continue; }
    label += s[j++];
  }
  if (j >= end || s[j + 1] !== '(') return null;
  j += 2;
  let href = '';
  if (s[j] === '<') {
    const k = s.indexOf('>', j);
    if (k < 0 || k >= end) return null;
    href = s.slice(j + 1, k);
    j = k + 1;
  } else {
    let depth = 0;
    while (j < end) {
      const c = s[j];
      if (/\s/.test(c)) break;
      if (c === '(') depth++;
      else if (c === ')') {
        if (depth === 0) break;
        depth--;
      }
      href += c;
      j++;
    }
  }
  if (s[j] !== ')' || j >= end || !href) return null;
  return { label, href: href.trim(), end: j + 1 };
}

// Smart link hrefs are kept exactly as written (SmartLink normalises them only when opening).
function smartLinkFromMarkdown(label, href) {
  const custom = !!label && label !== href;
  if (/^(?:[A-Za-z]:[\\/]|\\\\[^\\\s]|file:\/\/)/i.test(href)) {
    return { type: 'smartLink', attrs: { kind: 'file', href, label: custom ? label : null, customLabel: custom } };
  }
  if (!/^(?:https?:\/\/|mailto:|www\.)/i.test(href)) return null;
  return { type: 'smartLink', attrs: { kind: 'url', href, label: custom ? label : null, customLabel: custom } };
}

const RE_ANGLE_LINK = /<((?:https?:\/\/|mailto:|www\.|file:\/\/)[^\s<>]+|[A-Za-z]:[\\/][^<>"|?*\n]*|\\\\[^<>"|?*\n\\]+\\[^<>"|?*\n]*)>/y;

/** Discord autolink <https://…> / <C:\path with spaces>: { node, end } or null. */
function matchAngleLink(s, i, end) {
  RE_ANGLE_LINK.lastIndex = i;
  const m = RE_ANGLE_LINK.exec(s);
  if (!m || i + m[0].length > end) return null;
  const node = smartLinkFromMarkdown('', m[1]);
  return node ? { node, end: i + m[0].length } : null;
}

class InlineParser {
  /** `inCell`: source of a table cell ("<br>" and the pipe entity mean something there). */
  constructor(s, inCell = false) {
    this.s = s;
    this.inCell = inCell;
    this.memo = new Map();
  }

  /**
   * Delimiter run at i -> { marks, innerStart, innerEnd, end } or null.
   * `end` bounds the search (exclusive).
   */
  matchDelim(i, end, depth) {
    const s = this.s;
    const c = s[i];
    const table = DELIMS[c];
    if (!table || depth > MAX_INLINE_DEPTH) return null;
    const L = runLength(s, i, end);
    let sizes;
    if (c === '*' || c === '_') sizes = L === 1 ? [1] : L === 2 ? [2] : L === 3 ? [3, 2, 1] : [];
    else sizes = L >= 2 ? [2] : [];
    for (const n of sizes) {
      const key = `${i}|${end}|${n}`;
      let res = this.memo.get(key);
      if (res === undefined) {
        res = this.findCloser(i, n, end, depth);
        this.memo.set(key, res);
      }
      if (res) return res;
    }
    return null;
  }

  findCloser(i, n, end, depth) {
    const s = this.s;
    const c = s[i];
    const marks = DELIMS[c][n];
    const innerStart = i + n;
    if (innerStart >= end) return null;
    // opener rules
    if (n === 1 && isSpace(s[innerStart])) return null; // "* x" is not italic
    if (c === '_' && n !== 2 && isWordChar(s[i - 1])) return null; // snake_case
    let j = innerStart;
    while (j < end) {
      const ch = s[j];
      if (ch === '\\' && isEscapable(s[j + 1])) { j += 2; continue; }
      const pe = protectedEnd(s, j);
      if (pe > j) { j = Math.min(pe, end); continue; }
      if (ch === '`') {
        const code = matchCode(s, j, end);
        j = code ? code.end : j + runLength(s, j, end);
        continue;
      }
      if (ch === '[') {
        const link = matchLink(s, j, end);
        if (link) { j = link.end; continue; }
      }
      if (ch === '<') {
        const al = matchAngleLink(s, j, end);
        if (al) { j = al.end; continue; }
      }
      if (DELIMS[ch]) {
        const M = runLength(s, j, end);
        if (ch === c && j > innerStart && M >= n) {
          const closeOk = n !== 1 || !isSpace(s[j - 1]);
          const boundaryOk = c !== '_' || n === 2 || !isWordChar(s[j + n]);
          if (closeOk && boundaryOk && (M === n || isSpace(s[j + M]) || !this.matchDelim(j, end, depth + 1))) {
            return { marks, innerStart, innerEnd: j, end: j + n };
          }
        }
        // nested construct starting here: skip over it as a whole
        if (!isSpace(s[j + M])) {
          const nested = this.matchDelim(j, end, depth + 1);
          if (nested) { j = nested.end; continue; }
        }
        j += M;
        continue;
      }
      j++;
    }
    return null;
  }

  /** Parses s[start, end) with `marks` into items ({ text, marks } | { node }). */
  parse(start, end, marks, out, depth = 0) {
    const s = this.s;
    let buf = '';
    const flush = () => {
      if (buf) out.push({ text: buf, marks });
      buf = '';
    };
    let i = start;
    while (i < end) {
      const c = s[i];
      const pe = protectedEnd(s, i);
      if (pe > i) {
        const stop = Math.min(pe, end);
        buf += s.slice(i, stop);
        i = stop;
        continue;
      }
      if (c === '\\' && i + 1 < end && isEscapable(s[i + 1])) {
        buf += s[i + 1];
        i += 2;
        continue;
      }
      if (c === '`') {
        const code = matchCode(s, i, end);
        if (code) {
          flush();
          out.push({ text: code.text, marks: ['code'] });
          i = code.end;
        } else {
          const n = runLength(s, i, end);
          buf += s.slice(i, i + n);
          i += n;
        }
        continue;
      }
      if (this.inCell && c === '&' && s.startsWith(PIPE_ENTITY, i) && i + PIPE_ENTITY.length <= end) {
        buf += '|';
        i += PIPE_ENTITY.length;
        continue;
      }
      if (c === '<') {
        const br = this.inCell ? brLength(s, i) : 0;
        if (br) {
          flush();
          out.push({ node: { type: 'hardBreak' } });
          i += br;
          continue;
        }
        const al = matchAngleLink(s, i, end);
        if (al) {
          flush();
          out.push({ node: al.node });
          i = al.end;
          continue;
        }
      }
      if (c === '[') {
        const link = matchLink(s, i, end);
        const node = link && smartLinkFromMarkdown(link.label, link.href);
        if (node) {
          flush();
          out.push({ node });
          i = link.end;
          continue;
        }
        if (link) {
          // unsupported target (relative link…): keep the label as text
          buf += link.label || link.href;
          i = link.end;
          continue;
        }
      }
      if (DELIMS[c]) {
        const m = this.matchDelim(i, end, depth);
        if (m) {
          flush();
          const merged = marks.slice();
          for (const mk of m.marks) if (!merged.includes(mk)) merged.push(mk);
          this.parse(m.innerStart, m.innerEnd, merged, out, depth + 1);
          i = m.end;
          continue;
        }
        if (c === '*' || c === '_') {
          buf += c;
          i++;
        } else {
          const n = runLength(s, i, end);
          buf += s.slice(i, i + n);
          i += n;
        }
        continue;
      }
      buf += c;
      i++;
    }
    flush();
  }
}

function markJSON(name) {
  return name === 'highlight' ? { type: 'highlight', attrs: { color: 'yellow' } } : { type: name };
}

/** Markdown inline source -> PM inline JSON nodes. */
function parseInlineMarkdown(src, inCell = false) {
  if (!src) return [];
  const items = [];
  new InlineParser(src, inCell).parse(0, src.length, [], items);

  // merge adjacent text items with identical marks
  const merged = [];
  for (const it of items) {
    const prev = merged[merged.length - 1];
    if (it.text !== undefined && prev && prev.text !== undefined
      && prev.marks.length === it.marks.length && prev.marks.every((m) => it.marks.includes(m))) {
      prev.text += it.text;
    } else {
      merged.push(it.text !== undefined ? { text: it.text, marks: it.marks.slice() } : it);
    }
  }

  const out = [];
  for (const it of merged) {
    if (it.node) { out.push(it.node); continue; }
    if (!it.text) continue;
    const isCode = it.marks.includes('code');
    const marks = isCode ? [markJSON('code')] : it.marks.map(markJSON);
    const nodes = isCode ? [{ type: 'text', text: it.text }] : inlineFromText(it.text);
    for (const nd of nodes) {
      if (nd.type === 'text' && marks.length) out.push({ type: 'text', text: nd.text, marks });
      else out.push(nd);
    }
  }
  return out;
}

const textblock = (type, src, attrs) => {
  const content = parseInlineMarkdown(src);
  const node = { type };
  if (attrs) node.attrs = attrs;
  if (content.length) node.content = content;
  return node;
};

const RE_FENCE = /^( {0,3})(`{3,}(?!`)|~{3,}(?!~))(?=[^`]*$)\s*([^\s`]*)/;
const RE_HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const RE_DIVIDER = /^\s*─{2,}\s*(.*?)\s*─{2,}\s*$/;
const RE_SUBTEXT = /^ {0,3}-# +(.*)$/;
const RE_HEADING = /^ {0,3}(#{1,3})(?: +(.*))?$/; // on a line without trailing spaces
const RE_QUOTE = /^ {0,3}> ?(.*)$/;
const RE_QUOTE_ALL = /^ {0,3}>>> ?(.*)$/;
const RE_LIST = /^( *)([-*+]|\d{1,9}[.)])(?:( +)(.*))?$/;

const indentOf = (line) => /^ */.exec(line)[0].length;
const expandTabs = (line) => line.replace(/^\t+/, (t) => '    '.repeat(t.length));

// ---- Tables --------------------------------------------------------------------------------------

/** Empty cells that short rows may add to a table before its lines are left as text. */
const MAX_MD_CELLS = 60000;
const RE_TABLE_RULE = /^[\s|:-]+$/;

/** "| a | b |" -> ['a', 'b'] ("\|" is a pipe inside a cell), null when the line has no separator. */
function splitRow(line) {
  const s = line.trim();
  const cells = [];
  let from = s[0] === '|' ? 1 : 0;
  let found = from === 1;
  let buf = '';
  for (let i = from; i < s.length; i++) {
    if (s[i] !== '|') continue;
    if (s[i - 1] === '\\') {
      buf += `${s.slice(from, i - 1)}|`;
    } else {
      cells.push((buf + s.slice(from, i)).trim());
      buf = '';
      found = true;
    }
    from = i + 1;
  }
  if (from < s.length || buf) cells.push((buf + s.slice(from)).trim());
  return found && cells.length ? cells : null;
}

/** "| :--- | ---: |" -> [null, 'right'], null for any other line. */
function parseTableRule(line) {
  if (line === undefined || !line.includes('-') || !line.includes('|') || !RE_TABLE_RULE.test(line)) return null;
  const cells = splitRow(line);
  if (!cells || !cells.every((c) => /^:?-+:?$/.test(c))) return null;
  return cells.map((c) => (c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : null));
}

/** Source lines of a cell: cut at "<br>", except in inline code and escaped. */
function cellSourceLines(src) {
  const lines = [];
  let from = 0;
  for (let i = 0; i < src.length;) {
    const c = src[i];
    const link = protectedEnd(src, i);
    if (link > i) { i = link; continue; }
    if (c === '\\') { i += 2; continue; }
    if (c === '`') { i = matchCode(src, i, src.length)?.end ?? i + runLength(src, i, src.length); continue; }
    const br = c === '<' ? brLength(src, i) : 0;
    if (br) { lines.push(src.slice(from, i).trim()); from = i + br; }
    i += br || 1;
  }
  lines.push(src.slice(from).trim());
  return lines;
}

/** Content of a cell: its lines ("<br>") are paragraphs, lines with list markers are lists. */
function cellBlocks(src, align) {
  const attrs = align ? { attrs: { textAlign: align } } : null;
  const paragraph = (content) => (content.length ? { type: 'paragraph', ...attrs, content } : { type: 'paragraph', ...attrs });
  const paragraphs = (text) => {
    const lines = [[]];
    for (const node of parseInlineMarkdown(text, true)) {
      if (node.type === 'hardBreak') lines.push([]); else lines[lines.length - 1].push(node);
    }
    return lines.map(paragraph);
  };
  if (!/[-*+.)]\s/.test(src)) return paragraphs(src);
  const lines = cellSourceLines(src);
  if (!lines.some((l) => CELL_LIST_HAZARD.test(l))) return paragraphs(src);
  const out = [];
  for (const line of lines) {
    const m = CELL_LIST_HAZARD.test(line) ? RE_LIST.exec(line) : null;
    if (!m) { out.push(...paragraphs(line)); continue; }
    const task = taskMatch(m);
    const ordered = /\d/.test(m[2]);
    const type = task ? 'taskList' : ordered ? 'orderedList' : 'bulletList';
    const content = [paragraph(parseInlineMarkdown(task ? m[4].slice(task[0].length) : m[4], true))];
    const item = task ? { type: 'taskItem', attrs: { checked: task[1] !== ' ' }, content } : { type: 'listItem', content };
    const last = out[out.length - 1];
    if (last?.type === type) last.content.push(item);
    else out.push({ type, ...(ordered ? { attrs: { start: parseInt(m[2], 10) } } : null), content: [item] });
  }
  return out;
}

const startsOtherBlock = (line) => [RE_FENCE, RE_HEADING, RE_QUOTE, RE_SUBTEXT, RE_LIST].some((re) => re.test(line));

/**
 * GitHub table starting at lines[i] (a row, then a "---" line with as many cells); pushes it into `out` and returns the
 * next line index, or -1 when there is no table here. Rows go on while the lines have a separator; the blank line
 * closing the table is part of it. Rows longer than the header widen the table (GitHub would drop their text). When
 * that makes far more empty cells than there is text, all these lines stay text (not read again: another table may
 * seem to start at each of them).
 */
function parseTable(lines, i, out) {
  const aligns = lines[i].includes('|') ? parseTableRule(lines[i + 1]) : null;
  const header = aligns && splitRow(lines[i]);
  if (!header || header.length !== aligns.length) return -1;
  const rows = [header];
  let real = header.length;
  let width = header.length;
  let next = i + 2;
  for (; next < lines.length; next++) {
    const line = lines[next];
    const cells = line.includes('|') && !startsOtherBlock(line) ? splitRow(line) : null;
    if (!cells) break;
    rows.push(cells);
    real += cells.length;
    width = Math.max(width, cells.length);
  }
  if (rows.length * width > Math.max(MAX_MD_CELLS, 2 * real)) {
    for (let k = i; k < next; k++) out.push(textblock('paragraph', lines[k]));
    return next;
  }
  out.push({
    type: 'table',
    content: rows.map((cells, r) => ({
      type: 'tableRow',
      content: Array.from({ length: width }, (_, c) => ({
        type: r === 0 ? 'tableHeader' : 'tableCell',
        content: cellBlocks(cells[c] ?? '', aligns[c]),
      })),
    })),
  });
  return lines[next] === '' ? next + 1 : next;
}

/** Lines -> block JSON nodes. */
function parseBlocks(lines, depth = 0) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // fenced code block (unclosed fence runs to the end, as in CommonMark)
    let m = RE_FENCE.exec(line);
    if (m) {
      const indent = m[1].length;
      const fence = m[2];
      const lang = m[3] || null;
      const body = [];
      i++;
      while (i < lines.length) {
        const l = lines[i];
        const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(l);
        if (close && close[1][0] === fence[0] && close[1].length >= fence.length) { i++; break; }
        body.push(indent ? l.replace(new RegExp(`^ {0,${indent}}`), '') : l);
        i++;
      }
      const text = body.join('\n');
      const node = { type: 'codeBlock', attrs: { language: lang } };
      if (text) node.content = [{ type: 'text', text }];
      out.push(node);
      continue;
    }

    if (!line) {
      out.push({ type: 'paragraph' });
      i++;
      continue;
    }

    if (RE_HR.test(line)) {
      out.push({ type: 'divider' });
      i++;
      continue;
    }
    // Bounded: this pattern backtracks a lot on long runs of dashes.
    m = line.length <= 1000 && /─{2}\s*$/.test(line.slice(-64)) ? RE_DIVIDER.exec(line) : null;
    if (m) {
      const title = m[1].replace(/─+$/, '').trim();
      out.push(title ? { type: 'divider', content: [{ type: 'text', text: title }] } : { type: 'divider' });
      i++;
      continue;
    }

    m = RE_SUBTEXT.exec(line);
    if (m) {
      out.push(textblock('subtext', m[1]));
      i++;
      continue;
    }

    m = RE_HEADING.exec(line.trimEnd());
    if (m) {
      out.push(textblock('heading', m[2] || '', { level: m[1].length }));
      i++;
      continue;
    }

    if (depth < MAX_INLINE_DEPTH && RE_QUOTE.test(line)) {
      const inner = [];
      const all = RE_QUOTE_ALL.exec(line);
      if (all) {
        inner.push(all[1]);
        for (i++; i < lines.length; i++) inner.push(lines[i]);
      } else {
        while (i < lines.length) {
          const q = RE_QUOTE.exec(lines[i]);
          if (!q) break;
          inner.push(q[1]);
          i++;
        }
      }
      const content = parseBlocks(inner, depth + 1);
      out.push({ type: 'blockquote', content: content.length ? content : [{ type: 'paragraph' }] });
      continue;
    }

    m = RE_LIST.exec(line);
    if (m && depth < MAX_INLINE_DEPTH) {
      i = parseList(lines, i, out, depth);
      continue;
    }

    const afterTable = parseTable(lines, i, out);
    if (afterTable > 0) {
      i = afterTable;
      continue;
    }

    out.push(textblock('paragraph', line));
    i++;
  }
  return out;
}

// GitHub task item: "- [ ] text" / "- [x] text" (bullet markers only).
const RE_TASK = /^\[([ xX])\](?:[ \t]+|$)/;
const taskMatch = (m) => (/\d/.test(m[2]) ? null : RE_TASK.exec(m[4] ?? ''));

/**
 * Parses a list starting at lines[i]; pushes it into `out`; returns the next line index.
 * A bullet list whose items start with "[ ]" / "[x]" is a check list (taskList); a change of item kind
 * (task / plain bullet) starts a new list, since a list holds only one kind of item.
 */
function parseList(lines, i, out, depth) {
  const first = RE_LIST.exec(expandTabs(lines[i]));
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const task = !!taskMatch(first);
  const list = ordered
    ? { type: 'orderedList', attrs: { start: parseInt(first[2], 10) }, content: [] }
    : { type: task ? 'taskList' : 'bulletList', content: [] };

  while (i < lines.length) {
    const line = expandTabs(lines[i]);
    const m = RE_LIST.exec(line);
    if (!m || m[1].length !== base || /\d/.test(m[2]) !== ordered) break;
    if (RE_HR.test(line) || RE_SUBTEXT.test(line)) break;
    const tm = taskMatch(m);
    if (!!tm !== task) break;
    const contentOffset = base + m[2].length + (m[3] ? Math.min(m[3].length, 4) : 1);
    const text = tm ? (m[4] ?? '').slice(tm[0].length) : (m[4] ?? '');
    i++;
    const sub = [];
    while (i < lines.length) {
      const l = expandTabs(lines[i]);
      if (!l.length) break; // a truly empty line ends the list
      const ind = indentOf(l);
      if (!l.trim()) {
        if (ind >= base + 2) { sub.push(''); i++; continue; }
        break;
      }
      if (ind < base + 2) break;
      sub.push(l.slice(Math.min(ind, contentOffset)));
      i++;
    }
    while (sub.length && !sub[sub.length - 1]) sub.pop();
    const item = tm
      ? { type: 'taskItem', attrs: { checked: tm[1] !== ' ' }, content: [textblock('paragraph', text)] }
      : { type: 'listItem', content: [textblock('paragraph', text)] };
    if (sub.length) item.content.push(...parseBlocks(sub, depth + 1));
    list.content.push(item);
  }
  out.push(list);
  return i;
}

/**
 * Discord-flavoured markdown -> PM JSON doc. Best effort, never throws; one paragraph per line.
 */
export function markdownToDocJSON(md) {
  let src = String(md ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (src.endsWith('\n')) src = src.slice(0, -1);
  let content;
  try {
    content = parseBlocks(src.split('\n'));
  } catch (err) {
    console.warn('[serialize] markdown parse failed, falling back to plain text', err);
    return textToDocJSON(src);
  }
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] };
}
