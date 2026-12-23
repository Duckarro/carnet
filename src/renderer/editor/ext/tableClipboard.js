// Tables on the clipboard (used by ext/clipboard.js):
// - cleanPastedHTML: HTML of other applications (Excel, Sheets, Word, web pages) → what the schema can read: lists and
//   blank lines of word processors (foreignHtml.js); for tables, styles of the <style> block and of the cells themselves, spreadsheet leftovers, one-cell tables;
// - pasteIntoCells: cells, or tab-separated text, pasted with the caret in a table fill the cells from there;
// - exportTableStyles: inline borders and fills on copied tables, for applications that do not have our style sheet.
import { Fragment, Slice } from '@tiptap/pm/model';
import { closeHistory } from '@tiptap/pm/history';
import { Transform } from '@tiptap/pm/transform';
import { CellSelection, TableMap, __pastedCells as pastedCells, cellAround } from '@tiptap/pm/tables';
import { inlineFromText } from '../serialize.js';
import { blankLines, checkLists, wordLists } from './foreignHtml.js';
import { TABLE_LIMITS, cellNodes, changeCells, columnWidths, repairTable } from './table.js'; // used at run time only (import cycle)
import { crossesTableEdge } from './tableSelection.js';
import { TEXT_ALIGN_TYPES } from './textAlign.js';
import { toast } from '../../ui/dialogs.js';
import { t } from '../../i18n.js';

const isTable = (node) => node?.type.name === 'table';
const isRow = (node) => node?.type.name === 'tableRow';
const isCell = (node) => node?.type.name === 'tableCell' || node?.type.name === 'tableHeader';

// ---------------------------------------------------------------------------------------------
// HTML of other applications
// ---------------------------------------------------------------------------------------------

/** The styles worth reading; everything else in a pasted style sheet is ignored. */
const STYLE_PROPS = ['background-color', 'font-weight', 'font-style', 'text-decoration-line', 'text-align', 'vertical-align', 'display'];
const MAX_HTML = 40e6;
/** Largest table (rows × columns) a paste may give. */
const MAX_CELLS = 60000;
const MAX_CSS = 1e6;

/**
 * Styles that Excel gives by class (« .xl65 { background:#FFFF00; font-weight:700 } ») written on the elements. The sheet
 * is only parsed, never applied: nothing it points to is loaded. Rules on tags are Excel's defaults, not formatting.
 */
function inlineClassStyles(doc) {
  const sheets = [...doc.querySelectorAll('style')];
  const css = sheets.map((el) => el.textContent.replace(/<!--|-->/g, ' ')).join('\n');
  for (const el of sheets) el.remove(); // read here: ProseMirror would apply the tag rules too
  if (!css || css.length > MAX_CSS) return;
  const sheet = new CSSStyleSheet();
  try { sheet.replaceSync(css); } catch { return; }
  const classes = new Map(); // class → [[property, value]]
  for (const rule of sheet.cssRules) {
    if (!(rule instanceof CSSStyleRule)) continue;
    const props = STYLE_PROPS.map((name) => [name, rule.style.getPropertyValue(name)]).filter(([, value]) => value);
    if (!props.length) continue;
    for (const selector of rule.selectorText.split(',')) {
      const m = /^\s*[a-z0-9]*\.([\w-]+)\s*$/i.exec(selector);
      if (m) classes.set(m[1], [...(classes.get(m[1]) || []), ...props].slice(-40));
    }
  }
  if (!classes.size) return;
  for (const el of doc.body.querySelectorAll('[class]')) {
    const own = new Set(STYLE_PROPS.filter((name) => el.style.getPropertyValue(name)));
    for (const name of el.classList) {
      for (const [prop, value] of classes.get(name) || []) if (!own.has(prop)) el.style.setProperty(prop, value);
    }
  }
}

/** Formatting set on a cell itself (or its row) → tags around its content, where marks are read. */
function wrapCellFormatting(cell) {
  const styles = [cell.style, cell.parentElement?.style].filter(Boolean);
  const value = (name) => styles.map((s) => s.getPropertyValue(name)).find(Boolean) || '';
  const tags = [];
  const weight = value('font-weight');
  if (cell.tagName !== 'TH' && (/^bold/.test(weight) || Number(weight) >= 600)) tags.push('b');
  if (/^(?:italic|oblique)/.test(value('font-style'))) tags.push('i');
  const line = value('text-decoration-line');
  if (line.includes('underline')) tags.push('u');
  if (line.includes('line-through')) tags.push('s');
  if (!tags.length || !cell.textContent.trim()) return;
  for (const tag of tags) {
    const el = cell.ownerDocument.createElement(tag);
    el.append(...cell.childNodes);
    cell.append(el);
  }
}

/**
 * Removes what is hidden (filtered rows, and the empty row that Excel (hidden) or Word (height 0) adds at the end to give
 * the column widths). A merged cell loses the hidden rows it ran through.
 */
function removeHidden(body) {
  const hidden = [...body.querySelectorAll('[style*="display"], tr[height="0"]')].filter((el) => el.style.display === 'none'
    || (el.getAttribute('height') === '0' && el.tagName === 'TR' && !el.textContent.trim() && !el.querySelector('img, input')));
  if (!hidden.length) return;
  const gone = new Set(hidden);
  for (const table of body.querySelectorAll('table')) {
    const rows = [...table.rows];
    const before = [0]; // number of hidden rows above each row
    rows.forEach((row, i) => before.push(before[i] + (gone.has(row) ? 1 : 0)));
    if (!before[rows.length]) continue;
    rows.forEach((row, i) => {
      for (const cell of row.cells) {
        if (cell.rowSpan < 2) continue;
        const end = Math.min(rows.length, i + cell.rowSpan);
        cell.rowSpan = Math.max(1, end - i - (before[end] - before[i]));
      }
    });
  }
  for (const el of hidden) el.remove();
}

/** Same element with another tag name. */
function renameElement(el, tag) {
  const next = el.ownerDocument.createElement(tag);
  for (const { name, value } of el.attributes) { try { next.setAttribute(name, value); } catch { /* invalid name */ } }
  next.append(...el.childNodes);
  el.replaceWith(next);
}

/**
 * HTML on the clipboard, before it is parsed. Never touches what comes from Carnet, and gives back the same string when
 * there is nothing to change. It is handled in an inert document: no script runs, nothing is loaded.
 */
export function cleanPastedHTML(html) {
  if (!/<table|<br|mso-list|checkbox/i.test(html) || html.length > MAX_HTML || /\sdata-pm-slice=/.test(html)) return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const { body } = doc;
  const changed = [wordLists, blankLines, checkLists].map((fix) => fix(doc)).includes(true);
  if (!body.querySelector('table')) {
    if (!changed) return html;
    // ProseMirror applies the style sheet of the page (bold given by a class…): keep it.
    return [...doc.head.querySelectorAll('style')].map((el) => el.outerHTML).join('') + body.innerHTML;
  }

  // Excel gives a text overflowing on empty cells as one wide cell: these are separate cells.
  let budget = MAX_CELLS; // in all: the page may have any number of them
  for (const cell of body.querySelectorAll('td[style*="mso-ignore"][colspan]')) {
    if (!/mso-ignore:\s*colspan/i.test(cell.getAttribute('style'))) continue;
    const extra = Math.min(cell.colSpan, TABLE_LIMITS.maxCols, budget + 1) - 1;
    budget -= extra;
    cell.removeAttribute('colspan');
    for (let i = 0; i < extra; i++) cell.after(doc.createElement('td'));
  }
  // Word: <o:p>&nbsp;</o:p> stands for « empty ».
  for (const el of body.querySelectorAll('o\\:p')) if (!el.textContent.trim()) el.remove();
  inlineClassStyles(doc);
  removeHidden(body);
  // Sheets aligns every cell to the bottom unless told otherwise: not a choice worth keeping.
  if (/data-sheets-|google-sheets/.test(html)) {
    for (const cell of body.querySelectorAll('td')) if (cell.style.verticalAlign === 'bottom') cell.style.verticalAlign = '';
  }

  for (const caption of body.querySelectorAll('table > caption')) {
    caption.parentElement.before(caption);
    renameElement(caption, 'p');
  }
  for (const cell of body.querySelectorAll('thead > tr > td')) renameElement(cell, 'th');
  for (const cell of body.querySelectorAll('td, th')) {
    if (!cell.childNodes.length) continue;
    if (!cell.textContent.trim() && !cell.querySelector('table, ul, ol, input')) cell.replaceChildren(); // « &nbsp; »
    else wrapCellFormatting(cell);
  }
  // A table of one cell is a value copied from a spreadsheet, or the frame of a web page: only its content counts.
  for (const table of [...body.querySelectorAll('table')].reverse()) {
    if (!table.querySelector('td, th')) { table.remove(); continue; }
    const cells = [...table.rows].flatMap((row) => [...row.cells]); // a cell merged over several rows leaves empty rows
    if (cells.length !== 1) continue;
    const box = doc.createElement('div');
    box.append(...cells[0].childNodes);
    table.replaceWith(box);
  }
  return body.innerHTML;
}

// ---------------------------------------------------------------------------------------------
// Pasted slices
// ---------------------------------------------------------------------------------------------

/** Cell of a slice holding nothing else than one cell (with the table and row around it), or null. */
function lonelyCell(slice) {
  let node = slice.content.childCount === 1 ? slice.content.firstChild : null;
  let depth = 0;
  while (node && (isTable(node) || isRow(node))) {
    if (node.childCount !== 1) return null;
    node = node.firstChild;
    depth++;
  }
  return isCell(node) ? { cell: node, depth: depth + 1 } : null;
}

/** Open slice of blocks: text joins the line it is pasted in, lists and code blocks stay whole. */
export function blocksSlice(content) {
  const open = (node) => (node?.type.name === 'paragraph' ? 1 : 0);
  return new Slice(content, open(content.firstChild), open(content.lastChild));
}

/**
 * Pasted slice without half tables: text cut out of one cell, or a single cell, is that text (a table copied whole stays
 * one); loose rows and tables cut open by the selection are closed tables. `inTable`: the caret is in a table, where
 * rows are cells to fill.
 */
export function closeTables(slice, inTable) {
  const lone = lonelyCell(slice);
  if (lone && (slice.openStart || slice.openEnd || inTable || !isTable(slice.content.firstChild))) {
    const { cell, depth } = lone;
    if (slice.openStart > depth && slice.openEnd > depth) return new Slice(cell.content, slice.openStart - depth, slice.openEnd - depth);
    return blocksSlice(cell.content);
  }
  let { content, openStart, openEnd } = slice;
  if (!inTable && content.childCount && (isRow(content.firstChild) || isCell(content.firstChild))) {
    const { tableRow, table } = content.firstChild.type.schema.nodes;
    const rows = isCell(content.firstChild) ? Fragment.from(tableRow.create(null, content)) : content;
    const whole = repairTable(table.create(null, rows), { pasted: true });
    return whole ? new Slice(Fragment.from(whole), 0, 0) : Slice.empty;
  }
  const openAbove = (fragment, depth, side) => {
    let f = fragment;
    for (let i = 0; i < depth; i++) {
      if (isTable(f[side])) return i;
      f = f[side].content;
    }
    return depth;
  };
  openStart = openAbove(content, openStart, 'firstChild');
  openEnd = openAbove(content, openEnd, 'lastChild');
  return openStart === slice.openStart && openEnd === slice.openEnd ? slice : new Slice(content, openStart, openEnd);
}

// ---------------------------------------------------------------------------------------------
// Paste into cells
// ---------------------------------------------------------------------------------------------

/** Tab-separated text → rows of strings. Spreadsheets quote the cells holding a line break: "a⏎b" (with "" for a "). */
export function parseTabbedText(text) {
  const s = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  const rows = [[]];
  let i = 0;
  for (;;) {
    let value = null;
    if (s[i] === '"') {
      let j = i + 1;
      for (;;) {
        j = s.indexOf('"', j);
        if (j < 0 || s[j + 1] !== '"') break;
        j += 2;
      }
      // Closed right before a separator, and needed: otherwise the quotes are part of the text.
      if (j > 0 && (j + 1 === s.length || s[j + 1] === '\t' || s[j + 1] === '\n')) {
        const inner = s.slice(i + 1, j);
        if (/[\t\n"]/.test(inner)) { value = inner.replace(/""/g, '"'); i = j + 1; }
      }
    }
    if (value === null) {
      let j = i;
      while (j < s.length && s[j] !== '\t' && s[j] !== '\n') j++;
      value = s.slice(i, j);
      i = j;
    }
    rows[rows.length - 1].push(value);
    if (i >= s.length) return rows;
    if (s[i] === '\n') rows.push([]);
    i++;
  }
}

/** Rows of strings → { width, height, rows: Fragment[] } (same shape as prosemirror-tables' pastedCells). */
function cellsFromText(schema, rows, width) {
  const { tableCell } = schema.nodes;
  const paragraph = (line) => {
    const content = inlineFromText(line);
    return schema.nodeFromJSON(content.length ? { type: 'paragraph', content } : { type: 'paragraph' });
  };
  return {
    width,
    height: rows.length,
    rows: rows.map((r) => Fragment.fromArray(Array.from({ length: width }, (_, c) => (
      tableCell.create(null, (r[c] ?? '').replace(/\t/g, ' ').split('\n').map(paragraph)))))),
  };
}

/** The pasted blocks as they fit in one cell. */
function contentForCell(schema, slice) {
  const cell = schema.nodes.tableCell.createAndFill();
  return new Transform(cell).replace(0, cell.content.size, slice).doc.content;
}

/** `content` with the alignment of the cell it goes in, where it has none of its own. */
function alignLike(content, cell) {
  const align = cell?.firstChild?.attrs.textAlign;
  if (!align) return content;
  const nodes = content.content.map((n) => (TEXT_ALIGN_TYPES.includes(n.type.name) && !n.attrs.textAlign
    ? n.type.create({ ...n.attrs, textAlign: align }, n.content, n.marks) : n));
  return Fragment.fromArray(nodes);
}

function dispatchPaste(view, tr) {
  closeHistory(tr);
  view.dispatch(tr.setMeta('paste', true).setMeta('uiEvent', 'paste').scrollIntoView());
}

/** Puts the same content in every selected cell; merged cells stay merged. */
function fillCells(view, content) {
  const { tr } = view.state;
  changeCells(tr, (cell) => alignLike(content, cell));
  if (!tr.docChanged) return false;
  dispatchPaste(view, tr);
  return true;
}

/** Repeats a block of cells (selection being a multiple of the copied block, like in a spreadsheet). */
function tile({ width, height, rows }, across, down) {
  const wide = across === 1 ? rows : rows.map((row) => Fragment.fromArray(Array.from({ length: across }, () => row.content).flat()));
  return { width: width * across, height: height * down, rows: Array.from({ length: down }, () => wide).flat() };
}

/** Every cell of a table once: { node, row, col }. */
function listCells(table, map) {
  const nodes = cellNodes(table);
  const seen = new Set();
  const out = [];
  map.map.forEach((pos, i) => {
    if (seen.has(pos)) return;
    seen.add(pos);
    out.push({ node: nodes.get(pos), row: Math.floor(i / map.width), col: i % map.width });
  });
  return out;
}

/**
 * Rows of `table` with the block `cells` ({ node, row, col } in the table's coordinates) taking the place `area`; the
 * table grows to `width` × `height`. A merged cell only partly covered is split: its text stays when its corner does.
 */
function placeCells(table, map, cells, area, width, height) {
  const { tableRow, tableCell } = table.type.schema.nodes;
  const rows = Array.from({ length: height }, () => []);
  const covered = (row, col) => row >= area.top && row < area.bottom && col >= area.left && col < area.right;
  const add = (node, row, col) => rows[row].push({ node, col });
  for (const { node, row, col } of listCells(table, map)) {
    const { colspan, rowspan, colwidth } = node.attrs;
    const bottom = row + rowspan;
    const right = col + colspan;
    if (row >= area.bottom || bottom <= area.top || col >= area.right || right <= area.left) { add(node, row, col); continue; }
    for (let r = row; r < bottom; r++) {
      for (let c = col; c < right; c++) {
        if (covered(r, c)) continue;
        const own = colwidth?.[c - col];
        const attrs = { ...node.attrs, colspan: 1, rowspan: 1, colwidth: own ? [own] : null };
        if (r === row && c === col) add(node.type.create(attrs, node.content), r, c);
        else add((r > 0 && c > 0 ? tableCell : node.type).createAndFill(attrs), r, c);
      }
    }
  }
  for (let r = 0; r < height; r++) {
    for (let c = r < map.height ? map.width : 0; c < width; c++) if (!covered(r, c)) add(edgeType(table, map, r, c).createAndFill(), r, c);
  }
  for (const { node, row, col } of cells) add(node, row, col);
  return rows.map((row, r) => {
    const nodes = row.sort((a, b) => a.col - b.col).map((cell) => cell.node);
    const old = table.maybeChild(r);
    return old && old.childCount === nodes.length && nodes.every((n, i) => n === old.child(i)) ? old : tableRow.create(null, nodes);
  });
}

/** Kind of a cell added outside of the table: header when the row, or the column, it extends ends with one. */
function edgeType(table, map, row, col) {
  if (row >= map.height && col >= map.width) return table.type.schema.nodes.tableCell;
  return cellNodes(table).get(map.map[Math.min(row, map.height - 1) * map.width + Math.min(col, map.width - 1)]).type;
}

/**
 * Paste with the caret in a cell, or cells selected: a block of cells (or tab-separated `text`) fills the cells from
 * there and adds the rows and columns it needs. The cells keep their kind (header), and their fill and alignment
 * unless the pasted ones have their own. Text selected from a cell to the outside of the table is deleted first.
 * False = an ordinary paste (text joining the text of the cell).
 */
export function pasteIntoCells(view, slice, text = null) {
  const { tr } = view.state;
  const { schema } = view.state;
  if (crossesTableEdge(tr.selection)) tr.deleteSelection();
  const { selection } = tr;
  const selected = selection instanceof CellSelection;
  const $cell = selected ? selection.$anchorCell : cellAround(selection.$from);
  if (!$cell || (!selected && selection.$from.parent.type.spec.code)) return false;
  const table = $cell.node(-1);
  const start = $cell.start(-1);
  const map = TableMap.get(table);
  const rect = selected
    ? map.rectBetween(selection.$anchorCell.pos - start, selection.$headCell.pos - start) : map.findCell($cell.pos - start);
  const across = rect.right - rect.left;
  const down = rect.bottom - rect.top;

  const { top, left } = rect;
  const fits = (block) => {
    const width = Math.max(map.width, left + block.width);
    const height = Math.max(map.height, top + block.height);
    if ((width <= map.width || width <= TABLE_LIMITS.maxCols) && width * height <= MAX_CELLS) return true;
    toast(t('Le contenu copié est trop grand pour ce tableau.'), { kind: 'error' });
    return false;
  };

  let cells;
  if (text !== null && (text.includes('\t') || (selected && selection.ranges.length > 1 && /\n./.test(text)))) {
    const lines = parseTabbedText(text);
    const width = lines.reduce((n, r) => Math.max(n, r.length), 1);
    if (!fits({ width, height: lines.length })) return true; // before any cell is made
    cells = cellsFromText(schema, lines, width);
  } else cells = slice.content.childCount ? pastedCells(slice) : null;
  const single = !cells || (cells.rows.length === 1 && cells.rows[0].childCount === 1);
  if (single) {
    if (!selected) return false;
    return fillCells(view, cells ? cells.rows[0].firstChild.content : contentForCell(schema, slice));
  }
  if (selected && across % cells.width === 0 && down % cells.height === 0) {
    cells = tile(cells, across / cells.width, down / cells.height);
  }

  if (!fits(cells)) return true;
  const width = Math.max(map.width, left + cells.width);
  const height = Math.max(map.height, top + cells.height);

  // Each cell as it must be at its place.
  const widths = columnWidths(table);
  const nodes = cellNodes(table);
  const source = schema.nodes.table.create(null, cells.rows.map((row) => schema.nodes.tableRow.create(null, row)));
  const placed = listCells(source, TableMap.get(source)).map(({ node, row, col }) => {
    const r = top + row;
    const c = left + col;
    const target = r < map.height && c < map.width ? nodes.get(map.map[r * map.width + c]) : null;
    const cols = Array.from({ length: node.attrs.colspan }, (_, i) => widths[c + i] || 0);
    const cell = (target?.type || edgeType(table, map, r, c)).create({
      ...node.attrs,
      colwidth: cols.some(Boolean) ? cols : null,
      background: node.attrs.background ?? target?.attrs.background ?? null,
      valign: node.attrs.valign !== 'top' ? node.attrs.valign : target?.attrs.valign ?? 'top',
    }, alignLike(node.content, target));
    return { node: cell, row: r, col: c };
  });
  const area = { top, left, bottom: top + cells.height, right: left + cells.width };
  const rows = placeCells(table, map, placed, area, width, height);

  // One step, on the rows that change.
  let first = 0;
  let from = start;
  while (first < map.height && rows[first] === table.child(first)) from += table.child(first++).nodeSize;
  let end = height;
  let to = start + table.content.size;
  if (height === map.height) while (end > first && rows[end - 1] === table.child(end - 1)) to -= table.child(--end).nodeSize;
  tr.replaceWith(from, to, rows.slice(first, end));
  const result = TableMap.get(tr.doc.nodeAt(start - 1));
  const posAt = (row, col) => start + result.map[row * result.width + col];
  tr.setSelection(CellSelection.create(tr.doc, posAt(top, left), posAt(area.bottom - 1, area.right - 1)));
  dispatchPaste(view, tr);
  return true;
}

// ---------------------------------------------------------------------------------------------
// Copied tables, for other applications
// ---------------------------------------------------------------------------------------------

const EXPORT_LINE = '#bfbfbf';
const EXPORT_HEADER = '#f0f0f0';
const EXPORT_STRIPE = '#f7f7f7';
// Light theme colors (styles/base.css): the text around is black there.
const EXPORT_FILLS = { yellow: '#fff3a3', green: '#c8f0c4', blue: '#c7e3ff', pink: '#ffd0e6', purple: '#e3d4ff', orange: '#ffdcb8' };

/** Custom fill → the light tint shown in Carnet's light theme (styles/highlight.css), as a plain color. */
function tint(hex) {
  const mix = (i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.42 + 255 * 0.58).toString(16).padStart(2, '0');
  return `#${mix(1)}${mix(3)}${mix(5)}`;
}

function cellFill(cell, striped) {
  const named = cell.getAttribute('data-bg');
  if (named === 'custom') {
    const hex = cell.style.getPropertyValue('--hl-color').trim();
    return /^#[0-9a-f]{6}$/.test(hex) ? tint(hex) : null;
  }
  if (named) return EXPORT_FILLS[named] || null;
  if (cell.tagName === 'TH') return EXPORT_HEADER;
  return striped ? EXPORT_STRIPE : null;
}

/**
 * Inline styles on the tables of a copied fragment. Carnet itself reads its own attributes (data-*) back and ignores
 * these.
 */
export function exportTableStyles(root) {
  for (const table of root.querySelectorAll('table.carnet-table')) {
    const borders = table.getAttribute('data-borders');
    const line = `1px solid ${table.getAttribute('data-border-color') || EXPORT_LINE}`;
    const striped = table.getAttribute('data-striped') === 'true';
    table.style.borderCollapse = 'collapse';
    if (borders === 'outer') table.style.border = line;
    if (table.getAttribute('data-full-width') !== 'false') table.style.width = '100%';
    [...table.rows].forEach((row, index) => {
      for (const cell of row.cells) {
        const { style } = cell;
        const fill = cellFill(cell, striped && index % 2 === 1);
        if (fill) style.backgroundColor = fill;
        if (borders === 'all') style.border = line;
        if (borders === 'horizontal') { style.borderTop = line; style.borderBottom = line; }
        style.padding = '4px 8px';
        style.textAlign = 'left';
        style.verticalAlign = cell.getAttribute('data-valign') || 'top';
        const widths = (cell.getAttribute('data-colwidth') || '').split(',').map(Number);
        if (widths[0] > 0) style.width = `${widths.reduce((a, b) => a + b, 0)}px`;
        for (const block of cell.children) if (block.tagName === 'P') block.style.margin = '0';
      }
    });
  }
}
