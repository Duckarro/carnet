// Group node — a collapsible section: `group` (content `groupTitle block+`, attr `collapsed`)
// and `groupTitle` (textblock, content `text*`, no marks).
//
// The collapsed state is document state (saved in .carnet files), but toggling it is kept out of
// the undo history. When the selection ends up inside the hidden body of a collapsed group (search,
// undo, go to line…), the group is expanded automatically.
import { Node, Extension, mergeAttributes } from '@tiptap/core';
import { Fragment, NodeRange } from '@tiptap/pm/model';
import { Plugin, PluginKey, NodeSelection, Selection, TextSelection } from '@tiptap/pm/state';
import { liftTarget } from '@tiptap/pm/transform';
import { closeHistory } from '@tiptap/pm/history';
import { icon } from '../../ui/icons.js';
import { findCollapsibleAt, moveSelectionOutOfHiddenSections } from './divider.js';
import { StructureClipboard, blockClipboardItems, deleteBlockTr } from './clipboard.js';
import { tableDepth } from './tableSelection.js';
import { t, tp, onLanguageChange } from '../../i18n.js';

export const DEFAULT_GROUP_TITLE = 'Groupe';
export const GROUP_TITLE_PLACEHOLDER = 'Titre du groupe';
export const GROUP_SHORTCUTS = Object.freeze({ wrap: 'Mod-Alt-g', toggle: 'Mod-.' });
export const groupPluginKey = new PluginKey('carnetGroup');


/** i18n t(), for functions whose local `t` holds the node types. */
const translate = (fr, vars) => t(fr, vars);

function cleanTitle(title) {
  return String(title ?? '').replace(/[\r\n\t]+/g, ' ').trim();
}

function types(doc) {
  const { nodes } = doc.type.schema;
  return { group: nodes.group, title: nodes.groupTitle, paragraph: nodes.paragraph };
}

/** Position inside the title, at its end. */
function titleEnd(groupPos, groupNode) {
  return groupPos + 1 + groupNode.firstChild.nodeSize - 1;
}

/** Doc-changing transactions that only touch view-ish state stay out of history (unless chained). */
function markHistoryFree(tr, pristine) {
  if (pristine) tr.setMeta('addToHistory', false);
}

/**
 * Collapsed groups whose HIDDEN body contains `$pos` (outermost first).
 * @returns {{pos: number, node: import('@tiptap/pm/model').Node, depth: number}[]}
 */
export function hiddenGroupsAt($pos) {
  const out = [];
  for (let d = 1; d <= $pos.depth; d++) {
    const node = $pos.node(d);
    if (node.type.name === 'group' && node.attrs.collapsed && $pos.index(d) > 0) {
      out.push({ pos: $pos.before(d), node, depth: d });
    }
  }
  return out;
}

/** Innermost group around the selection (or the selected group node). */
export function findGroupAround(selection) {
  if (selection instanceof NodeSelection && selection.node.type.name === 'group') {
    return { pos: selection.from, node: selection.node };
  }
  const { $from } = selection;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === 'group') return { pos: $from.before(d), node: $from.node(d) };
  }
  return null;
}

/** If the selection is inside a hidden body, move it to the end of the outermost collapsed title. */
export function moveSelectionOutOfHidden(tr) {
  const sel = tr.selection;
  const target = hiddenGroupsAt(sel.$head)[0] || hiddenGroupsAt(sel.$anchor)[0];
  if (!target) return false;
  tr.setSelection(TextSelection.create(tr.doc, titleEnd(target.pos, target.node)));
  return true;
}

/** Sets the collapsed state of the group at `pos`. */
export function setGroupCollapsedTr(tr, pos, collapsed, dispatch = true) {
  const node = typeof pos === 'number' ? tr.doc.nodeAt(pos) : null;
  if (!node || node.type.name !== 'group') return false;
  if (!dispatch) return true;
  const pristine = tr.steps.length === 0;
  if (!!node.attrs.collapsed !== !!collapsed) {
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, collapsed: !!collapsed });
    markHistoryFree(tr, pristine);
  }
  if (collapsed) moveSelectionOutOfHiddenSections(tr);
  return true;
}

export function toggleGroupCollapsedTr(tr, pos, dispatch = true) {
  let found;
  if (typeof pos === 'number') {
    const node = tr.doc.nodeAt(pos);
    if (!node || node.type.name !== 'group') return false;
    found = { pos, node };
  } else {
    found = findGroupAround(tr.selection);
  }
  if (!found) return false;
  return setGroupCollapsedTr(tr, found.pos, !found.node.attrs.collapsed, dispatch);
}

export function setAllGroupsCollapsedTr(tr, collapsed, dispatch = true) {
  const value = !!collapsed;
  const positions = [];
  let count = 0;
  tr.doc.descendants((node, pos) => {
    if (node.type.name === 'group') {
      count++;
      if (!!node.attrs.collapsed !== value) positions.push([pos, node]);
    }
    return !node.isTextblock;
  });
  if (!count) return false;
  if (!dispatch) return true;
  const pristine = tr.steps.length === 0;
  for (const [pos, node] of positions) tr.setNodeMarkup(pos, undefined, { ...node.attrs, collapsed: value });
  if (positions.length) markHistoryFree(tr, pristine);
  if (value) moveSelectionOutOfHiddenSections(tr);
  return true;
}

/**
 * Wraps the selected blocks (the range of blocks at the same depth that can host a group) into a
 * group titled `title` and selects the title. On an empty paragraph, inserts a new group instead.
 */
export function wrapInGroupTr(tr, title, dispatch = true) {
  // Default title written in the UI language (computed before `t` is shadowed by the node types below:
  // Ctrl+Alt+G passes no title and used to throw "t is not a function").
  const text = cleanTitle(title ?? translate(DEFAULT_GROUP_TITLE));
  const t = types(tr.doc);
  const { schema } = tr.doc.type;
  const titleNode = t.title.create(null, text ? schema.text(text) : null);
  const sel = tr.selection;
  const { $from, $to } = sel;
  const table = tableDepth($from); // a cell holds no group, at any depth: the table is wrapped

  const finish = (start) => {
    tr.setSelection(TextSelection.create(tr.doc, start + 2, start + 2 + text.length));
    tr.scrollIntoView();
    return true;
  };

  if (!table && sel.empty && $from.parent.type === t.paragraph && $from.parent.content.size === 0 && $from.depth > 0) {
    const depth = $from.depth;
    const parent = $from.node(depth - 1);
    const index = $from.index(depth - 1);
    if (parent.canReplaceWith(index, index + 1, t.group)) {
      if (!dispatch) return true;
      const pos = $from.before(depth);
      tr.replaceWith(pos, $from.after(depth), t.group.create({ collapsed: false }, [titleNode, t.paragraph.create()]));
      return finish(pos);
    }
  }

  const startDepth = table ? table - 1 : $from.depth - ($from.parent.inlineContent || $from.pos === $to.pos ? 1 : 0);
  for (let d = startDepth; d >= 0; d--) {
    if ($to.pos > $from.end(d)) continue;
    const range = new NodeRange($from, $to, d);
    if (range.startIndex >= range.endIndex) continue;
    const { parent } = range;
    const content = Fragment.from(titleNode).append(parent.content.cutByIndex(range.startIndex, range.endIndex));
    if (!parent.canReplaceWith(range.startIndex, range.endIndex, t.group)) continue;
    if (!t.group.validContent(content)) continue;
    if (!dispatch) return true;
    tr.replaceWith(range.start, range.end, t.group.create({ collapsed: false }, content));
    return finish(range.start);
  }
  return false;
}

/**
 * Replaces the group by its content (« Dégrouper »): the title text becomes a plain paragraph at the
 * top, keeping its alignment (dropped only when empty and `dropEmptyTitle`), the body blocks are lifted
 * one level. The selection is preserved. `pos` = the group (default: innermost group around the selection).
 */
export function unwrapGroupTr(tr, pos, { dropEmptyTitle = true } = {}, dispatch = true) {
  const t = types(tr.doc);
  const found = typeof pos === 'number'
    ? (tr.doc.nodeAt(pos)?.type === t.group ? { pos, node: tr.doc.nodeAt(pos) } : null)
    : findGroupAround(tr.selection);
  if (!found) return false;
  const { node } = found;
  const groupPos = found.pos;
  const $pos = tr.doc.resolve(groupPos);
  const parent = $pos.parent;
  const index = $pos.index();
  const title = node.firstChild;
  const keepTitle = title.content.size > 0 || !dropEmptyTitle;
  const nodes = [];
  if (keepTitle) {
    const align = title.attrs?.textAlign;
    nodes.push(t.paragraph.create(align ? { textAlign: align } : null, title.content));
  }
  for (let i = 1; i < node.childCount; i++) nodes.push(node.child(i));
  const frag = Fragment.fromArray(nodes);
  if (!frag.size || !parent.canReplace(index, index + 1, frag)) return false;
  if (!dispatch) return true;

  const groupEnd = groupPos + node.nodeSize;
  const bodyStart = groupPos + 1 + title.nodeSize;
  const dropped = keepTitle ? 0 : title.nodeSize;
  const mapPos = (p) => {
    if (p <= groupPos) return p;
    if (p >= groupEnd) return p - 2 - dropped;
    if (p < bodyStart) return keepTitle ? Math.max(groupPos + 1, p - 1) : groupPos + 1;
    return p - 1 - dropped;
  };
  // The body's last divider becomes a sibling of the blocks that followed the group, so its section
  // now runs on past the old group end. If it is collapsed, those outside blocks would vanish:
  // expand it (same transaction, undone together with the unwrap).
  let lastDivider = null;
  for (let i = node.childCount - 1, off = groupEnd - 1; i >= 1; i--) {
    const child = node.child(i);
    off -= child.nodeSize;
    if (child.type.name === 'divider') { lastDivider = { pos: off, node: child }; break; }
  }
  const next = index + 1 < parent.childCount ? parent.child(index + 1) : null;
  const expandLast = !!lastDivider?.node.attrs.collapsed && !!next && next.type.name !== 'divider';
  const { anchor, head } = tr.selection;
  tr.replaceWith(groupPos, groupEnd, frag);
  if (expandLast) {
    const at = mapPos(lastDivider.pos);
    if (tr.doc.nodeAt(at)?.type.name === 'divider') {
      tr.setNodeMarkup(at, undefined, { ...tr.doc.nodeAt(at).attrs, collapsed: false });
    }
  }
  const size = tr.doc.content.size;
  const clamp = (p) => Math.max(0, Math.min(size, p));
  tr.setSelection(TextSelection.between(tr.doc.resolve(clamp(mapPos(anchor))), tr.doc.resolve(clamp(mapPos(head)))));
  tr.scrollIntoView();
  return true;
}

/** Replaces an (empty) group by an empty paragraph, caret inside. */
function removeGroupTr(tr, groupPos, node) {
  const t = types(tr.doc);
  const $pos = tr.doc.resolve(groupPos);
  if (!$pos.parent.canReplaceWith($pos.index(), $pos.index() + 1, t.paragraph)) return false;
  tr.replaceWith(groupPos, groupPos + node.nodeSize, t.paragraph.create());
  tr.setSelection(TextSelection.create(tr.doc, groupPos + 1));
  tr.scrollIntoView();
  return true;
}

function isEmptyTextblock(node) {
  return !!node && node.isTextblock && node.content.size === 0;
}

/** Would lifting `range` to `target` cut through a group (i.e. pull blocks out of its body)? */
function liftCrossesGroup(range, target) {
  for (let d = range.depth; d > target; d--) {
    if (range.$from.node(d).type.name === 'group') return true;
  }
  return false;
}

/**
 * Group-aware replacement for TipTap's core `clearNodes` (used by "Effacer la mise en forme", and by
 * core commands such as setNode/toggleList): same algorithm — textblocks become the default block
 * type, wrappers (lists, quotes…) are lifted — except that blocks are never lifted out of a group.
 * The generic lift would peel a group's body blocks off one by one (all but the first, which the
 * schema keeps), silently breaking the section.
 */
export function clearNodesKeepingGroupsTr(tr, dispatch = true) {
  if (!dispatch) return true;
  const startMapsLength = tr.mapping.maps.length;
  for (const { $from, $to } of tr.selection.ranges) {
    const from = $from.pos;
    const to = $to.pos;
    let maxSweeps = 1;
    const initial = tr.mapping.slice(startMapsLength);
    tr.doc.nodesBetween(initial.map(from), initial.map(to), (_node, pos) => {
      maxSweeps = Math.max(maxSweeps, tr.doc.resolve(pos).depth + 1);
    });
    for (let sweep = 0; sweep < maxSweeps; sweep += 1) {
      const docBefore = tr.doc;
      const sweepMapsLength = tr.mapping.maps.length;
      const rangeMapping = tr.mapping.slice(startMapsLength);
      docBefore.nodesBetween(rangeMapping.map(from), rangeMapping.map(to), (node, pos) => {
        if (node.type.isText) return;
        const sweepMapping = tr.mapping.slice(sweepMapsLength);
        const $mappedFrom = tr.doc.resolve(sweepMapping.map(pos));
        const $mappedTo = tr.doc.resolve(sweepMapping.map(pos + node.nodeSize));
        const nodeRange = $mappedFrom.blockRange($mappedTo);
        if (!nodeRange) return;
        const targetLiftDepth = liftTarget(nodeRange);
        if (node.type.isTextblock) {
          const { defaultType } = $mappedFrom.parent.contentMatchAt($mappedFrom.index());
          const target = tr.doc.nodeAt(nodeRange.start);
          if (defaultType && target && !target.hasMarkup(defaultType) && defaultType.validContent(target.content)) {
            tr.setNodeMarkup(nodeRange.start, defaultType);
          }
        }
        if (targetLiftDepth != null && !liftCrossesGroup(nodeRange, targetLiftDepth)) {
          tr.lift(nodeRange, targetLiftDepth);
        }
      });
      if (tr.doc.eq(docBefore)) break;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------------------------
// Keyboard handlers (pure transaction logic; return true when handled).

/** Enter in a group title. */
function titleEnterTr(tr, dispatch) {
  const t = types(tr.doc);
  const sel = tr.selection;
  if (sel.$from.parent.type !== t.title || sel.$to.parent !== sel.$from.parent) return false;
  if (!dispatch) return true;
  if (!sel.empty) tr.deleteSelection();
  const $pos = tr.selection.$from;
  const depth = $pos.depth;
  const groupNode = $pos.node(depth - 1);
  const groupPos = $pos.before(depth - 1);
  const title = $pos.parent;
  const offset = $pos.parentOffset;

  // Caret at the start of a non-empty title → open a line above the group.
  if (offset === 0 && title.content.size > 0) {
    const $g = tr.doc.resolve(groupPos);
    if ($g.parent.canReplaceWith($g.index(), $g.index(), t.paragraph)) {
      tr.insert(groupPos, t.paragraph.create());
      tr.scrollIntoView();
    }
    return true;
  }

  if (groupNode.attrs.collapsed) tr.setNodeMarkup(groupPos, undefined, { ...groupNode.attrs, collapsed: false });
  const bodyStart = $pos.after(depth);
  const rest = title.content.cut(offset);
  const first = groupNode.child(1);
  if (!rest.size && first.type === t.paragraph && first.content.size === 0) {
    tr.setSelection(TextSelection.create(tr.doc, bodyStart + 1));
  } else {
    // The text after the caret moves into a new first body paragraph.
    tr.insert(bodyStart, t.paragraph.create(null, rest));
    const cut = $pos.end(depth) - $pos.pos;
    if (cut > 0) tr.delete($pos.pos, $pos.end(depth));
    tr.setSelection(TextSelection.create(tr.doc, bodyStart - cut + 1));
  }
  tr.scrollIntoView();
  return true;
}

/** Backspace inside or right after a group. */
function backspaceTr(tr, dispatch) {
  const t = types(tr.doc);
  const sel = tr.selection;
  if (!sel.empty) return false;
  const $pos = sel.$from;
  if (!$pos.parent.isTextblock || $pos.parentOffset !== 0 || $pos.depth < 1) return false;
  const depth = $pos.depth;
  const container = $pos.node(depth - 1);
  const index = $pos.index(depth - 1);

  // 1) Start of a group title.
  if ($pos.parent.type === t.title) {
    const groupPos = $pos.before(depth - 1);
    if ($pos.parent.content.size > 0) return true; // never merge the title into the line above
    const bodyEmpty = container.childCount === 2 && isEmptyTextblock(container.child(1));
    if (!dispatch) return true;
    if (bodyEmpty) {
      removeGroupTr(tr, groupPos, container);
      return true;
    }
    // Empty title, non-empty body → dissolve the group, keep its content.
    unwrapGroupTr(tr, groupPos, { dropEmptyTitle: true }, true);
    return true;
  }

  // 2) Start of the first body block of a group → go to the end of the title (never merge with it).
  if (container.type === t.group && index === 1) {
    if (!dispatch) return true;
    const groupPos = $pos.before(depth - 1);
    if (isEmptyTextblock($pos.parent) && container.childCount > 2) {
      tr.delete($pos.before(depth), $pos.after(depth));
    }
    tr.setSelection(TextSelection.create(tr.doc, titleEnd(groupPos, tr.doc.nodeAt(groupPos))));
    tr.scrollIntoView();
    return true;
  }

  // 3) Start of a block right after a collapsed group → don't pull it into the hidden body.
  const prev = index > 0 ? container.child(index - 1) : null;
  if (prev && prev.type === t.group && prev.attrs.collapsed) {
    if (!dispatch) return true;
    const blockPos = $pos.before(depth);
    const groupPos = blockPos - prev.nodeSize;
    const isLast = index === container.childCount - 1;
    // Remove an empty line, unless it is the document's trailing line (trailing node would re-add it).
    if (isEmptyTextblock($pos.parent) && !(isLast && depth === 1)) {
      tr.delete(blockPos, $pos.after(depth));
    }
    tr.setSelection(TextSelection.create(tr.doc, titleEnd(groupPos, prev)));
    tr.scrollIntoView();
    return true;
  }
  return false;
}

/** Delete at the end of a group title. */
function deleteTr(tr, dispatch) {
  const t = types(tr.doc);
  const sel = tr.selection;
  if (!sel.empty) return false;
  const $pos = sel.$from;
  if ($pos.parent.type !== t.title || $pos.parentOffset !== $pos.parent.content.size) return false;
  const depth = $pos.depth;
  const group = $pos.node(depth - 1);
  if (!dispatch) return true;
  if (group.attrs.collapsed || group.childCount < 3) return true; // nothing visible / required body
  const first = group.child(1);
  const firstPos = $pos.after(depth);
  if (isEmptyTextblock(first)) {
    tr.delete(firstPos, firstPos + first.nodeSize);
    return true;
  }
  // Merge a plain, single-line paragraph into the title (titles hold one line of unformatted text).
  // Anything else (code block, divider, heading, formatted or multi-line text…) is never absorbed:
  // the caret just moves to the start of that block.
  if (first.type === t.paragraph) {
    let plain = true;
    first.forEach((child) => { if (!child.isText || child.marks.length || /[\r\n]/.test(child.text)) plain = false; });
    if (plain) {
      tr.delete(firstPos, firstPos + first.nodeSize);
      tr.insert($pos.pos, first.content);
      tr.setSelection(TextSelection.create(tr.doc, $pos.pos));
      return true;
    }
  }
  const target = Selection.findFrom(tr.doc.resolve(firstPos), 1, true);
  if (target) tr.setSelection(target).scrollIntoView();
  return true;
}

// ---------------------------------------------------------------------------------------------
// Context menu

/** Innermost group under the right-clicked element, or (no element: keyboard) around the selection. */
function groupFromTarget(editor, targetEl) {
  const { view, state } = editor;
  if (targetEl) {
    const el = targetEl.nodeType === 1 ? targetEl : targetEl.parentElement;
    const groupEl = el?.closest?.('section.group');
    if (!groupEl || !view.dom.contains(groupEl)) return null;
    const content = groupEl.querySelector(':scope > .group-content');
    if (!content) return null;
    let p;
    try { p = view.posAtDOM(content, 0); } catch { return null; }
    if (typeof p !== 'number' || p < 1 || p > state.doc.content.size) return null;
    const $p = state.doc.resolve(p);
    return $p.parent.type.name === 'group' && $p.depth > 0 ? { pos: $p.before(), node: $p.parent } : null;
  }
  return findGroupAround(state.selection);
}

/**
 * Right-click menu items for a group (French labels via t(), built on each call), or [] when `targetEl`
 * is not inside a group. Nested groups: the innermost one under the pointer. `targetEl` null (keyboard)
 * → the innermost group around the selection. Items: Copier le groupe, Couper le groupe, Dégrouper,
 * Réduire / Développer le groupe, Supprimer le groupe.
 */
export function groupContextItems(editor, targetEl, coords) {
  if (!editor || editor.isDestroyed || !editor.schema.nodes.group) return [];
  const found = groupFromTarget(editor, targetEl);
  if (!found) return [];
  const { pos, node } = found;
  const editable = editor.isEditable;
  const run = (fn) => () => {
    if (editor.isDestroyed) return;
    try { fn(editor.chain().focus(null, { scrollIntoView: false })).run(); } catch (err) { console.error(err); }
  };
  const canUnwrap = unwrapGroupTr(editor.state.tr, pos, { dropEmptyTitle: true }, false);
  const collapsed = !!node.attrs.collapsed;
  return [
    // The whole group (title, content, collapsed state) as a ProseMirror slice: Ctrl+V recreates it.
    ...blockClipboardItems(editor, pos, { copyLabel: t('Copier le groupe'), cutLabel: t('Couper le groupe') }),
    {
      label: t('Dégrouper'),
      icon: icon('ungroup', 16),
      disabled: !editable || !canUnwrap,
      // Own undo step, even right after typing.
      action: run((c) => c.command(({ tr }) => { closeHistory(tr); return true; }).unwrapGroup(pos)),
    },
    {
      label: collapsed ? t('Développer le groupe') : t('Réduire le groupe'),
      icon: icon(collapsed ? 'expand' : 'collapse', 16),
      disabled: !editable,
      action: run((c) => c.setGroupCollapsed(pos, !collapsed)),
    },
    {
      // Unlike « Dégrouper », the content goes too (one undo step).
      label: t('Supprimer le groupe'),
      icon: icon('trash', 16),
      danger: true,
      disabled: !editable,
      action: run((c) => c.deleteGroup(pos)),
    },
  ];
}

/** Deletes the group at `pos` (default: the innermost one around the selection) WITH its content. */
export function deleteGroupTr(tr, pos, dispatch = true) {
  let found;
  if (typeof pos === 'number') {
    const node = pos >= 0 && pos < tr.doc.content.size ? tr.doc.nodeAt(pos) : null;
    found = node?.type.name === 'group' ? { pos, node } : null;
  } else {
    found = findGroupAround(tr.selection);
  }
  if (!found) return false;
  return deleteBlockTr(tr, found.pos, dispatch);
}

// ---------------------------------------------------------------------------------------------
// Node view

/** Live node views, relabelled when the UI language changes. */
const LIVE_VIEWS = new Set();
onLanguageChange(() => LIVE_VIEWS.forEach((v) => { try { v.sync(); v.relabelTitle(); } catch { /* destroyed */ } }));

class GroupView {
  constructor({ node, getPos, editor }) {
    this.node = node;
    this.getPos = getPos;
    this.editor = editor;

    this.dom = document.createElement('section');
    this.dom.className = 'group';
    this.dom.setAttribute('data-group', '');

    this.gutter = document.createElement('div');
    this.gutter.className = 'group-gutter';
    this.gutter.contentEditable = 'false';

    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.className = 'group-toggle';
    this.button.tabIndex = -1;
    this.button.innerHTML = icon('chevronRight', 16);
    this.gutter.appendChild(this.button);

    this.contentDOM = document.createElement('div');
    this.contentDOM.className = 'group-content';

    this.hint = document.createElement('button');
    this.hint.type = 'button';
    this.hint.className = 'group-hint';
    this.hint.contentEditable = 'false';
    this.hint.tabIndex = -1;

    this.dom.append(this.gutter, this.contentDOM, this.hint);
    LIVE_VIEWS.add(this);

    const keep = (e) => { e.preventDefault(); };
    this.gutter.addEventListener('mousedown', keep);
    this.hint.addEventListener('mousedown', keep);
    this.button.addEventListener('click', (e) => {
      e.preventDefault();
      this.setCollapsed(!this.node.attrs.collapsed);
    });
    this.hint.addEventListener('click', (e) => {
      e.preventDefault();
      this.setCollapsed(false);
    });
    this.sync();
  }

  setCollapsed(collapsed) {
    const pos = typeof this.getPos === 'function' ? this.getPos() : undefined;
    if (typeof pos !== 'number' || !this.editor.isEditable) return;
    this.editor.commands.command(({ tr, dispatch }) => setGroupCollapsedTr(tr, pos, collapsed, !!dispatch));
  }

  sync() {
    const { collapsed } = this.node.attrs;
    const titleText = this.node.firstChild?.textContent?.trim() || '';
    this.dom.setAttribute('data-collapsed', collapsed ? 'true' : 'false');
    this.button.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    this.button.title = collapsed ? t('Développer') : t('Réduire');
    const verb = collapsed ? t('Développer le groupe') : t('Réduire le groupe');
    const label = titleText ? t('{action} « {title} »', { action: verb, title: titleText }) : verb;
    if (this.button.getAttribute('aria-label') !== label) this.button.setAttribute('aria-label', label);
    const n = Math.max(0, this.node.childCount - 1);
    const text = tp(n, '… {n} bloc masqué', '… {n} blocs masqués');
    if (this.hint.textContent !== text) this.hint.textContent = text;
    this.hint.title = t('Développer');
    this.hint.hidden = !collapsed;
  }

  /** Language change: the group title's placeholder (rendered once by renderHTML) follows the UI language. */
  relabelTitle() {
    const titleEl = this.contentDOM.querySelector(':scope > [data-group-title]');
    const placeholder = t(GROUP_TITLE_PLACEHOLDER);
    if (!titleEl || titleEl.getAttribute('data-placeholder') === placeholder) return;
    const observer = this.editor?.view?.domObserver; // not a document change: keep ProseMirror from re-reading it
    try {
      observer?.stop();
      titleEl.setAttribute('data-placeholder', placeholder);
    } finally {
      observer?.start();
    }
  }

  update(node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }

  stopEvent(event) {
    const target = event.target;
    return !!target && target instanceof globalThis.Node
      && (this.gutter.contains(target) || this.hint.contains(target));
  }

  destroy() {
    LIVE_VIEWS.delete(this);
  }

  ignoreMutation(mutation) {
    if (mutation.type === 'selection') return false;
    return !this.contentDOM.contains(mutation.target);
  }
}

// ---------------------------------------------------------------------------------------------
// Extensions

export const GroupTitle = Node.create({
  name: 'groupTitle',
  content: 'text*',
  marks: '',
  defining: true,
  selectable: false,

  addOptions() {
    return { HTMLAttributes: {}, placeholder: GROUP_TITLE_PLACEHOLDER };
  },

  parseHTML() {
    return [
      { tag: 'div[data-group-title]', priority: 60 },
      { tag: 'summary', priority: 60 },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(
      { class: 'group-title', 'data-group-title': '', 'data-placeholder': t(this.options.placeholder) },
      this.options.HTMLAttributes,
      HTMLAttributes,
    ), 0];
  },
});

const GroupNode = Node.create({
  name: 'group',
  group: 'block',
  content: 'groupTitle block+',
  defining: true,

  addOptions() {
    return { HTMLAttributes: {} };
  },

  addAttributes() {
    return {
      collapsed: {
        default: false,
        parseHTML: (el) => (el.tagName === 'DETAILS' ? !el.hasAttribute('open') : el.getAttribute('data-collapsed') === 'true'),
        renderHTML: (attrs) => ({ 'data-collapsed': attrs.collapsed ? 'true' : 'false' }),
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'section[data-group]',
        priority: 60,
        contentElement: (dom) => dom.querySelector(':scope > .group-content') || dom,
      },
      { tag: 'details', priority: 60 },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'section',
      mergeAttributes({ class: 'group', 'data-group': '' }, this.options.HTMLAttributes, HTMLAttributes),
      ['div', { class: 'group-content' }, 0],
    ];
  },

  addNodeView() {
    return (props) => new GroupView(props);
  },

  addCommands() {
    return {
      wrapInGroup: (options = {}) => ({ tr, dispatch }) => wrapInGroupTr(tr, options?.title, !!dispatch),
      // pos (optional) = the group to dissolve; default: the innermost group around the selection.
      unwrapGroup: (pos) => ({ tr, dispatch }) => unwrapGroupTr(tr, typeof pos === 'number' ? pos : undefined, { dropEmptyTitle: true }, !!dispatch),
      toggleGroupCollapsed: (pos) => ({ tr, dispatch }) => toggleGroupCollapsedTr(tr, typeof pos === 'number' ? pos : undefined, !!dispatch),
      setGroupCollapsed: (pos, collapsed) => ({ tr, dispatch }) => setGroupCollapsedTr(tr, pos, !!collapsed, !!dispatch),
      setAllGroupsCollapsed: (collapsed) => ({ tr, dispatch }) => setAllGroupsCollapsedTr(tr, !!collapsed, !!dispatch),
      // Deletes the group at `pos` (default: around the selection) and its content, as its own undo step.
      deleteGroup: (pos) => ({ tr, dispatch }) => deleteGroupTr(tr, typeof pos === 'number' ? pos : undefined, !!dispatch),
      // Overrides the core command of the same name (registered after it): see clearNodesKeepingGroupsTr.
      clearNodes: () => ({ tr, dispatch }) => clearNodesKeepingGroupsTr(tr, !!dispatch),
    };
  },

  addKeyboardShortcuts() {
    const run = (fn) => () => this.editor.commands.command(({ tr, dispatch }) => fn(tr, !!dispatch));
    const enter = run(titleEnterTr);
    return {
      [GROUP_SHORTCUTS.wrap]: () => this.editor.commands.wrapInGroup({}),
      // Mod-. toggles the nearest collapsible scope: the divider holding the caret, else the innermost
      // divider section or group around it (see findCollapsibleAt in divider.js).
      [GROUP_SHORTCUTS.toggle]: () => {
        const target = findCollapsibleAt(this.editor.state.selection);
        if (!target) return false;
        if (target.kind === 'divider') return this.editor.commands.toggleDividerCollapsed?.(target.pos) ?? false;
        return this.editor.commands.toggleGroupCollapsed(target.pos);
      },
      Enter: enter,
      'Shift-Enter': enter,
      'Mod-Enter': enter,
      Backspace: run(backspaceTr),
      Delete: run(deleteTr),
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: groupPluginKey,
        // Selection inside a hidden body (search result, undo, go to line…) → expand those groups.
        appendTransaction(trs, _old, state) {
          if (!trs.some((tr) => tr.selectionSet || tr.docChanged)) return null;
          const sel = state.selection;
          const hits = new Map();
          for (const h of [...hiddenGroupsAt(sel.$head), ...hiddenGroupsAt(sel.$anchor)]) hits.set(h.pos, h.node);
          if (!hits.size) return null;
          const tr = state.tr;
          for (const [pos, node] of hits) tr.setNodeMarkup(pos, undefined, { ...node.attrs, collapsed: false });
          tr.setMeta('addToHistory', false);
          return tr;
        },
      }),
    ];
  },
});

/** Bundles `group` + `groupTitle` so createEditor can register a single `Group` extension. */
export const Group = Extension.create({
  name: 'groupBundle',
  addExtensions() {
    // StructureClipboard (ext/clipboard.js): whole groups / dividers / code blocks on copy, cut and paste.
    return [GroupNode, GroupTitle, StructureClipboard];
  },
});

export { GroupNode };
export default Group;

/** Keyboard transaction logic, exposed for reuse/tests: fn(tr, dispatch) → boolean. */
export const groupKeyHandlers = Object.freeze({ enter: titleEnterTr, backspace: backspaceTr, delete: deleteTr });
