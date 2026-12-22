// Tools drawn on a table (the engine is ext/table.js, which also owns column resizing):
// - a grip above the current column and one left of the current row: click = select it and open its menu,
//   Maj+click = extend the selection, drag = move it (a line shows where it will land, Échap cancels);
// - « + » strips along the right and bottom edges: one more column / row.
//
// « Current » is the cell under the pointer, else the one holding the caret (then the tools are drawn discreetly, so
// that they do not disturb typing).
//
// Everything lives in ONE overlay (`.table-tools`) next to the document inside its scroll container `.editor-host`,
// never inside the ProseMirror DOM: it scrolls with the text, cannot reach the document, the clipboard or an
// export, and is not printed (styles/table.css). It is only created once a table needs it. Positions are measured
// again after anything that can move the table: transactions, sizes (ResizeObserver), scrolling, zoom / theme.
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { CellSelection, TableMap, cellAround } from '@tiptap/pm/tables';
import { TABLE_LIMITS, cellNodes, tableInfo } from './table.js';
import { icon } from '../../ui/icons.js';
import { showContextMenu } from '../../ui/contextMenu.js';
import { pickColor } from '../../ui/colorPicker.js';
import { HIGHLIGHT_PALETTE, hlSwatch, shortcutLabel } from '../../ui/toolbar.js';
import { tableStyleItem, wholeTableItem } from './tableMenu.js';
import { t, tp } from '../../i18n.js';

export const tableHandlesKey = new PluginKey('carnetTableHandles');

/** The pointer keeps the tools of the last table this far outside of it (px), to reach them. */
const REACH = 28;
/** Pointer travel that turns a press on a grip into a drag (px). */
const DRAG_START = 4;
/** Longest side of a grip (px); shorter on small rows / columns, hidden under GRIP_MIN. */
const GRIP_LENGTH = 28;
const GRIP_MIN = 8;
/** Depth of a grip, and how much of it is outside the table (px); smaller next to text under SMALL_TEXT px. */
const GRIP = { depth: 18, out: 13 };
const SMALL_GRIP = { depth: 12, out: 9 };
const SMALL_TEXT = 12;
/** Distance to the edge of the view where dragging scrolls (px). */
const SCROLL_ZONE = 36;

const AXES = {
  row: { start: 'top', end: 'bottom', size: 'height', first: 'top', last: 'bottom' },
  col: { start: 'left', end: 'right', size: 'width', first: 'left', last: 'right' },
};

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

// ---------------------------------------------------------------------------------------------
// Table geometry and grid helpers
// ---------------------------------------------------------------------------------------------

/** The table drawn in `wrap`: { wrap, dom, rows, cols, node, pos, map }, null when it is gone. */
function tableOf(view, wrap) {
  const dom = wrap?.querySelector(':scope > table');
  const body = dom?.tBodies[0];
  if (!body || !view.dom.contains(wrap)) return null;
  let pos;
  try { pos = view.posAtDOM(body, 0) - 1; } catch { return null; }
  const node = pos >= 0 ? view.state.doc.nodeAt(pos) : null;
  if (node?.type.name !== 'table') return null;
  const map = TableMap.get(node);
  const cols = dom.querySelector(':scope > colgroup')?.children;
  if (body.children.length !== map.height || cols?.length !== map.width) return null;
  return { wrap, dom, rows: body.children, cols, node, pos, map };
}

/** Line (row / column) under a client coordinate; the first / last one outside the table. */
function lineAt(lines, axis, value) {
  const { end } = AXES[axis];
  let low = 0;
  let high = lines.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (lines[mid].getBoundingClientRect()[end] > value) high = mid; else low = mid + 1;
  }
  return low;
}

/** Position before the table holding the selection, or -1. */
function selectedTable(state) {
  const { selection } = state;
  const $p = selection instanceof CellSelection ? selection.$headCell : selection.$head;
  for (let d = $p.depth; d > 0; d--) if ($p.node(d).type.name === 'table') return $p.before(d);
  return -1;
}

/** Whole rows / columns selected in the table: [from, to), or null. */
function selectedLines(state, table, axis) {
  const { selection } = state;
  if (!(selection instanceof CellSelection) || selection.$anchorCell.before(-1) !== table.pos) return null;
  const start = table.pos + 1;
  const { map } = table;
  const rect = map.rectBetween(selection.$anchorCell.pos - start, selection.$headCell.pos - start);
  if (axis === 'row') return rect.left === 0 && rect.right === map.width ? [rect.top, rect.bottom] : null;
  return rect.top === 0 && rect.bottom === map.height ? [rect.left, rect.right] : null;
}

/** openGaps(map, axis)[i]: no merged cell runs across the limit between the lines i - 1 and i. */
function openGaps(map, axis) {
  const { width, height, map: cells } = map;
  const count = axis === 'row' ? height : width;
  const across = axis === 'row' ? width : height;
  const step = axis === 'row' ? width : 1;
  const next = axis === 'row' ? 1 : width;
  const out = new Array(count + 1).fill(true);
  for (let i = 1; i < count; i++) {
    for (let k = 0; k < across; k++) {
      const at = i * step + k * next;
      if (cells[at] === cells[at - step]) { out[i] = false; break; }
    }
  }
  return out;
}

/** [from, to) extended so that no merged cell is cut. */
function wholeLines(gaps, from, to) {
  let a = from;
  let b = to;
  while (!gaps[a]) a--;
  while (!gaps[b]) b++;
  return [a, b];
}

/** Command: selects the lines [from, to) of the table at `pos`. */
const selectLines = (axis, from, to, pos) => ({ tr, dispatch }) => {
  const node = tr.doc.nodeAt(pos);
  if (node?.type.name !== 'table') return false;
  const map = TableMap.get(node);
  const count = axis === 'row' ? map.height : map.width;
  if (from < 0 || to > count || from >= to) return false;
  if (!dispatch) return true;
  const at = (row, col) => pos + 1 + map.map[row * map.width + col];
  tr.setSelection(axis === 'row'
    ? CellSelection.create(tr.doc, at(from, 0), at(to - 1, map.width - 1))
    : CellSelection.create(tr.doc, at(0, from), at(map.height - 1, to - 1)));
  return true;
};

// ---------------------------------------------------------------------------------------------
// Grip menus (same words and icons as the context menu of a cell, ext/tableMenu.js, whose submenus about the whole
// table end them)
// ---------------------------------------------------------------------------------------------

const isHex = (c) => /^#[0-9a-f]{6}$/.test(String(c ?? ''));

/**
 * Menu of the selected rows (axis 'row') or columns ('col').
 * @param at { x, y } client coordinates of the menu, where the color picker opens too
 */
function lineMenu(editor, axis, at) {
  const { state } = editor;
  const info = tableInfo(state);
  if (!info) return [];
  const row = axis === 'row';
  const { first, last } = AXES[axis];
  const from = info.rect[first];
  const n = info.rect[last] - from;
  const [a, b] = wholeLines(openGaps(info.map, axis), from, from + n);

  const focus = () => { if (!editor.view.hasFocus()) editor.view.focus(); };
  const can = (name, ...args) => { try { return !!editor.can()[name](...args); } catch { return false; } };
  const item = (label, iconName, name, args = [], extra = {}) => ({
    label,
    icon: icon(iconName, 16),
    disabled: !can(name, ...args),
    action: () => { if (!editor.isDestroyed) { focus(); editor.commands[name](...args); } },
    ...extra,
  });

  /** Value shared by every selected cell, undefined when they differ. */
  const common = (read) => {
    const cells = cellNodes(info.node);
    const values = info.map.cellsInRect(info.rect).map((p) => read(cells.get(p)));
    return values.every((v) => v === values[0]) ? values[0] : undefined;
  };

  const fill = common((cell) => cell.attrs.background ?? null);
  const customFill = isHex(fill) ? fill : null;
  const pickFill = async () => {
    const color = await pickColor({ ...at, value: customFill, title: 'Couleur de fond' }); // pickColor translates its title
    if (!color || editor.isDestroyed) return;
    focus();
    editor.commands.setCellBackground(color);
  };
  const fills = [
    ...HIGHLIGHT_PALETTE.map((c) => item(t(c.label), '', 'setCellBackground', [c.id], { icon: hlSwatch(c.id, { checked: fill === c.id }) })),
    'separator',
    { label: t('Personnalisée…'), icon: hlSwatch(customFill, { checked: !!customFill }), action: pickFill },
    item(t('Aucune couleur'), 'eraser', 'setCellBackground', [null], { disabled: fill === null }),
  ];

  const valign = common((cell) => cell.attrs.valign);
  const vertical = [['top', 'En haut', 'valignTop'], ['middle', 'Au milieu', 'valignMiddle'], ['bottom', 'En bas', 'valignBottom']]
    .map(([v, label, ico]) => item(t(label), ico, 'setCellVAlign', [v], { checked: valign === v }));
  const align = common((cell) => cell.firstChild?.attrs.textAlign || 'left');
  const horizontal = [['left', 'Aligner à gauche', 'alignLeft'], ['center', 'Centrer', 'alignCenter'], ['right', 'Aligner à droite', 'alignRight'],
    ['justify', 'Justifier', 'alignJustify']].map(([v, label, ico]) => item(t(label), ico, 'setTextAlign', [v], { checked: align === v }));

  const move = (to, arrow) => [[{ from: a, count: b - a, to }], { shortcut: shortcutLabel(`Alt+Maj+${arrow}`) }];
  const header = from === 0;
  const erase = item(t('Effacer le contenu'), 'eraser', 'clearTableCells');
  const whole = ['separator', tableStyleItem(editor, info, at), wholeTableItem(editor, info)];

  if (row) {
    return [
      item(t('Insérer une ligne au-dessus'), 'rowAbove', 'addRowBefore'),
      item(t('Insérer une ligne en dessous'), 'rowBelow', 'addRowAfter'),
      'separator',
      item(t('Déplacer vers le haut'), 'moveUp', 'moveTableRow', ...move(a - 1, '↑')),
      item(t('Déplacer vers le bas'), 'moveDown', 'moveTableRow', ...move(b, '↓')),
      item(tp(n, 'Dupliquer la ligne', 'Dupliquer les {n} lignes'), 'copy', 'duplicateTableRow'),
      'separator',
      header && item(t('Ligne d’en-tête'), 'headerRow', 'toggleHeaderRow', [], { checked: info.hasHeaderRow }),
      { label: t('Couleur de fond'), icon: icon('fillColor', 16), submenu: fills },
      { label: t('Alignement vertical'), icon: icon('valignMiddle', 16), submenu: vertical },
      'separator',
      erase,
      item(tp(n, 'Supprimer la ligne', 'Supprimer les {n} lignes'), 'trash', 'deleteRow', [], { danger: true }),
      ...whole,
    ];
  }
  const sort = [
    item(t('Croissant (A à Z, 0 à 9)'), 'sortAsc', 'sortTable', [{ column: from, direction: 'asc' }]),
    item(t('Décroissant (Z à A, 9 à 0)'), 'sortDesc', 'sortTable', [{ column: from, direction: 'desc' }]),
  ];
  const widths = [
    n === 1 && item(t('Ajuster au contenu'), 'fitContent', 'fitTableColumns', [{ column: from }]),
    item(t('Colonnes de même largeur'), 'evenColumns', 'distributeTableColumns'),
  ];
  return [
    item(t('Insérer une colonne à gauche'), 'columnLeft', 'addColumnBefore'),
    item(t('Insérer une colonne à droite'), 'columnRight', 'addColumnAfter'),
    'separator',
    item(t('Déplacer vers la gauche'), 'moveLeft', 'moveTableColumn', ...move(a - 1, '←')),
    item(t('Déplacer vers la droite'), 'moveRight', 'moveTableColumn', ...move(b, '→')),
    item(tp(n, 'Dupliquer la colonne', 'Dupliquer les {n} colonnes'), 'copy', 'duplicateTableColumn'),
    'separator',
    header && item(t('Colonne d’en-tête'), 'headerColumn', 'toggleHeaderColumn', [], { checked: info.hasHeaderColumn }),
    { label: t('Couleur de fond'), icon: icon('fillColor', 16), submenu: fills },
    sort.some((s) => !s.disabled) && { label: t('Trier selon cette colonne'), icon: icon('sortAsc', 16), submenu: sort },
    { label: t('Alignement du texte'), icon: icon('alignLeft', 16), submenu: horizontal },
    { label: t('Largeur'), icon: icon('fullWidth', 16), submenu: widths },
    'separator',
    erase,
    item(tp(n, 'Supprimer la colonne', 'Supprimer les {n} colonnes'), 'trash', 'deleteColumn', [], { danger: true }),
    ...whole,
  ];
}

// ---------------------------------------------------------------------------------------------
// Overlay
// ---------------------------------------------------------------------------------------------

class TableTools {
  constructor(editor, view) {
    this.editor = editor;
    this.view = view;
    this.root = null; // overlay, created by mount()
    this.host = null;
    this.hover = null; // .table-wrap under (or near) the pointer
    this.x = 0; // last pointer position
    this.y = 0;
    this.pressing = false; // the mouse is selecting text / cells or resizing a column
    this.menu = null; // { el, wrap, axis, index } while a grip's menu is open
    this.closed = null; // last grip menu closed: { axis, index, time }
    this.drag = null;
    this.observed = null; // .table-wrap being watched
    this.frame = 0;

    this.life = new AbortController();
    const { signal } = this.life;
    const { dom } = view;
    dom.addEventListener('mousemove', (e) => this.onMove(e), { signal });
    dom.addEventListener('mouseleave', (e) => this.onLeave(e), { signal });
    dom.addEventListener('keydown', (e) => {
      // Typing: the tools go back to the caret, even with the pointer resting on another table.
      if (this.hover && !['Shift', 'Control', 'Alt', 'AltGraph', 'Meta'].includes(e.key)) { this.hover = null; this.schedule(); }
    }, { signal });
    for (const type of ['focus', 'blur']) dom.addEventListener(type, () => this.schedule(), { signal });
    // Scroll events do not bubble: this one is the horizontal scrolling of a wide table.
    dom.addEventListener('scroll', () => this.schedule(), { signal, capture: true, passive: true });
    window.addEventListener('mouseup', () => {
      if (this.pressing) { this.pressing = false; this.schedule(); }
    }, { signal, capture: true });

    this.sizes = new ResizeObserver(() => this.render()); // before the frame is painted
    this.styles = new MutationObserver(() => this.schedule()); // zoom, font, « Retour automatique »
    this.menuWatch = new MutationObserver(() => { if (!this.menu?.el.isConnected) this.menuClosed(); });
    this.schedule();
  }

  // ---- life cycle ------------------------------------------------------------------------------

  /** Creates the overlay next to the document. False when the editor is not in the application's page. */
  mount() {
    const host = this.view.dom.closest('.editor-host');
    if (!host) return false;
    if (this.root && this.host === host) return true;
    this.unmount();
    this.host = host;
    const { signal } = this.mounted = new AbortController();
    const root = document.createElement('div');
    root.className = 'table-tools';
    root.hidden = true;
    const button = (cls, label, glyph) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.tabIndex = -1; // everything is in the context menu (Maj+F10) for the keyboard
      el.className = cls;
      el.title = label;
      el.setAttribute('aria-label', label);
      el.innerHTML = icon(glyph, 14);
      root.append(el);
      return el;
    };
    const mark = (cls) => { const el = document.createElement('div'); el.className = cls; el.hidden = true; root.append(el); return el; };
    this.band = mark('tt-band');
    this.addCol = button('tt-add tt-add-col', t('Ajouter une colonne'), 'add');
    this.addRow = button('tt-add tt-add-row', t('Ajouter une ligne'), 'add');
    this.grips = {
      row: button('tt-grip tt-row', t('Ligne : cliquer pour le menu, faire glisser pour déplacer'), 'dragHandle'),
      col: button('tt-grip tt-col', t('Colonne : cliquer pour le menu, faire glisser pour déplacer'), 'dragHandle'),
    };
    this.line = mark('tt-drop');

    root.addEventListener('mousedown', (e) => e.preventDefault(), { signal }); // the editor keeps the focus
    root.addEventListener('mousemove', (e) => { if (!this.press) this.onMove(e); }, { signal });
    root.addEventListener('mouseleave', (e) => this.onLeave(e), { signal });
    root.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const axis = ['row', 'col'].find((k) => this.grips[k].contains(e.target));
      if (axis && !this.drag) this.openMenu(axis);
    }, { signal });
    this.addRow.addEventListener('click', () => this.append('row'), { signal });
    this.addCol.addEventListener('click', () => this.append('col'), { signal });
    for (const axis of ['row', 'col']) this.bindGrip(axis, signal);
    host.addEventListener('scroll', () => { if (!root.hidden) this.schedule(); }, { signal, passive: true });
    host.append(root);
    this.root = root;
    return true;
  }

  unmount() {
    this.mounted?.abort();
    this.root?.remove();
    this.root = null;
    this.host = null;
  }

  destroy() {
    this.endDrag(false);
    this.menu?.close();
    this.life.abort();
    this.sizes.disconnect();
    this.styles.disconnect();
    this.menuWatch.disconnect();
    cancelAnimationFrame(this.frame);
    this.destroyed = true;
    this.unmount();
  }

  update(view, prev) {
    const { state } = view;
    if (state.doc === prev.doc && state.selection.eq(prev.selection)) return;
    if (state.doc !== prev.doc && this.press) this.endDrag(false); // the document changed under the pointer
    if (this.isShown() || this.hover || selectedTable(state) >= 0) this.schedule();
  }

  isShown() { return !!this.root && !this.root.hidden; }

  schedule() {
    if (this.frame || this.destroyed) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.render(); });
  }

  hide() {
    if (!this.isShown()) return;
    this.root.hidden = true;
    this.target = null;
    this.watch(null);
  }

  /** Follows the size of everything that can move the table (its wrap, the document, the window). */
  watch(wrap) {
    if (this.observed === wrap) return;
    this.observed = wrap;
    this.sizes.disconnect();
    this.styles.disconnect();
    if (!wrap) return;
    for (const el of [this.host, this.view.dom, wrap, wrap.firstElementChild]) this.sizes.observe(el);
    for (const el of [document.documentElement, this.host.parentElement]) {
      if (el) this.styles.observe(el, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] });
    }
  }

  // ---- which table, row and column -----------------------------------------------------------------

  onMove(e) {
    if (this.drag) return;
    // On a grip, which is outside the table, the other axis stays where it was.
    if (!this.grips?.row.contains(e.target)) this.x = e.clientX;
    if (!this.grips?.col.contains(e.target)) this.y = e.clientY;
    if (e.buttons) {
      // Selecting cells or text, resizing a column: the tools would be in the way.
      if (!this.pressing) { this.pressing = true; this.schedule(); }
      return;
    }
    this.pressing = false;
    const wrap = e.target instanceof Element ? e.target.closest('.table-wrap') : null;
    if (wrap) this.hover = wrap;
    if (this.hover) this.schedule(); // resolve() drops it when the pointer is too far
  }

  onLeave(e) {
    const to = e.relatedTarget;
    if (!this.hover || (to instanceof Node && (this.view.dom.contains(to) || this.root?.contains(to)))) return;
    this.hover = null;
    this.schedule();
  }

  /** { table, row, col, mode: 'hover' | 'caret' } to draw, or null. */
  resolve() {
    const { view } = this;
    if (this.drag) return this.drag.target;
    if (!view.editable || this.pressing) return null;
    if (this.menu) {
      const table = tableOf(view, this.menu.wrap);
      const { row, col } = this.menu;
      return table && row < table.map.height && col < table.map.width ? { table, row, col, mode: 'hover' } : null;
    }
    if (this.hover) {
      const table = tableOf(view, this.hover);
      const box = this.hover.getBoundingClientRect();
      if (table && box.width && this.x > box.left - REACH && this.x < box.right + REACH && this.y > box.top - REACH && this.y < box.bottom + REACH) {
        return { table, row: lineAt(table.rows, 'row', this.y), col: lineAt(table.cols, 'col', this.x), mode: 'hover' };
      }
      this.hover = null;
    }
    if (!view.hasFocus()) return null;
    const pos = selectedTable(view.state);
    if (pos < 0) return null;
    const dom = view.nodeDOM(pos);
    const table = dom instanceof Element ? tableOf(view, dom) : null;
    if (!table) return null;
    const { selection } = view.state;
    const $cell = selection instanceof CellSelection ? selection.$headCell : cellAround(selection.$head);
    if (!$cell) return null;
    const rect = table.map.findCell($cell.pos - pos - 1);
    return { table, row: rect.top, col: rect.left, mode: 'caret' };
  }

  // ---- drawing -------------------------------------------------------------------------------------

  render() {
    if (this.destroyed || this.view.isDestroyed) return;
    const target = this.resolve();
    const box = target?.table.dom.getBoundingClientRect();
    if (!box?.width || !box.height || !this.mount()) { // no table, or not displayed (other tab, collapsed section)
      if (this.menu) this.menu.close();
      this.hide();
      return;
    }
    this.target = target;
    const { root, host } = this;
    const { table, mode } = target;
    root.hidden = false;
    root.dataset.mode = this.drag ? 'drag' : mode;
    this.watch(table.wrap);
    const small = parseFloat(getComputedStyle(table.dom).fontSize) < SMALL_TEXT;
    root.classList.toggle('is-small', small);
    const { depth, out } = small ? SMALL_GRIP : GRIP;

    // Client coordinates → coordinates of the scrolled content of the host.
    const frame = host.getBoundingClientRect();
    const dx = host.scrollLeft - frame.left - host.clientLeft;
    const dy = host.scrollTop - frame.top - host.clientTop;
    const put = (el, left, top, width, height) => {
      el.style.cssText = `left:${left + dx}px;top:${top + dy}px;width:${width}px;height:${height}px`;
    };
    // Visible part of the table: a wide one scrolls inside its wrap.
    const wrap = table.wrap.getBoundingClientRect();
    const view = {
      left: Math.max(box.left, wrap.left), right: Math.min(box.right, wrap.right), top: box.top, bottom: box.bottom,
    };
    // … and of that in the window.
    const seen = {
      left: Math.max(view.left, frame.left + out), right: Math.min(view.right, frame.left + host.clientWidth),
      top: Math.max(view.top, frame.top + (mode === 'hover' ? out : 0)), bottom: Math.min(view.bottom, frame.top + host.clientHeight),
    };
    this.geometry = { box, view, seen };

    for (const axis of ['row', 'col']) {
      const { start, end } = AXES[axis];
      const grip = this.grips[axis];
      const lines = axis === 'row' ? table.rows : table.cols;
      const index = target[axis];
      const r = lines[index].getBoundingClientRect();
      const from = Math.max(r[start], seen[start]);
      const to = Math.min(r[end], seen[end]);
      const dragged = this.drag?.axis === axis;
      const length = Math.min(GRIP_LENGTH, (dragged ? GRIP_LENGTH : to - from) - 2);
      grip.hidden = length < GRIP_MIN || (this.drag && !dragged)
        || (axis === 'col' && (seen.top > view.bottom - GRIP_MIN || (mode === 'caret' && view.top < frame.top)));
      const lines2 = grip.hidden ? null : selectedLines(this.view.state, table, axis);
      const active = !!lines2 && index >= lines2[0] && index < lines2[1];
      grip.classList.toggle('is-active', active || dragged);
      if (grip.hidden) continue;
      const middle = dragged ? clamp(axis === 'row' ? this.drag.y : this.drag.x, view[start], view[end]) : (from + to) / 2;
      // Mostly outside the table, the rest within the cell padding.
      if (axis === 'row') put(grip, seen.left - out, middle - length / 2, depth, length);
      else put(grip, middle - length / 2, seen.top - out, length, depth);
    }

    // The column strip follows the right edge of the table: not shown while that edge is scrolled out of view.
    this.addCol.hidden = !!this.drag || table.map.width >= TABLE_LIMITS.maxCols || box.right > wrap.right + 1;
    if (!this.addCol.hidden) {
      put(this.addCol, view.right + 3, view.top, 0, view.bottom - view.top);
      this.addCol.style.removeProperty('width'); // styles/table.css: follows the zoom
      this.addCol.style.setProperty('--tt-middle', `${(seen.top + Math.max(seen.top, seen.bottom)) / 2 - view.top}px`);
    }
    this.addRow.hidden = !!this.drag;
    if (!this.addRow.hidden) {
      put(this.addRow, view.left, wrap.bottom + 3, view.right - view.left, 0); // under the scroll bar of a wide table
      this.addRow.style.removeProperty('height');
      this.addRow.style.setProperty('--tt-middle', `${(seen.left + Math.max(seen.left, seen.right)) / 2 - view.left}px`);
    }
    this.renderDrag(put);
  }

  // ---- strips ------------------------------------------------------------------------------------

  append(axis) {
    const table = this.target && tableOf(this.view, this.target.table.wrap);
    if (!table || !this.view.editable) return;
    const { commands } = this.editor;
    if (axis === 'row') commands.addTableRowAt(table.map.height, table.pos);
    else if (commands.addTableColumnAt(table.map.width, table.pos)) table.wrap.scrollLeft = table.wrap.scrollWidth;
    this.schedule();
  }

  // ---- grips: click ------------------------------------------------------------------------------

  bindGrip(axis, signal) {
    const grip = this.grips[axis];
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !e.isPrimary || !this.target || !this.view.editable) return;
      const index = this.target[axis];
      const { closed } = this;
      // The press that closed this grip's own menu does not open it again.
      const again = !!closed && closed.axis === axis && closed.index === index && performance.now() - closed.time < 80;
      this.press = { axis, index, x: e.clientX, y: e.clientY, id: e.pointerId, again };
      try { grip.setPointerCapture(e.pointerId); } catch { /* synthetic event */ }
    }, { signal });
    grip.addEventListener('pointermove', (e) => {
      const { press } = this;
      if (!press || press.axis !== axis || e.pointerId !== press.id) return;
      if (!this.drag) {
        if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < DRAG_START || !this.startDrag(axis, press.index)) return;
      }
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
      this.schedule();
    }, { signal });
    grip.addEventListener('pointerup', (e) => {
      const { press } = this;
      if (!press || press.axis !== axis || e.button !== 0) return;
      if (this.drag) { this.drag.x = e.clientX; this.drag.y = e.clientY; this.render(); this.endDrag(true); return; }
      this.press = null;
      if (e.shiftKey) this.extend(axis, press.index);
      else if (!press.again) this.openMenu(axis);
    }, { signal });
    for (const type of ['pointercancel', 'lostpointercapture']) grip.addEventListener(type, () => this.endDrag(false), { signal });
    grip.addEventListener('click', (e) => { if (e.detail === 0) this.openMenu(axis); }, { signal }); // assistive technologies
  }

  select(axis, from, to, pos) {
    if (!this.view.hasFocus()) this.view.focus(); // now, not later like the focus() command: the menu takes the focus next
    return this.editor.commands.command(selectLines(axis, from, to, pos));
  }

  /** Maj+click: selection extended to this row / column. */
  extend(axis, index) {
    const table = this.target && tableOf(this.view, this.target.table.wrap);
    if (!table) return;
    const now = selectedLines(this.view.state, table, axis) || [index, index + 1];
    this.select(axis, Math.min(now[0], index), Math.max(now[1], index + 1), table.pos);
  }

  openMenu(axis) {
    const table = this.target && tableOf(this.view, this.target.table.wrap);
    if (!table || !this.view.editable) return;
    const { row, col } = this.target;
    const index = this.target[axis];
    // A grip inside a selection of several rows / columns works on all of them.
    const now = selectedLines(this.view.state, table, axis);
    if (!(now && index >= now[0] && index < now[1]) && !this.select(axis, index, index + 1, table.pos)) return;
    const r = this.grips[axis].getBoundingClientRect();
    const at = { x: r.left, y: r.bottom + 4 }; // under the grip: the selected row / column stays visible
    const items = lineMenu(this.editor, axis, at).filter(Boolean);
    if (!items.length) return;
    const close = showContextMenu(at.x, at.y, items);
    const el = [...document.querySelectorAll('.ctx-menu')].pop();
    this.menu = { el, close, wrap: table.wrap, axis, index, row, col };
    this.menuWatch.observe(document.body, { childList: true });
    this.render();
  }

  menuClosed() {
    this.menuWatch.disconnect();
    const { menu } = this;
    this.menu = null;
    if (!menu || this.destroyed) return;
    this.closed = { axis: menu.axis, index: menu.index, time: performance.now() };
    // Closed with Échap or by a click elsewhere: back to the document, with the row / column still selected.
    const { activeElement } = document;
    if ((!activeElement || activeElement === document.body) && document.hasFocus() && this.host && !this.host.hidden) this.view.focus();
    this.schedule();
  }

  // ---- grips: drag -------------------------------------------------------------------------------

  startDrag(axis, index) {
    const table = this.target && tableOf(this.view, this.target.table.wrap);
    if (!table || index >= (axis === 'row' ? table.rows : table.cols).length) return false;
    const { start, end } = AXES[axis];
    const gaps = openGaps(table.map, axis);
    const now = selectedLines(this.view.state, table, axis);
    const [from, to] = now && index >= now[0] && index < now[1] ? now : [index, index + 1];
    // Limits between the lines, from the edge of the table (which may scroll during the drag).
    const lines = [...(axis === 'row' ? table.rows : table.cols)].map((el) => el.getBoundingClientRect());
    const origin = table.dom.getBoundingClientRect()[start];
    const limits = [lines[0][start], ...lines.map((r) => r[end])].map((v) => v - origin);
    const life = new AbortController();
    const { signal } = life;
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      this.endDrag(false);
    }, { signal, capture: true });
    window.addEventListener('blur', () => this.endDrag(false), { signal });
    this.drag = {
      axis, gaps, limits, life, block: wholeLines(gaps, from, to), gap: null, x: this.press.x, y: this.press.y, scroll: 0,
      target: { ...this.target, table, mode: 'hover' },
    };
    return true;
  }

  /** Source highlight and drop line; scrolls when the pointer is near an edge. */
  renderDrag(put) {
    const { drag } = this;
    this.root.classList.toggle('is-dragging', !!drag);
    this.band.hidden = !drag;
    this.line.hidden = true;
    if (!drag) return;
    const { axis, gaps, limits, block: [from, to] } = drag;
    const { start, end } = AXES[axis];
    const { box, view } = this.geometry;
    const pointer = axis === 'row' ? drag.y : drag.x;
    let gap = 0;
    let best = Infinity;
    gaps.forEach((open, i) => {
      const d = open ? Math.abs(box[start] + limits[i] - pointer) : Infinity;
      if (d < best) { best = d; gap = i; }
    });
    drag.gap = gap >= from && gap <= to ? null : gap; // null: stays where it is
    const at = (i) => clamp(box[start] + limits[i], view[start], view[end]);
    const [a, b] = [at(from), at(to)];
    this.band.hidden = b - a < 2; // scrolled out of view
    if (axis === 'row') put(this.band, view.left, a, view.right - view.left, b - a);
    else put(this.band, a, view.top, b - a, view.bottom - view.top);
    if (drag.gap !== null) {
      this.line.hidden = false;
      if (axis === 'row') put(this.line, view.left, at(gap) - 1.5, view.right - view.left, 3);
      else put(this.line, at(gap) - 1.5, view.top, 3, view.bottom - view.top);
    }
    this.autoScroll();
  }

  autoScroll() {
    const { drag } = this;
    const row = drag.axis === 'row';
    const el = row || this.target.table.wrap.scrollWidth <= this.target.table.wrap.clientWidth ? this.host : this.target.table.wrap;
    const { start, end } = AXES[drag.axis];
    const area = el.getBoundingClientRect();
    const { box } = this.geometry;
    const p = row ? drag.y : drag.x;
    let speed = 0;
    if (p < area[start] + SCROLL_ZONE && box[start] < area[start]) speed = p - area[start] - SCROLL_ZONE;
    else if (p > area[end] - SCROLL_ZONE && box[end] > area[end]) speed = p - area[end] + SCROLL_ZONE;
    if (!speed) return;
    const prop = row ? 'scrollTop' : 'scrollLeft';
    const before = el[prop];
    el[prop] += clamp(speed / 3, -16, 16);
    if (el[prop] !== before) this.schedule();
  }

  endDrag(drop) {
    const { drag, press } = this;
    if (!press && !drag) return;
    this.drag = null; // first: releasing the capture comes back here
    this.press = null;
    if (press) { try { this.grips[press.axis].releasePointerCapture(press.id); } catch { /* already released */ } }
    if (!drag) return;
    drag.life.abort();
    const { axis, gap, block: [from, to], target: { table } } = drag;
    if (axis === 'row') this.y = drag.y; else this.x = drag.x;
    if (drop && gap !== null && this.view.editable && this.view.state.doc.nodeAt(table.pos) === table.node) {
      const count = to - from;
      const forward = gap > from;
      const first = forward ? gap - count : gap;
      if (!this.view.hasFocus()) this.view.focus();
      this.editor.chain()[axis === 'row' ? 'moveTableRow' : 'moveTableColumn']({ from, count, to: forward ? gap - 1 : gap, pos: table.pos })
        .command(selectLines(axis, first, first + count, table.pos)).run();
    }
    this.schedule();
  }
}

export const TableHandles = Extension.create({
  name: 'carnetTableHandles',
  addProseMirrorPlugins() {
    const { editor } = this;
    return [new Plugin({ key: tableHandlesKey, view: (view) => new TableTools(editor, view) })];
  },
});
