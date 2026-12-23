// Check lists (owner checklist-clipboard): « Liste de cases à cocher ».
//
// Nodes `taskList` (content `taskItem+`) and `taskItem` (attr `checked`: bool, content `paragraph block*`,
// nested), from @tiptap/extension-list. They behave like the other lists (Enter, Tab / Maj+Tab, Retour
// arrière, conversion bullet ⇄ numbered ⇄ check with the toolbar commands); the only visible difference is
// the Fluent checkbox drawn instead of the bullet (styles/tasklist.css). The text is never struck through.
//
// - Click on the box: toggles `checked` (normal undoable transaction, AttrStep — the caret does not move,
//   nothing scrolls). Read-only editor: nothing happens.
// - Ctrl+Entrée: toggles the item(s) holding the selection (all checked → all unchecked, else all checked).
// - Entrée never leaves the list (empty item: outdent when nested, else a new item); Maj+Entrée leaves it
//   (ext/enterKeys.js).
// - Ctrl+Maj+4 (CHECK_LIST_SHORTCUT): toggleTaskList(). TipTap's Mod-Shift-9 is our ordered list.
// - Markdown input rule (markdownShortcuts setting = enableInputRules): "[ ] " / "[x] " at the start of a
//   paragraph makes a check item; at the start of a bullet / numbered item it turns that item into a check
//   item; at the start of a check item it sets its state.
import { InputRule } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Fragment } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { canJoin, findWrapping } from '@tiptap/pm/transform';
import { icon } from '../../ui/icons.js';
import { t, onLanguageChange } from '../../i18n.js';
import { IS_MAC } from '../../platform.js';

/** Keyboard shortcut of the check list (TipTap notation; label « Ctrl+Maj+4 »). */
export const CHECK_LIST_SHORTCUT = IS_MAC ? 'Mod-Alt-4' : 'Mod-Shift-4'; // ⇧⌘4 takes a screenshot on macOS
/** Toggles the check item(s) at the selection. */
export const TOGGLE_CHECK_SHORTCUT = 'Mod-Enter';

const CHECK_INPUT = /^\s*\[([ xX]?)\]\s$/;

/**
 * Check items whose first line (first paragraph) touches the selection, innermost first in document order.
 * @param {import('@tiptap/pm/state').EditorState} state
 * @returns {{ pos: number, node: import('@tiptap/pm/model').Node }[]}
 */
export function taskItemsInSelection(state) {
  const { from, to, $from } = state.selection;
  if ($from.parent.type.spec.code) return [];
  const out = [];
  state.doc.nodesBetween(Math.max(0, from - 1), Math.min(state.doc.content.size, to + 1), (node, pos) => {
    if (node.type.name !== 'taskItem') return true;
    const first = node.firstChild;
    if (first) {
      const start = pos + 1;
      const end = start + first.nodeSize;
      if (start <= to && end >= from) out.push({ pos, node });
    }
    return true;
  });
  return out;
}

/** Sets `checked` on the given items (AttrStep: content, selection and positions are untouched). */
function setChecked(tr, items, checked) {
  for (const { pos, node } of items) {
    if (!!node.attrs.checked !== checked) tr.setNodeAttribute(pos, 'checked', checked);
  }
  return tr;
}

// ---------------------------------------------------------------------------------------------
// Node view: <li class="task-item"> [box] <div class="task-content">…</div></li>
// ---------------------------------------------------------------------------------------------

/** Live node views, relabelled when the UI language changes. */
const LIVE_VIEWS = new Set();
onLanguageChange(() => LIVE_VIEWS.forEach((v) => { try { v.render(v.node); } catch { /* destroyed */ } }));

class TaskItemView {
  constructor({ node, editor, getPos }) {
    LIVE_VIEWS.add(this);
    this.node = node;
    this.editor = editor;
    this.getPos = getPos;

    const li = document.createElement('li');
    li.className = 'task-item';
    li.dataset.type = 'taskItem';

    const box = document.createElement('span');
    box.className = 'task-checkbox';
    box.contentEditable = 'false';
    box.setAttribute('role', 'checkbox');
    box.innerHTML = icon('check', 16);
    // The box never takes the focus nor moves the caret: the editor keeps its selection.
    box.addEventListener('mousedown', (e) => { e.preventDefault(); });
    box.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.button === 0) this.toggle();
    });

    const content = document.createElement('div');
    content.className = 'task-content';

    li.append(box, content);
    this.dom = li;
    this.box = box;
    this.contentDOM = content;
    this.render(node);
  }

  render(node) {
    const checked = !!node.attrs.checked;
    this.dom.dataset.checked = String(checked);
    this.box.setAttribute('aria-checked', String(checked));
    this.box.setAttribute('aria-label', checked ? t('Tâche cochée') : t('Tâche non cochée'));
  }

  toggle() {
    const { editor } = this;
    if (editor.isDestroyed || !editor.isEditable) return;
    const pos = typeof this.getPos === 'function' ? this.getPos() : undefined;
    if (typeof pos !== 'number') return;
    const { state, view } = editor;
    const node = state.doc.nodeAt(pos);
    if (!node || node.type.name !== 'taskItem') return;
    view.dispatch(state.tr.setNodeAttribute(pos, 'checked', !node.attrs.checked));
  }

  update(node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.render(node);
    return true;
  }

  destroy() {
    LIVE_VIEWS.delete(this);
  }

  // ProseMirror must not handle events of the box (no selection change, no drag).
  stopEvent(event) {
    return this.box.contains(event.target);
  }

  ignoreMutation(mutation) {
    if (mutation.type === 'selection') return false;
    if (this.box.contains(mutation.target)) return true;
    return mutation.type === 'attributes' && mutation.target === this.dom;
  }
}

// ---------------------------------------------------------------------------------------------
// Markdown input rule
// ---------------------------------------------------------------------------------------------

/** Joins the list at `pos` with an identical list right before it. */
function joinBefore(tr, pos, type) {
  const $pos = tr.doc.resolve(pos);
  if ($pos.nodeBefore?.type === type && $pos.nodeAfter?.type === type && canJoin(tr.doc, pos)) tr.join(pos);
}

function checkInputRule(taskListType, taskItemType) {
  return new InputRule({
    find: CHECK_INPUT,
    handler: ({ state, range, match }) => {
      const tr = state.tr;
      const checked = /x/i.test(match[1] || '');
      const $start = tr.doc.resolve(range.from);
      const d = $start.depth;
      const parent = $start.parent;
      if (parent.type.name !== 'paragraph' || range.from !== $start.start()) return null;
      const item = d >= 2 ? $start.node(d - 1) : null;
      const isFirstChild = d >= 2 && $start.index(d - 1) === 0;

      // 1) "[x] " at the start of a check item: sets its state.
      if (item && isFirstChild && item.type === taskItemType) {
        tr.delete(range.from, range.to);
        tr.setNodeAttribute($start.before(d - 1), 'checked', checked);
        return undefined;
      }

      // 2) "- [ ] ": the first line of a bullet / numbered item becomes a check item (that item only).
      if (item && isFirstChild && item.type.name === 'listItem' && d >= 3) {
        const list = $start.node(d - 2);
        const listPos = $start.before(d - 2);
        const index = $start.index(d - 2);
        tr.delete(range.from, range.to);
        const cur = tr.doc.resolve(listPos).nodeAfter;
        const curItem = cur.child(index);
        let taskList;
        try {
          taskList = taskListType.createChecked(null, taskItemType.createChecked({ checked }, curItem.content));
        } catch {
          return null;
        }
        const nodes = [];
        const before = [];
        const after = [];
        cur.forEach((child, _o, i) => { if (i < index) before.push(child); else if (i > index) after.push(child); });
        if (before.length) nodes.push(list.type.create(cur.attrs, before));
        nodes.push(taskList);
        if (after.length) {
          const attrs = { ...cur.attrs };
          if (list.type.name === 'orderedList') attrs.start = (Number(cur.attrs.start) || 1) + index + 1;
          nodes.push(list.type.create(attrs, after));
        }
        tr.replaceWith(listPos, listPos + cur.nodeSize, Fragment.fromArray(nodes));
        const taskPos = listPos + (before.length ? nodes[0].nodeSize : 0);
        tr.setSelection(TextSelection.create(tr.doc, taskPos + 3));
        if (!after.length) joinBefore(tr, taskPos + taskList.nodeSize, taskListType);
        if (!before.length) joinBefore(tr, taskPos, taskListType);
        return undefined;
      }

      // 3) Any other paragraph: wrap it in a check list (joined with a check list right before it).
      const blockRange = $start.blockRange();
      const wrapping = blockRange && findWrapping(blockRange, taskItemType, { checked });
      if (!wrapping) return null;
      tr.delete(range.from, range.to);
      const wrapRange = tr.doc.resolve(range.from).blockRange();
      if (!wrapRange) return null;
      tr.wrap(wrapRange, wrapping);
      const before = tr.doc.resolve(range.from - 1).nodeBefore;
      if (before && before.type === taskListType && canJoin(tr.doc, range.from - 1)) tr.join(range.from - 1);
      return undefined;
    },
  });
}

// ---------------------------------------------------------------------------------------------
// Extensions
// ---------------------------------------------------------------------------------------------

export const CarnetTaskList = TaskList.extend({
  addKeyboardShortcuts() {
    // Replaces TipTap's Mod-Shift-9 (= ordered list in Carnet).
    return { [CHECK_LIST_SHORTCUT]: () => this.editor.commands.toggleTaskList() };
  },
});

export const CarnetTaskItem = TaskItem.extend({
  addOptions() {
    return { ...this.parent?.(), nested: true };
  },

  addCommands() {
    return {
      /** Toggles the check item(s) at the selection; false when the selection holds none. */
      toggleTaskChecked: () => ({ state, tr, dispatch }) => {
        const items = taskItemsInSelection(state);
        if (!items.length) return false;
        if (dispatch) setChecked(tr, items, !items.every(({ node }) => node.attrs.checked));
        return true;
      },
    };
  },

  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      [TOGGLE_CHECK_SHORTCUT]: () => this.editor.commands.toggleTaskChecked(),
    };
  },

  addNodeView() {
    return (props) => new TaskItemView(props);
  },

  addInputRules() {
    return [checkInputRule(this.editor.schema.nodes.taskList, this.type)];
  },
});
