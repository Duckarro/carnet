// Divider node — a titled horizontal rule used to split long documents ("── Titre ──────").
// It is a TEXTBLOCK (content `text*`, no marks): its text IS the title, so it is edited like any line.
//
// Collapsible sections: attr `collapsed` (saved in the document). A collapsed divider hides its SECTION:
// the following sibling blocks (same parent) up to the next divider sibling or the end of that parent.
// Hiding is purely visual (node decorations `divider-hidden`); toggling stays out of the undo history.
// When the selection lands inside a hidden section (search, undo, go to line, Ctrl+End…) the divider is
// expanded automatically; arrow keys jump over hidden sections.
import { Node, Extension, InputRule, mergeAttributes } from '@tiptap/core';
import { Fragment, Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey, NodeSelection, Selection, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { closeHistory } from '@tiptap/pm/history';
import { icon } from '../../ui/icons.js';
import { pickColor } from '../../ui/colorPicker.js';
import { blockClipboardItems } from './clipboard.js';
import { tableDepth } from './tableSelection.js';
import { t, tp, onLanguageChange } from '../../i18n.js';
import { tc } from '../../app/util.js';

export const DIVIDER_SHORTCUT = 'Mod-Alt-d';
export const DIVIDER_PLACEHOLDER = 'Titre du séparateur';
export const dividerPluginKey = new PluginKey('carnetDivider');
export const dividerSectionsKey = new PluginKey('carnetDividerSections');

// ---------------------------------------------------------------------------------------------
// Line style: attrs `color` (null = theme line color, or '#rrggbb'), `thickness` (1–4, CSS px at
// zoom 100 %), `lineStyle` ('straight' | 'dotted' | 'wave'). Saved in the document; values read from a
// file are never trusted: every reader goes through the normalizers below (invalid → default).

export const DIVIDER_THICKNESSES = Object.freeze([1, 2, 3, 4]);
export const DIVIDER_LINE_STYLES = Object.freeze(['straight', 'dotted', 'wave']);
export const DIVIDER_DEFAULT_STYLE = Object.freeze({ color: null, thickness: 1, lineStyle: 'straight' });
/** Preset colors of the context menu: mid-tone hues readable on both the light and the dark theme. */
export const DIVIDER_COLORS = Object.freeze([
  { id: 'red', label: 'Rouge', value: '#e74856' },
  { id: 'orange', label: 'Orange', value: '#f7630c' },
  { id: 'yellow', label: 'Jaune', value: '#e8a202' },
  { id: 'green', label: 'Vert', value: '#2ea043' },
  { id: 'teal', label: 'Bleu-vert', value: '#00a3a3' },
  { id: 'blue', label: 'Bleu', value: '#2b88d8' },
  { id: 'purple', label: 'Violet', value: '#8764b8' },
  { id: 'pink', label: 'Rose', value: '#e3008c' },
  { id: 'gray', label: 'Gris', value: '#8a8886' },
]);
const THICKNESS_LABELS = { 1: 'Fine', 2: 'Moyenne', 3: 'Épaisse', 4: 'Très épaisse' };
const LINE_STYLE_LABELS = { straight: 'Droite', dotted: 'Pointillés', wave: 'Vague' };

/** '#rrggbb' (lowercase; '#rgb' is expanded) or null for anything else. */
export function normalizeDividerColor(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  if (/^#[0-9a-f]{3}$/.test(v)) return `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
  return null;
}

/** 1–4, else the default (1). Accepts numbers and numeric strings ("2", from HTML). */
export function normalizeDividerThickness(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return DIVIDER_THICKNESSES.includes(n) ? n : DIVIDER_DEFAULT_STYLE.thickness;
}

export function normalizeDividerLineStyle(value) {
  return DIVIDER_LINE_STYLES.includes(value) ? value : DIVIDER_DEFAULT_STYLE.lineStyle;
}

/** Normalized line style of a divider node: { color, thickness, lineStyle }. */
export function dividerStyleOf(node) {
  const a = node?.attrs || {};
  return {
    color: normalizeDividerColor(a.color),
    thickness: normalizeDividerThickness(a.thickness),
    lineStyle: normalizeDividerLineStyle(a.lineStyle),
  };
}

/**
 * Attribute patch from a partial style; keys that are absent or invalid are left out (null / '' color =
 * back to the theme color).
 */
function stylePatch(style) {
  const patch = {};
  if (!style || typeof style !== 'object') return patch;
  if ('color' in style) {
    if (style.color == null || style.color === '') patch.color = null;
    else {
      const c = normalizeDividerColor(style.color);
      if (c) patch.color = c;
    }
  }
  if ('thickness' in style) {
    const n = typeof style.thickness === 'string' ? Number(style.thickness) : style.thickness;
    if (DIVIDER_THICKNESSES.includes(n)) patch.thickness = n;
  }
  if ('lineStyle' in style && DIVIDER_LINE_STYLES.includes(style.lineStyle)) patch.lineStyle = style.lineStyle;
  return patch;
}

/** Dividers of the selection: a selected divider node, the one holding the caret, or every one in the range. */
function dividersInSelection(selection, doc) {
  if (selection instanceof NodeSelection) {
    return isDivider(selection.node) ? [{ pos: selection.from, node: selection.node }] : [];
  }
  const { $from, from, to } = selection;
  if (selection.empty) {
    return isDivider($from.parent) && $from.depth > 0 ? [{ pos: $from.before(), node: $from.parent }] : [];
  }
  const out = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (isDivider(node)) { out.push({ pos, node }); return false; }
    return !node.isTextblock;
  });
  return out;
}

/**
 * Applies a partial line style ({ color?, thickness?, lineStyle? }) to the divider at `pos`, or (no pos)
 * to the dividers of the selection. A normal, undoable document change.
 */
export function setDividerStyleTr(tr, style, pos, dispatch = true) {
  let targets;
  if (typeof pos === 'number') {
    const node = pos >= 0 && pos < tr.doc.content.size ? tr.doc.nodeAt(pos) : null;
    targets = isDivider(node) ? [{ pos, node }] : [];
  } else {
    targets = dividersInSelection(tr.selection, tr.doc);
  }
  const patch = stylePatch(style);
  if (!targets.length || !Object.keys(patch).length) return false;
  if (!dispatch) return true;
  closeHistory(tr); // its own undo step, even right after another change
  for (const { pos: p, node } of targets) {
    const current = dividerStyleOf(node);
    const next = { ...current, ...patch };
    const same = next.color === node.attrs.color && next.thickness === node.attrs.thickness
      && next.lineStyle === node.attrs.lineStyle;
    if (!same) tr.setNodeMarkup(p, undefined, { ...node.attrs, ...next });
  }
  return true;
}

/**
 * Removes the divider at `pos` (or the one holding the caret) and only it: its title goes, its section
 * stays (it joins the previous section — which is expanded first if it was collapsed, so nothing gets
 * hidden by surprise). A divider that is the only block of a container becomes an empty paragraph.
 */
export function removeDividerTr(tr, pos, dispatch = true) {
  let found;
  if (typeof pos === 'number') {
    const node = pos >= 0 && pos < tr.doc.content.size ? tr.doc.nodeAt(pos) : null;
    found = isDivider(node) ? { pos, node } : null;
  } else {
    found = dividersInSelection(tr.selection, tr.doc)[0] || null;
  }
  if (!found) return false;
  const { node } = found;
  const at = found.pos;
  const $pos = tr.doc.resolve(at);
  const parent = $pos.parent;
  const index = $pos.index();
  const paragraph = tr.doc.type.schema.nodes.paragraph;
  const canDelete = parent.canReplace(index, index + 1, Fragment.empty);
  if (!canDelete && !parent.canReplaceWith(index, index + 1, paragraph)) return false;
  if (!dispatch) return true;
  closeHistory(tr);
  if (!sectionEmpty(parent, index)) {
    let off = 0;
    let prev = null;
    for (let i = 0; i < index; i++) {
      const c = parent.child(i);
      if (isDivider(c)) prev = { pos: $pos.start() + off, node: c };
      off += c.nodeSize;
    }
    if (prev && prev.node.attrs.collapsed) tr.setNodeMarkup(prev.pos, undefined, { ...prev.node.attrs, collapsed: false });
  }
  const selFrom = tr.selection.from;
  const selTo = tr.selection.to;
  const wasInside = selFrom < at + node.nodeSize && selTo > at;
  if (canDelete) tr.delete(at, at + node.nodeSize);
  else tr.replaceWith(at, at + node.nodeSize, paragraph.create());
  if (wasInside || !canDelete) {
    const p = Math.min(at + (canDelete ? 0 : 1), tr.doc.content.size);
    tr.setSelection(Selection.near(tr.doc.resolve(p), 1));
  }
  tr.scrollIntoView();
  return true;
}

// "--- " / "=== " typed at the start of an otherwise text-only paragraph.
const TYPED_RULE = /^(?:---|===)\s$/;
// "---", "=== Titre", "--- Titre ---" followed by Enter (input rules receive "\n" for Enter).
const ENTER_RULE = /^[ \t]*(?:-{3,}|={3,})(?:[ \t]+(.*?))?[ \t]*\n$/;

export function cleanDividerTitle(title) {
  return String(title ?? '').replace(/[\r\n\t]+/g, ' ').trim();
}

function onlyText(node) {
  for (let i = 0; i < node.childCount; i++) if (!node.child(i).isText) return false;
  return true;
}

/**
 * Inserts a divider after the block holding the selection (or replaces the current empty paragraph)
 * followed by a new empty paragraph. Caret: in that paragraph, or at the end of the title when
 * `focusTitle` is true.
 * @returns {boolean}
 */
export function insertDividerTr(tr, { title = '', focusTitle = false } = {}, dispatch = true) {
  const { schema } = tr.doc.type;
  const dividerType = schema.nodes.divider;
  const paragraph = schema.nodes.paragraph;
  const text = cleanDividerTitle(title);
  const divider = dividerType.create(null, text ? schema.text(text) : null);
  const pair = Fragment.fromArray([divider, paragraph.create()]);
  const { $from, $to } = tr.selection;
  const table = tableDepth($to); // a cell holds no divider, at any depth: it goes after the table

  // 1) Caret in an empty paragraph → replace it.
  if (!table && tr.selection.empty && $from.parent.type === paragraph && $from.parent.content.size === 0 && $from.depth > 0) {
    const depth = $from.depth;
    const parent = $from.node(depth - 1);
    const index = $from.index(depth - 1);
    if (parent.canReplace(index, index + 1, pair)) {
      if (!dispatch) return true;
      const pos = $from.before(depth);
      tr.replaceWith(pos, $from.after(depth), pair);
      const caret = focusTitle ? pos + 1 + text.length : pos + divider.nodeSize + 1;
      tr.setSelection(TextSelection.create(tr.doc, caret));
      tr.scrollIntoView();
      return true;
    }
  }

  // 2) After the block holding the end of the selection, at the deepest level that accepts it.
  const candidates = [];
  if (!table && !$to.parent.isTextblock) candidates.push({ parent: $to.parent, index: $to.index(), pos: $to.pos });
  for (let d = table || $to.depth; d >= 1; d--) {
    candidates.push({ parent: $to.node(d - 1), index: $to.index(d - 1) + 1, pos: $to.after(d) });
  }
  for (const { parent, index, pos } of candidates) {
    const withPara = parent.canReplace(index, index, pair);
    if (!withPara && !parent.canReplaceWith(index, index, dividerType)) continue;
    if (!dispatch) return true;
    tr.insert(pos, withPara ? pair : divider);
    const caret = focusTitle || !withPara ? pos + 1 + text.length : pos + divider.nodeSize + 1;
    tr.setSelection(TextSelection.create(tr.doc, caret));
    tr.scrollIntoView();
    return true;
  }
  return false;
}

/** Enter (or Shift/Mod-Enter) inside a divider: never split it, open a new line instead. */
export function dividerEnterTr(tr, dispatch = true) {
  const { schema } = tr.doc.type;
  const dividerType = schema.nodes.divider;
  const paragraph = schema.nodes.paragraph;
  const sel = tr.selection;
  if (sel.$from.parent.type !== dividerType || sel.$to.parent !== sel.$from.parent) return false;
  if (!dispatch) return true;
  if (!sel.empty) tr.deleteSelection();
  const $pos = tr.selection.$from;
  const depth = $pos.depth;
  const parent = $pos.node(depth - 1);
  const index = $pos.index(depth - 1);
  const title = $pos.parent;
  // Caret at the start of a titled divider → open a line above (like Enter at the start of a heading).
  if ($pos.parentOffset === 0 && title.content.size > 0 && parent.canReplaceWith(index, index, paragraph)) {
    tr.insert($pos.before(depth), paragraph.create());
    tr.scrollIntoView();
    return true;
  }
  if (!parent.canReplaceWith(index + 1, index + 1, paragraph)) return true; // swallow: never split
  const pos = $pos.after(depth);
  tr.insert(pos, paragraph.create());
  tr.setSelection(TextSelection.create(tr.doc, pos + 1));
  tr.scrollIntoView();
  return true;
}

// ---------------------------------------------------------------------------------------------
// Collapsible sections

const isDivider = (node) => !!node && node.type.name === 'divider';

/** End of the divider title (caret position) for the divider at `pos`. */
const titleEndOf = (pos, node) => pos + node.nodeSize - 1;

/**
 * Collapsed dividers whose hidden section contains `$pos` (outermost first). Direct scan of the
 * ancestors' siblings (no plugin state needed: works on any doc, e.g. inside a transaction).
 * Positions between blocks count as hidden only when strictly inside a section (not right after the
 * divider, not right before the next divider / the end of the parent).
 * @returns {{pos: number, node: import('@tiptap/pm/model').Node, depth: number}[]} depth = divider depth
 */
export function collapsedDividersAt($pos) {
  const out = [];
  const maxD = $pos.parent.inlineContent ? $pos.depth - 1 : $pos.depth;
  for (let d = 0; d <= maxD; d++) {
    const parent = $pos.node(d);
    const index = $pos.index(d);
    const inside = d < $pos.depth;
    if (inside) {
      if (isDivider(parent.child(index))) continue; // a divider title starts a new (visible) section
    } else if (index >= parent.childCount || isDivider(parent.child(index))) {
      continue; // end of the section
    }
    let off = 0;
    let found = -1;
    let foundOff = 0;
    for (let i = 0; i < index; i++) {
      const c = parent.child(i);
      if (isDivider(c)) { found = i; foundOff = off; }
      off += c.nodeSize;
    }
    if (found < 0) continue;
    if (!inside && found === index - 1) continue; // right after the divider
    const node = parent.child(found);
    if (!node.attrs.collapsed) continue;
    out.push({ pos: $pos.start(d) + foundOff, node, depth: d + 1 });
  }
  return out;
}

/**
 * Innermost divider whose section contains `$pos` (collapsed or not), or the divider holding `$pos`.
 * @returns {{pos: number, node: import('@tiptap/pm/model').Node} | null}
 */
export function dividerAround(selection) {
  if (selection instanceof NodeSelection && isDivider(selection.node)) return { pos: selection.from, node: selection.node };
  const { $from } = selection;
  if (isDivider($from.parent) && $from.depth > 0) return { pos: $from.before(), node: $from.parent };
  for (let d = $from.parent.inlineContent ? $from.depth - 1 : $from.depth; d >= 0; d--) {
    const hit = sectionOwner($from, d);
    if (hit) return hit;
  }
  return null;
}

/** Divider sibling (at container depth d) owning the section that holds $pos, if any. */
function sectionOwner($pos, d) {
  const parent = $pos.node(d);
  const index = Math.min($pos.index(d), parent.childCount);
  if (index < parent.childCount && isDivider(parent.child(index)) && d < $pos.depth) return null;
  let off = 0;
  let found = null;
  for (let i = 0; i < index; i++) {
    const c = parent.child(i);
    if (isDivider(c)) found = { pos: $pos.start(d) + off, node: c };
    off += c.nodeSize;
  }
  return found;
}

/**
 * What Mod-. should toggle: the divider holding the caret, else the innermost scope around the caret —
 * a divider section or a group (whichever is nearer).
 * @returns {{kind: 'divider'|'group', pos: number} | null}
 */
export function findCollapsibleAt(selection) {
  if (selection instanceof NodeSelection) {
    const name = selection.node.type.name;
    if (name === 'divider' || name === 'group') return { kind: name, pos: selection.from };
  }
  const { $from } = selection;
  if (isDivider($from.parent) && $from.depth > 0) return { kind: 'divider', pos: $from.before() };
  for (let d = $from.parent.inlineContent ? $from.depth - 1 : $from.depth; d >= 0; d--) {
    const hit = sectionOwner($from, d);
    if (hit) return { kind: 'divider', pos: hit.pos };
    if (d >= 1 && $from.node(d).type.name === 'group') return { kind: 'group', pos: $from.before(d) };
  }
  return null;
}

/** Is the section of the divider at index `i` of `parent` empty (next sibling is a divider / nothing)? */
function sectionEmpty(parent, i) {
  return i >= parent.childCount - 1 || isDivider(parent.child(i + 1));
}

/**
 * Hidden places holding `$pos`: collapsed group bodies and collapsed divider sections. Returns the
 * caret target (end of the outermost collapsed group title / divider title) or null when visible.
 */
function hiddenTarget($pos) {
  let best = null; // { depth, target }
  for (let d = 1; d <= $pos.depth; d++) {
    const node = $pos.node(d);
    if (node.type.name === 'group' && node.attrs.collapsed && $pos.index(d) > 0) {
      const pos = $pos.before(d);
      best = { depth: d, target: pos + 1 + node.firstChild.nodeSize - 1 };
      break;
    }
  }
  const div = collapsedDividersAt($pos)[0];
  if (div && (!best || div.depth <= best.depth)) best = { depth: div.depth, target: titleEndOf(div.pos, div.node) };
  return best ? best.target : null;
}

/**
 * Moves the selection out of hidden content (collapsed groups AND collapsed divider sections) to the end
 * of the title that hides it. Loops because a title may itself be hidden by an outer section.
 * @returns {boolean} true when the selection moved
 */
export function moveSelectionOutOfHiddenSections(tr) {
  let moved = false;
  for (let guard = 0; guard < 32; guard++) {
    const sel = tr.selection;
    const target = hiddenTarget(sel.$head) ?? hiddenTarget(sel.$anchor);
    if (target == null) break;
    tr.setSelection(TextSelection.create(tr.doc, target));
    moved = true;
  }
  return moved;
}

/**
 * Expands every collapsed divider whose section contains `pos`. Returns true if something changed.
 * (No meta set: callers decide about history / carnetSilent.)
 */
export function expandDividersAround(tr, pos) {
  if (!tr.doc.type.schema.nodes.divider) return false;
  const $pos = tr.doc.resolve(Math.max(0, Math.min(pos, tr.doc.content.size)));
  const hits = collapsedDividersAt($pos);
  for (const { pos: p, node } of hits) tr.setNodeMarkup(p, undefined, { ...node.attrs, collapsed: false });
  return hits.length > 0;
}

/** Sets the collapsed state of the divider at `pos`. */
export function setDividerCollapsedTr(tr, pos, collapsed, dispatch = true) {
  const node = typeof pos === 'number' ? tr.doc.nodeAt(pos) : null;
  if (!isDivider(node)) return false;
  if (!dispatch) return true;
  const pristine = tr.steps.length === 0;
  if (!!node.attrs.collapsed !== !!collapsed) {
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, collapsed: !!collapsed });
    if (pristine) tr.setMeta('addToHistory', false);
  }
  if (collapsed) moveSelectionOutOfHiddenSections(tr);
  return true;
}

/** Toggles the divider at `pos`, or (no pos) the divider holding the caret / owning its section. */
export function toggleDividerCollapsedTr(tr, pos, dispatch = true) {
  let found;
  if (typeof pos === 'number') {
    const node = tr.doc.nodeAt(pos);
    if (!isDivider(node)) return false;
    found = { pos, node };
  } else {
    found = dividerAround(tr.selection);
  }
  if (!found) return false;
  return setDividerCollapsedTr(tr, found.pos, !found.node.attrs.collapsed, dispatch);
}

/** Collapses (dividers with a non-empty section only) or expands every divider. False when the doc has none. */
export function setAllDividersCollapsedTr(tr, collapsed, dispatch = true) {
  const value = !!collapsed;
  const positions = [];
  let count = 0;
  const visit = (parent, start) => {
    parent.forEach((child, offset, i) => {
      const pos = start + offset;
      if (isDivider(child)) {
        count++;
        if (!!child.attrs.collapsed !== value && !(value && sectionEmpty(parent, i))) positions.push([pos, child]);
        return;
      }
      if (!child.isTextblock && !child.isAtom && child.childCount) visit(child, pos + 1);
    });
  };
  visit(tr.doc, 0);
  if (!count) return false;
  if (!dispatch) return true;
  const pristine = tr.steps.length === 0;
  for (const [pos, node] of positions) tr.setNodeMarkup(pos, undefined, { ...node.attrs, collapsed: value });
  if (positions.length && pristine) tr.setMeta('addToHistory', false);
  if (value) moveSelectionOutOfHiddenSections(tr);
  return true;
}

// ---- hidden sections plugin state ----------------------------------------------------------------

const EMPTY_SECTIONS = Object.freeze({ ranges: [], decos: DecorationSet.empty });

/**
 * Collapsed sections of `doc`: ranges [{pos, from, to, count, top}] (pos = the divider, from = after it —
 * so from - 1 is the end of its title —, to = start of the next divider sibling / end of the parent
 * content, top = the divider is a direct child of the doc) + decorations.
 *
 * Hiding: blocks of NESTED sections (in a group, quote, list…) get a `divider-hidden` node decoration.
 * Top-level sections get the same class straight on their DOM instead (see sectionsHideView):
 * ProseMirror's decoration lookup is O(children × decorations) per level, so thousands of node
 * decorations on top-level blocks would make every keystroke of a long document take hundreds of ms.
 */
export function computeSections(doc) {
  const ranges = [];
  const decos = [];
  const visit = (parent, start) => {
    let open = null;
    const top = parent === doc;
    const close = (end) => {
      if (!open) return;
      open.to = end;
      open.top = top;
      ranges.push(open);
      decos.push(Decoration.node(open.pos, open.from,
        { class: 'is-collapsed', 'data-hidden-count': String(open.count) },
        { dividerHiddenCount: open.count }));
      open = null;
    };
    parent.forEach((child, offset) => {
      const pos = start + offset;
      if (isDivider(child)) {
        close(pos);
        if (child.attrs.collapsed) open = { pos, from: pos + child.nodeSize, to: 0, count: 0 };
        return;
      }
      if (open) {
        open.count++;
        if (!top) decos.push(Decoration.node(pos, pos + child.nodeSize, { class: 'divider-hidden' }));
      }
      if (!child.isTextblock && !child.isAtom && child.childCount) visit(child, pos + 1);
    });
    close(start + parent.content.size);
  };
  visit(doc, 0);
  if (!ranges.length) return EMPTY_SECTIONS;
  decos.sort((a, b) => a.from - b.from || a.to - b.to);
  return { ranges, decos: DecorationSet.create(doc, decos) };
}

/** Ranges [from, to] of the new document touched by `tr` (deletions give empty ranges). */
function changedRanges(tr) {
  const out = [];
  const maps = tr.mapping.maps;
  for (let i = 0; i < maps.length; i++) {
    const rest = tr.mapping.slice(i + 1);
    maps[i].forEach((_os, _oe, ns, ne) => {
      out.push([rest.map(ns, -1), rest.map(ne, 1)]);
    });
  }
  return out;
}

/** Does a change add/modify a collapsed divider (edits strictly inside its title do not count)? */
function touchesCollapsedDivider(doc, changes) {
  const size = doc.content.size;
  for (const [cf, ct] of changes) {
    const from = Math.max(0, Math.min(cf, size));
    const to = Math.max(0, Math.min(ct, size));
    if (to <= from) continue;
    let hit = false;
    doc.nodesBetween(from, to, (node, pos) => {
      if (hit) return false;
      if (isDivider(node)) {
        if (node.attrs.collapsed && !(pos < cf && ct < pos + node.nodeSize)) hit = true;
        return false;
      }
      return !node.isTextblock;
    });
    if (hit) return true;
  }
  return false;
}

/**
 * Plugin state update. Typing anywhere (visible text, or a collapsed divider's own title) only MAPS the
 * ranges and decorations — O(changed). The sections are recomputed (block walk + DecorationSet) only when
 * a change reaches a collapsed divider node or its hidden zone, or creates a collapsed divider.
 */
function applySections(tr, value, doc) {
  if (!tr.docChanged) return value;
  const changes = changedRanges(tr);
  if (!value.ranges.length) return touchesCollapsedDivider(doc, changes) ? computeSections(doc) : value;
  const ranges = value.ranges.map((r) => ({
    pos: tr.mapping.map(r.pos, 1),
    from: tr.mapping.map(r.from, -1),
    to: tr.mapping.map(r.to, -1),
    count: r.count,
    top: r.top,
  }));
  for (const [cf, ct] of changes) {
    for (const r of ranges) {
      if (cf > r.to || ct < r.pos) continue; // outside [divider … end of section]
      if (cf > r.pos && ct < r.from) continue; // strictly inside the divider title: text only
      return computeSections(doc);
    }
  }
  if (touchesCollapsedDivider(doc, changes)) return computeSections(doc);
  // `mapped`: no change reached a collapsed section, so its hidden blocks were not re-rendered.
  return { ranges, decos: value.decos.map(tr.mapping, doc), mapped: true };
}

/** Collapsed section ranges of `state` (from the plugin; [] when none). */
export function getCollapsedSections(state) {
  return dividerSectionsKey.getState(state)?.ranges ?? [];
}

const strictlyIn = (p, r) => r.from < p && p < r.to;

/** Outermost hidden range containing position p (or null). */
function outermostHidden(ranges, p) {
  let best = null;
  for (const r of ranges) if (strictlyIn(p, r) && (!best || r.from < best.from)) best = r;
  return best;
}

/** Ranges hiding the selection (head/anchor strictly inside, or a node selection inside a section). */
function rangesHidingSelection(ranges, sel) {
  const out = [];
  for (const r of ranges) {
    const nodeInside = sel instanceof NodeSelection && r.from <= sel.from && sel.to <= r.to;
    if (nodeInside || strictlyIn(sel.head, r) || strictlyIn(sel.anchor, r)) out.push(r);
  }
  return out;
}

/** Recursively un-collapses dividers of a fragment (pasted content must never hide the target doc). */
function uncollapseFragment(fragment) {
  let changed = false;
  const nodes = [];
  fragment.forEach((node) => {
    let n = node;
    if (!n.isTextblock && n.childCount) {
      const inner = uncollapseFragment(n.content);
      if (inner !== n.content) { n = n.copy(inner); changed = true; }
    }
    if (isDivider(n) && n.attrs.collapsed) {
      n = n.type.create({ ...n.attrs, collapsed: false }, n.content, n.marks);
      changed = true;
    }
    nodes.push(n);
  });
  return changed ? Fragment.fromArray(nodes) : fragment;
}

const ARROWS = { ArrowDown: ['down', 1], ArrowRight: ['right', 1], ArrowUp: ['up', -1], ArrowLeft: ['left', -1] };

/** Arrow keys: jump over hidden sections instead of landing (and expanding) inside them. */
function arrowOverHidden(view, event) {
  const spec = ARROWS[event.key];
  if (!spec || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return false;
  const { state } = view;
  const ranges = getCollapsedSections(state);
  if (!ranges.length) return false;
  const sel = state.selection;
  if (!sel.empty || !(sel instanceof TextSelection) || !sel.$head.parent.isTextblock) return false;
  const [domDir, dir] = spec;
  if (!view.endOfTextblock(domDir)) return false;
  const $h = sel.$head;
  const { doc } = state;
  let next = Selection.findFrom(doc.resolve(dir > 0 ? $h.after() : $h.before()), dir, true);
  let skipped = false;
  for (let guard = 0; next && guard < 64; guard++) {
    const r = outermostHidden(ranges, next.head);
    if (!r) break;
    skipped = true;
    next = dir > 0
      ? Selection.findFrom(doc.resolve(r.to), 1, true)
      : TextSelection.create(doc, r.from - 1);
  }
  if (!skipped || !next) return false; // default behaviour (may expand via appendTransaction)
  view.dispatch(state.tr.setSelection(next).scrollIntoView());
  return true;
}

/** Backspace at the start of a block right after a hidden section / Delete at the end of a block right
 *  before one: never merge with hidden content. */
function joinIntoHidden(view, event) {
  if (event.key !== 'Backspace' && event.key !== 'Delete') return false;
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false;
  const { state } = view;
  const ranges = getCollapsedSections(state);
  if (!ranges.length) return false;
  const sel = state.selection;
  if (!sel.empty || !sel.$head.parent.isTextblock) return false;
  const $h = sel.$head;
  const { doc } = state;
  if (event.key === 'Delete') {
    if ($h.parentOffset !== $h.parent.content.size) return false;
    const next = Selection.findFrom(doc.resolve($h.after()), 1, true);
    return !!(next && outermostHidden(ranges, next.head)); // swallow
  }
  if ($h.parentOffset !== 0) return false;
  const prev = Selection.findFrom(doc.resolve($h.before()), -1, true);
  const r = prev && outermostHidden(ranges, prev.head);
  if (!r) return false;
  const tr = state.tr;
  const blockPos = $h.before();
  const isLastTopLevel = $h.depth === 1 && $h.index(0) === doc.childCount - 1;
  if ($h.parent.type.name === 'paragraph' && $h.parent.content.size === 0 && !isLastTopLevel
    && $h.node($h.depth - 1).childCount > 1) {
    tr.delete(blockPos, $h.after());
  }
  tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(r.from - 1)));
  view.dispatch(tr.scrollIntoView());
  return true;
}

const HIDDEN_CLASS = 'divider-hidden';

/**
 * 0-based, inclusive index ranges [first, last] of the top-level children hidden by collapsed top-level
 * sections of `state` (one pass over the top-level children, no per-range resolve).
 */
export function topLevelHiddenIndexRanges(state) {
  const { doc } = state;
  const tops = getCollapsedSections(state).filter((r) => r.top && r.to > r.from);
  if (!tops.length) return [];
  tops.sort((a, b) => a.from - b.from);
  const out = [];
  let k = 0;
  let off = 0;
  for (const r of tops) {
    while (k < doc.childCount && off < r.from) { off += doc.child(k).nodeSize; k++; }
    const first = k;
    while (k < doc.childCount && off < r.to) { off += doc.child(k).nodeSize; k++; }
    const last = k - 1; // the next divider (or the end) is not hidden
    if (last >= first) out.push([first, last]);
  }
  return out;
}

/** Runs `f` with ProseMirror's DOM observer paused, so our class changes are not read back as edits. */
function withoutDomObserver(view, f) {
  const obs = view.domObserver;
  if (!obs) return f();
  if (typeof obs.stopped === 'function') return obs.stopped(f);
  obs.stop();
  try { return f(); } finally { obs.start(); }
}

/**
 * Plugin view hiding the blocks of top-level collapsed sections by putting `divider-hidden` straight on
 * their DOM (top-level node decorations would cost O(children × decorations) per keystroke, and index
 * based CSS made Chromium restyle every block whenever indexes shifted). Only blocks whose state changes
 * are touched; re-rendered blocks get the class again; widgets (gap cursor…) are skipped.
 */
function sectionsHideView(view) {
  let marked = []; // elements currently carrying HIDDEN_CLASS
  let key = '';
  let lastState = null;
  const sync = () => {
    if (view.state === lastState) return;
    const prev = lastState;
    lastState = view.state;
    if (prev && prev.doc === view.state.doc && dividerSectionsKey.getState(prev) === dividerSectionsKey.getState(view.state)) return;
    const ranges = topLevelHiddenIndexRanges(view.state);
    if (!ranges.length && !marked.length) { key = ''; return; }
    const nextKey = ranges.map(([a, b]) => `${a}-${b}`).join(',');
    const sections = dividerSectionsKey.getState(view.state);
    if (nextKey === key && sections?.mapped && marked.every((el) => el.parentNode === view.dom)) return;
    const next = [];
    if (ranges.length) {
      let idx = -1;
      let r = 0;
      for (let el = view.dom.firstElementChild; el && r < ranges.length; el = el.nextElementSibling) {
        if (el.classList.contains('ProseMirror-widget')) continue;
        idx++;
        while (r < ranges.length && idx > ranges[r][1]) r++;
        if (r < ranges.length && idx >= ranges[r][0]) next.push(el);
      }
    }
    const keep = new Set(next);
    withoutDomObserver(view, () => {
      for (const el of marked) if (!keep.has(el)) el.classList.remove(HIDDEN_CLASS);
      for (const el of next) if (!el.classList.contains(HIDDEN_CLASS)) el.classList.add(HIDDEN_CLASS);
    });
    marked = next;
    key = nextKey;
  };
  sync();
  return {
    update: sync,
    destroy() {
      if (view.isDestroyed || !marked.length) return;
      withoutDomObserver(view, () => marked.forEach((el) => el.classList.remove(HIDDEN_CLASS)));
      marked = [];
    },
  };
}

/** Plugin: hidden-section decorations, auto-expand, keyboard guards, paste un-collapse. */
function sectionsPlugin() {
  return new Plugin({
    key: dividerSectionsKey,
    view: sectionsHideView,
    state: {
      init: (_config, state) => computeSections(state.doc),
      apply: (tr, value, _old, newState) => applySections(tr, value, newState.doc),
    },
    props: {
      decorations(state) {
        return dividerSectionsKey.getState(state).decos;
      },
      handleKeyDown(view, event) {
        if (event.isComposing) return false;
        return arrowOverHidden(view, event) || joinIntoHidden(view, event);
      },
      transformPasted(slice) {
        const content = uncollapseFragment(slice.content);
        return content === slice.content ? slice : new Slice(content, slice.openStart, slice.openEnd);
      },
    },
    // Selection inside a hidden section → expand it (view-state change: silent, out of history).
    appendTransaction(trs, _old, state) {
      if (!trs.some((t) => t.selectionSet || t.docChanged)) return null;
      const ranges = getCollapsedSections(state);
      if (!ranges.length) return null;
      const hits = rangesHidingSelection(ranges, state.selection);
      if (!hits.length) return null;
      const tr = state.tr;
      for (const r of hits) {
        const node = tr.doc.nodeAt(r.pos);
        if (isDivider(node) && node.attrs.collapsed) tr.setNodeMarkup(r.pos, undefined, { ...node.attrs, collapsed: false });
      }
      if (!tr.docChanged) return null;
      tr.setMeta('addToHistory', false);
      tr.setMeta('carnetSilent', true);
      return tr;
    },
  });
}

/** High-priority companion so the section keyboard guards run before other Backspace/arrow handlers. */
const DividerSections = Extension.create({
  name: 'dividerSections',
  priority: 1000,
  addProseMirrorPlugins() {
    return [sectionsPlugin()];
  },
});

// ---- context menu ------------------------------------------------------------------------------

/** Divider under the right-clicked element, or (no element: keyboard) the selected / caret divider. */
function dividerFromTarget(editor, targetEl) {
  const { view, state } = editor;
  if (targetEl) {
    const el = targetEl.nodeType === 1 ? targetEl : targetEl.parentElement;
    const divEl = el?.closest?.('.divider[data-divider]');
    if (!divEl || !view.dom.contains(divEl)) return null;
    const title = divEl.querySelector(':scope > .divider-title');
    if (!title) return null;
    let p;
    try { p = view.posAtDOM(title, 0); } catch { return null; }
    if (typeof p !== 'number' || p < 0 || p > state.doc.content.size) return null;
    const $p = state.doc.resolve(p);
    return isDivider($p.parent) && $p.depth > 0 ? { pos: $p.before(), node: $p.parent } : null;
  }
  // Keyboard: only a caret / text range inside ONE divider title, or the divider itself selected. A range
  // that crosses dividers (Ctrl+A…) is ordinary text: the menu then offers the formatting entries.
  const sel = state.selection;
  if (sel instanceof NodeSelection) return isDivider(sel.node) ? { pos: sel.from, node: sel.node } : null;
  const { $from, $to } = sel;
  if ($from.depth > 0 && $from.sameParent($to) && isDivider($from.parent)) return { pos: $from.before(), node: $from.parent };
  return null;
}

/** Context-menu icon for a color: a round swatch (with a check mark on the current one). */
function swatch(css, { checked = false, ink = '#ffffff', custom = false } = {}) {
  const cls = `divider-swatch${custom ? ' is-custom' : ''}${checked ? ' is-checked' : ''}`;
  const style = custom && !css ? '' : ` style="--swatch:${css};--swatch-ink:${ink}"`;
  return `<span class="${cls}"${style} aria-hidden="true">${checked ? icon('check', 12) : ''}</span>`;
}

/** Black or white, whichever reads best on `hex`. */
function inkFor(hex) {
  const n = parseInt(hex.slice(1), 16);
  const lin = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return l > 0.4 ? '#000000' : '#ffffff';
}

const DEFAULT_LINE_CSS = 'color-mix(in srgb, var(--accent) 45%, var(--border-strong))';

function accentHex() {
  try {
    return normalizeDividerColor(getComputedStyle(document.documentElement).getPropertyValue('--accent')) || '#2b88d8';
  } catch { return '#2b88d8'; }
}

/**
 * Right-click menu items for a divider (French labels via t(), built on each call), or [] when
 * `targetEl` is not inside a divider. `targetEl` null (menu opened from the keyboard) → the divider holding
 * the selection. `coords` = { x, y } client coordinates (placement of the color picker).
 * Items: Copier / Couper le séparateur, Couleur ›, Épaisseur ›, Style de ligne ›, Réduire / Développer la
 * section, Supprimer le séparateur.
 */
export function dividerContextItems(editor, targetEl, coords) {
  if (!editor || editor.isDestroyed || !editor.schema.nodes.divider) return [];
  const found = dividerFromTarget(editor, targetEl);
  if (!found) return [];
  const { pos, node } = found;
  const style = dividerStyleOf(node);
  const editable = editor.isEditable;
  const run = (fn) => () => {
    if (editor.isDestroyed) return;
    try { fn(editor.chain().focus(null, { scrollIntoView: false })).run(); } catch (err) { console.error(err); }
  };
  const apply = (patch) => run((c) => c.setDividerStyle(patch, pos));

  const isPreset = DIVIDER_COLORS.some((c) => c.value === style.color);
  const customColor = style.color && !isPreset ? style.color : null;
  const pickCustom = async () => {
    // Follow the divider while the picker is open (the document may change meanwhile).
    let p = pos;
    const follow = ({ transaction }) => {
      if (p == null || !transaction.docChanged) return;
      const r = transaction.mapping.mapResult(p, 1);
      p = r.deletedAfter ? null : r.pos;
    };
    editor.on('transaction', follow);
    let value = null;
    try {
      value = await pickColor({
        x: coords?.x, y: coords?.y, anchor: null,
        value: style.color || accentHex(), title: 'Couleur du séparateur', // pickColor translates its title
      });
    } catch (err) {
      console.error(err);
    } finally {
      editor.off('transaction', follow);
    }
    const color = normalizeDividerColor(value);
    if (!color || p == null || editor.isDestroyed) return;
    editor.chain().focus(null, { scrollIntoView: false }).setDividerStyle({ color }, p).run();
  };

  const colors = [
    {
      label: t('Par défaut'),
      icon: swatch(DEFAULT_LINE_CSS, { checked: !style.color, ink: 'var(--text)' }),
      action: apply({ color: null }),
    },
    'separator',
    ...DIVIDER_COLORS.map((c) => ({
      label: t(c.label),
      icon: swatch(c.value, { checked: style.color === c.value, ink: inkFor(c.value) }),
      action: apply({ color: c.value }),
    })),
    'separator',
    {
      label: t('Personnalisée…'),
      icon: customColor
        ? swatch(customColor, { checked: true, ink: inkFor(customColor) })
        : swatch('', { custom: true }),
      action: () => { pickCustom(); },
    },
  ];
  const thicknesses = DIVIDER_THICKNESSES.map((n) => ({
    label: t(`${THICKNESS_LABELS[n]} ({n} px)`, { n }),
    checked: style.thickness === n,
    action: apply({ thickness: n }),
  }));
  const lineStyles = DIVIDER_LINE_STYLES.map((s) => ({
    // « Droite » is also the toolbar's right alignment: the line style has its own key ('ligne|Droite').
    label: s === 'straight' ? tc('ligne', LINE_STYLE_LABELS[s]) : t(LINE_STYLE_LABELS[s]),
    checked: style.lineStyle === s,
    action: apply({ lineStyle: s }),
  }));

  const $pos = editor.state.doc.resolve(pos);
  const collapsed = !!node.attrs.collapsed;
  const empty = sectionEmpty($pos.parent, $pos.index());
  return [
    // The divider itself (title + line style), not its section — like « Supprimer le séparateur ».
    ...blockClipboardItems(editor, pos, {
      copyLabel: t('Copier le séparateur'),
      cutLabel: t('Couper le séparateur'),
      remove: (ed, p) => ed.chain().focus(null, { scrollIntoView: false }).removeDivider(p).run(),
    }),
    'separator',
    { label: t('Couleur'), icon: icon('palette', 16), disabled: !editable, submenu: colors },
    { label: t('Épaisseur'), icon: icon('lineWeight', 16), disabled: !editable, submenu: thicknesses },
    { label: t('Style de ligne'), icon: icon('lineStyle', 16), disabled: !editable, submenu: lineStyles },
    'separator',
    {
      label: collapsed ? t('Développer la section') : t('Réduire la section'),
      icon: icon(collapsed ? 'expand' : 'collapse', 16),
      disabled: !editable || (!collapsed && empty),
      action: run((c) => c.setDividerCollapsed(pos, !collapsed)),
    },
    {
      label: t('Supprimer le séparateur'),
      icon: icon('trash', 16),
      danger: true, // like « Supprimer le groupe » / « Supprimer le bloc de code »
      disabled: !editable,
      action: run((c) => c.removeDivider(pos)),
    },
  ];
}

// ---- node view -------------------------------------------------------------------------------

/** Live node views, relabelled when the UI language changes. */
const LIVE_VIEWS = new Set();
onLanguageChange(() => LIVE_VIEWS.forEach((v) => { try { v.relabel(); } catch { /* destroyed */ } }));

class DividerView {
  constructor({ node, getPos, editor, extension, decorations }) {
    this.node = node;
    this.getPos = getPos;
    this.editor = editor;
    this.placeholder = extension?.options?.placeholder ?? DIVIDER_PLACEHOLDER;
    this.decorations = decorations;
    this.renderedAttrs = new Set();
    this.renderedClasses = new Set();

    this.dom = document.createElement('div');

    this.toggle = document.createElement('button');
    this.toggle.type = 'button';
    this.toggle.className = 'divider-toggle';
    this.toggle.contentEditable = 'false';
    this.toggle.tabIndex = -1;
    this.toggle.innerHTML = icon('chevronRight', 16);

    this.contentDOM = document.createElement('span');
    this.contentDOM.className = 'divider-title';

    this.hint = document.createElement('button');
    this.hint.type = 'button';
    this.hint.className = 'divider-hint';
    this.hint.contentEditable = 'false';
    this.hint.tabIndex = -1;

    this.dom.append(this.toggle, this.contentDOM, this.hint);
    LIVE_VIEWS.add(this);

    const keep = (e) => { e.preventDefault(); };
    this.toggle.addEventListener('mousedown', keep);
    this.hint.addEventListener('mousedown', keep);
    this.toggle.addEventListener('click', (e) => {
      e.preventDefault();
      this.setCollapsed(!this.node.attrs.collapsed);
    });
    this.hint.addEventListener('click', (e) => {
      e.preventDefault();
      this.setCollapsed(false);
    });
    this.applyAttrs();
    this.sync(decorations);
  }

  setCollapsed(collapsed) {
    const pos = typeof this.getPos === 'function' ? this.getPos() : undefined;
    if (typeof pos !== 'number' || !this.editor.isEditable) return;
    this.editor.commands.command(({ tr, dispatch }) => setDividerCollapsedTr(tr, pos, collapsed, !!dispatch));
  }

  /** Mirrors renderHTML's attributes (class, data-*, textAlign style…) without touching decoration classes. */
  applyAttrs() {
    let attrs = {};
    try {
      const spec = this.node.type.spec.toDOM?.(this.node);
      if (Array.isArray(spec) && spec[1] && typeof spec[1] === 'object' && !Array.isArray(spec[1])
        && !(spec[1] instanceof globalThis.Node)) attrs = spec[1];
    } catch { attrs = {}; }
    const classes = new Set(String(attrs.class || 'divider').split(/\s+/).filter(Boolean));
    classes.add('divider');
    for (const c of this.renderedClasses) if (!classes.has(c)) this.dom.classList.remove(c);
    for (const c of classes) this.dom.classList.add(c);
    this.renderedClasses = classes;
    const names = new Set();
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class' || v == null || v === false) continue;
      names.add(k);
      const s = String(v);
      if (this.dom.getAttribute(k) !== s) this.dom.setAttribute(k, s);
    }
    for (const k of this.renderedAttrs) if (!names.has(k)) this.dom.removeAttribute(k);
    this.renderedAttrs = names;
  }

  sync(decorations) {
    this.decorations = decorations;
    const collapsed = !!this.node.attrs.collapsed;
    let count = 0;
    for (const d of decorations || []) {
      if (typeof d.spec?.dividerHiddenCount === 'number') count = d.spec.dividerHiddenCount;
    }
    const titleText = this.node.textContent.trim();
    this.toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    const tip = collapsed ? t('Développer la section') : t('Réduire la section');
    if (this.toggle.title !== tip) this.toggle.title = tip;
    const label = titleText ? t('{action} « {title} »', { action: tip, title: titleText }) : tip;
    if (this.toggle.getAttribute('aria-label') !== label) this.toggle.setAttribute('aria-label', label);
    const text = tp(count, '… {n} bloc masqué', '… {n} blocs masqués');
    if (this.hint.textContent !== text) this.hint.textContent = text;
    const hintTip = t('Développer la section');
    if (this.hint.title !== hintTip) this.hint.title = hintTip;
    const placeholder = t(this.placeholder);
    if (this.contentDOM.getAttribute('data-placeholder') !== placeholder) this.contentDOM.setAttribute('data-placeholder', placeholder);
    this.hint.hidden = !(collapsed && count > 0);
  }

  /** UI language changed. */
  relabel() {
    this.sync(this.decorations);
  }

  update(node, decorations) {
    if (node.type !== this.node.type) return false;
    const attrsChanged = node.attrs !== this.node.attrs;
    this.node = node;
    if (attrsChanged) this.applyAttrs();
    this.sync(decorations);
    return true;
  }

  destroy() {
    LIVE_VIEWS.delete(this);
  }

  stopEvent(event) {
    const target = event.target;
    return !!target && target instanceof globalThis.Node
      && (this.toggle.contains(target) || this.hint.contains(target));
  }

  ignoreMutation(mutation) {
    if (mutation.type === 'selection') return false;
    return !this.contentDOM.contains(mutation.target);
  }
}

export const Divider = Node.create({
  name: 'divider',
  group: 'block',
  content: 'text*',
  marks: '',
  defining: true,

  addOptions() {
    return { HTMLAttributes: {}, placeholder: DIVIDER_PLACEHOLDER };
  },

  addExtensions() {
    return [DividerSections];
  },

  addAttributes() {
    return {
      collapsed: {
        default: false,
        keepOnSplit: false,
        parseHTML: (el) => el.getAttribute('data-collapsed') === 'true',
        renderHTML: (attrs) => (attrs.collapsed ? { 'data-collapsed': 'true' } : {}),
      },
      // Line style. Defaults render nothing (old documents and default dividers look exactly as before).
      color: {
        default: null,
        parseHTML: (el) => normalizeDividerColor(el.getAttribute('data-color')),
        renderHTML: (attrs) => {
          const c = normalizeDividerColor(attrs.color);
          return c ? { 'data-color': c, style: `--divider-color: ${c}` } : {};
        },
      },
      thickness: {
        default: DIVIDER_DEFAULT_STYLE.thickness,
        parseHTML: (el) => normalizeDividerThickness(el.getAttribute('data-thickness')),
        renderHTML: (attrs) => {
          const n = normalizeDividerThickness(attrs.thickness);
          return n !== DIVIDER_DEFAULT_STYLE.thickness ? { 'data-thickness': String(n) } : {};
        },
      },
      lineStyle: {
        default: DIVIDER_DEFAULT_STYLE.lineStyle,
        parseHTML: (el) => normalizeDividerLineStyle(el.getAttribute('data-line-style')),
        renderHTML: (attrs) => {
          const s = normalizeDividerLineStyle(attrs.lineStyle);
          return s !== DIVIDER_DEFAULT_STYLE.lineStyle ? { 'data-line-style': s } : {};
        },
      },
    };
  },

  addNodeView() {
    return (props) => new DividerView(props);
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-divider]',
        priority: 60,
        contentElement: (dom) => dom.querySelector(':scope > .divider-title') || dom,
      },
      { tag: 'hr' },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes({ class: 'divider', 'data-divider': '' }, this.options.HTMLAttributes, HTMLAttributes),
      ['span', { class: 'divider-title', 'data-placeholder': t(this.options.placeholder) }, 0],
    ];
  },

  renderText({ node }) {
    return node.textContent ? `── ${node.textContent} ──` : '──────────';
  },

  addCommands() {
    return {
      insertDivider: (options = {}) => ({ tr, dispatch }) => insertDividerTr(tr, options || {}, !!dispatch),
      toggleDividerCollapsed: (pos) => ({ tr, dispatch }) => toggleDividerCollapsedTr(tr, typeof pos === 'number' ? pos : undefined, !!dispatch),
      setDividerCollapsed: (pos, collapsed) => ({ tr, dispatch }) => setDividerCollapsedTr(tr, pos, !!collapsed, !!dispatch),
      setAllDividersCollapsed: (collapsed) => ({ tr, dispatch }) => setAllDividersCollapsedTr(tr, !!collapsed, !!dispatch),
      // Line style of the divider at `pos` (or of the selected dividers): { color?, thickness?, lineStyle? }.
      setDividerStyle: (style, pos) => ({ tr, dispatch }) => setDividerStyleTr(tr, style || {}, typeof pos === 'number' ? pos : undefined, !!dispatch),
      // Deletes the divider at `pos` (or the caret's) but keeps its section.
      removeDivider: (pos) => ({ tr, dispatch }) => removeDividerTr(tr, typeof pos === 'number' ? pos : undefined, !!dispatch),
    };
  },

  addKeyboardShortcuts() {
    const enter = () => this.editor.commands.command(({ tr, dispatch }) => dividerEnterTr(tr, !!dispatch));
    return {
      [DIVIDER_SHORTCUT]: () => this.editor.commands.insertDivider({ title: '', focusTitle: true }),
      Enter: enter,
      'Shift-Enter': enter,
      'Mod-Enter': enter,
      Backspace: () => {
        const { $from, empty } = this.editor.state.selection;
        if (!empty || $from.parent.type !== this.type || $from.parentOffset !== 0) return false;
        // Right after typing "--- ": restore the typed characters instead.
        if (this.editor.commands.undoInputRule()) return true;
        if ($from.parent.content.size > 0) return false; // default join with the previous line
        return this.editor.commands.setNode('paragraph');
      },
    };
  },

  addInputRules() {
    const editor = this.editor;
    const type = this.type;
    const isPlain = () => editor?.storage?.plainGuard?.mode === 'plain';
    const convertible = (state, range) => {
      const $from = state.doc.resolve(range.from);
      const parent = $from.parent;
      if (parent.type.name !== 'paragraph' || $from.parentOffset !== 0 || !onlyText(parent)) return null;
      const depth = $from.depth;
      if (!$from.node(depth - 1).canReplaceWith($from.index(depth - 1), $from.index(depth - 1) + 1, type)) return null;
      return $from;
    };
    return [
      // "--- " → empty divider, caret inside to type the title.
      new InputRule({
        find: TYPED_RULE,
        handler: ({ state, range }) => {
          if (isPlain()) return null;
          const $from = convertible(state, range);
          if (!$from) return null;
          const { tr } = state;
          tr.delete(range.from, range.to);
          tr.setBlockType(range.from, range.from, type);
          return undefined;
        },
      }),
      // "--- Titre" + Enter → divider titled "Titre", caret in a new paragraph below.
      new InputRule({
        find: ENTER_RULE,
        handler: ({ state, range, match }) => {
          if (isPlain()) return null;
          const $from = convertible(state, range);
          if (!$from) return null;
          if (range.to !== $from.end()) return null; // caret must be at the end of the line
          const title = cleanDividerTitle((match[1] || '').replace(/[ \t]*(?:-{3,}|={3,})[ \t]*$/, ''));
          const { tr } = state;
          const { schema } = tr.doc.type;
          const depth = $from.depth;
          const parent = $from.node(depth - 1);
          const index = $from.index(depth - 1);
          const divider = type.create(null, title ? schema.text(title) : null);
          const para = schema.nodes.paragraph.create();
          const pos = $from.before(depth);
          const nodes = parent.canReplaceWith(index + 1, index + 1, para.type) ? [divider, para] : [divider];
          tr.replaceWith(pos, $from.after(depth), nodes);
          tr.setSelection(TextSelection.create(tr.doc, nodes.length > 1 ? pos + divider.nodeSize + 1 : pos + 1 + title.length));
          return undefined;
        },
      }),
    ];
  },

  addProseMirrorPlugins() {
    const type = this.type;
    return [
      // Marks the divider holding the caret (`is-editing`) so CSS can show the placeholder.
      new Plugin({
        key: dividerPluginKey,
        props: {
          decorations(state) {
            const { $from } = state.selection;
            if ($from.parent.type !== type || $from.depth < 1) return null;
            const pos = $from.before($from.depth);
            return DecorationSet.create(state.doc, [
              Decoration.node(pos, pos + $from.parent.nodeSize, { class: 'is-editing' }),
            ]);
          },
        },
      }),
    ];
  },
});

export default Divider;
