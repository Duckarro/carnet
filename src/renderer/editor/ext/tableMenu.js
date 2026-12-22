// Table entries of the document context menu.
//
// - tableContextItems(editor, targetEl, { x, y }) → items (ui/contextMenu.js shape), [] when `targetEl` is not in a
//   cell. `targetEl` null (menu opened from the keyboard, « Insérer › Tableau » of the toolbar) → the table holding the selection. The items act on the
//   selected cells; a click outside of them first puts the caret in the clicked cell.
// - tableRowItems / tableColumnItems(editor): the « Ligne » / « Colonne » submenus, for the selected rows / columns.
// - convertToTableItems(editor): « Convertir en tableau » when the selected text can become a table.
// - keepCellSelection(editor, event): for a mousedown listener; a right click on selected cells keeps them selected.
import { CellSelection } from '@tiptap/pm/tables';
import { Selection } from '@tiptap/pm/state';
import { t, tp } from '../../i18n.js';
import { luminance } from '../../app/theme.js';
import { icon } from '../../ui/icons.js';
import { pickColor } from '../../ui/colorPicker.js';
import { HIGHLIGHT_PALETTE, hlSwatch, shortcutLabel } from '../../ui/toolbar.js';
import { blockClipboardItems } from './clipboard.js';
import { DIVIDER_COLORS } from './divider.js';
import { cellNodes, tableInfo } from './table.js';

const DEFAULT_FILL = '#2b88d8';
const DEFAULT_BORDER = '#8a8886';
/** Lines above which the conversion is not offered: a table that long could not be worked with. */
const MAX_CONVERTED_LINES = 2000;

const BORDERS = [
  { id: 'all', label: 'Toutes les bordures', icon: 'borderAll' },
  { id: 'horizontal', label: 'Bordures horizontales', icon: 'borderHorizontal' },
  { id: 'outer', label: 'Contour seulement', icon: 'borderOuter' },
  { id: 'none', label: 'Aucune bordure', icon: 'borderNone' },
];
const VALIGNS = [
  { id: 'top', label: 'En haut', icon: 'valignTop' },
  { id: 'middle', label: 'Au milieu', icon: 'valignMiddle' },
  { id: 'bottom', label: 'En bas', icon: 'valignBottom' },
];

const ico = (name) => icon(name, 16);
const isHex = (c) => /^#[0-9a-f]{6}$/.test(String(c ?? ''));

/** Runs one command with the focus in the document; the view does not jump. */
function runner(editor) {
  return (name, ...args) => () => {
    if (editor.isDestroyed) return;
    try { editor.chain().focus(null, { scrollIntoView: false })[name](...args).run(); } catch (err) { console.error(err); }
  };
}

function can(editor, name, ...args) {
  if (!editor.isEditable) return false;
  try { return !!editor.can()[name](...args); } catch { return false; }
}

/** Menu entry of a command, disabled when it does not apply. */
function entry(editor, label, iconName, [name, ...args], extra) {
  return { label, icon: ico(iconName), disabled: !can(editor, name, ...args), action: runner(editor)(name, ...args), ...extra };
}

/** Border color swatch (same disc as the divider's color submenu); no color = « Personnalisée… ». */
function lineSwatch(color, checked) {
  const ink = isHex(color) && luminance(color) > 0.4 ? '#000000' : '#ffffff';
  const style = color ? ` style="--swatch:${isHex(color) ? color : 'var(--text-tertiary)'};--swatch-ink:${isHex(color) ? ink : 'var(--text)'}"` : '';
  return `<span class="divider-swatch${color ? '' : ' is-custom'}"${style} aria-hidden="true">${checked ? icon('check', 12) : ''}</span>`;
}

// ---- Clicked cell ----------------------------------------------------------------------------------

/** Position before the cell holding the element, or null. */
function cellPosFrom(editor, targetEl) {
  const node = targetEl?.nodeType === 1 ? targetEl : targetEl?.parentElement;
  const cell = node?.closest?.('td, th');
  const { view, state } = editor;
  if (!cell || !view.dom.contains(cell)) return null;
  try {
    const $p = state.doc.resolve(view.posAtDOM(cell, 0));
    for (let d = $p.depth; d > 0; d -= 1) if (/^table(Cell|Header)$/.test($p.node(d).type.name)) return $p.before(d);
  } catch { /* the document has just changed */ }
  return null;
}

/** Is the cell (partly) in the selection? */
function cellSelected({ doc, selection }, cellPos) {
  if (selection instanceof CellSelection) {
    let hit = false;
    selection.forEachCell((_node, pos) => { if (pos === cellPos) hit = true; });
    return hit;
  }
  return selection.from < cellPos + doc.nodeAt(cellPos).nodeSize && selection.to > cellPos;
}

export function keepCellSelection(editor, event) {
  if (event.button !== 2 || !editor || editor.isDestroyed || !(editor.state.selection instanceof CellSelection)) return;
  const pos = cellPosFrom(editor, event.target);
  if (pos !== null && cellSelected(editor.state, pos)) event.preventDefault(); // or the browser would put the caret there
}

// ---- Submenus --------------------------------------------------------------------------------------

/** « Ligne » / « Colonne »: what differs between the two axes. */
const LINES = {
  row: {
    from: 'top', to: 'bottom', move: 'moveTableRow', duplicate: 'duplicateTableRow', remove: 'deleteRow', prevIcon: 'moveUp', nextIcon: 'moveDown',
    select: (n) => tp(n, 'Sélectionner la ligne', 'Sélectionner les {n} lignes'),
    copy: (n) => tp(n, 'Dupliquer la ligne', 'Dupliquer les {n} lignes'),
    prev: ['Déplacer vers le haut', 'Alt+Maj+↑'], next: ['Déplacer vers le bas', 'Alt+Maj+↓'],
    del: (n) => tp(n, 'Supprimer la ligne', 'Supprimer les {n} lignes'),
  },
  col: {
    from: 'left', to: 'right', move: 'moveTableColumn', duplicate: 'duplicateTableColumn', remove: 'deleteColumn', prevIcon: 'moveLeft', nextIcon: 'moveRight',
    select: (n) => tp(n, 'Sélectionner la colonne', 'Sélectionner les {n} colonnes'),
    copy: (n) => tp(n, 'Dupliquer la colonne', 'Dupliquer les {n} colonnes'),
    prev: ['Déplacer vers la gauche', 'Alt+Maj+←'], next: ['Déplacer vers la droite', 'Alt+Maj+→'],
    del: (n) => tp(n, 'Supprimer la colonne', 'Supprimer les {n} colonnes'),
  },
};

function lineItems(editor, axis, info = tableInfo(editor.state)) {
  if (!info) return [];
  const L = LINES[axis];
  const { rect, map, pos } = info;
  const from = rect[L.from];
  const count = rect[L.to] - from;
  const cellAt = (row, col) => pos + 1 + map.map[row * map.width + col];
  const ends = axis === 'row'
    ? { anchorCell: cellAt(rect.top, 0), headCell: cellAt(rect.bottom - 1, map.width - 1) }
    : { anchorCell: cellAt(0, rect.left), headCell: cellAt(map.height - 1, rect.right - 1) };
  const items = [
    entry(editor, L.select(count), 'selectAll', ['setCellSelection', ends]),
    entry(editor, L.copy(count), 'copy', [L.duplicate]),
    entry(editor, t(L.prev[0]), L.prevIcon, [L.move, { from, count, to: from - 1 }], { shortcut: shortcutLabel(L.prev[1]) }),
    entry(editor, t(L.next[0]), L.nextIcon, [L.move, { from, count, to: from + count }], { shortcut: shortcutLabel(L.next[1]) }),
  ];
  if (axis === 'col' && count === 1) items.push(entry(editor, t('Ajuster au contenu'), 'fitContent', ['fitTableColumns', { column: from }]));
  items.push('separator', entry(editor, L.del(count), 'trash', [L.remove], { danger: true }));
  return items;
}

export const tableRowItems = (editor) => lineItems(editor, 'row');
export const tableColumnItems = (editor) => lineItems(editor, 'col');

/** Asks for a custom color, then runs `command(color)`. The selection stays while the picker is open. */
async function customColor(editor, coords, value, title, apply) {
  let color = null;
  try {
    color = await pickColor({ x: coords?.x, y: coords?.y, anchor: null, value, title }); // pickColor translates its title
  } catch (err) { console.error(err); }
  if (editor.isDestroyed) return;
  if (color) apply(color.toLowerCase());
  else editor.commands.focus(null, { scrollIntoView: false });
}

/** Value of an attribute shared by the selected cells, undefined when they differ. */
function commonAttr(info, name) {
  const cells = cellNodes(info.node);
  const values = new Set(info.map.cellsInRect(info.rect).map((p) => cells.get(p)?.attrs[name] ?? null));
  return values.size === 1 ? [...values][0] : undefined;
}

function fillItems(editor, info, coords) {
  const run = runner(editor);
  const current = commonAttr(info, 'background');
  const custom = isHex(current) ? current : null;
  return [
    ...HIGHLIGHT_PALETTE.map((c) => ({
      label: t(c.label), icon: hlSwatch(c.id, { checked: current === c.id }), action: run('setCellBackground', c.id),
    })),
    'separator',
    {
      label: t('Personnalisée…'),
      icon: hlSwatch(custom, { checked: !!custom }),
      action: () => { customColor(editor, coords, custom || DEFAULT_FILL, 'Couleur de fond', (c) => run('setCellBackground', c)()); },
    },
    { label: t('Aucune couleur'), icon: ico('eraser'), disabled: current === null, action: run('setCellBackground', null) },
  ];
}

function borderColorItems(editor, info, coords) {
  const run = runner(editor);
  const { borderColor } = info.node.attrs;
  const apply = (color) => run('setTableStyle', { borderColor: color }, info.pos);
  const custom = borderColor && !DIVIDER_COLORS.some((c) => c.value === borderColor) ? borderColor : null;
  return [
    { label: t('Par défaut'), icon: lineSwatch('default', !borderColor), action: apply(null) },
    'separator',
    ...DIVIDER_COLORS.map((c) => ({ label: t(c.label), icon: lineSwatch(c.value, borderColor === c.value), action: apply(c.value) })),
    'separator',
    {
      label: t('Personnalisée…'),
      icon: lineSwatch(custom, !!custom),
      action: () => { customColor(editor, coords, borderColor || DEFAULT_BORDER, 'Couleur des bordures', (c) => run('setTableStyle', { borderColor: c })()); },
    },
  ];
}

function styleItems(editor, info, coords) {
  const { borders, striped, fullWidth } = info.node.attrs;
  const { pos } = info;
  const style = (label, iconName, patch, checked) => entry(editor, t(label), iconName, ['setTableStyle', patch, pos], { checked });
  return [
    ...BORDERS.map((b) => style(b.label, b.icon, { borders: b.id }, borders === b.id)),
    submenu(t('Couleur des bordures'), 'borderColor', borderColorItems(editor, info, coords), !editor.isEditable || borders === 'none'),
    'separator',
    entry(editor, t('Ligne d’en-tête'), 'headerRow', ['toggleHeaderRow', pos], { checked: info.hasHeaderRow }),
    entry(editor, t('Colonne d’en-tête'), 'headerColumn', ['toggleHeaderColumn', pos], { checked: info.hasHeaderColumn }),
    style('Lignes alternées', 'striped', { striped: !striped }, striped),
    'separator',
    style('Pleine largeur', 'fullWidth', { fullWidth: !fullWidth }, fullWidth),
    entry(editor, t('Colonnes de même largeur'), 'evenColumns', ['distributeTableColumns', pos]),
    entry(editor, t('Ajuster les colonnes au contenu'), 'fitContent', ['fitTableColumns', { pos }]),
  ];
}

/** A disabled entry has no submenu: nothing opens when the pointer goes over it. */
function submenu(label, iconName, items, disabled = false) {
  return { label, icon: ico(iconName), disabled, ...(disabled ? null : { submenu: items }) };
}

/** « Style du tableau » and « Tableau entier »: also in the menus of the grips (tableHandles.js). `info`: tableInfo(). */
export const tableStyleItem = (editor, info, coords) => (
  submenu(t('Style du tableau'), 'palette', styleItems(editor, info, coords), !editor.isEditable));

export const wholeTableItem = (editor, { pos }) => submenu(t('Tableau entier'), 'table', [
  entry(editor, t('Sélectionner le tableau'), 'selectAll', ['selectTable', pos]),
  ...blockClipboardItems(editor, pos, { copyLabel: t('Copier le tableau'), cutLabel: t('Couper le tableau') }),
  entry(editor, t('Convertir en texte'), 'convertToText', ['convertTableToText', pos]),
  'separator',
  entry(editor, t('Supprimer le tableau'), 'trash', ['deleteTable', pos], { danger: true }),
]);

// ---- Items -----------------------------------------------------------------------------------------

export function tableContextItems(editor, targetEl, coords) {
  if (!editor || editor.isDestroyed || !editor.schema.nodes.table) return [];
  if (targetEl) {
    const cellPos = cellPosFrom(editor, targetEl);
    if (cellPos === null) return [];
    if (!cellSelected(editor.state, cellPos)) {
      const { state, view } = editor;
      view.dispatch(state.tr.setSelection(Selection.near(state.doc.resolve(cellPos + 1), 1)));
    }
  }
  const info = tableInfo(editor.state);
  if (!info) return []; // the selection goes beyond the table
  const { isEditable } = editor;
  const locked = !isEditable;
  const items = [
    submenu(t('Insérer'), 'insert', [
      entry(editor, t('Ligne au-dessus'), 'rowAbove', ['addRowBefore']),
      entry(editor, t('Ligne en dessous'), 'rowBelow', ['addRowAfter']),
      entry(editor, t('Colonne à gauche'), 'columnLeft', ['addColumnBefore']),
      entry(editor, t('Colonne à droite'), 'columnRight', ['addColumnAfter']),
    ], locked),
    submenu(t('Ligne'), 'striped', lineItems(editor, 'row', info), locked),
    submenu(t('Colonne'), 'evenColumns', lineItems(editor, 'col', info), locked),
    info.merged
      ? entry(editor, t('Fractionner la cellule'), 'splitCells', ['splitCell'])
      : entry(editor, t('Fusionner les cellules'), 'mergeCells', ['mergeCells']),
  ];
  if (info.cellSelection) items.push(entry(editor, t('Effacer le contenu'), 'eraser', ['clearTableCells']));
  const valign = commonAttr(info, 'valign');
  const sortable = can(editor, 'sortTable', { direction: 'asc' });
  items.push(
    'separator',
    submenu(t('Couleur de fond'), 'fillColor', fillItems(editor, info, coords), locked),
    submenu(t('Alignement vertical'), 'valignMiddle', VALIGNS.map((v) => (
      entry(editor, t(v.label), v.icon, ['setCellVAlign', v.id], { checked: valign === v.id }))), locked),
    submenu(t('Trier selon cette colonne'), 'sortAsc', [
      entry(editor, t('Croissant (A à Z, 0 à 9)'), 'sortAsc', ['sortTable', { direction: 'asc' }]),
      entry(editor, t('Décroissant (Z à A, 9 à 0)'), 'sortDesc', ['sortTable', { direction: 'desc' }]),
    ], !sortable),
    'separator',
    tableStyleItem(editor, info, coords),
    wholeTableItem(editor, info),
  );
  return items;
}

export function convertToTableItems(editor) {
  if (!editor || editor.isDestroyed || !editor.isEditable || editor.state.selection.empty) return [];
  const { from, to } = editor.state.selection;
  let lines = 0;
  editor.state.doc.nodesBetween(from, to, (node) => {
    if (node.isTextblock) lines += 1;
    return lines <= MAX_CONVERTED_LINES && !node.isTextblock;
  });
  if (lines > MAX_CONVERTED_LINES || !can(editor, 'convertSelectionToTable')) return [];
  return [{ label: t('Convertir en tableau'), icon: ico('tableConvert'), action: runner(editor)('convertSelectionToTable') }];
}
