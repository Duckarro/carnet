// Find / replace engine for Carnet (TipTap extension "search").
//
// Matching model
// - Text is searched per textblock (paragraph, heading, codeBlock, subtext, divider, groupTitle…);
//   matches never span two blocks.
// - Every non-text inline node (smartLink atom, hardBreak…) is represented in the block text by
//   U+FFFC repeated nodeSize times, so "text offset + block content start" IS the document position
//   (no lookup table needed) and a match can never run through a smart link.
// - Matches are plain text: marks (spoiler, bold…) are ignored.
// - Results are capped at SEARCH_LIMIT; `capped` tells that more exist ("5000+").
// - On document changes only the textblocks touched by the transaction are searched again; the other
//   results are mapped through the transaction (cheap for big documents).
//
// Commands: setSearch(opts), findNext(), findPrevious(), replaceCurrent(text), replaceAll(text), clearSearch().
// Storage (editor.storage.search): { term, caseSensitive, wholeWord, regex, results: [{from,to}], index,
//   error (French message | null), capped, lastReplaceCount }.
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection, Selection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { Fragment } from '@tiptap/pm/model';
import { expandDividersAround } from './divider.js';
import { smartLinkLabel } from './smartlink.js';
import { getSetting } from '../../app/settings.js';

export const SEARCH_LIMIT = 5000;
export const searchPluginKey = new PluginKey('carnetSearch');
const currentPluginKey = new PluginKey('carnetSearchCurrent');

const SENTINEL = '\uFFFC';
const WORD_START = /^[\p{L}\p{N}\p{M}_]/u;
const WORD_END = /[\p{L}\p{N}\p{M}_]$/u;
/** Above this number of replacements, replaceAll rebuilds the changed blocks in one step. */
const BULK_REPLACE_THRESHOLD = 1000;

/** French source text (i18n key): `storage.error` holds it; the find bar shows it with t(). */
export const INVALID_REGEX_MESSAGE = 'Expression régulière non valide';

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests and for other modules)
// ---------------------------------------------------------------------------------------------

export function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeQuery(q = {}) {
  return {
    term: typeof q.term === 'string' ? q.term : String(q.term ?? ''),
    caseSensitive: !!q.caseSensitive,
    wholeWord: !!q.wholeWord,
    regex: !!q.regex,
  };
}

/**
 * Compiles a query. → { query, matcher: { re, wholeWord, regex } | null, error: string | null }
 * The matcher is null when the term is empty or invalid.
 */
export function compileQuery(q) {
  const query = normalizeQuery(q);
  if (!query.term) return { query, matcher: null, error: null };
  const flags = `g${query.caseSensitive ? '' : 'i'}${query.regex ? 'm' : ''}`;
  let re;
  try {
    re = new RegExp(query.regex ? query.term : escapeRegExp(query.term), flags);
  } catch {
    return { query, matcher: null, error: INVALID_REGEX_MESSAGE };
  }
  return { query, matcher: { re, wholeWord: query.wholeWord, regex: query.regex }, error: null };
}

/** Text of a textblock where every non-text inline node is U+FFFC × nodeSize (offsets = positions). */
export function textblockText(node) {
  if (node.childCount === 1 && node.firstChild.isText) return node.firstChild.text;
  const parts = [];
  node.forEach((child) => {
    parts.push(child.isText ? child.text : SENTINEL.repeat(child.nodeSize));
  });
  return parts.join('');
}

function isWholeWord(text, s, e) {
  if (WORD_START.test(text.slice(s, s + 2)) && WORD_END.test(text.slice(Math.max(0, s - 2), s))) return false;
  if (WORD_END.test(text.slice(Math.max(s, e - 2), e)) && WORD_START.test(text.slice(e, e + 2))) return false;
  return true;
}

/**
 * Calls cb(match, start, end) for every acceptable match of `matcher` in `text`, starting at `startAt`.
 * Rejected: empty matches, matches containing an inline node, and (whole word) matches glued to letters.
 * cb returning false stops the iteration. Returns false when stopped.
 */
export function forEachMatch(text, matcher, startAt, cb) {
  const { re, wholeWord } = matcher;
  re.lastIndex = Math.max(0, startAt || 0);
  if (re.lastIndex > text.length) return true;
  let m;
  while ((m = re.exec(text)) !== null) {
    const s = m.index;
    const str = m[0];
    const e = s + str.length;
    if (!str.length || str.includes(SENTINEL) || (wholeWord && !isWholeWord(text, s, e))) {
      re.lastIndex = s + 1;
      if (re.lastIndex > text.length) break;
      continue;
    }
    if (cb(m, s, e) === false) return false;
    if (re.lastIndex <= s) re.lastIndex = s + 1; // defensive (cannot happen with a non-empty match)
  }
  return true;
}

/**
 * Same as forEachMatch for a textblock, in document order, plus the smart links whose displayed text matches: the
 * whole link is then the match (s, e: around the node, m: null).
 */
function forEachBlockMatch(node, matcher, startAt, cb) {
  const links = [];
  if (node.childCount > 1 || !node.firstChild?.isText) {
    node.forEach((child, offset) => { if (offset >= startAt && linkMatches(child, matcher)) links.push([offset, offset + child.nodeSize]); });
  }
  let i = 0;
  const flush = (before) => {
    while (i < links.length && links[i][0] < before) { const [s, e] = links[i++]; if (cb(null, s, e) === false) return false; }
    return true;
  };
  if (!forEachMatch(textblockText(node), matcher, startAt, (m, s, e) => flush(s) && cb(m, s, e))) return false;
  return flush(Infinity);
}

const linkMatches = (node, matcher) => node?.type.name === 'smartLink' && !forEachMatch(smartLinkLabel(node.attrs), matcher, 0, () => false);

/**
 * Finds the matches in [from, to] of `doc`. → { results: [{from, to}], capped }
 * `capped` = more than `limit` matches exist (only the first `limit` are returned).
 * skip(pos): true for the blocks to leave out (see foldedTest).
 */
export function findMatches(doc, matcher, { limit = SEARCH_LIMIT, from = 0, to = doc.content.size, skip = null } = {}) {
  const results = [];
  let capped = false;
  if (!matcher) return { results, capped };
  from = Math.max(0, from);
  to = Math.min(doc.content.size, to);
  if (to <= from && doc.content.size > 0) return { results, capped };
  doc.nodesBetween(from, to, (node, pos) => {
    if (capped || skip?.(pos)) return false;
    if (!node.isTextblock) return true;
    if (!node.content.size) return false;
    const base = pos + 1;
    forEachBlockMatch(node, matcher, from - base, (m, s, e) => {
      if (base + e > to) return false;
      if (results.length >= limit) { capped = true; return false; }
      results.push({ from: base + s, to: base + e });
      return true;
    });
    return false;
  });
  return { results, capped };
}

/** Index of the first result whose `from` is >= pos (results.length when none). */
export function lowerBound(results, pos) {
  let lo = 0;
  let hi = results.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (results[mid].from < pos) lo = mid + 1; else hi = mid;
  }
  return lo;
}

function indexOfRange(results, from, to) {
  const i = lowerBound(results, from);
  return i < results.length && results[i].from === from && results[i].to === to ? i : -1;
}

/** First result at/after pos, wrapping to the first one. -1 when there is none. */
function indexAtOrAfter(results, pos) {
  if (!results.length) return -1;
  const i = lowerBound(results, pos);
  return i < results.length ? i : 0;
}

/**
 * Expands a JS-style replacement template ($$, $&, $`, $', $1…$99, $<name>) for one regex match.
 * `text` is the whole subject string (needed for $` and $').
 */
export function expandReplacement(template, m, text = m.input ?? '') {
  const groupCount = m.length - 1;
  let out = '';
  for (let i = 0; i < template.length; i += 1) {
    const ch = template[i];
    if (ch !== '$' || i === template.length - 1) { out += ch; continue; }
    const nx = template[i + 1];
    if (nx === '$') { out += '$'; i += 1; continue; }
    if (nx === '&') { out += m[0]; i += 1; continue; }
    if (nx === '`') { out += text.slice(0, m.index); i += 1; continue; }
    if (nx === "'") { out += text.slice(m.index + m[0].length); i += 1; continue; }
    if (nx >= '0' && nx <= '9') {
      const two = template.slice(i + 1, i + 3);
      if (two.length === 2 && /^\d\d$/.test(two) && Number(two) >= 1 && Number(two) <= groupCount) {
        out += m[Number(two)] ?? '';
        i += 2;
        continue;
      }
      const one = Number(nx);
      if (one >= 1 && one <= groupCount) { out += m[one] ?? ''; i += 1; continue; }
      out += ch;
      continue;
    }
    if (nx === '<' && m.groups) {
      const close = template.indexOf('>', i + 2);
      if (close !== -1) {
        out += m.groups[template.slice(i + 2, close)] ?? '';
        i = close;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

/** Re-executes the matcher exactly at a recorded match. → { m, text } | { link: true } | null */
function execAt(doc, matcher, range) {
  if (range.from < 0 || range.to > doc.content.size) return null;
  const $from = doc.resolve(range.from);
  const block = $from.parent;
  if (!block.isTextblock) return null;
  const base = $from.start();
  if (range.to > base + block.content.size) return null;
  if (range.to - range.from === 1 && linkMatches($from.nodeAfter, matcher)) return { link: true };
  const text = textblockText(block);
  const sticky = new RegExp(matcher.re.source, matcher.re.flags.replace('g', '') + 'y');
  sticky.lastIndex = range.from - base;
  const m = sticky.exec(text);
  if (!m || m[0].length !== range.to - range.from || m[0].includes(SENTINEL)) return null;
  if (matcher.wholeWord && !isWholeWord(text, m.index, m.index + m[0].length)) return null;
  return { m, text };
}

/** First match at/after pos, wrapping around to the start of the document. */
function findFirstFrom(doc, matcher, pos, skip = null) {
  const after = findMatches(doc, matcher, { limit: 1, from: pos, skip });
  if (after.results.length) return after.results[0];
  const before = findMatches(doc, matcher, { limit: 1, from: 0, skip });
  return before.results[0] ?? null;
}

/** Replaces [from, to] by plain text, keeping the marks of the replaced text (allowed ones only). */
function replaceRange(tr, from, to, text) {
  if (!text) {
    if (to > from) tr.delete(from, to);
    return;
  }
  const $from = tr.doc.resolve(from);
  const marks = from === to ? $from.marks() : ($from.marksAcross(tr.doc.resolve(to)) || []);
  const allowed = $from.parent.type.allowedMarks(marks);
  tr.replaceWith(from, to, tr.doc.type.schema.text(text, allowed));
}

/**
 * Expands every collapsed `group` whose body (not its title) contains pos, and every collapsed divider
 * whose section contains pos. Returns true if changed.
 * The transaction is marked `carnetSilent` (view-state change, never dirties the tab) ONLY when it held
 * no step before: a transaction that already edits the document (e.g. replaceCurrent) must stay a
 * normal, dirtying edit.
 */
export function expandGroupsAround(tr, pos) {
  const { nodes } = tr.doc.type.schema;
  if (!nodes.group && !nodes.divider) return false;
  const pristine = tr.steps.length === 0;
  const $pos = tr.doc.resolve(Math.max(0, Math.min(pos, tr.doc.content.size)));
  let changed = false;
  for (let d = $pos.depth; d > 0; d -= 1) {
    const node = $pos.node(d);
    if (node.type.name === 'group' && node.attrs.collapsed && $pos.index(d) > 0) {
      tr.setNodeMarkup($pos.before(d), undefined, { ...node.attrs, collapsed: false });
      changed = true;
    }
  }
  // setNodeMarkup keeps every position: pos still designates the same place.
  if (expandDividersAround(tr, pos)) changed = true;
  if (changed && pristine) tr.setMeta('carnetSilent', true);
  return changed;
}

const foldedCache = new WeakMap(); // doc → ranges

/** Ranges hidden by collapsed groups, dividers and code blocks: [[from, to], …] in document order (may be nested). */
function foldedRanges(doc) {
  let ranges = foldedCache.get(doc);
  if (ranges) return ranges;
  ranges = [];
  const walk = (parent, start) => {
    let section = -1; // start of the section hidden by a collapsed divider
    const close = (end) => { if (section >= 0 && end > section) ranges.push([section, end]); section = -1; };
    parent.forEach((child, offset) => {
      const pos = start + offset;
      const end = pos + child.nodeSize;
      const { name } = child.type;
      if (name === 'divider') {
        close(pos);
        if (child.attrs.collapsed) section = end;
      } else if (name === 'codeBlock') {
        if (child.attrs.collapsed) ranges.push([pos, end]);
      } else if (name === 'group' && child.attrs.collapsed && child.childCount) {
        ranges.push([pos + 1 + child.firstChild.nodeSize, end]);
      } else if (!child.isTextblock && !child.isLeaf) {
        walk(child, pos + 1);
      }
    });
    close(start + parent.content.size);
  };
  walk(doc, 0);
  foldedCache.set(doc, ranges);
  return ranges;
}

/**
 * The results a search may stop on: all of them, or with « Déplier automatiquement pendant la recherche » off only
 * those outside collapsed elements.
 */
function reachable(doc, results) {
  const skip = foldedTest(doc);
  return skip ? results.filter((r) => !skip(r.from)) : results;
}

/** pos → true inside a collapsed element the search must not open; null when it may stop anywhere. */
function foldedTest(doc) {
  if (getSetting('searchUnfold') !== false) return null;
  const ranges = foldedRanges(doc);
  return ranges.length ? (pos) => ranges.some(([f, t]) => pos >= f && pos < t) : null;
}

/** True when there are results, all of them out of reach in collapsed elements. */
export function onlyFoldedResults(state) {
  const { results, capped, matcher } = getSearchState(state);
  if (!results.length || reachable(state.doc, results).length) return false;
  return !capped || !findMatches(state.doc, matcher, { limit: 1, from: results[results.length - 1].to, skip: foldedTest(state.doc) }).results.length;
}

/** Ranges (in the final document) touched by a transaction. */
function changedRanges(tr) {
  let ranges = [];
  for (const map of tr.mapping.maps) {
    ranges = ranges.map(([f, t]) => [map.map(f, -1), map.map(t, 1)]);
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => { ranges.push([newStart, newEnd]); });
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

/**
 * Incremental update of the results after a document change.
 * → { results, capped, dirty }
 * Only the textblocks touched by the transaction are searched again; the other results are mapped.
 * When the results were capped, the mapped results are only trusted up to the old last result (the
 * complete prefix), then the search resumes from there to refill the cap.
 * `dirty` lists the [from, to] ranges (in tr.doc) where results may differ from the mapped previous
 * ones (re-searched blocks, refilled tail); it is null when the whole document was searched again
 * (callers must then rebuild anything derived from the results).
 */
export function updateMatches(prevResults, prevCapped, tr, matcher, limit = SEARCH_LIMIT) {
  const doc = tr.doc;
  const full = () => ({ ...findMatches(doc, matcher, { limit }), dirty: null });
  if (prevCapped && !prevResults.length) return full();
  const size = doc.content.size;
  const blocks = []; // [start, end) of re-searched textblocks, sorted
  const seen = new Set();
  for (const [f, t] of changedRanges(tr)) {
    const from = Math.max(0, f - 1);
    const to = Math.min(size, t + 1);
    if (to <= from) continue;
    doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isTextblock) return true;
      if (!seen.has(pos)) { seen.add(pos); blocks.push([pos, pos + node.nodeSize, node]); }
      return false;
    });
  }
  blocks.sort((a, b) => a[0] - b[0]);
  const blockAt = (p) => {
    let lo = 0;
    let hi = blocks.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (p < blocks[mid][0]) hi = mid - 1;
      else if (p >= blocks[mid][1]) lo = mid + 1;
      else return blocks[mid];
    }
    return null;
  };
  // Capped: every match before the old last result was a result, so the new results are complete up
  // to its mapped end (or to the end of its block when that block was searched again).
  let boundary = Infinity;
  if (prevCapped) {
    boundary = tr.mapping.map(prevResults[prevResults.length - 1].to, -1);
    const blk = blockAt(boundary);
    if (blk) boundary = blk[1];
  }
  const out = [];
  for (const r of prevResults) {
    const a = tr.mapping.mapResult(r.from, 1);
    const b = tr.mapping.mapResult(r.to, -1);
    if (a.pos >= b.pos || b.pos - a.pos !== r.to - r.from) continue;
    if (blockAt(a.pos)) continue;
    out.push({ from: a.pos, to: b.pos });
  }
  for (const [pos, , node] of blocks) {
    if (!node.content.size) continue;
    const base = pos + 1;
    let stop = false;
    forEachBlockMatch(node, matcher, 0, (m, s, e) => {
      out.push({ from: base + s, to: base + e });
      if (out.length > limit * 2 + 1) { stop = true; return false; }
      return true;
    });
    if (stop) return full();
  }
  out.sort((x, y) => x.from - y.from);
  const dirty = blocks.map(([s, e]) => [s, e]);
  let results = out;
  let capped = false;
  if (prevCapped) {
    const n = lowerBound(out, boundary); // results starting before the boundary (complete prefix)
    if (n > limit) {
      results = out.slice(0, limit);
      capped = true;
      dirty.push([Math.min(boundary, out[limit].from), size]);
    } else {
      const more = findMatches(doc, matcher, { limit: limit - n, from: boundary });
      results = n === out.length && !more.results.length ? out : out.slice(0, n).concat(more.results);
      capped = more.capped;
      dirty.push([Math.min(boundary, size), size]);
    }
  } else if (out.length > limit) {
    results = out.slice(0, limit);
    capped = true;
    dirty.push([out[limit].from, size]);
  }
  return { results, capped, dirty };
}

const matchDeco = (r) => Decoration.inline(r.from, r.to, { class: 'search-match' });

function buildDecorations(doc, results) {
  return results.length ? DecorationSet.create(doc, results.map(matchDeco)) : DecorationSet.empty;
}

/** Above this number of dirty ranges, rebuilding the highlight set is cheaper than patching it. */
const DECO_PATCH_MAX_RANGES = 2000;

/**
 * Highlights after a document change: the previous set is mapped through the transaction and only
 * the dirty ranges are patched, so unchanged parts keep their DecorationSet identity (the view then
 * skips them instead of re-diffing thousands of decorations on every keystroke; DecorationSet.create
 * over a big document is itself very slow).
 */
function updateDecorations(prevDeco, tr, update) {
  const { results, dirty } = update;
  if (!results.length) return DecorationSet.empty;
  if (!dirty || dirty.length > DECO_PATCH_MAX_RANGES || !prevDeco) return buildDecorations(tr.doc, results);
  let deco = prevDeco.map(tr.mapping, tr.doc);
  if (!dirty.length) return deco;
  const ranges = [];
  for (const r of dirty.slice().sort((x, y) => x[0] - y[0])) {
    const last = ranges[ranges.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else ranges.push([r[0], r[1]]);
  }
  const stale = [];
  const fresh = [];
  // Same "touching" test as DecorationSet.find (from <= end && to >= start), so that what is removed
  // and what is added back cover exactly the same results.
  for (const [start, end] of ranges) {
    for (const d of deco.find(start, end)) stale.push(d);
    let i = lowerBound(results, start);
    if (i > 0 && results[i - 1].to >= start) i -= 1;
    for (; i < results.length && results[i].from <= end; i += 1) fresh.push(matchDeco(results[i]));
  }
  if (stale.length) deco = deco.remove(stale);
  if (fresh.length) deco = deco.add(tr.doc, fresh);
  return deco;
}

/** Collects every replacement for replaceAll. → [{ from, to, text }] in document order */
export function collectReplacements(doc, matcher, template) {
  const edits = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (!node.content.size) return false;
    const base = pos + 1;
    const text = textblockText(node);
    forEachMatch(text, matcher, 0, (m, s, e) => {
      edits.push({ from: base + s, to: base + e, text: matcher.regex ? expandReplacement(template, m, text) : template });
      return true;
    });
    return false;
  });
  return edits;
}

/** Maps a position of the old document through sorted, non-overlapping, non-empty text edits. */
function mapThroughEdits(edits, pos, assoc = 1) {
  let delta = 0;
  for (const ed of edits) {
    if (ed.to <= pos) { delta += ed.text.length - (ed.to - ed.from); continue; }
    if (ed.from >= pos) break;
    return ed.from + delta + (assoc > 0 ? ed.text.length : 0);
  }
  return pos + delta;
}

/** Builds the new content of one textblock with its edits applied (edits sorted, inside the block). */
function rebuildTextblock(node, base, edits, schema) {
  const parts = [];
  let cursor = 0;
  for (const ed of edits) {
    const a = ed.from - base;
    const b = ed.to - base;
    if (a > cursor) parts.push(node.content.cut(cursor, a));
    if (ed.text) {
      const $from = node.resolve(a);
      const marks = a === b ? $from.marks() : ($from.marksAcross(node.resolve(b)) || []);
      parts.push(Fragment.from(schema.text(ed.text, node.type.allowedMarks(marks))));
    }
    cursor = b;
  }
  if (cursor < node.content.size) parts.push(node.content.cut(cursor));
  let content = Fragment.empty;
  for (const p of parts) content = content.append(p);
  return node.copy(content);
}

/**
 * Applies many edits as ONE step: rebuilds only the nodes containing edits and replaces the range of
 * top-level children from the first to the last changed one. Keeps the selection mapped.
 */
function bulkReplace(tr, edits) {
  const doc = tr.doc;
  const schema = doc.type.schema;
  const byBlock = new Map();
  for (const ed of edits) {
    const base = doc.resolve(ed.from).start();
    let list = byBlock.get(base);
    if (!list) { list = []; byBlock.set(base, list); }
    list.push(ed);
  }
  const starts = [...byBlock.keys()].sort((a, b) => a - b);
  const hasEditIn = (from, to) => {
    const i = lowerBoundNum(starts, from);
    return i < starts.length && starts[i] < to;
  };
  const rebuild = (node, contentStart) => {
    if (node.isTextblock) {
      const list = byBlock.get(contentStart);
      return list ? rebuildTextblock(node, contentStart, list, schema) : node;
    }
    let changed = false;
    const children = [];
    node.forEach((child, offset) => {
      const childPos = contentStart + offset;
      if (!child.isLeaf && hasEditIn(childPos, childPos + child.nodeSize)) {
        const nc = rebuild(child, childPos + 1);
        if (nc !== child) changed = true;
        children.push(nc);
      } else children.push(child);
    });
    return changed ? node.copy(Fragment.fromArray(children)) : node;
  };
  let first = -1;
  let last = -1;
  const newTop = [];
  doc.forEach((child, offset, i) => {
    if (!child.isLeaf && hasEditIn(offset, offset + child.nodeSize)) {
      const nc = rebuild(child, offset + 1);
      if (nc !== child) { if (first < 0) first = i; last = i; }
      newTop.push(nc);
    } else newTop.push(child);
  });
  if (first < 0) return;
  let fromPos = 0;
  for (let i = 0; i < first; i += 1) fromPos += doc.child(i).nodeSize;
  let toPos = fromPos;
  for (let i = first; i <= last; i += 1) toPos += doc.child(i).nodeSize;
  const sel = tr.selection;
  tr.replaceWith(fromPos, toPos, Fragment.fromArray(newTop.slice(first, last + 1)));
  try {
    if (sel instanceof TextSelection) {
      const anchor = mapThroughEdits(edits, sel.anchor, sel.anchor <= sel.head ? -1 : 1);
      const head = mapThroughEdits(edits, sel.head, sel.anchor <= sel.head ? 1 : -1);
      tr.setSelection(TextSelection.between(tr.doc.resolve(anchor), tr.doc.resolve(head)));
    } else {
      tr.setSelection(Selection.near(tr.doc.resolve(Math.min(mapThroughEdits(edits, sel.from), tr.doc.content.size))));
    }
  } catch {
    /* keep PM's own mapping */
  }
}

function lowerBoundNum(arr, v) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < v) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** Applies the replacements (document order) to tr. */
export function applyReplacements(tr, edits) {
  if (edits.length > BULK_REPLACE_THRESHOLD) { bulkReplace(tr, edits); return; }
  for (let i = edits.length - 1; i >= 0; i -= 1) replaceRange(tr, edits[i].from, edits[i].to, edits[i].text);
}

// ---------------------------------------------------------------------------------------------
// Plugin state
// ---------------------------------------------------------------------------------------------

const EMPTY_QUERY = normalizeQuery({});

function emptyState(query = EMPTY_QUERY) {
  return {
    query, matcher: null, error: null, results: [], capped: false, index: -1, current: null, scrollSeq: 0,
    deco: DecorationSet.empty,
  };
}

/**
 * Plugin state of an EditorState:
 * { query, matcher, error, results, capped, index, current: {from,to}|null, scrollSeq, deco }.
 * `deco` is the DecorationSet highlighting `results` (kept in sync incrementally).
 * `current` is usually results[index]; past the cap it can be a match outside `results` (index -1).
 */
export function getSearchState(state) {
  return searchPluginKey.getState(state) ?? emptyState();
}

/** Current match for a selection: an exact result, or (past the cap) a verified match. */
function resolveCurrent(ps, doc, selection) {
  const { from, to } = selection;
  const exact = indexOfRange(ps.results, from, to);
  if (exact >= 0) return { index: exact, current: ps.results[exact] };
  const last = ps.results[ps.results.length - 1];
  if (ps.capped && last && from > last.from && to > from && execAt(doc, ps.matcher, { from, to })) {
    return { index: -1, current: { from, to } };
  }
  const index = indexAtOrAfter(ps.results, from);
  return { index, current: index >= 0 ? ps.results[index] : null };
}

export function applySearchTransaction(prev, tr, newState) {
  const meta = tr.getMeta(searchPluginKey);
  if (meta?.type === 'clear') {
    return { ...emptyState({ ...prev.query, term: '' }), scrollSeq: prev.scrollSeq };
  }
  if (meta?.type === 'set') {
    const fresh = meta.doc === newState.doc;
    const { results, capped } = fresh ? meta : findMatches(newState.doc, meta.matcher);
    const index = fresh ? meta.index : indexAtOrAfter(results, meta.anchor ?? newState.selection.from);
    return {
      query: meta.query, matcher: meta.matcher, error: meta.error, results, capped, index,
      current: index >= 0 ? results[index] : null,
      scrollSeq: prev.scrollSeq + (meta.scroll && index >= 0 ? 1 : 0),
      deco: buildDecorations(newState.doc, results),
    };
  }
  let next = prev;
  if (tr.docChanged && prev.matcher) {
    const update = updateMatches(prev.results, prev.capped, tr, prev.matcher);
    const { results, capped } = update;
    const deco = updateDecorations(prev.deco, tr, update);
    let index = -1;
    let current = null;
    if (prev.current) {
      if (prev.index >= 0 || !capped) {
        index = results.length ? indexAtOrAfter(results, tr.mapping.map(prev.current.from, -1)) : -1;
        current = index >= 0 ? results[index] : null;
      } else {
        const a = tr.mapping.mapResult(prev.current.from, 1);
        const b = tr.mapping.mapResult(prev.current.to, -1);
        const range = { from: a.pos, to: b.pos };
        current = b.pos > a.pos && execAt(tr.doc, prev.matcher, range) ? range : null;
      }
    }
    next = { ...prev, results, capped, index, current, deco };
  }
  if (meta?.type === 'sync' && next.matcher) {
    const { index, current } = resolveCurrent(next, newState.doc, newState.selection);
    next = { ...next, index, current, scrollSeq: next.scrollSeq + (meta.scroll && current ? 1 : 0) };
  }
  return next;
}

// ---------------------------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------------------------

function defaultScrollMargin() {
  const fb = typeof document !== 'undefined' ? document.getElementById('findbar') : null;
  if (fb && !fb.hidden) {
    const r = fb.getBoundingClientRect();
    if (r.height) return { top: r.height + 16, bottom: 24 };
  }
  return { top: 24, bottom: 24 };
}

function isScrollable(el) {
  const st = getComputedStyle(el);
  const y = /(auto|scroll|overlay)/.test(st.overflowY) && el.scrollHeight > el.clientHeight;
  const x = /(auto|scroll|overlay)/.test(st.overflowX) && el.scrollWidth > el.clientWidth;
  return x || y;
}

/** Scrolls the nearest scrollable ancestors so that [from, to] is visible (works without focus). */
export function scrollRangeIntoView(view, from, to, margin = defaultScrollMargin()) {
  let start;
  let end;
  try {
    start = view.coordsAtPos(from, 1);
    end = view.coordsAtPos(to, -1);
  } catch {
    return;
  }
  const rect = {
    top: Math.min(start.top, end.top), bottom: Math.max(start.bottom, end.bottom),
    left: Math.min(start.left, end.left), right: Math.max(start.right, end.right),
  };
  if (!rect.top && !rect.bottom && !rect.left) return; // not rendered (display: none)
  for (let el = view.dom.parentElement; el && el !== document.documentElement; el = el.parentElement) {
    if (!isScrollable(el)) continue;
    const box = el.getBoundingClientRect();
    let dy = 0;
    if (rect.top < box.top + margin.top || rect.bottom > box.bottom - margin.bottom) {
      dy = rect.top - (box.top + Math.max(margin.top, box.height / 3));
    }
    let dx = 0;
    if (rect.left < box.left + 16 || rect.right > box.right - 16) {
      dx = rect.left - (box.left + box.width / 2);
      if (rect.left - dx < box.left) dx = rect.left - box.left - 16;
    }
    if (dy || dx) {
      const beforeTop = el.scrollTop;
      const beforeLeft = el.scrollLeft;
      el.scrollTop += dy;
      el.scrollLeft += dx;
      const movedY = el.scrollTop - beforeTop;
      const movedX = el.scrollLeft - beforeLeft;
      rect.top -= movedY; rect.bottom -= movedY; rect.left -= movedX; rect.right -= movedX;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------------------------

function selectMatch(tr, r) {
  expandGroupsAround(tr, r.from);
  tr.setSelection(TextSelection.create(tr.doc, r.from, r.to));
  tr.scrollIntoView();
}

/** Last match starting in [start, pos) — used past the result cap. */
function lastMatchBefore(doc, matcher, start, pos, skip = null) {
  let found = null;
  const end = Math.min(pos, doc.content.size);
  if (end <= start) return null;
  doc.nodesBetween(start, end, (node, p) => {
    if (skip?.(p)) return false;
    if (!node.isTextblock) return true;
    if (!node.content.size) return false;
    const base = p + 1;
    forEachBlockMatch(node, matcher, start - base, (m, s, e) => {
      if (base + s >= pos) return false;
      found = { from: base + s, to: base + e };
      return true;
    });
    return false;
  });
  return found;
}

function liveResults(editor, tr) {
  const ps = getSearchState(editor.state);
  if (!ps.matcher || !tr.docChanged) return { ps, results: ps.results, capped: ps.capped };
  const { results, capped } = findMatches(tr.doc, ps.matcher);
  return { ps, results, capped };
}

/** Match to move to from the selection of tr (dir 1 = next, -1 = previous), wrapping around. */
function navigationTarget(editor, tr, dir) {
  const live = liveResults(editor, tr);
  const { ps } = live;
  const doc = tr.doc;
  const results = ps.matcher ? reachable(doc, live.results) : [];
  const { capped } = live;
  if (!results.length && !capped) return null;
  const skip = foldedTest(doc);
  const capEnd = live.results[live.results.length - 1]; // past it, matches are searched on demand
  const { from, to } = tr.selection;
  const n = results.length;
  const last = results[n - 1];
  const exact = indexOfRange(results, from, to);
  if (dir > 0) {
    if (exact >= 0 && exact < n - 1) return results[exact + 1];
    if (exact < 0 && last && from <= last.from) return results[lowerBound(results, from)];
    if (capped) {
      const selIsMatch = exact >= 0 || (to > from && !!execAt(doc, ps.matcher, { from, to }));
      const after = findMatches(doc, ps.matcher, { limit: 1, from: selIsMatch ? to : from, skip }).results[0];
      if (after) return after;
    }
    return results[0] ?? findFirstFrom(doc, ps.matcher, 0, skip);
  }
  const i = lowerBound(results, from) - 1;
  if (capped && from > capEnd.from) {
    const before = lastMatchBefore(doc, ps.matcher, capEnd.to, from, skip);
    if (before) return before;
  }
  if (i >= 0) return results[i];
  if (capped) return lastMatchBefore(doc, ps.matcher, capEnd.to, doc.content.size + 1, skip) ?? last ?? null;
  return last;
}

function navigate(editor, tr, dispatch, dir) {
  const target = navigationTarget(editor, tr, dir);
  if (!target) return false;
  if (dispatch) {
    selectMatch(tr, target);
    tr.setMeta(searchPluginKey, { type: 'sync', scroll: true });
    tr.setMeta('addToHistory', false);
  }
  return true;
}

export const Search = Extension.create({
  name: 'search',

  addOptions() {
    return {
      /** () => ({ top, bottom }) px kept free when scrolling a match into view */
      getScrollMargin: defaultScrollMargin,
    };
  },

  addStorage() {
    return {
      term: '',
      caseSensitive: false,
      wholeWord: false,
      regex: false,
      results: [],
      index: -1,
      current: null,
      error: null,
      capped: false,
      lastReplaceCount: 0,
    };
  },

  addCommands() {
    const ext = this;
    return {
      /**
       * setSearch({ term?, caseSensitive?, wholeWord?, regex?, from?, select?, scroll? })
       * Missing query fields keep their previous value. The current match is the first one at/after
       * `from` (default: selection start). `select: true` also selects it; `scroll` (default true)
       * scrolls it into view.
       */
      setSearch: (opts = {}) => ({ editor, tr, dispatch }) => {
        const prev = getSearchState(editor.state);
        const patch = {};
        for (const k of ['term', 'caseSensitive', 'wholeWord', 'regex']) if (opts[k] !== undefined) patch[k] = opts[k];
        const { query, matcher, error } = compileQuery({ ...prev.query, ...patch });
        if (!dispatch) return true;
        const { results, capped } = matcher ? findMatches(tr.doc, matcher) : { results: [], capped: false };
        const anchor = Math.max(0, Math.min(Number.isFinite(opts.from) ? opts.from : tr.selection.from, tr.doc.content.size));
        const stops = reachable(tr.doc, results);
        const index = stops === results ? indexAtOrAfter(results, anchor)
          : results.indexOf(stops[indexAtOrAfter(stops, anchor)]);
        if (opts.select && index >= 0) selectMatch(tr, results[index]);
        tr.setMeta(searchPluginKey, {
          type: 'set', query, matcher, error, results, capped, index, anchor, doc: tr.doc,
          scroll: opts.scroll !== false,
        });
        tr.setMeta('addToHistory', false);
        return true;
      },

      findNext: () => ({ editor, tr, dispatch }) => navigate(editor, tr, dispatch, 1),

      findPrevious: () => ({ editor, tr, dispatch }) => navigate(editor, tr, dispatch, -1),

      /** Replaces the current match (the selected one if the selection is a match) and selects the next. */
      replaceCurrent: (text = '') => ({ editor, tr, dispatch }) => {
        if (!editor.isEditable) return false;
        const { ps, results } = liveResults(editor, tr);
        if (!ps.matcher) return false;
        const { from, to } = tr.selection;
        let r = null;
        let hit = to > from ? execAt(tr.doc, ps.matcher, { from, to }) : null;
        if (hit) r = { from, to };
        else {
          r = tr.docChanged ? results[indexAtOrAfter(results, from)] : ps.current;
          hit = r ? execAt(tr.doc, ps.matcher, r) : null;
        }
        if (!r || !hit || !reachable(tr.doc, [r]).length) return false;
        if (hit.link) { // the text of a link is not replaced: on to the next match
          tr.setSelection(TextSelection.create(tr.doc, r.from, r.to));
          return navigate(editor, tr, dispatch, 1);
        }
        const replacement = ps.matcher.regex ? expandReplacement(String(text), hit.m, hit.text) : String(text);
        if (!dispatch) return true;
        replaceRange(tr, r.from, r.to, replacement);
        const end = r.from + replacement.length;
        const next = findFirstFrom(tr.doc, ps.matcher, end, foldedTest(tr.doc));
        if (next) selectMatch(tr, next);
        else tr.setSelection(TextSelection.create(tr.doc, end)).scrollIntoView();
        tr.setMeta(searchPluginKey, { type: 'sync', scroll: !!next });
        ext.storage.lastReplaceCount = 1;
        return true;
      },

      /** Replaces every match in one transaction (one undo step). Count in storage.lastReplaceCount. */
      replaceAll: (text = '') => ({ editor, tr, dispatch }) => {
        if (!editor.isEditable) return false;
        const ps = getSearchState(editor.state);
        if (!ps.matcher) { if (dispatch) ext.storage.lastReplaceCount = 0; return false; }
        const edits = collectReplacements(tr.doc, ps.matcher, String(text));
        if (!dispatch) return edits.length > 0;
        ext.storage.lastReplaceCount = edits.length;
        if (!edits.length) return false;
        applyReplacements(tr, edits);
        tr.setMeta(searchPluginKey, { type: 'sync' });
        return true;
      },

      /** Removes the term, the results and the decorations (options are kept). */
      clearSearch: () => ({ tr, dispatch }) => {
        if (dispatch) {
          tr.setMeta(searchPluginKey, { type: 'clear' });
          tr.setMeta('addToHistory', false);
        }
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    const storage = this.storage;
    const options = this.options;

    const syncStorage = (state) => {
      const ps = getSearchState(state);
      storage.term = ps.query.term;
      storage.caseSensitive = ps.query.caseSensitive;
      storage.wholeWord = ps.query.wholeWord;
      storage.regex = ps.query.regex;
      storage.results = ps.results;
      storage.index = ps.index;
      storage.current = ps.current;
      storage.error = ps.error;
      storage.capped = ps.capped;
    };

    const main = new Plugin({
      key: searchPluginKey,
      state: {
        init: () => emptyState(),
        apply: (tr, prev, _old, newState) => applySearchTransaction(prev, tr, newState),
      },
      props: {
        decorations(state) {
          const ps = searchPluginKey.getState(state);
          return ps && ps.results.length ? ps.deco : DecorationSet.empty;
        },
      },
      view(view) {
        syncStorage(view.state);
        let lastSeq = getSearchState(view.state).scrollSeq;
        return {
          update(v) {
            syncStorage(v.state);
            const ps = getSearchState(v.state);
            if (ps.scrollSeq !== lastSeq) {
              lastSeq = ps.scrollSeq;
              if (ps.current) {
                const margin = typeof options.getScrollMargin === 'function' ? options.getScrollMargin() : null;
                scrollRangeIntoView(v, ps.current.from, ps.current.to, margin || defaultScrollMargin());
              }
            }
          },
        };
      },
    });

    const current = new Plugin({
      key: currentPluginKey,
      props: {
        decorations(state) {
          const r = searchPluginKey.getState(state)?.current;
          if (!r || r.to > state.doc.content.size) return DecorationSet.empty;
          return DecorationSet.create(state.doc, [
            Decoration.inline(r.from, r.to, { class: 'search-match-current' }),
          ]);
        },
      },
    });

    return [main, current];
  },
});

export default Search;
