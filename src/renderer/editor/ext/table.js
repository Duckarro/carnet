// Tables (engine): schema, commands, keys, column widths. The visible tools (grid picker, grips, menus) live in
// ui/tablePicker.js and ext/tableHandles.js and only call what is exported / registered here.
//
// - Nodes `table` > `tableRow` > `tableCell` | `tableHeader`, on top of @tiptap/extension-table and
//   prosemirror-tables (cell selection, span bookkeeping, merge / split).
// - A cell holds text blocks, lists, quotes and code blocks; never a table, a divider or a group. ProseMirror's
//   content expressions cannot forbid them deeper (a quote inside a cell accepts any block), so the guard plugin
//   flattens the ones that slip in.
// - Structural commands (add, delete, move, duplicate, sort rows / columns, headers) go through a small grid model:
//   readGrid(table) → change the cells' coordinates → writeGrid(). One replace step, one undo step.
// - Selections that touch a table (cells, text running over its edge) are the business of ext/tableSelection.js.
// - Header row / column are positional, like in Word: when a header row exists, the row that ends up first is
//   the header, whatever was inserted, moved or deleted.
// - Column widths are stored in px at 100 % (cell attr `colwidth`) and rendered × `--zoom`. In a table spanning the
//   text width (attr `fullWidth`) they are only proportions.
// - Documents and pasted HTML are untrusted: every attribute goes through the normalizers below when it is
//   parsed, rendered or loaded (repairTables), spans are bounded before anything computes a TableMap.
import { Extension, commands as coreCommands, mergeAttributes } from '@tiptap/core';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { DOMParser as PMDOMParser, Fragment, NodeRange, Slice } from '@tiptap/pm/model';
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';
import {
  CellSelection, TableMap, cellAround, goToNextCell, mergeCells, splitCellWithType,
} from '@tiptap/pm/tables';
import { closeHistory } from '@tiptap/pm/history';
import { deleteBlockTr } from './clipboard.js';
import {
  crossesTableEdge, emptyCell, extendCells, extendCellsByPage, inEdgeLine, tableDepth, tableSelectionPlugin,
} from './tableSelection.js';
import { getDocMode } from './plainGuard.js';
import { normalizeTextAlign, TEXT_ALIGN_TYPES } from './textAlign.js';
import { inlineText } from '../serialize.js';
import { isCustomHighlightColor, normalizeHighlightColor } from '../createEditor.js'; // used at run time only (import cycle)
import { getLanguage, getLocale } from '../../i18n.js';

// ---------------------------------------------------------------------------------------------
// Limits and attribute normalizers
// ---------------------------------------------------------------------------------------------

/** Largest table offered by insertTable; `maxCols` also bounds « add a column » and repaired documents. */
export const TABLE_LIMITS = Object.freeze({ maxRows: 200, maxCols: 60 });
/** Column widths, px at 100 %. */
export const MIN_COL_WIDTH = 40;
export const MAX_COL_WIDTH = 2000;
/** Bound on (rows × columns) that missing cells may inflate a malformed table to. */
const MAX_FILLED_CELLS = 60000;
const MAX_ROWSPAN = 5000;

export const TABLE_BORDERS = Object.freeze(['all', 'horizontal', 'outer', 'none']);
export const CELL_VALIGNS = Object.freeze(['top', 'middle', 'bottom']);

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

export const normalizeTableBorders = (v) => (TABLE_BORDERS.includes(v) ? v : 'all');

/** '#rrggbb' (lower case; '#rgb' is expanded) or null. */
export function normalizeTableBorderColor(value) {
  const c = typeof value === 'string' ? normalizeHighlightColor(value) : null;
  return isCustomHighlightColor(c) ? c : null; // the named highlight colors are not border colors
}

export function normalizeCellVAlign(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (v === 'center') return 'middle';
  return CELL_VALIGNS.includes(v) ? v : 'top';
}

/** Highlight color name | '#rrggbb' | null. */
export const normalizeCellBackground = (value) => (value == null ? null : normalizeHighlightColor(value));

const flag = (v, def) => (typeof v === 'boolean' ? v : def);

function span(value, max) {
  const n = Math.floor(Number(value));
  return n >= 1 ? Math.min(n, max) : 1; // NaN → 1
}

/** One stored column width: an integer in [MIN_COL_WIDTH, MAX_COL_WIDTH], or 0 (unknown). */
function columnWidth(value) {
  const n = Math.round(Number(value));
  return n > 0 && Number.isFinite(n) ? Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, n)) : 0;
}

function cleanColwidth(value, colspan) {
  if (!Array.isArray(value) || value.length !== colspan) return null;
  const out = value.map(columnWidth);
  return out.some(Boolean) ? out : null;
}

function cleanTableAttrs(a) {
  return {
    borders: normalizeTableBorders(a.borders),
    borderColor: normalizeTableBorderColor(a.borderColor),
    striped: flag(a.striped, false),
    fullWidth: flag(a.fullWidth, true),
  };
}

function cleanCellAttrs(a) {
  const colspan = span(a.colspan, TABLE_LIMITS.maxCols);
  return {
    colspan,
    rowspan: span(a.rowspan, MAX_ROWSPAN),
    colwidth: cleanColwidth(a.colwidth, colspan),
    background: normalizeCellBackground(a.background),
    valign: normalizeCellVAlign(a.valign),
  };
}

function sameAttrs(a, b) {
  for (const k of Object.keys(b)) {
    if (a[k] === b[k]) continue;
    if (Array.isArray(a[k]) && Array.isArray(b[k]) && a[k].length === b[k].length && a[k].every((v, i) => v === b[k][i])) continue;
    return false;
  }
  return true;
}

const isTable = (node) => node?.type.name === 'table';
const isCell = (node) => node?.type.name === 'tableCell' || node?.type.name === 'tableHeader';

// ---------------------------------------------------------------------------------------------
// Cell content: no table, divider or group at any depth
// ---------------------------------------------------------------------------------------------

const FORBIDDEN = new Set(['table', 'tableRow', 'tableCell', 'tableHeader', 'group', 'groupTitle', 'divider']);

function hasForbidden(fragment) {
  let found = false;
  fragment.descendants((node) => {
    if (FORBIDDEN.has(node.type.name)) found = true;
    return !found && !node.isTextblock;
  });
  return found;
}

const alignAttrs = (align) => (align ? { textAlign: align } : null);

/** `fragment` with the forbidden blocks replaced by their text (array of blocks). */
function flattenBlocks(fragment, schema) {
  const { paragraph } = schema.nodes;
  const out = [];
  fragment.forEach((node) => {
    const name = node.type.name;
    if (name === 'table') {
      const table = repairTable(node); // its spans may be anything (a file, a page)
      if (table) out.push(...tableToParagraphs(table));
    }
    else if (name === 'divider' || name === 'groupTitle') {
      if (node.content.size) out.push(paragraph.create(alignAttrs(node.attrs.textAlign), node.content));
    } else if (FORBIDDEN.has(name)) out.push(...flattenBlocks(node.content, schema));
    else if (node.isTextblock || node.isLeaf || !hasForbidden(node.content)) out.push(node);
    else {
      const inner = Fragment.fromArray(flattenBlocks(node.content, schema));
      const filled = node.type.validContent(inner) ? node.copy(inner) : node.type.createAndFill(node.attrs, inner);
      if (filled) out.push(filled);
    }
  });
  return out;
}

/** Valid content for a cell of `type`; the same Fragment when it already is. */
function cleanCellContent(content, type) {
  const { schema } = type;
  let nodes = null;
  if (hasForbidden(content)) nodes = flattenBlocks(content, schema);
  else if (type.validContent(content)) return content;
  else { nodes = []; content.forEach((n) => nodes.push(n)); }
  const { paragraph } = schema.nodes;
  const out = [];
  let inline = [];
  const flush = () => { if (inline.length) out.push(paragraph.create(null, inline)); inline = []; };
  for (const n of nodes) {
    if (n.isInline) { inline.push(n); continue; }
    flush();
    if (type.contentMatch.matchType(n.type)) out.push(n);
    else if (n.textContent) out.push(paragraph.create(null, schema.text(n.textContent)));
  }
  flush();
  return Fragment.fromArray(out.length ? out : [paragraph.create()]);
}

// ---------------------------------------------------------------------------------------------
// Grid model
// ---------------------------------------------------------------------------------------------
// { width, height, widths: number[] (0 = unknown), cells: [{ node, row, col, rowspan, colspan, header }] }

/** Stored column widths of a well-formed table (0 = none): the first row covers every column. */
export function columnWidths(table) {
  const out = [];
  table.firstChild?.forEach((cell) => {
    for (let i = 0; i < cell.attrs.colspan; i++) out.push(columnWidth(cell.attrs.colwidth?.[i]));
  });
  return out;
}

/** Widths used to draw the table: null when no column has one, else the missing ones get the average. */
function drawnWidths(widths) {
  const known = widths.filter(Boolean);
  if (!known.length) return null;
  const avg = Math.round(known.reduce((a, b) => a + b, 0) / known.length);
  return widths.map((w) => w || avg);
}

const CELL_NODES = new WeakMap();

/** Cells of a table by their position in it, as in its TableMap (Node.nodeAt goes through the rows at every call). */
export function cellNodes(table) {
  let cells = CELL_NODES.get(table);
  if (!cells) {
    cells = new Map();
    table.forEach((row, offset) => row.forEach((cell, at) => cells.set(offset + 1 + at, cell)));
    CELL_NODES.set(table, cells);
  }
  return cells;
}

/** Null when the table is malformed (never the case once repaired). */
function readGrid(table) {
  const map = TableMap.get(table);
  if (map.problems?.some((p) => p.type !== 'colwidth mismatch')) return null;
  const nodes = cellNodes(table);
  const cells = [];
  const seen = new Set();
  map.map.forEach((pos, i) => {
    if (seen.has(pos)) return;
    seen.add(pos);
    const node = nodes.get(pos);
    cells.push({
      node, row: Math.floor(i / map.width), col: i % map.width,
      rowspan: node.attrs.rowspan, colspan: node.attrs.colspan, header: node.type.name === 'tableHeader',
    });
  });
  return { width: map.width, height: map.height, widths: columnWidths(table), cells };
}

/** Rows of the grid (array of tableRow nodes); untouched cells keep their node. */
function writeGrid(schema, grid) {
  const { tableRow, tableCell, tableHeader } = schema.nodes;
  const rows = Array.from({ length: grid.height }, () => []);
  for (const c of [...grid.cells].sort((a, b) => a.col - b.col)) {
    const type = c.header ? tableHeader : tableCell;
    const widths = grid.widths.slice(c.col, c.col + c.colspan);
    const attrs = { ...c.node.attrs, rowspan: c.rowspan, colspan: c.colspan, colwidth: widths.some(Boolean) ? widths : null };
    rows[c.row].push(c.node.type === type && sameAttrs(c.node.attrs, attrs) ? c.node : type.create(attrs, c.node.content));
  }
  return rows.map((cells) => tableRow.create(null, cells));
}

/** Cells running through one line of the grid ('row' | 'col'), by their place along it. */
function cellsAlong(grid, axis, line) {
  const [across, sp, along] = axis === 'row' ? ['row', 'colspan', 'col'] : ['col', 'rowspan', 'row'];
  const out = [];
  for (const c of grid.cells) {
    if (c[across] > line || line >= c[across] + c[`${across}span`]) continue;
    for (let i = 0; i < c[sp]; i++) out[c[along] + i] = c;
  }
  return out;
}

/** Which of the first row / first column is a header. A 1-row (1-column) table only has the other way round. */
function headerFlags(grid) {
  let row = grid.cells.every((c) => c.row > 0 || c.header);
  let col = grid.cells.every((c) => c.col > 0 || c.header);
  if (grid.height === 1) col = false;
  else if (grid.width === 1 && col) row = false;
  return { row, col };
}

/** Sets / clears the header kind of the first row and first column covered by `flags`. */
function paintHeaders(grid, flags, value) {
  for (const c of grid.cells) if ((flags.row && c.row === 0) || (flags.col && c.col === 0)) c.header = value;
}

/** Fill, vertical and horizontal alignment a new cell takes from `cell` (null → plain). */
function newCell(schema, cell, row, col, header) {
  let align = null;
  const attrs = { background: null, valign: 'top' };
  if (cell) {
    attrs.background = cell.node.attrs.background;
    attrs.valign = cell.node.attrs.valign;
    align = normalizeTextAlign(cell.node.firstChild?.attrs.textAlign) || null;
  }
  const node = schema.nodes.tableCell.create(attrs, schema.nodes.paragraph.create(alignAttrs(align)));
  return { node, row, col, rowspan: 1, colspan: 1, header: !!header };
}

/** Inserts one empty row at index `at`, looking like row `ref` (never like the header row). */
function gridAddRow(grid, schema, at, ref) {
  const flags = headerFlags(grid);
  let like = ref;
  if (flags.row && ref === 0) like = at > 0 && at < grid.height ? at : -1;
  paintHeaders(grid, flags, false);
  const added = [];
  const taken = new Set();
  for (const c of grid.cells) {
    if (c.row < at && at < c.row + c.rowspan) for (let i = 0; i < c.colspan; i++) taken.add(c.col + i);
  }
  const models = cellsAlong(grid, 'row', like);
  for (let col = 0; col < grid.width; col++) {
    if (taken.has(col)) continue;
    const model = models[col] || null;
    added.push(newCell(schema, model, at, col, model?.header));
  }
  for (const c of grid.cells) {
    if (c.row >= at) c.row++;
    else if (at < c.row + c.rowspan) c.rowspan++;
  }
  grid.cells.push(...added);
  grid.height++;
  paintHeaders(grid, flags, true);
}

/** Same for a column; its width is the one of column `ref`. */
function gridAddColumn(grid, schema, at, ref) {
  const flags = headerFlags(grid);
  let like = ref;
  if (flags.col && ref === 0) like = at > 0 && at < grid.width ? at : -1;
  paintHeaders(grid, flags, false);
  const added = [];
  const taken = new Set();
  for (const c of grid.cells) {
    if (c.col < at && at < c.col + c.colspan) for (let i = 0; i < c.rowspan; i++) taken.add(c.row + i);
  }
  const models = cellsAlong(grid, 'col', like);
  for (let row = 0; row < grid.height; row++) {
    if (taken.has(row)) continue;
    const model = models[row] || null;
    added.push(newCell(schema, model, row, at, model?.header));
  }
  for (const c of grid.cells) {
    if (c.col >= at) c.col++;
    else if (at < c.col + c.colspan) c.colspan++;
  }
  grid.cells.push(...added);
  grid.widths.splice(at, 0, grid.widths[ref] || 0);
  grid.width++;
  paintHeaders(grid, flags, true);
}

/** Removes the lines [a, b) of one axis ('row' | 'col'); a merged cell only loses the part that goes. */
function gridDelete(grid, axis, a, b) {
  const sp = `${axis}span`;
  const size = axis === 'row' ? 'height' : 'width';
  const flags = headerFlags(grid);
  paintHeaders(grid, flags, false);
  const drop = (from, to) => {
    const n = to - from;
    grid.cells = grid.cells.filter((c) => {
      const cut = Math.max(0, Math.min(to, c[axis] + c[sp]) - Math.max(from, c[axis]));
      c[sp] -= cut;
      if (c[axis] >= to) c[axis] -= n;
      else if (c[axis] > from) c[axis] = from;
      return c[sp] > 0;
    });
    grid[size] -= n;
    if (axis === 'col') grid.widths.splice(from, n);
  };
  drop(a, b);
  dropEmptyLines(grid, axis);
  paintHeaders(grid, flags, true);
}

/** A line where no cell starts (only merged cells run through it) is not a line. */
function dropEmptyLines(grid, axis) {
  const sp = `${axis}span`;
  const size = axis === 'row' ? 'height' : 'width';
  const used = new Set(grid.cells.map((c) => c[axis]));
  if (used.size === grid[size]) return;
  const index = []; // old line → new line
  let n = 0;
  for (let i = 0; i <= grid[size]; i++) { index.push(n); if (used.has(i)) n++; }
  for (const c of grid.cells) {
    const end = index[c[axis] + c[sp]];
    c[axis] = index[c[axis]];
    c[sp] = end - c[axis];
  }
  if (axis === 'col') grid.widths = grid.widths.filter((_, i) => used.has(i));
  grid[size] = n;
}

/** Smallest range of lines around [a, b) that no merged cell crosses. */
function closedRange(grid, axis, a, b) {
  const sp = `${axis}span`;
  let from = a;
  let to = b;
  for (let again = true; again;) {
    again = false;
    for (const c of grid.cells) {
      const end = c[axis] + c[sp];
      if (c[axis] < to && end > from && (c[axis] < from || end > to)) {
        from = Math.min(from, c[axis]);
        to = Math.max(to, end);
        again = true;
      }
    }
  }
  return [from, to];
}

/**
 * Moves the lines [a, b) so that they take the place of line `target` (outside [a, b)); merged blocks move and
 * are jumped over as a whole. Returns the old index → new index function, or null when nothing can move.
 */
function gridMove(grid, axis, a, b, target) {
  const [from, to] = closedRange(grid, axis, a, b);
  if (target >= from && target < to) return null;
  const [tFrom, tTo] = closedRange(grid, axis, target, target + 1);
  if (tFrom < to && tTo > from) return null;
  const n = to - from;
  const moved = target < from
    ? (i) => (i >= from && i < to ? i - (from - tFrom) : i >= tFrom && i < from ? i + n : i)
    : (i) => (i >= from && i < to ? i + (tTo - to) : i >= to && i < tTo ? i - n : i);
  const flags = headerFlags(grid);
  paintHeaders(grid, flags, false);
  for (const c of grid.cells) c[axis] = moved(c[axis]);
  if (axis === 'col') {
    const widths = grid.widths.slice();
    widths.forEach((w, i) => { grid.widths[moved(i)] = w; });
  }
  paintHeaders(grid, flags, true);
  return moved;
}

/** Copies the lines [a, b) (extended to whole merged blocks) right after themselves; returns [from, to). */
function gridDuplicate(grid, axis, a, b) {
  const [from, to] = closedRange(grid, axis, a, b);
  const n = to - from;
  const flags = headerFlags(grid);
  paintHeaders(grid, flags, false);
  const copies = grid.cells.filter((c) => c[axis] >= from && c[axis] < to).map((c) => ({ ...c, [axis]: c[axis] + n }));
  for (const c of grid.cells) if (c[axis] >= to) c[axis] += n;
  grid.cells.push(...copies);
  if (axis === 'col') { grid.widths.splice(to, 0, ...grid.widths.slice(from, to)); grid.width += n; } else grid.height += n;
  paintHeaders(grid, flags, true);
  return [from, to];
}

// ---------------------------------------------------------------------------------------------
// Repair (documents, pasted tables)
// ---------------------------------------------------------------------------------------------

/**
 * Well-formed version of a table node: valid attributes, no overlapping / overlong merged cells, every row
 * as wide as the widest, clean cell content. Text is never lost. Returns the SAME node when nothing is wrong,
 * null for a table without any row. Never computes a TableMap (its cost depends on the untrusted spans).
 * `pasted`: also drops the rows / columns no cell starts in (« colspan=100 » of web pages).
 */
export function repairTable(table, { pasted = false } = {}) {
  const { schema } = table.type;
  const { tableCell } = schema.nodes;
  const attrs = { ...table.attrs, ...cleanTableAttrs(table.attrs) };
  const source = [];
  let real = 0;
  table.forEach((row) => {
    const cells = [];
    if (row.type.name === 'tableRow') {
      row.forEach((c) => cells.push(isCell(c) ? c : tableCell.create(null, cleanCellContent(Fragment.from(c), tableCell))));
    } else cells.push(isCell(row) ? row : tableCell.create(null, cleanCellContent(Fragment.from(row), tableCell)));
    real += cells.length;
    source.push(cells);
  });
  if (!source.length || !real) return null;
  const height = source.length;
  const maxCols = Math.max(
    Math.ceil(real / height),
    Math.min(TABLE_LIMITS.maxCols, Math.floor(MAX_FILLED_CELLS / height)),
  );
  const grid = { width: 0, height, widths: [], cells: [] };
  const busyUntil = new Array(maxCols).fill(0); // column → first row where it is free
  source.forEach((cells, row) => {
    let col = 0;
    let last = null;
    for (const cell of cells) {
      const a = cleanCellAttrs(cell.attrs);
      const content = cleanCellContent(cell.content, cell.type);
      while (col < maxCols && busyUntil[col] > row) col++;
      if (col >= maxCols) {
        // No room left: the text joins the previous cell of the table.
        const into = last || grid.cells[grid.cells.length - 1];
        if (content.textBetween(0, content.size, ' ', ' ').trim()) into.node = into.node.copy(into.node.content.append(content));
        continue;
      }
      let colspan = 1;
      while (colspan < a.colspan && col + colspan < maxCols && busyUntil[col + colspan] <= row) colspan++;
      const rowspan = Math.min(a.rowspan, height - row);
      for (let i = 0; i < colspan; i++) {
        busyUntil[col + i] = row + rowspan;
        if (!grid.widths[col + i]) grid.widths[col + i] = a.colwidth?.[i] || 0;
      }
      const nodeAttrs = { ...cell.attrs, background: a.background, valign: a.valign };
      const node = content === cell.content && sameAttrs(cell.attrs, nodeAttrs) ? cell : cell.type.create(nodeAttrs, content);
      last = { node, row, col, rowspan, colspan, header: cell.type.name === 'tableHeader' };
      grid.cells.push(last);
      col += colspan;
      grid.width = Math.max(grid.width, col);
    }
  });
  if (pasted) { dropEmptyLines(grid, 'row'); dropEmptyLines(grid, 'col'); }
  // Holes: rows shorter than the table.
  const headerRows = new Set(grid.cells.filter((c) => c.header && c.col === 0).map((c) => c.row));
  for (const c of grid.cells) if (!c.header) headerRows.delete(c.row); // a header row, not a header column
  const filled = Array.from({ length: grid.height }, () => new Uint8Array(grid.width));
  for (const c of grid.cells) for (let r = 0; r < c.rowspan; r++) filled[c.row + r].fill(1, c.col, c.col + c.colspan);
  filled.forEach((line, row) => {
    line.forEach((ok, col) => { if (!ok) grid.cells.push(newCell(schema, null, row, col, headerRows.has(row))); });
  });
  const fixed = table.type.create(attrs, writeGrid(schema, grid));
  return fixed.eq(table) ? table : fixed;
}

/** `node` (a document, or any container) with every table repaired; the same node when nothing was wrong. */
export function repairTables(node) {
  if (node.isTextblock || !node.childCount) return node;
  const out = [];
  let changed = false;
  node.forEach((child) => {
    const next = isTable(child) ? repairTable(child) || child.type.schema.nodes.paragraph.create() : repairTables(child);
    if (next !== child) changed = true;
    out.push(next);
  });
  return changed ? node.copy(Fragment.fromArray(out)) : node;
}

const ROW_OR_CELL = new Set(['tableRow', 'tableCell', 'tableHeader']);

/** The slice as a paste into cells: a lone table (blank paragraphs around it ignored) or loose rows / cells. */
function cellsSlice(slice) {
  const { content } = slice;
  if (!content.childCount) return null;
  if (ROW_OR_CELL.has(content.firstChild.type.name)) return slice;
  let table = null;
  for (let i = 0; i < content.childCount; i++) {
    const n = content.child(i);
    if (isTable(n) && !table) table = n;
    else if (n.type.name !== 'paragraph' || n.content.size) return null;
  }
  if (!table) return null;
  return content.childCount === 1 ? slice : new Slice(Fragment.from(table), 0, 0);
}

/** Pasted / dropped slice: tables repaired; inside a cell, blocks a cell cannot hold become text. */
function cleanSlice(slice, inCell) {
  let { content, openStart, openEnd } = slice;
  if (!content.childCount) return slice;
  const { schema } = content.firstChild.type;
  if (content.firstChild.type.name === 'tableRow') {
    // Loose rows: only rebuilt when filling their holes would blow the table up.
    let cols = 0;
    let real = 0;
    content.forEach((row) => {
      let n = 0;
      row.forEach((c) => { n += span(c.attrs.colspan, MAX_COL_WIDTH); real++; });
      cols = Math.max(cols, n);
    });
    if (cols * content.childCount <= Math.max(MAX_FILLED_CELLS, 2 * real)) return slice;
    const table = repairTable(schema.nodes.table.create(null, content), { pasted: true });
    return table ? new Slice(Fragment.from(table), 0, 0) : Slice.empty;
  }
  if (inCell) {
    // To fit several blocks in a cell, ProseMirror's parser wraps the ones it refuses in a quote (normalizeSiblings).
    const bare = [];
    content.forEach((n) => {
      const wrapped = n.type.name === 'blockquote' && n.content.content.every((c) => FORBIDDEN.has(c.type.name));
      if (wrapped) bare.push(...n.content.content); else bare.push(n);
    });
    if (bare.some((n, i) => n !== content.maybeChild(i))) {
      if (bare[0] !== content.firstChild) openStart = 0;
      if (bare[bare.length - 1] !== content.lastChild) openEnd = 0;
      content = Fragment.fromArray(bare);
      slice = new Slice(content, openStart, openEnd);
    }
  }
  const nodes = [];
  let changed = false;
  content.forEach((n) => {
    // A table cut open by the selection (copy from the text into a table) is closed by the repair.
    const next = isTable(n) ? repairTable(n, { pasted: true }) || schema.nodes.paragraph.create() : repairTables(n);
    if (next !== n) changed = true;
    nodes.push(next);
  });
  if (changed) {
    if (nodes[0] !== content.firstChild && isTable(nodes[0])) openStart = 0;
    if (nodes[nodes.length - 1] !== content.lastChild && isTable(nodes[nodes.length - 1])) openEnd = 0;
    content = Fragment.fromArray(nodes);
  }
  let out = changed ? new Slice(content, openStart, openEnd) : slice;
  if (!inCell) return out;
  const cells = cellsSlice(out);
  if (cells) return cells;
  if (hasForbidden(out.content)) {
    const flat = flattenBlocks(out.content, schema);
    if (!flat.length) return Slice.empty;
    const keepsStart = flat[0] === out.content.firstChild;
    const keepsEnd = flat[flat.length - 1] === out.content.lastChild;
    out = new Slice(
      Fragment.fromArray(flat),
      keepsStart ? out.openStart : Number(out.openStart > 0 && flat[0].isTextblock),
      keepsEnd ? out.openEnd : Number(out.openEnd > 0 && flat[flat.length - 1].isTextblock),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Where the selection is
// ---------------------------------------------------------------------------------------------

/**
 * Table a command works on: the one at `pos`, else the one holding the whole selection. `rect` = the selected
 * cells, else the caret's cell (the first cell when the selection is not in that table); null when there is none.
 */
function tableContext(doc, selection, pos) {
  const isCells = selection instanceof CellSelection;
  const $a = isCells ? selection.$anchorCell : selection.$anchor;
  const $h = isCells ? selection.$headCell : selection.$head;
  const d = tableDepth($h);
  const own = d && tableDepth($a) === d && $a.before(d) === $h.before(d) ? $h.before(d) : -1;
  const at = typeof pos === 'number' ? pos : own;
  if (!Number.isInteger(at) || at < 0 || at >= doc.content.size) return null;
  const node = doc.nodeAt(at);
  if (!isTable(node)) return null;
  const map = TableMap.get(node);
  const start = at + 1;
  let rect = { left: 0, top: 0, right: 1, bottom: 1 };
  let cell = null;
  if (at === own) {
    if (isCells) {
      rect = map.rectBetween($a.pos - start, $h.pos - start);
      cell = $h.pos;
    } else {
      const $cell = cellAround($h);
      if ($cell) { rect = map.findCell($cell.pos - start); cell = $cell.pos; }
    }
  }
  return { pos: at, start, node, map, rect, cell, inside: at === own, cellSelection: at === own && isCells };
}

const selectionInTable = (state) => !!tableContext(state.doc, state.selection);

/** Position before the cell covering (row, col). */
const cellPosAt = (ctx, row, col) => ctx.start + ctx.map.map[row * ctx.map.width + col];

/** Positions of the cells a cell command works on. */
const targetCells = (ctx) => ctx.map.cellsInRect(ctx.rect).map((p) => ctx.start + p);

/**
 * @param {import('@tiptap/pm/state').EditorState} state
 * @param {number} [pos]  table at this position instead of the one holding the selection
 * @returns {{ pos: number, node: import('@tiptap/pm/model').Node, map: TableMap, rowIndex: number,
 *   colIndex: number, rows: number, cols: number, cellSelection: boolean, hasHeaderRow: boolean,
 *   hasHeaderColumn: boolean, merged: boolean, hasMergedCells: boolean,
 *   rect: { left: number, top: number, right: number, bottom: number }, cellPos: number|null, inside: boolean }|null}
 *   merged = the current cell is a merged one (splitCell applies); rect = selected cells (right / bottom excluded).
 */
export function tableInfo(state, pos) {
  const ctx = tableContext(state.doc, state.selection, pos);
  if (!ctx) return null;
  const { node, map, rect } = ctx;
  const grid = readGrid(node);
  const flags = grid ? headerFlags(grid) : { row: false, col: false };
  const current = ctx.cell === null ? null : state.doc.nodeAt(ctx.cell);
  const single = !!current && map.cellsInRect(rect).length === 1;
  return {
    pos: ctx.pos, node, map,
    rowIndex: rect.top, colIndex: rect.left, rows: map.height, cols: map.width,
    cellSelection: ctx.cellSelection,
    hasHeaderRow: flags.row, hasHeaderColumn: flags.col,
    merged: single && (current.attrs.colspan > 1 || current.attrs.rowspan > 1),
    hasMergedCells: !!grid && grid.cells.some((c) => c.rowspan > 1 || c.colspan > 1),
    rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
    cellPos: ctx.cell, inside: ctx.inside,
  };
}

// ---------------------------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------------------------

/** Caret in the cell at `cellPos` (its end, or its start). */
function caretInCell(tr, cellPos, atStart = false) {
  const cell = tr.doc.nodeAt(cellPos);
  tr.setSelection(atStart
    ? Selection.near(tr.doc.resolve(cellPos + 1), 1)
    : Selection.near(tr.doc.resolve(cellPos + cell.nodeSize - 1), -1));
}

/** Selection of the table as grid coordinates, to put it back after the rows have been rewritten. */
function saveSelection(tr, ctx) {
  const sel = tr.selection;
  if (!ctx.inside) return null;
  const at = (cellPos) => { const r = ctx.map.findCell(cellPos - ctx.start); return [r.top, r.left]; };
  if (sel instanceof CellSelection) return { cells: [at(sel.$anchorCell.pos), at(sel.$headCell.pos)] };
  if (ctx.cell === null) return null;
  const end = ctx.cell + tr.doc.nodeAt(ctx.cell).nodeSize;
  const anchor = sel.anchor > ctx.cell && sel.anchor < end ? sel.anchor : sel.head;
  return { cell: at(ctx.cell), anchor: anchor - ctx.cell, head: sel.head - ctx.cell };
}

function restoreSelection(tr, tablePos, saved, move) {
  const node = tr.doc.nodeAt(tablePos);
  const map = TableMap.get(node);
  const clamp = (v, n) => Math.max(0, Math.min(n - 1, v));
  const posOf = ([r, c]) => tablePos + 1 + map.map[clamp(r, map.height) * map.width + clamp(c, map.width)];
  if (saved.cells) {
    const [a, h] = saved.cells.map(([r, c]) => move(r, c));
    if (a && h) tr.setSelection(CellSelection.create(tr.doc, posOf(a), posOf(h)));
    else caretInCell(tr, posOf(a || h || saved.cells[0]));
    return;
  }
  const target = move(...saved.cell);
  const pos = posOf(target || saved.cell);
  if (target) {
    try {
      const $anchor = tr.doc.resolve(pos + saved.anchor);
      const $head = tr.doc.resolve(pos + saved.head);
      if ($anchor.parent.inlineContent && $head.parent.inlineContent) { tr.setSelection(new TextSelection($anchor, $head)); return; }
    } catch { /* fall through */ }
  }
  caretInCell(tr, pos);
}

/**
 * Applies `change(grid)` to the table: it modifies the grid and returns the function giving the new [row, col] of
 * an old cell (null = the cell is gone), or false / null when the change is not possible.
 */
function editGrid(tr, ctx, dispatch, change) {
  const grid = readGrid(ctx.node);
  if (!grid) return false;
  const move = change(grid);
  if (!move) return false;
  if (!dispatch) return true;
  const saved = saveSelection(tr, ctx);
  closeHistory(tr); // its own undo step, even right after typing
  replaceRows(tr, ctx, writeGrid(ctx.node.type.schema, grid));
  if (saved) restoreSelection(tr, ctx.pos, saved, move);
  return true;
}

/** Replaces the rows of the table, touching only the ones that differ. */
function replaceRows(tr, ctx, rows) {
  const old = ctx.node;
  let head = 0;
  let from = ctx.start;
  while (head < old.childCount && head < rows.length && old.child(head).eq(rows[head])) from += old.child(head++).nodeSize;
  let tail = 0;
  let to = ctx.start + old.content.size;
  while (tail < old.childCount - head && tail < rows.length - head
    && old.child(old.childCount - 1 - tail).eq(rows[rows.length - 1 - tail])) to -= old.child(old.childCount - 1 - tail++).nodeSize;
  if (from !== to || rows.length - tail > head) tr.replaceWith(from, to, rows.slice(head, rows.length - tail));
}

const same = (r, c) => [r, c];

/** Attributes of more cells than that are written at once: every step copies the list of rows. */
const MAX_CELL_STEPS = 100;

/** Replaces the cells at the positions `targets` by change(cell, pos). The selection stays where it was. */
function replaceCells(tr, ctx, targets, change) {
  const wanted = new Set(targets);
  const edits = [];
  const rows = [];
  ctx.node.forEach((row, offset) => {
    const before = edits.length;
    const cells = [];
    row.forEach((cell, at) => {
      const pos = ctx.start + offset + 1 + at;
      const next = wanted.has(pos) ? change(cell, pos) : cell;
      const differs = next !== cell && !next.eq(cell);
      if (differs) edits.push([pos, cell, next]);
      cells.push(differs ? next : cell);
    });
    rows.push(edits.length > before ? row.copy(Fragment.fromArray(cells)) : row);
  });
  if (!edits.length) return;
  const sameText = edits.every(([, cell, next]) => cell.content === next.content);
  if (sameText && edits.length <= MAX_CELL_STEPS) {
    for (const [pos, cell, next] of edits) {
      for (const name of Object.keys(next.attrs)) {
        if (!sameAttrs(cell.attrs, { [name]: next.attrs[name] })) tr.setNodeAttribute(pos, name, next.attrs[name]);
      }
    }
    return;
  }
  const saved = saveSelection(tr, ctx);
  replaceRows(tr, ctx, rows);
  if (saved) restoreSelection(tr, ctx.pos, saved, saved.cells || sameText ? same : () => null);
}

/** « Insérer › Tableau ». */
export function insertTableTr(tr, options, dispatch = true) {
  const { schema } = tr.doc.type;
  const { table, tableRow, tableCell, tableHeader, paragraph } = schema.nodes;
  const { rows = 3, cols = 3, withHeaderRow = true } = options || {};
  const count = (v, def, max) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.max(1, Math.min(max, n)) : def; };
  const height = count(rows, 3, TABLE_LIMITS.maxRows);
  const width = count(cols, 3, TABLE_LIMITS.maxCols);
  const { $from, $to } = tr.selection;
  for (const $p of [$from, $to]) {
    if (tableDepth($p) || $p.parent.type.spec.code || $p.parent.type.name === 'divider' || $p.parent.type.name === 'groupTitle') return false;
  }

  // An empty line becomes the table; otherwise it goes after the block, at the deepest level that accepts it.
  const spots = [];
  if (tr.selection.empty && $from.parent.type === paragraph && !$from.parent.content.size) {
    spots.push({ parent: $from.node(-1), from: $from.index(-1), to: $from.index(-1) + 1, pos: $from.before(), end: $from.after() });
  }
  if (!$to.parent.isTextblock) spots.push({ parent: $to.parent, from: $to.index(), to: $to.index(), pos: $to.pos, end: $to.pos });
  for (let d = $to.depth; d >= 1; d--) {
    const i = $to.index(d - 1) + 1;
    spots.push({ parent: $to.node(d - 1), from: i, to: i, pos: $to.after(d), end: $to.after(d) });
  }
  const spot = spots.find((s) => s.parent.canReplaceWith(s.from, s.to, table));
  if (!spot) return false;
  if (!dispatch) return true;
  const row = (type) => tableRow.create(null, Array.from({ length: width }, () => type.createAndFill()));
  const nodes = [table.create(null, Array.from({ length: height }, (_, i) => row(withHeaderRow && i === 0 ? tableHeader : tableCell)))];
  if (spot.to >= spot.parent.childCount) nodes.push(paragraph.create()); // somewhere to go on typing
  closeHistory(tr);
  tr.replaceWith(spot.pos, spot.end, nodes);
  tr.setSelection(TextSelection.create(tr.doc, spot.pos + 4)); // table > row > cell > paragraph
  tr.scrollIntoView();
  return true;
}

/** Inserts a row / column before index `at` (0 … count), looking like the neighbour `ref`. */
function insertLine(tr, axis, at, ref, pos, dispatch) {
  const ctx = tableContext(tr.doc, tr.selection, pos);
  if (!ctx) return false;
  const row = axis === 'row';
  const size = row ? ctx.map.height : ctx.map.width;
  const index = typeof at === 'function' ? at(ctx) : at;
  if (!Number.isInteger(index) || index < 0 || index > size) return false;
  if (!row && size >= TABLE_LIMITS.maxCols) return false;
  const like = typeof ref === 'function' ? ref(ctx) : Math.max(0, index - 1);
  return editGrid(tr, ctx, dispatch, (grid) => {
    (row ? gridAddRow : gridAddColumn)(grid, ctx.node.type.schema, index, like);
    return row ? (r, c) => [r >= index ? r + 1 : r, c] : (r, c) => [r, c >= index ? c + 1 : c];
  });
}

function deleteLines(tr, axis, pos, dispatch) {
  const ctx = tableContext(tr.doc, tr.selection, pos);
  if (!ctx) return false;
  const [a, b, size] = axis === 'row'
    ? [ctx.rect.top, ctx.rect.bottom, ctx.map.height] : [ctx.rect.left, ctx.rect.right, ctx.map.width];
  if (a === 0 && b === size) return deleteBlockTr(tr, ctx.pos, dispatch); // nothing left: the table goes
  return editGrid(tr, ctx, dispatch, (grid) => {
    gridDelete(grid, axis, a, b);
    return () => null; // caret in the row / column that took the place
  });
}

function moveLines(tr, axis, { from, to, count = 1, pos } = {}, dispatch) {
  const ctx = tableContext(tr.doc, tr.selection, pos);
  if (!ctx) return false;
  const size = axis === 'row' ? ctx.map.height : ctx.map.width;
  if (![from, to, count].every(Number.isInteger) || count < 1 || from < 0 || from + count > size || to < 0 || to >= size) return false;
  return editGrid(tr, ctx, dispatch, (grid) => {
    const moved = gridMove(grid, axis, from, from + count, to);
    if (!moved) return null;
    return axis === 'row' ? (r, c) => [moved(r), c] : (r, c) => [r, moved(c)];
  });
}

/** Alt+Maj+flèches: the selected rows / columns one step up / down / left / right. */
function nudgeLines(tr, axis, dir, dispatch) {
  const ctx = tableContext(tr.doc, tr.selection);
  if (!ctx) return false;
  const grid = readGrid(ctx.node);
  if (!grid) return false;
  const [a, b] = axis === 'row'
    ? closedRange(grid, axis, ctx.rect.top, ctx.rect.bottom) : closedRange(grid, axis, ctx.rect.left, ctx.rect.right);
  return moveLines(tr, axis, { from: a, count: b - a, to: dir < 0 ? a - 1 : b }, dispatch);
}

function duplicateLines(tr, axis, pos, dispatch) {
  const ctx = tableContext(tr.doc, tr.selection, pos);
  if (!ctx) return false;
  const [a, b] = axis === 'row' ? [ctx.rect.top, ctx.rect.bottom] : [ctx.rect.left, ctx.rect.right];
  return editGrid(tr, ctx, dispatch, (grid) => {
    if (axis === 'col') {
      const [f, t] = closedRange(grid, axis, a, b);
      if (grid.width + (t - f) > TABLE_LIMITS.maxCols) return null;
    }
    const [from, to] = gridDuplicate(grid, axis, a, b);
    const n = to - from;
    const moved = (i) => (i >= from ? i + n : i); // the selection goes to the copy
    return axis === 'row' ? (r, c) => [moved(r), c] : (r, c) => [r, moved(c)];
  });
}

function toggleHeader(tr, axis, pos, dispatch) {
  const ctx = tableContext(tr.doc, tr.selection, pos);
  if (!ctx) return false;
  return editGrid(tr, ctx, dispatch, (grid) => {
    const flags = headerFlags(grid);
    for (const c of grid.cells) c.header = false; // also the ones left elsewhere (web pages, older files)
    paintHeaders(grid, { ...flags, [axis]: !flags[axis] }, true);
    return same;
  });
}

/** Splits a merged cell; the new ones are headers only in the header row / column. */
function splitMergedCell(state, dispatch) {
  const ctx = tableContext(state.doc, state.selection);
  const grid = ctx && readGrid(ctx.node);
  if (!grid) return false;
  const flags = headerFlags(grid);
  const { tableCell, tableHeader } = state.schema.nodes;
  return splitCellWithType(({ row, col }) => ((flags.row && row === 0) || (flags.col && col === 0) ? tableHeader : tableCell))(state, dispatch);
}

function selectCells(tr, ctx, rect, dispatch) {
  if (dispatch) {
    tr.setSelection(CellSelection.create(tr.doc, cellPosAt(ctx, rect.top, rect.left), cellPosAt(ctx, rect.bottom - 1, rect.right - 1)));
  }
  return true;
}

function selectLine(tr, axis, index, pos, dispatch) {
  const ctx = tableContext(tr.doc, tr.selection, pos);
  if (!ctx) return false;
  const { map, rect } = ctx;
  const i = index ?? (axis === 'row' ? rect.top : rect.left);
  if (!Number.isInteger(i) || i < 0 || i >= (axis === 'row' ? map.height : map.width)) return false;
  return selectCells(tr, ctx, axis === 'row'
    ? { left: 0, right: map.width, top: i, bottom: i + 1 } : { left: i, right: i + 1, top: 0, bottom: map.height }, dispatch);
}

/** Sets a validated attribute on the selected cells. */
function setCellsAttr(tr, name, value, pos, dispatch) {
  const ctx = tableContext(tr.doc, tr.selection, pos);
  if (!ctx) return false;
  if (!dispatch) return true;
  closeHistory(tr);
  replaceCells(tr, ctx, targetCells(ctx), (cell) => cell.type.create({ ...cell.attrs, [name]: value }, cell.content, cell.marks));
  return true;
}

export function setTableStyleTr(tr, style, pos, dispatch = true) {
  const ctx = tableContext(tr.doc, tr.selection, pos);
  if (!ctx || !style || typeof style !== 'object') return false;
  const patch = {};
  if (TABLE_BORDERS.includes(style.borders)) patch.borders = style.borders;
  if (has(style, 'borderColor')) {
    const c = normalizeTableBorderColor(style.borderColor);
    if (c || style.borderColor == null || style.borderColor === '') patch.borderColor = c;
  }
  if (typeof style.striped === 'boolean') patch.striped = style.striped;
  if (typeof style.fullWidth === 'boolean') patch.fullWidth = style.fullWidth;
  const names = Object.keys(patch);
  if (!names.length) return false;
  if (!dispatch) return true;
  closeHistory(tr);
  for (const name of names) if (ctx.node.attrs[name] !== patch[name]) tr.setNodeAttribute(ctx.pos, name, patch[name]);
  return true;
}

/** Empties the selected cells (fill and alignment stay). */
function clearCells(tr, pos, dispatch) {
  const ctx = tableContext(tr.doc, tr.selection, pos);
  if (!ctx) return false;
  if (!dispatch) return true;
  closeHistory(tr);
  replaceCells(tr, ctx, targetCells(ctx), emptyCell);
  return true;
}

// ---- Lists and quotes on selected cells ----------------------------------------------------------
// The core commands work on one range of sibling blocks: they would only see one of the selected cells.

const LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList']);

/** Rewrites the content of every selected cell: `change(cell)` returns its blocks. */
export function changeCells(tr, change) {
  const ctx = tableContext(tr.doc, tr.selection);
  closeHistory(tr);
  replaceCells(tr, ctx, targetCells(ctx), (cell) => {
    const content = Fragment.from(change(cell));
    return cell.type.validContent(content) ? cell.copy(content) : cell;
  });
  return true;
}

/** Do all the blocks of the selected cells pass `test`? */
export function everyCell(tr, test) {
  const ctx = tableContext(tr.doc, tr.selection);
  const cells = cellNodes(ctx.node);
  return targetCells(ctx).every((p) => cells.get(p - ctx.start).content.content.every(test));
}

function toggleListInCells(tr, listType, itemType) {
  const unwrap = everyCell(tr, (n) => n.type === listType);
  return changeCells(tr, (cell) => {
    const out = [];
    const items = (list) => list.content.content.map((item) => itemType.create(null, item.content));
    const add = (nodes) => { // consecutive blocks share one list
      const last = out[out.length - 1];
      if (last?.type === listType) out[out.length - 1] = last.copy(last.content.append(Fragment.fromArray(nodes)));
      else out.push(listType.create(null, nodes));
    };
    cell.forEach((node) => {
      if (unwrap) node.forEach((item) => out.push(...item.content.content));
      else if (node.type === listType) add(node.content.content);
      else if (LIST_TYPES.has(node.type.name)) add(items(node));
      else if (node.isTextblock && !node.type.spec.code) {
        add([itemType.create(null, node.type.schema.nodes.paragraph.create(alignAttrs(node.attrs.textAlign), node.content))]);
      } else out.push(node);
    });
    return out;
  });
}

function toggleQuoteInCells(tr, quoteType) {
  const unwrap = everyCell(tr, (n) => n.type === quoteType);
  return changeCells(tr, (cell) => {
    if (!unwrap && cell.firstChild.type === quoteType && cell.childCount === 1) return cell.content.content;
    return unwrap ? cell.content.content.flatMap((q) => q.content.content) : [quoteType.create(null, cell.content)];
  });
}

// ---- Sorting ------------------------------------------------------------------------------------

/** One line of text for a cell (smart links → their address). */
function cellText(cell) {
  const parts = [];
  cell.descendants((node) => {
    if (!node.isTextblock) return true;
    parts.push(inlineText(node));
    return false;
  });
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** Day / month / year (or yyyy-mm-dd), optionally with a time → sortable number, else null. */
function dateValue(text) {
  if (text.length > 25) return null;
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:,? +(\d{1,2})[:h](\d{2})(?::(\d{2}))?)?$/.exec(text);
  let y; let mo; let d;
  if (m) [, d, mo, y] = m;
  else {
    m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
    if (!m) return null;
    [, y, mo, d] = m;
  }
  const time = Date.UTC(+y, +mo - 1, +d, +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  const check = new Date(time);
  return check.getUTCMonth() === +mo - 1 && check.getUTCDate() === Math.floor(+d) && +(m[4] || 0) < 24 ? time : null;
}

/** Digits and separators of a number (« 1 234,50 € », « -12.5 % », « $1,200 »…), else null. */
function numberBody(text) {
  if (text.length > 40) return null;
  const s = text.replace(/[\s\u00a0\u202f']/g, '').replace(/\u2212/g, '-').replace(/^([+-]?)[€$£¥]/, '$1').replace(/(?:[€$£¥%]|EUR|USD|CHF)$/i, '');
  return /^[+-]?(?:\d[\d.,]*|[.,]\d+)$/.test(s) ? s : null;
}

/** Decimal separator used by a column of numbers, from the values that leave no doubt. */
function decimalSeparator(bodies) {
  let comma = false;
  let dot = false;
  for (const s of bodies) {
    const c = s.lastIndexOf(',');
    const p = s.lastIndexOf('.');
    if (c >= 0 && p >= 0) { if (c > p) comma = true; else dot = true; continue; }
    const at = Math.max(c, p);
    if (at < 0) continue;
    const several = s.indexOf(c >= 0 ? ',' : '.') !== at;
    if (several) { if (c >= 0) dot = true; else comma = true; } // 1,234,567 → « , » groups thousands
    else if (s.length - at - 1 !== 3) { if (c >= 0) comma = true; else dot = true; }
  }
  if (comma !== dot) return comma ? ',' : '.';
  return null;
}

function numberValue(body, decimal) {
  let s = body;
  const sep = decimal || (getLanguage() === 'en' ? '.' : ',');
  if (sep === ',') {
    // « 1.234 » without any other clue stays 1.234: the dot is a decimal point on every keyboard.
    if (decimal || s.includes(',')) s = s.replace(/\./g, '');
    s = s.replace(',', '.');
  } else s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Sort keys of a column: { rank: 0 number, 1 date, 2 text, 3 empty, value }. */
function sortKeys(texts) {
  const dates = texts.map(dateValue);
  const bodies = texts.map((s, i) => (dates[i] === null ? numberBody(s) : null));
  const decimal = decimalSeparator(bodies.filter(Boolean));
  return texts.map((text, i) => {
    if (!text) return { rank: 3 };
    if (dates[i] !== null) return { rank: 1, value: dates[i] };
    const n = bodies[i] ? numberValue(bodies[i], decimal) : null;
    return n !== null ? { rank: 0, value: n } : { rank: 2, value: text };
  });
}

export function sortTableTr(tr, { column, direction = 'asc', pos } = {}, dispatch = true) {
  const ctx = tableContext(tr.doc, tr.selection, pos);
  if (!ctx || (direction !== 'asc' && direction !== 'desc')) return false;
  const col = column ?? ctx.rect.left;
  if (!Number.isInteger(col) || col < 0 || col >= ctx.map.width) return false;
  return editGrid(tr, ctx, dispatch, (grid) => {
    const first = headerFlags(grid).row ? 1 : 0;
    if (grid.height - first < 2 || grid.cells.some((c) => c.rowspan > 1)) return null;
    if (!dispatch) return same;
    const texts = new Array(grid.height).fill('');
    for (const c of grid.cells) if (c.col <= col && col < c.col + c.colspan) texts[c.row] = cellText(c.node);
    const keys = sortKeys(texts.slice(first));
    const collator = new Intl.Collator(getLocale(), { numeric: true, sensitivity: 'base' });
    const sign = direction === 'desc' ? -1 : 1;
    const order = keys.map((_, i) => i).sort((i, j) => {
      const a = keys[i];
      const b = keys[j];
      if (a.rank === 3 || b.rank === 3) return (a.rank === 3) - (b.rank === 3) || i - j; // empty cells last
      const diff = a.rank - b.rank || (a.rank === 2 ? collator.compare(a.value, b.value) : a.value - b.value);
      return sign * diff || i - j;
    });
    const moved = new Map(order.map((from, to) => [from + first, to + first]));
    const at = (r) => moved.get(r) ?? r;
    for (const c of grid.cells) c.row = at(c.row);
    return (r, c) => [at(r), c];
  });
}

// ---- Text <-> table -------------------------------------------------------------------------------

/** One paragraph per row, cells separated by a tab, inline formatting kept. */
function tableToParagraphs(table) {
  const { schema } = table.type;
  const { paragraph } = schema.nodes;
  const out = [];
  const spanned = new Map(); // column → rows still covered by a merged cell above
  table.forEach((row) => {
    const inline = [];
    let col = 0;
    const tab = () => { if (col > 0) inline.push(schema.text('\t')); };
    const skip = () => {
      while (spanned.get(col) > 0) { spanned.set(col, spanned.get(col) - 1); tab(); col++; }
    };
    row.forEach((cell) => {
      skip();
      tab();
      let first = true;
      cell.descendants((node) => {
        if (!node.isTextblock) return true;
        if (!node.content.size) return false;
        if (!first) inline.push(schema.text(' '));
        first = false;
        node.forEach((child) => {
          if (child.type.name === 'hardBreak') inline.push(schema.text(' '));
          else if (child.isText) inline.push(schema.text(child.text.replace(/[\t\r\n]+/g, ' '), child.marks));
          else inline.push(child);
        });
        return false;
      });
      for (let i = 0; i < cell.attrs.colspan; i++) {
        if (i) tab();
        if (cell.attrs.rowspan > 1) spanned.set(col, cell.attrs.rowspan - 1);
        col++;
      }
    });
    skip();
    out.push(paragraph.create(null, Fragment.fromArray(inline)));
  });
  return out;
}

export function convertTableToTextTr(tr, pos, dispatch = true) {
  const ctx = tableContext(tr.doc, tr.selection, pos);
  if (!ctx) return false;
  const $table = tr.doc.resolve(ctx.pos);
  const nodes = dispatch ? tableToParagraphs(ctx.node) : [tr.doc.type.schema.nodes.paragraph.create()];
  if (!$table.parent.canReplace($table.index(), $table.index() + 1, Fragment.fromArray(nodes))) return false;
  if (!dispatch) return true;
  closeHistory(tr);
  tr.replaceWith(ctx.pos, ctx.pos + ctx.node.nodeSize, nodes);
  tr.setSelection(TextSelection.create(tr.doc, ctx.pos + 1)).scrollIntoView();
  return true;
}

/** Lines of the selected blocks: [{ align, nodes: inline nodes }]. */
function inlineLines(blocks) {
  const lines = [];
  const walk = (node) => {
    if (!node.isTextblock) {
      const first = lines.length;
      node.forEach(walk);
      if (node.type.name === 'taskItem' && lines[first]) lines[first].nodes.unshift(node.type.schema.text(node.attrs.checked ? '[x] ' : '[ ] '));
      return;
    }
    let line = { align: node.attrs.textAlign || null, nodes: [] };
    const next = () => { lines.push(line); line = { ...line, nodes: [] }; };
    node.forEach((child) => {
      if (child.type.name === 'hardBreak') { next(); return; }
      if (!child.isText || !child.text.includes('\n')) { line.nodes.push(child); return; }
      child.text.split('\n').forEach((s, i) => {
        if (i) next();
        if (s) line.nodes.push(child.type.schema.text(s, child.marks));
      });
    });
    next();
  };
  blocks.forEach(walk);
  return lines;
}

const lineText = (line) => line.nodes.map((n) => (n.isText ? n.text : '\uFFFC')).join('');

/** Splits a line's inline nodes at `sep`; the cells are trimmed unless the separator is a tab. */
function splitLine(line, sep) {
  const cells = [[]];
  for (const node of line.nodes) {
    if (!node.isText || !node.text.includes(sep)) { cells[cells.length - 1].push(node); continue; }
    node.text.split(sep).forEach((s, i) => {
      if (i) cells.push([]);
      if (s) cells[cells.length - 1].push(node.type.schema.text(s, node.marks));
    });
  }
  if (sep === '\t') return cells;
  return cells.map((nodes) => {
    const out = nodes.slice();
    const trim = (i, fn) => {
      const n = out[i];
      if (!n?.isText) return;
      const s = fn(n.text);
      if (s) out[i] = n.type.schema.text(s, n.marks); else out.splice(i, 1);
    };
    trim(out.length - 1, (s) => s.trimEnd());
    trim(0, (s) => s.trimStart());
    return out;
  });
}

const MARKDOWN_RULE = /^:?-+:?$/;

/**
 * Block at `pos` cut around the selection: { before, inside, after } (arrays of blocks). Only the items of a list and the
 * lines of a code block touched by the selection are inside; any other block is, as a whole.
 */
function cutBlock(node, pos, from, to) {
  if (LIST_TYPES.has(node.type.name)) {
    let first = -1;
    let last = -1;
    node.forEach((item, offset, i) => {
      const start = pos + 1 + offset;
      if (start + item.nodeSize <= from || start >= to) return;
      if (first < 0) first = i;
      last = i;
    });
    const part = (a, b) => (a < b ? [node.copy(node.content.cutByIndex(a, b))] : []);
    const after = part(last + 1, node.childCount).map((list) => (
      list.type.name === 'orderedList' ? list.type.create({ ...list.attrs, start: (list.attrs.start || 1) + last + 1 }, list.content) : list));
    return { before: part(0, first), inside: part(first, last + 1), after };
  }
  if (node.type.spec.code) {
    const text = node.textContent;
    const a = Math.max(0, from - pos - 1);
    let b = Math.min(text.length, to - pos - 1);
    if (b > a && text[b - 1] === '\n') b--; // up to the start of the next line
    const start = a > 0 ? text.lastIndexOf('\n', a - 1) + 1 : 0;
    const next = text.indexOf('\n', b);
    const part = (s) => node.copy(s ? Fragment.from(node.type.schema.text(s)) : Fragment.empty);
    return {
      before: start > 0 ? [part(text.slice(0, start - 1))] : [],
      inside: [part(text.slice(start, next < 0 ? text.length : next))],
      after: next < 0 ? [] : [part(text.slice(next + 1))],
    };
  }
  return { before: [], inside: [node], after: [] };
}

/**
 * Lines of text → table (only the selected lines, list items and lines of code).
 * Separator: tab, else « ; », else « | » when at least half of the lines have it (« | » at both
 * ends and a Markdown « --- » line are understood); without any, one column.
 */
export function convertSelectionToTableTr(tr, { withHeaderRow = false } = {}, dispatch = true) {
  const { schema } = tr.doc.type;
  const { table, tableRow, tableCell, tableHeader, paragraph } = schema.nodes;
  const { selection } = tr;
  if (selection.empty || selection instanceof CellSelection || (selection instanceof NodeSelection && selection.node.isInline)) return false;
  const { $from } = selection;
  let { $to } = selection;
  if (tableDepth($from) || tableDepth($to)) return false;
  if ($to.parent.isTextblock && $to.parentOffset === 0 && !$from.sameParent($to)) {
    // Ending at the start of a line: that line is not selected.
    const end = Selection.findFrom(tr.doc.resolve($to.before()), -1, true);
    if (end && end.to >= $from.pos && !tableDepth(end.$to)) $to = end.$to;
  }
  let range = null;
  for (let d = Math.min($from.sharedDepth($to.pos), $from.depth); d >= 0 && !range; d--) {
    if ($from.node(d).inlineContent) continue;
    const r = new NodeRange($from, $to, d);
    if (r.endIndex > r.startIndex && r.parent.canReplaceWith(r.startIndex, r.endIndex, table)) range = r;
  }
  if (!range) return false;
  // Lines of a list item, quote… left out by the selection: they would become rows too.
  const cutAt = (i) => range.depth + (LIST_TYPES.has(range.parent.child(i).type.name) ? 2 : 1);
  if (!inEdgeLine($from, cutAt(range.startIndex), -1) || !inEdgeLine($to, cutAt(range.endIndex - 1), 1)) return false;
  const blocks = [];
  const around = { before: [], after: [] };
  let pos = range.start;
  for (let i = range.startIndex; i < range.endIndex; i++) {
    const node = range.parent.child(i);
    const { before, inside, after } = cutBlock(node, pos, $from.pos, $to.pos);
    around.before.push(...before);
    around.after.push(...after);
    blocks.push(...inside);
    pos += node.nodeSize;
  }
  if (hasForbidden(Fragment.fromArray(blocks))) return false;
  const lines = inlineLines(blocks).filter((l) => /\S|\t/.test(lineText(l))); // « \t\t » is an empty row
  if (!lines.length) return false;
  const texts = lines.map(lineText);
  const sep = ['\t', ';', '|'].find((s) => texts.filter((x) => x.includes(s)).length * 2 >= texts.length) || null;
  if (!sep && lines.length < 2) return false;
  let rows = lines.map((l) => ({ align: l.align, cells: sep ? splitLine(l, sep) : [l.nodes] }));
  let header = !!withHeaderRow;
  if (sep === '|') {
    if (texts.every((x) => x.trim().startsWith('|'))) rows.forEach((r) => r.cells.shift());
    if (texts.every((x) => x.trim().endsWith('|'))) rows.forEach((r) => r.cells.pop());
    const isRule = (r) => r.cells.length > 0 && r.cells.every((c) => c.length === 1 && c[0].isText && MARKDOWN_RULE.test(c[0].text));
    if (rows.length > 2 && isRule(rows[1])) { rows.splice(1, 1); header = true; }
    rows = rows.filter((r) => r.cells.length);
    if (!rows.length) return false;
  }
  const width = rows.reduce((n, r) => Math.max(n, r.cells.length), 1);
  if (width > TABLE_LIMITS.maxCols || width * rows.length > MAX_FILLED_CELLS) return false;
  if (!dispatch) return true;
  const nodes = [...around.before, table.create(null, rows.map((r, i) => tableRow.create(null, Array.from({ length: width }, (_, c) => (
    (header && i === 0 ? tableHeader : tableCell).create(null, paragraph.create(alignAttrs(r.align), r.cells[c] || null)))))))];
  if (around.after.length) nodes.push(...around.after);
  else if (range.endIndex >= range.parent.childCount) nodes.push(paragraph.create());
  const at = around.before.reduce((n, node) => n + node.nodeSize, range.start);
  closeHistory(tr);
  tr.replaceWith(range.start, range.end, nodes);
  tr.setSelection(TextSelection.create(tr.doc, at + 4)).scrollIntoView();
  return true;
}

// ---------------------------------------------------------------------------------------------
// Column widths
// ---------------------------------------------------------------------------------------------

/** Current zoom of the document (1 = 100 %). */
function zoomOf(view) {
  const z = parseFloat(getComputedStyle(view.dom).getPropertyValue('--zoom'));
  return z > 0 ? z : 1;
}

/** Table views by their outer element (`.table-wrap`). */
const VIEWS = new WeakMap();

function tableViewAt(view, pos) {
  const dom = view.nodeDOM(pos);
  return dom ? VIEWS.get(dom) || null : null;
}

/** Column widths on screen, in px at 100 % (null when the table is not displayed). */
export function measureColumnWidths(view, tablePos) {
  const tv = tableViewAt(view, tablePos);
  if (!tv) return null;
  const zoom = zoomOf(view);
  const widths = [...tv.colgroup.children].map((col) => col.getBoundingClientRect().width / zoom);
  return widths.length && widths.every((w) => w > 0) ? widths : null;
}

/** Stores the widths of every column (px at 100 %), or removes them (null). */
export function setColumnWidthsTr(tr, tablePos, widths) {
  const ctx = tableContext(tr.doc, tr.selection, tablePos);
  if (!ctx) return tr;
  const { map, start } = ctx;
  const columns = new Map(); // position of a cell → its first column
  map.map.forEach((p, i) => { if (!columns.has(start + p)) columns.set(start + p, i % map.width); });
  replaceCells(tr, ctx, columns.keys(), (cell, pos) => {
    const { attrs } = cell;
    const col = columns.get(pos);
    const value = widths ? cleanColwidth(Array.from({ length: attrs.colspan }, (_, k) => widths[col + k] || 0), attrs.colspan) : null;
    return sameAttrs(attrs, { colwidth: value }) ? cell : cell.type.create({ ...attrs, colwidth: value }, cell.content, cell.marks);
  });
  return tr;
}

const sum = (list) => list.reduce((a, b) => a + b, 0);

/** Scales `widths` to a total of `total`, each at least MIN_COL_WIDTH (the widest ones give way first). */
function shrinkTo(widths, total) {
  if (sum(widths) <= total) return widths;
  let low = MIN_COL_WIDTH;
  let high = Math.max(...widths);
  for (let i = 0; i < 30; i++) {
    const cap = (low + high) / 2;
    if (sum(widths.map((w) => Math.min(w, cap))) > total) high = cap; else low = cap;
  }
  return widths.map((w) => Math.max(MIN_COL_WIDTH, Math.min(w, low)));
}

/** `widths` × the same factor for a total of `total`; the columns that would get too narrow stop at MIN_COL_WIDTH. */
function scaleTo(widths, total) {
  const out = widths.slice();
  let open = widths.map((_, i) => i);
  let room = total;
  for (;;) {
    const factor = room / sum(open.map((i) => widths[i]));
    const small = open.filter((i) => widths[i] * factor < MIN_COL_WIDTH);
    if (!small.length || small.length === open.length) {
      for (const i of open) out[i] = Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, widths[i] * factor));
      return out;
    }
    for (const i of small) { out[i] = MIN_COL_WIDTH; room -= MIN_COL_WIDTH; }
    open = open.filter((i) => !small.includes(i));
  }
}

/** Widths the content asks for (no wrapping), px at 100 %, measured on a hidden copy of the table. */
function contentWidths(view, tv) {
  const zoom = zoomOf(view);
  const host = document.createElement('div');
  host.className = view.dom.className;
  host.setAttribute('aria-hidden', 'true');
  host.inert = true;
  host.style.cssText = 'position:absolute;left:-99999px;top:0;width:max-content;visibility:hidden;pointer-events:none';
  const copy = tv.table.cloneNode(true);
  copy.style.cssText = 'width:max-content;min-width:0;max-width:none;table-layout:auto';
  copy.classList.remove('is-loose'); // no minimum width
  copy.querySelectorAll('col').forEach((c) => c.removeAttribute('style'));
  host.append(copy);
  view.dom.parentNode.append(host); // next to the editor, never inside it
  try {
    return [...copy.querySelector('colgroup').children].map((c) => Math.ceil(c.getBoundingClientRect().width / zoom) + 1);
  } finally {
    host.remove();
  }
}

function fitColumns(tr, view, { column, pos } = {}, dispatch) {
  const ctx = tableContext(tr.doc, tr.selection, pos);
  if (!ctx || (column !== undefined && !(Number.isInteger(column) && column >= 0 && column < ctx.map.width))) return false;
  if (!dispatch) return true;
  const tv = tableViewAt(view, ctx.pos);
  const now = tv && tv.node === ctx.node ? measureColumnWidths(view, ctx.pos) : null;
  if (!now) return false;
  const natural = contentWidths(view, tv).map((w) => Math.max(MIN_COL_WIDTH, w));
  const room = Math.max(MIN_COL_WIDTH * now.length, tv.dom.clientWidth / zoomOf(view));
  let widths;
  let { fullWidth } = ctx.node.attrs;
  if (column === undefined) {
    if (sum(natural) <= room) fullWidth = false; // otherwise the table already needs the whole width
    widths = shrinkTo(natural, room);
  } else if (!fullWidth || now.length === 1) {
    fullWidth = false;
    widths = now.map((w, i) => (i === column ? Math.min(natural[i], room) : w));
  } else {
    // The table keeps its width: the other columns share what is left.
    const total = sum(now);
    const own = Math.min(natural[column], total - MIN_COL_WIDTH * (now.length - 1));
    const rest = total - now[column];
    widths = now.map((w, i) => (i === column ? own : (w * (total - own)) / rest));
  }
  closeHistory(tr);
  setColumnWidthsTr(tr, ctx.pos, widths);
  if (fullWidth !== ctx.node.attrs.fullWidth) tr.setNodeAttribute(ctx.pos, 'fullWidth', fullWidth);
  return true;
}

function distributeColumns(tr, view, pos, dispatch) {
  const ctx = tableContext(tr.doc, tr.selection, pos);
  if (!ctx || ctx.map.width < 2) return false;
  if (!dispatch) return true;
  const n = ctx.map.width;
  let { left, right } = ctx.rect;
  if (!ctx.cellSelection || right - left < 2) { left = 0; right = n; }
  let widths = null; // equal shares of the text width
  if (!ctx.node.attrs.fullWidth || right - left < n) {
    const tv = tableViewAt(view, ctx.pos);
    widths = (tv && tv.node === ctx.node && measureColumnWidths(view, ctx.pos))
      || drawnWidths(columnWidths(ctx.node)) || new Array(n).fill(120);
    const avg = sum(widths.slice(left, right)) / (right - left);
    widths = widths.map((w, i) => (i >= left && i < right ? avg : w));
  }
  closeHistory(tr);
  setColumnWidthsTr(tr, ctx.pos, widths);
  return true;
}

/**
 * Widths after dragging the right edge of column `col` by `delta` (px at 100 %). A table spanning the text width keeps
 * it: the next column gives or takes the difference; its outer edge resizes the whole table, which then has a fixed width.
 */
function draggedWidths(widths, col, delta, fullWidth) {
  const out = widths.slice();
  if (fullWidth && col < out.length - 1) {
    const d = Math.max(MIN_COL_WIDTH - out[col], Math.min(out[col + 1] - MIN_COL_WIDTH, delta));
    out[col] += d;
    out[col + 1] -= d;
    return { widths: out, fullWidth: true };
  }
  if (fullWidth) return { widths: scaleTo(widths, Math.max(MIN_COL_WIDTH * widths.length, sum(widths) + delta)), fullWidth: false };
  out[col] = Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, out[col] + delta));
  return { widths: out, fullWidth: false };
}

// ---------------------------------------------------------------------------------------------
// Node view: <div.table-wrap> <table.carnet-table> <colgroup> <tbody> </table> <div.table-resizer> </div>
// ---------------------------------------------------------------------------------------------

/** Attributes shared by the editor and the HTML clipboard (selectors of styles/table.css). */
function tableDOMAttrs(node) {
  const a = cleanTableAttrs(node.attrs);
  return {
    'data-borders': a.borders,
    'data-border-color': a.borderColor,
    'data-striped': a.striped ? 'true' : null,
    'data-full-width': a.fullWidth ? null : 'false',
    style: a.borderColor ? `--table-border: ${a.borderColor}` : null,
  };
}

class TableNodeView {
  constructor({ node }) {
    this.node = node;
    this.dom = document.createElement('div');
    this.dom.className = 'table-wrap';
    this.table = document.createElement('table');
    this.table.className = 'carnet-table';
    this.colgroup = document.createElement('colgroup');
    this.contentDOM = document.createElement('tbody');
    this.table.append(this.colgroup, this.contentDOM);
    // Line shown while the edge of a column is hovered / dragged.
    this.resizer = document.createElement('div');
    this.resizer.className = 'table-resizer';
    this.resizer.contentEditable = 'false';
    this.resizer.hidden = true;
    this.dom.append(this.table, this.resizer);
    VIEWS.set(this.dom, this);
    this.applyAttrs();
    this.applyWidths();
  }

  applyAttrs() {
    const { style, ...data } = tableDOMAttrs(this.node); // eslint-disable-line no-unused-vars
    for (const [k, v] of Object.entries(data)) {
      if (v === null) this.table.removeAttribute(k);
      else if (this.table.getAttribute(k) !== v) this.table.setAttribute(k, v);
    }
    const color = data['data-border-color'];
    if (color) this.table.style.setProperty('--table-border', color);
    else this.table.style.removeProperty('--table-border');
  }

  /** Columns as stored, or as being dragged. Lengths follow the zoom through CSS (no work when it changes). */
  applyWidths(stored = columnWidths(this.node), fullWidth = flag(this.node.attrs.fullWidth, true)) {
    const n = stored.length;
    const widths = drawnWidths(stored);
    const key = `${fullWidth}|${widths ? widths.join() : n}`;
    if (key === this.widthsKey) return;
    this.widthsKey = key;
    while (this.colgroup.childElementCount < n) this.colgroup.append(document.createElement('col'));
    while (this.colgroup.childElementCount > n) this.colgroup.lastChild.remove();
    const zoomed = (px) => `calc(${Math.round(px * 100) / 100}px * var(--zoom, 1))`;
    const total = widths ? sum(widths) : 0;
    [...this.colgroup.children].forEach((col, i) => {
      if (!widths) col.style.width = '';
      else col.style.width = fullWidth ? `${((widths[i] / total) * 100).toFixed(4)}%` : zoomed(widths[i]);
    });
    const { style } = this.table;
    style.tableLayout = fullWidth || widths ? 'fixed' : 'auto';
    if (fullWidth) style.width = '100%';
    else style.width = widths ? zoomed(total) : 'auto';
    style.minWidth = fullWidth ? zoomed(n * MIN_COL_WIDTH) : '';
    this.table.classList.toggle('is-loose', !fullWidth && !widths); // columns follow the content, down to a minimum
  }

  /** Shows the resize line on the right edge of column `col` (null hides it). */
  showEdge(col, dragging = false) {
    this.resizer.hidden = col === null;
    this.dom.classList.toggle('is-col-resize', col !== null);
    this.resizer.classList.toggle('is-dragging', dragging);
    const el = col === null ? null : this.colgroup.children[col];
    if (!el) return;
    const box = this.dom.getBoundingClientRect();
    const rect = this.table.getBoundingClientRect();
    this.resizer.style.left = `${el.getBoundingClientRect().right - box.left + this.dom.scrollLeft}px`;
    this.resizer.style.top = `${rect.top - box.top}px`;
    this.resizer.style.height = `${rect.height}px`;
  }

  update(node) {
    if (node.type !== this.node.type) return false;
    const attrsChanged = node.attrs !== this.node.attrs;
    this.node = node;
    if (attrsChanged) this.applyAttrs();
    this.applyWidths();
    return true;
  }

  ignoreMutation(mutation) {
    if (mutation.type === 'selection') return false;
    return !this.contentDOM.contains(mutation.target);
  }
}

// ---------------------------------------------------------------------------------------------
// Column resizing: hover an edge (± EDGE px), drag it (Échap cancels), double-click = fit to the content
// ---------------------------------------------------------------------------------------------

const EDGE = 5;
export const tableResizeKey = new PluginKey('carnetTableResize');

/** Column edge under the pointer: { tv, pos, col } (the right edge of column `col`) or null. */
function edgeUnder(view, event) {
  const cell = event.target instanceof Element ? event.target.closest('td, th') : null;
  const wrap = cell?.closest('.table-wrap');
  const tv = wrap && view.dom.contains(wrap) ? VIEWS.get(wrap) : null;
  if (!tv) return null;
  const box = cell.getBoundingClientRect();
  const right = box.right - event.clientX <= EDGE;
  if (!right && event.clientX - box.left > EDGE) return null;
  let $cell;
  try { $cell = cellAround(view.state.doc.resolve(view.posAtDOM(cell, 0))); } catch { return null; }
  if (!$cell || $cell.node(-1) !== tv.node) return null;
  const rect = TableMap.get(tv.node).findCell($cell.pos - $cell.start(-1));
  const col = right ? rect.right - 1 : rect.left - 1;
  return col < 0 ? null : { tv, pos: $cell.before(-1), col };
}

function resizePlugin(editor) {
  let hover = null;
  let drag = null;

  const leave = () => { if (hover && !drag) { hover.tv.showEdge(null); hover = null; } };

  const start = (view, event) => {
    const { tv, pos, col } = hover;
    const widths = measureColumnWidths(view, pos);
    if (!widths) return false;
    const { node } = tv;
    drag = { result: null };
    const zoom = zoomOf(view);
    const onMove = (e) => {
      if (!e.buttons) { finish(true); return; } // released outside the window
      if (tv.node !== node) { finish(false); return; } // the document changed under the pointer
      const delta = (e.clientX - event.clientX) / zoom;
      if (!drag.result && Math.abs(e.clientX - event.clientX) < 3) return;
      drag.result = draggedWidths(widths, col, delta, node.attrs.fullWidth);
      tv.applyWidths(drag.result.widths, drag.result.fullWidth);
      tv.showEdge(col, true);
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    };
    const onUp = () => finish(true);
    const finish = (apply) => {
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', onUp, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onUp);
      document.documentElement.style.removeProperty('cursor');
      const { result } = drag;
      drag = null;
      hover = null;
      tv.showEdge(null);
      if (apply && result && !view.isDestroyed && tv.node === node && view.state.doc.nodeAt(pos) === node) {
        const tr = closeHistory(setColumnWidthsTr(view.state.tr, pos, result.widths));
        if (result.fullWidth !== node.attrs.fullWidth) tr.setNodeAttribute(pos, 'fullWidth', result.fullWidth);
        if (tr.docChanged) view.dispatch(tr);
      }
      tv.applyWidths();
    };
    drag.finish = finish;
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', onUp, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onUp);
    document.documentElement.style.cursor = 'col-resize';
    tv.showEdge(col, true);
    return true;
  };

  return new Plugin({
    key: tableResizeKey,
    view: () => ({ destroy: () => { drag?.finish(false); leave(); } }),
    props: {
      handleDOMEvents: {
        mousemove(view, event) {
          if (drag) return false;
          const edge = view.editable && !event.buttons ? edgeUnder(view, event) : null;
          if (!edge) { leave(); return false; }
          if (hover && (hover.tv !== edge.tv || hover.col !== edge.col)) leave();
          hover = edge;
          edge.tv.showEdge(edge.col);
          return false;
        },
        mouseleave() { leave(); return false; },
        mousedown(view, event) {
          // The pointer may not have moved since the last press (double click).
          const edge = event.button === 0 && view.editable ? edgeUnder(view, event) || hover : null;
          if (!edge || view.state.doc.nodeAt(edge.pos) !== edge.tv.node) return false;
          hover = edge;
          if (!start(view, event)) return false;
          event.preventDefault();
          return true; // no caret move, no cell selection
        },
        dblclick(view, event) {
          const edge = view.editable ? edgeUnder(view, event) : null;
          if (!edge) return false;
          event.preventDefault();
          editor.commands.fitTableColumns({ column: edge.col, pos: edge.pos });
          return true;
        },
      },
    },
  });
}

// ---------------------------------------------------------------------------------------------
// Guard: pasted / dropped content, and blocks a cell must not hold
// ---------------------------------------------------------------------------------------------

export const tableGuardKey = new PluginKey('carnetTableGuard');

/** Smallest range holding everything `trs` changed, in the final document; null when nothing did. */
function changedRange(trs) {
  let range = null;
  for (const tr of trs) {
    for (const map of tr.mapping.maps) {
      if (range) range = [map.map(range[0], -1), map.map(range[1], 1)];
      map.forEach((_a, _b, from, to) => { range = range ? [Math.min(range[0], from), Math.max(range[1], to)] : [from, to]; });
    }
  }
  return range;
}

const guardPlugin = () => new Plugin({
  key: tableGuardKey,
  props: {
    transformPasted(slice, view) {
      try { return cleanSlice(slice, tableDepth(view.state.selection.$from) > 0); } catch (err) { console.error(err); return slice; }
    },
  },
  appendTransaction(trs, _old, state) {
    const range = changedRange(trs);
    if (!range) return null;
    const cells = [];
    state.doc.nodesBetween(range[0], range[1], (node, pos) => {
      if (!isCell(node)) return !node.isTextblock;
      if (hasForbidden(node.content)) cells.push([pos, node]);
      return false;
    });
    if (!cells.length) return null;
    const { tr } = state;
    for (const [pos, node] of cells.reverse()) {
      tr.replaceWith(pos + 1, pos + node.nodeSize - 1, cleanCellContent(node.content, node.type));
    }
    return tr;
  },
});

// ---------------------------------------------------------------------------------------------
// Extensions
// ---------------------------------------------------------------------------------------------

const CarnetTable = Table.extend({
  addAttributes() {
    const attr = (name, dflt, parseHTML) => ({ default: dflt, parseHTML, renderHTML: () => ({}) }); // rendered by renderHTML below
    return {
      borders: attr('borders', 'all', (el) => normalizeTableBorders(el.getAttribute('data-borders'))),
      borderColor: attr('borderColor', null, (el) => normalizeTableBorderColor(el.getAttribute('data-border-color'))),
      striped: attr('striped', false, (el) => el.getAttribute('data-striped') === 'true'),
      fullWidth: attr('fullWidth', true, (el) => el.getAttribute('data-full-width') !== 'false'),
    };
  },

  renderHTML({ node, HTMLAttributes }) {
    return ['table', mergeAttributes({ class: 'carnet-table' }, HTMLAttributes, tableDOMAttrs(node)), ['tbody', 0]];
  },

  addNodeView() {
    return (props) => new TableNodeView(props);
  },

  addCommands() {
    /** (…args) => command(tr, …args, dispatch) */
    const run = (fn) => ({ tr, dispatch, view, state }) => fn(tr, !!dispatch, view, state);
    const top = (ctx) => ctx.rect.top;
    const left = (ctx) => ctx.rect.left;
    const lastRow = (ctx) => ctx.rect.bottom - 1;
    const lastCol = (ctx) => ctx.rect.right - 1;
    const cellsSelected = (tr) => tr.selection instanceof CellSelection;
    return {
      insertTable: (options) => run((tr, d) => insertTableTr(tr, options, d)),
      deleteTable: (pos) => run((tr, d) => {
        const ctx = tableContext(tr.doc, tr.selection, pos);
        return !!ctx && deleteBlockTr(tr, ctx.pos, d);
      }),

      addRowBefore: () => run((tr, d) => insertLine(tr, 'row', top, top, undefined, d)),
      addRowAfter: () => run((tr, d) => insertLine(tr, 'row', (c) => c.rect.bottom, lastRow, undefined, d)),
      addColumnBefore: () => run((tr, d) => insertLine(tr, 'col', left, left, undefined, d)),
      addColumnAfter: () => run((tr, d) => insertLine(tr, 'col', (c) => c.rect.right, lastCol, undefined, d)),
      addTableRowAt: (index, pos) => run((tr, d) => insertLine(tr, 'row', index, null, pos, d)),
      addTableColumnAt: (index, pos) => run((tr, d) => insertLine(tr, 'col', index, null, pos, d)),
      deleteRow: () => run((tr, d) => deleteLines(tr, 'row', undefined, d)),
      deleteColumn: () => run((tr, d) => deleteLines(tr, 'col', undefined, d)),

      moveTableRow: (options) => run((tr, d) => moveLines(tr, 'row', options, d)),
      moveTableColumn: (options) => run((tr, d) => moveLines(tr, 'col', options, d)),
      duplicateTableRow: () => run((tr, d) => duplicateLines(tr, 'row', undefined, d)),
      duplicateTableColumn: () => run((tr, d) => duplicateLines(tr, 'col', undefined, d)),
      sortTable: (options) => run((tr, d) => sortTableTr(tr, options, d)),

      mergeCells: () => ({ tr, state, dispatch }) => mergeCells(state, dispatch && (() => { closeHistory(tr); })),
      splitCell: () => ({ tr, state, dispatch }) => splitMergedCell(state, dispatch && (() => { closeHistory(tr); })),
      toggleHeaderRow: (pos) => run((tr, d) => toggleHeader(tr, 'row', pos, d)),
      toggleHeaderColumn: (pos) => run((tr, d) => toggleHeader(tr, 'col', pos, d)),

      setTableStyle: (style, pos) => run((tr, d) => setTableStyleTr(tr, style, pos, d)),
      setCellBackground: (color) => run((tr, d) => {
        const c = normalizeCellBackground(color);
        return (c !== null || color == null) && setCellsAttr(tr, 'background', c, undefined, d);
      }),
      setCellVAlign: (value) => run((tr, d) => CELL_VALIGNS.includes(value) && setCellsAttr(tr, 'valign', value, undefined, d)),
      clearTableCells: () => run((tr, d) => clearCells(tr, undefined, d)),

      distributeTableColumns: (pos) => run((tr, d, view) => distributeColumns(tr, view, pos, d)),
      fitTableColumns: (options) => run((tr, d, view) => fitColumns(tr, view, options, d)),

      selectTableRow: (index, pos) => run((tr, d) => selectLine(tr, 'row', index, pos, d)),
      selectTableColumn: (index, pos) => run((tr, d) => selectLine(tr, 'col', index, pos, d)),
      selectTable: (pos) => run((tr, d) => {
        const ctx = tableContext(tr.doc, tr.selection, pos);
        return !!ctx && selectCells(tr, ctx, { left: 0, top: 0, right: ctx.map.width, bottom: ctx.map.height }, d);
      }),
      setCellSelection: ({ anchorCell, headCell = anchorCell } = {}) => run((tr, d) => {
        try {
          const sel = CellSelection.create(tr.doc, anchorCell, headCell);
          if (d) tr.setSelection(sel);
          return true;
        } catch { return false; }
      }),
      goToNextCell: () => ({ state, dispatch }) => goToNextCell(1)(state, dispatch),
      goToPreviousCell: () => ({ state, dispatch }) => goToNextCell(-1)(state, dispatch),

      convertSelectionToTable: (options) => run((tr, d) => convertSelectionToTableTr(tr, options, d)),
      convertTableToText: (pos) => run((tr, d) => convertTableToTextTr(tr, pos, d)),

      // Same names as the core commands (registered after them), which they call unless cells are selected.
      toggleList: (list, item, ...rest) => (props) => {
        const { nodes } = props.state.schema;
        const listType = typeof list === 'string' ? nodes[list] : list;
        const itemType = typeof item === 'string' ? nodes[item] : item;
        if (!cellsSelected(props.tr) || !LIST_TYPES.has(listType?.name)) return coreCommands.toggleList(list, item, ...rest)(props);
        return !props.dispatch || toggleListInCells(props.tr, listType, itemType);
      },
      // The core command deletes a range of text, joining what is on both sides of it.
      deleteSelection: () => (props) => {
        const { tr, dispatch } = props;
        if (cellsSelected(tr)) return clearCells(tr, undefined, !!dispatch);
        if (!crossesTableEdge(tr.selection)) return coreCommands.deleteSelection()(props);
        if (dispatch) tr.deleteSelection().scrollIntoView();
        return true;
      },
      toggleWrap: (type, ...rest) => (props) => {
        const wrapType = typeof type === 'string' ? props.state.schema.nodes[type] : type;
        if (!cellsSelected(props.tr) || wrapType?.name !== 'blockquote') return coreCommands.toggleWrap(type, ...rest)(props);
        return !props.dispatch || toggleQuoteInCells(props.tr, wrapType);
      },
    };
  },

  addKeyboardShortcuts() {
    return {}; // TableKeys
  },

  addProseMirrorPlugins() {
    return [resizePlugin(this.editor), guardPlugin(), ...(this.parent?.() || [])];
  },
}).configure({ resizable: false });

const CarnetTableRow = TableRow.extend({ content: '(tableCell | tableHeader)*' });

const CELL_CONTENT = '(paragraph | heading | subtext | bulletList | orderedList | taskList | blockquote | codeBlock)+';
/** On every cell Carnet writes: tells its own HTML (exact spaces) from HTML of other applications. */
const CELL_MARK = 'data-carnet-cell';

let colorProbe = null;
/** Any CSS color → '#rrggbb', null when unusable or transparent. */
function cssColor(value) {
  const v = String(value ?? '').trim();
  if (!v || v.length > 64) return null;
  const direct = isCustomHighlightColor(normalizeHighlightColor(v)) ? normalizeHighlightColor(v) : null;
  if (direct) return direct;
  if (!/^[a-z]+$|^(?:hsla?|hwb|lab|lch|oklab|oklch|color)\(/i.test(v)) return null;
  colorProbe ??= document.createElement('canvas').getContext('2d');
  if (!colorProbe) return null;
  colorProbe.fillStyle = '#010203';
  colorProbe.fillStyle = v;
  const out = normalizeHighlightColor(colorProbe.fillStyle);
  return out === '#010203' ? null : out;
}

/** Fill of a cell from another application. Near white is the paper, not a fill. */
function foreignBackground(el) {
  const c = cssColor(el.style?.backgroundColor) || cssColor(el.getAttribute('bgcolor'))
    || cssColor(el.parentElement?.style?.backgroundColor) || cssColor(el.parentElement?.getAttribute('bgcolor'));
  if (!c) return null;
  return [1, 3, 5].every((i) => parseInt(c.slice(i, i + 2), 16) >= 0xf8) ? null : c;
}

function parseColwidth(el) {
  const v = el.getAttribute('data-colwidth');
  if (!v || v.length > 400) return null;
  return cleanColwidth(v.split(','), span(el.getAttribute('colspan'), TABLE_LIMITS.maxCols));
}

function cellAttributes() {
  return {
    colspan: {
      default: 1,
      parseHTML: (el) => span(el.getAttribute('colspan'), TABLE_LIMITS.maxCols),
      renderHTML: (a) => { const n = span(a.colspan, TABLE_LIMITS.maxCols); return n > 1 ? { colspan: n } : {}; },
    },
    rowspan: {
      default: 1,
      parseHTML: (el) => span(el.getAttribute('rowspan'), MAX_ROWSPAN),
      renderHTML: (a) => { const n = span(a.rowspan, MAX_ROWSPAN); return n > 1 ? { rowspan: n } : {}; },
    },
    colwidth: {
      default: null,
      parseHTML: parseColwidth,
      renderHTML: (a) => { const w = cleanColwidth(a.colwidth, a.colspan); return w ? { 'data-colwidth': w.join(',') } : {}; },
    },
    background: {
      default: null,
      parseHTML: (el) => normalizeCellBackground(el.getAttribute('data-bg'))
        || normalizeCellBackground(el.style?.getPropertyValue('--hl-color') || null)
        || (el.hasAttribute(CELL_MARK) ? null : foreignBackground(el)),
      // Same rendering as custom highlights (styles/highlight.css): the raw color is never painted as is.
      renderHTML: (a) => {
        const c = normalizeCellBackground(a.background);
        if (!c) return {};
        return isCustomHighlightColor(c) ? { 'data-bg': 'custom', class: 'hl-custom', style: `--hl-color: ${c}` } : { 'data-bg': c };
      },
    },
    valign: {
      default: 'top',
      parseHTML: (el) => normalizeCellVAlign(el.getAttribute('data-valign') || el.style?.verticalAlign || el.getAttribute('valign')),
      renderHTML: (a) => { const v = normalizeCellVAlign(a.valign); return v === 'top' ? {} : { 'data-valign': v }; },
    },
  };
}

/**
 * Parser of the inside of a cell: the schema's rules without the ones making blocks a cell cannot hold. Their text
 * stays (a row of a nested table → one paragraph); otherwise they would close the table around them.
 */
function cellParser(schema) {
  if (schema.cached.carnetCellParser) return schema.cached.carnetCellParser;
  const line = (tag, getContent) => ({ tag, node: 'paragraph', priority: 100, ...(getContent ? { getContent } : null) });
  const nestedRow = (tr) => {
    const inline = [];
    [...tr.children].forEach((cell, i) => {
      if (i) inline.push(schema.text('\t'));
      const { content } = cellParser(schema).parse(cell, { topNode: schema.nodes.tableCell.create() });
      let first = true;
      content.descendants((node) => {
        if (!node.isTextblock) return true;
        if (!first) inline.push(schema.text(' '));
        first = false;
        node.forEach((child) => inline.push(child));
        return false;
      });
    });
    return Fragment.fromArray(inline);
  };
  schema.cached.carnetCellParser = new PMDOMParser(schema, [
    line('tr', nestedRow),
    line('summary'),
    line('div[data-group-title]'),
    { tag: 'hr', node: 'hardBreak', priority: 100 },
    ...PMDOMParser.fromSchema(schema).rules.filter((rule) => !FORBIDDEN.has(rule.node)),
  ]);
  return schema.cached.carnetCellParser;
}

/** Content of a <td> / <th>, parsed on its own. */
function parseCellContent(dom, type) {
  const own = dom.hasAttribute(CELL_MARK);
  let { content } = cellParser(type.schema).parse(dom, { topNode: type.create(), preserveWhitespace: own });
  content = cleanCellContent(content, type);
  const align = own ? null : normalizeTextAlign(dom.style?.textAlign || dom.getAttribute('align'));
  if (align) {
    const blocks = [];
    content.forEach((n) => blocks.push(TEXT_ALIGN_TYPES.includes(n.type.name) && !n.attrs.textAlign
      ? n.type.create({ ...n.attrs, textAlign: align }, n.content, n.marks) : n));
    content = Fragment.fromArray(blocks);
  }
  return content;
}

const cellConfig = (tag, name) => ({
  content: CELL_CONTENT,
  addAttributes: cellAttributes,
  parseHTML: () => [{ tag, getContent: (dom, schema) => parseCellContent(dom, schema.nodes[name]) }],
  renderHTML: ({ HTMLAttributes }) => [tag, mergeAttributes({ [CELL_MARK]: '' }, HTMLAttributes), 0],
});

const CarnetTableCell = TableCell.extend(cellConfig('td', 'tableCell'));
const CarnetTableHeader = TableHeader.extend(cellConfig('th', 'tableHeader'));

const TableKeys = Extension.create({
  name: 'carnetTableKeys',
  // Above lists and code blocks (100), below EnterKeys (200). PlainGuard (1000) leaves Tab alone in a table.
  priority: 150,

  addKeyboardShortcuts() {
    const { editor } = this;
    const inTable = () => getDocMode(editor.state) === 'rich' && editor.isEditable && selectionInTable(editor.state);
    const inCode = () => editor.state.selection.$from.parent.type.spec.code;

    /** Innermost list item around the caret, inside the cell: { type, nested }. */
    const listItem = () => {
      const { selection } = editor.state;
      if (selection instanceof CellSelection) return null;
      const { $from } = selection;
      let item = null;
      for (let d = $from.depth; d > 0 && !isCell($from.node(d)); d--) {
        const { name } = $from.node(d).type;
        if (name !== 'listItem' && name !== 'taskItem') continue;
        if (item) return { ...item, nested: true };
        item = { type: name, nested: false };
      }
      return item;
    };

    const nextCell = () => {
      if (editor.commands.goToNextCell()) return true;
      // Last cell: a new row, caret in its first cell.
      return editor.commands.command(({ tr, dispatch }) => {
        const ctx = tableContext(tr.doc, tr.selection);
        if (!ctx || !insertLine(tr, 'row', ctx.map.height, () => ctx.map.height - 1, undefined, !!dispatch)) return false;
        if (dispatch) {
          const node = tr.doc.nodeAt(ctx.pos);
          const map = TableMap.get(node);
          caretInCell(tr, ctx.pos + 1 + map.map[(map.height - 1) * map.width], true);
          tr.scrollIntoView();
        }
        return true;
      });
    };

    const erase = () => {
      const { selection } = editor.state;
      if (!(selection instanceof CellSelection) || !editor.isEditable) return false;
      const all = selection.isRowSelection() && selection.isColSelection();
      return all ? editor.commands.deleteTable() : editor.commands.clearTableCells();
    };

    const extend = (command) => () => command(editor.state, editor.view.dispatch, editor.view);

    const move = (axis, dir) => () => {
      if (!inTable()) return false;
      editor.commands.command(({ tr, dispatch }) => {
        if (!nudgeLines(tr, axis, dir, !!dispatch)) return false;
        tr.scrollIntoView();
        return true;
      });
      return true; // at the edge: nothing, but never the browser's own behaviour
    };

    return {
      Tab: () => {
        if (!inTable() || inCode()) return false;
        const item = listItem();
        if (item && editor.commands.sinkListItem(item.type)) return true;
        return nextCell();
      },
      'Shift-Tab': () => {
        if (!inTable() || inCode()) return false;
        const item = listItem();
        if (item?.nested && editor.commands.liftListItem(item.type)) return true;
        editor.commands.goToPreviousCell();
        return true;
      },
      // Selected cells: Entrée goes back to editing the one the selection ends in.
      Enter: () => {
        const { selection } = editor.state;
        if (crossesTableEdge(selection)) return editor.chain().deleteSelection().splitBlock().run();
        if (!(selection instanceof CellSelection)) return false;
        return editor.commands.command(({ tr, dispatch }) => {
          if (dispatch) { caretInCell(tr, selection.$headCell.pos); tr.scrollIntoView(); }
          return true;
        });
      },
      Backspace: erase,
      Delete: erase,
      'Mod-Backspace': erase,
      'Mod-Delete': erase,
      'Alt-Shift-ArrowUp': move('row', -1),
      'Alt-Shift-ArrowDown': move('row', 1),
      'Alt-Shift-ArrowLeft': move('col', -1),
      'Alt-Shift-ArrowRight': move('col', 1),
      ...Object.fromEntries([['Up', 'vert', -1], ['Down', 'vert', 1], ['Left', 'horiz', -1], ['Right', 'horiz', 1]].flatMap(([key, axis, dir]) => [
        [`Shift-Arrow${key}`, extend(extendCells(axis, dir, false))],
        [`Mod-Shift-Arrow${key}`, extend(extendCells(axis, dir, true))],
      ])),
      'Shift-PageUp': extend(extendCellsByPage(-1)),
      'Shift-PageDown': extend(extendCellsByPage(1)),
    };
  },

  addProseMirrorPlugins() {
    return [tableSelectionPlugin()];
  },
});

/** Everything createEditor needs for tables. */
export const TableKit = [CarnetTable, CarnetTableRow, CarnetTableCell, CarnetTableHeader, TableKeys];
