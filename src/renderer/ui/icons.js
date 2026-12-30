// Carnet icon set.
// - src/renderer/assets/icons/: Font Awesome Free (CC BY 4.0, https://fontawesome.com/license/free), some modified,
//   and Google Material Symbols (Apache-2.0), some modified or combined.
// - Everything else: Google Material Symbols Rounded 400 (package @material-symbols/svg-400, Apache-2.0).
// The raw SVG files are bundled as text by esbuild (build.mjs maps .svg → 'text'); this module only
// re-wraps their content at the requested size, keeping each file's own viewBox.
//
// icon(name, size = 16) → inline SVG markup string ('' for an unknown name; never throws).
// Every icon uses fill="currentColor", so it follows the text color of its container (theme aware).
// Sizes in use: 16 px in the toolbar, menus, flyouts, status bar and find bar, 24 px on the settings page.
// Every icon has two drawings: the one below, for 20 px and more, and one made for a 16 px grid (ui/icons16.js) for
// smaller sizes, where lines of the first would fall between two pixels.
// Elements with class "ico-bar" are optional color bars that callers may recolor through CSS
// (the highlight icon's baseline bar shows the last used highlight color in the toolbar).
// Inside menus and on the settings page most icons are two-tone (one detail in --icon-accent): see ACCENTS
// below and styles/icons.css. Elsewhere they stay single-color.

import S_close from '@material-symbols/svg-400/rounded/close.svg';
import S_edit from '@material-symbols/svg-400/rounded/edit.svg';
import S_format_h1 from '@material-symbols/svg-400/rounded/format_h1.svg';
import S_format_h2 from '@material-symbols/svg-400/rounded/format_h2.svg';
import S_format_h3 from '@material-symbols/svg-400/rounded/format_h3.svg';
import S_horizontal_rule from '@material-symbols/svg-400/rounded/horizontal_rule.svg';
import S_imagesearch_roller from '@material-symbols/svg-400/rounded/imagesearch_roller.svg';
import S_translate from '@material-symbols/svg-400/rounded/translate.svg';
import S_mic from '@material-symbols/svg-400/rounded/mic.svg';
import S_edit_note from '@material-symbols/svg-400/rounded/edit_note.svg';
import S_redo from '@material-symbols/svg-400/rounded/redo.svg';
import S_settings from '@material-symbols/svg-400/rounded/settings.svg';
import S_undo from '@material-symbols/svg-400/rounded/undo.svg';
import S_upload from '@material-symbols/svg-400/rounded/upload.svg';
import C_sort_az from '../assets/icons/arrow-down-a-z.svg';
import C_sort_za from '../assets/icons/arrow-down-z-a.svg';
import S_add_column_left from '@material-symbols/svg-400/rounded/add_column_left.svg';
import S_add_column_right from '@material-symbols/svg-400/rounded/add_column_right.svg';
import S_add_row_above from '@material-symbols/svg-400/rounded/add_row_above.svg';
import S_add_row_below from '@material-symbols/svg-400/rounded/add_row_below.svg';
import S_arrow_back from '@material-symbols/svg-400/rounded/arrow_back.svg';
import S_arrow_downward from '@material-symbols/svg-400/rounded/arrow_downward.svg';
import S_arrow_forward from '@material-symbols/svg-400/rounded/arrow_forward.svg';
import S_arrow_upward from '@material-symbols/svg-400/rounded/arrow_upward.svg';
import S_border_color from '@material-symbols/svg-400/rounded/border_color.svg';
import S_border_horizontal from '@material-symbols/svg-400/rounded/border_horizontal.svg';
import S_border_outer from '@material-symbols/svg-400/rounded/border_outer.svg';
import S_cell_merge from '@material-symbols/svg-400/rounded/cell_merge.svg';
import S_drag_indicator from '@material-symbols/svg-400/rounded/drag_indicator.svg';
import S_fit_width from '@material-symbols/svg-400/rounded/fit_width.svg';
import S_format_color_fill from '@material-symbols/svg-400/rounded/format_color_fill.svg';
import S_ink_eraser from '@material-symbols/svg-400/rounded/ink_eraser.svg';
import S_splitscreen_left from '@material-symbols/svg-400/rounded/splitscreen_left.svg';
import S_splitscreen_right from '@material-symbols/svg-400/rounded/splitscreen_right.svg';
import S_table_convert from '@material-symbols/svg-400/rounded/table_convert.svg';
import S_table_rows from '@material-symbols/svg-400/rounded/table_rows.svg';
import S_toolbar from '@material-symbols/svg-400/rounded/toolbar.svg';
import S_vertical_align_bottom from '@material-symbols/svg-400/rounded/vertical_align_bottom.svg';
import S_vertical_align_center from '@material-symbols/svg-400/rounded/vertical_align_center.svg';
import S_vertical_align_top from '@material-symbols/svg-400/rounded/vertical_align_top.svg';
import S_view_column from '@material-symbols/svg-400/rounded/view_column.svg';
import S_width_full from '@material-symbols/svg-400/rounded/width_full.svg';
import S_collapse_all from '@material-symbols/svg-400/rounded/collapse_all.svg';
import S_expand_all from '@material-symbols/svg-400/rounded/expand_all.svg';
import S_format_size from '@material-symbols/svg-400/rounded/format_size.svg';
import S_fullscreen from '@material-symbols/svg-400/rounded/fullscreen.svg';
import S_link_off from '@material-symbols/svg-400/rounded/link_off.svg';
import S_title from '@material-symbols/svg-400/rounded/title.svg';

import { SMALL_ICONS } from './icons16.js';

// Carnet's icon set (one file per icon).
import C_align_center from '../assets/icons/align-center.svg';
import C_align_justify from '../assets/icons/align-justify.svg';
import C_align_left from '../assets/icons/align-left.svg';
import C_align_right from '../assets/icons/align-right.svg';
import C_bars from '../assets/icons/bars.svg';
import C_highlighter_line from '../assets/icons/highlighter-line.svg';
import C_highlight_slash from '../assets/icons/highlight-slash.svg';
import C_bold from '../assets/icons/bold.svg';
import C_code from '../assets/icons/code.svg';
import C_copy from '../assets/icons/copy.svg';
import C_eye_slash from '../assets/icons/eye-slash.svg';
import C_folder from '../assets/icons/folder.svg';
import C_font from '../assets/icons/font.svg';
import C_format_clear from '../assets/icons/format-clear.svg';
import C_format_list_bulleted from '../assets/icons/format-list-bulleted.svg';
import C_format_list_numbered from '../assets/icons/format-list-numbered.svg';
import C_globe from '../assets/icons/globe.svg';
import C_info from '../assets/icons/info.svg';
import C_italic from '../assets/icons/italic.svg';
import C_keyboard from '../assets/icons/keyboard.svg';
import C_link from '../assets/icons/link.svg';
import C_paperclip from '../assets/icons/paperclip.svg';
import C_paragraph from '../assets/icons/paragraph.svg';
import C_plus from '../assets/icons/plus.svg';
import C_quote_right from '../assets/icons/quote-right.svg';
import C_spellcheck from '../assets/icons/spellcheck.svg';
import C_square_code from '../assets/icons/square-code.svg';
import C_strikethrough from '../assets/icons/strikethrough.svg';
import C_tags from '../assets/icons/tags.svg';
import C_text_decrease from '../assets/icons/text-decrease.svg';
import C_text_format from '../assets/icons/text-format.svg';
import C_underline from '../assets/icons/underline.svg';
import C_wrap_text from '../assets/icons/wrap-text.svg';
import C_check from '../assets/icons/check.svg';
import C_file from '../assets/icons/file.svg';
import C_circle_exclamation from '../assets/icons/circle-exclamation.svg';
import C_magnifier from '../assets/icons/magnifier.svg';
import C_trash from '../assets/icons/trash.svg';
import C_triangle_exclamation from '../assets/icons/triangle-exclamation.svg';
import C_zoom_in from '../assets/icons/zoom-in.svg';
import C_zoom_out from '../assets/icons/zoom-out.svg';
import C_border_all from '../assets/icons/border-all.svg';
import C_border_none from '../assets/icons/border-none.svg';
import C_box from '../assets/icons/box.svg';
import C_box_add from '../assets/icons/box-add.svg';
import C_network from '../assets/icons/network.svg';
import C_table from '../assets/icons/table.svg';
import C_arrow_left from '../assets/icons/arrow-left.svg';
import C_chevron_down from '../assets/icons/chevron-down.svg';
import C_chevron_left from '../assets/icons/chevron-left.svg';
import C_chevron_right from '../assets/icons/chevron-right.svg';
import C_chevron_up from '../assets/icons/chevron-up.svg';
import C_collapse_all from '../assets/icons/collapse-all.svg';
import C_expand_all from '../assets/icons/expand-all.svg';
import C_file_open from '../assets/icons/file-open.svg';
import C_find_next from '../assets/icons/find-next.svg';
import C_find_previous from '../assets/icons/find-previous.svg';
import C_folder_edit from '../assets/icons/folder-edit.svg';
import C_link_edit from '../assets/icons/link-edit.svg';
import C_match_case from '../assets/icons/match-case.svg';
import C_match_word from '../assets/icons/match-word.svg';
import C_more from '../assets/icons/more.svg';
import C_regular_expression from '../assets/icons/regular-expression.svg';
import C_rotate_right from '../assets/icons/rotate-right.svg';
import C_square_up_right from '../assets/icons/square-up-right.svg';
import C_x from '../assets/icons/x.svg';
import C_convert_to_text from '../assets/icons/convert-to-text.svg';
import C_exit from '../assets/icons/exit.svg';
import C_eye from '../assets/icons/eye.svg';
import C_file_export from '../assets/icons/file-export.svg';
import C_history from '../assets/icons/history.svg';
import C_new_window from '../assets/icons/new-window.svg';
import C_print from '../assets/icons/print.svg';
import C_save_as from '../assets/icons/save-as.svg';
import C_save from '../assets/icons/save.svg';
import C_tab_close from '../assets/icons/tab-close.svg';
import C_tab from '../assets/icons/tab.svg';
import C_copy_as_markdown from '../assets/icons/copy-as-markdown.svg';
import C_cut from '../assets/icons/cut.svg';
import C_find_replace from '../assets/icons/find-replace.svg';
import C_format_list_check from '../assets/icons/format-list-check.svg';
import C_group from '../assets/icons/group.svg';
import C_line_style from '../assets/icons/line-style.svg';
import C_line_weight from '../assets/icons/line-weight.svg';
import C_palette from '../assets/icons/palette.svg';
import C_paste_as_markdown from '../assets/icons/paste-as-markdown.svg';
import C_paste from '../assets/icons/paste.svg';
import C_select_all from '../assets/icons/select-all.svg';
import C_ungroup from '../assets/icons/ungroup.svg';
import C_folder_open from '../assets/icons/folder-open.svg';
import C_window_bottom from '../assets/icons/window-bottom.svg';
import C_window_close from '../assets/icons/window-close.svg';
import C_window_right from '../assets/icons/window-right.svg';

/** Material glyphs keep a wide margin: crop it so they look as large as the other icons. */
const tight = (svg) => String(svg).replace(/viewBox="[^"]*"/, 'viewBox="70 -890 820 820"');

/** Carnet icon name → source SVG (Carnet's set when it has one, else Material Symbols Rounded 400). */
const SOURCES = {
  bold: C_bold,
  italic: C_italic,
  underline: C_underline,
  strike: C_strikethrough,
  spoiler: C_eye_slash,
  highlight: C_highlighter_line,
  code: C_code,
  codeBlock: C_square_code,
  heading: S_title,
  text: tight(S_title),
  subtext: C_text_decrease,
  paragraph: C_paragraph,
  h1: tight(S_format_h1),
  h2: tight(S_format_h2),
  h3: tight(S_format_h3),
  textFormat: C_text_format,
  lists: C_bars,
  quote: C_quote_right,
  bulletList: C_format_list_bulleted,
  orderedList: C_format_list_numbered,
  divider: tight(S_horizontal_rule),
  group: C_group,
  ungroup: C_ungroup,
  checkList: C_format_list_check,
  clearFormat: C_format_clear,
  highlightOff: C_highlight_slash,
  alignLeft: C_align_left,
  alignCenter: C_align_center,
  alignRight: C_align_right,
  alignJustify: C_align_justify,
  fontSize: S_format_size,
  wordWrap: C_wrap_text,
  insert: C_plus,
  spellcheck: C_spellcheck,
  mic: tight(S_mic),
  rephrase: tight(S_edit_note),
  translate: tight(S_translate),
  dictionaryAdd: C_box_add,
  dictionary: C_box,
  link: C_link,
  linkEdit: C_link_edit,
  unlink: S_link_off,
  file: C_file,
  attachFile: C_paperclip,
  folder: C_folder,
  folderOpen: C_folder_open,
  folderEdit: C_folder_edit,
  open: C_file_open,
  globe: C_globe,
  openExternal: C_square_up_right,
  network: C_network,
  settings: tight(S_settings),
  add: C_plus,
  close: C_x,
  dismiss: C_x,
  closeLarge: tight(S_close), // panels (find bar, outline); tabs and notifications use the smaller X
  chevronDown: C_chevron_down,
  chevronUp: C_chevron_up,
  chevronRight: C_chevron_right,
  chevronLeft: C_chevron_left,
  back: C_arrow_left,
  arrowUp: C_find_previous,
  arrowDown: C_find_next,
  search: C_magnifier,
  zoom: C_magnifier,
  zoomIn: C_zoom_in,
  zoomOut: C_zoom_out,
  replace: C_find_replace,
  copy: C_copy,
  copyMarkdown: C_copy_as_markdown,
  cut: C_cut,
  paste: C_paste,
  pasteMarkdown: C_paste_as_markdown,
  selectAll: C_select_all,
  check: C_check,
  edit: tight(S_edit),
  undo: tight(S_undo),
  redo: tight(S_redo),
  refresh: C_rotate_right,
  outline: C_window_right,
  statusBar: C_window_bottom,
  closeWindow: C_window_close,
  expandAll: C_expand_all,
  collapseAll: C_collapse_all,
  unfoldSearch: S_expand_all, // settings
  expand: S_expand_all,
  collapse: S_collapse_all,
  warning: C_triangle_exclamation,
  info: C_info,
  more: C_more,
  regex: C_regular_expression,
  caseSensitive: C_match_case,
  wholeWord: C_match_word,
  save: C_save,
  saveAs: C_save_as,
  exportFile: C_file_export,
  print: C_print,
  newTab: C_tab,
  closeTab: C_tab_close,
  newWindow: C_new_window,
  exit: C_exit,
  convertToText: C_convert_to_text,
  eye: C_eye,
  trash: C_trash,
  fullscreen: S_fullscreen,
  history: C_history,
  keyboard: C_keyboard,
  palette: C_palette,
  lineWeight: C_line_weight,
  lineStyle: C_line_style,
  // Tables
  table: C_table,
  tableConvert: tight(S_table_convert),
  rowAbove: tight(S_add_row_above),
  rowBelow: tight(S_add_row_below),
  columnLeft: tight(S_add_column_left),
  columnRight: tight(S_add_column_right),
  mergeCells: tight(S_cell_merge),
  splitCells: tight(S_splitscreen_right),
  borderAll: C_border_all,
  borderHorizontal: tight(S_border_horizontal),
  borderOuter: tight(S_border_outer),
  borderNone: C_border_none,
  borderColor: tight(S_border_color),
  fillColor: tight(S_format_color_fill),
  valignTop: tight(S_vertical_align_top),
  valignMiddle: tight(S_vertical_align_center),
  valignBottom: tight(S_vertical_align_bottom),
  dragHandle: tight(S_drag_indicator),
  headerRow: tight(S_toolbar),
  headerColumn: tight(S_splitscreen_left),
  striped: tight(S_table_rows),
  evenColumns: tight(S_view_column),
  fitContent: tight(S_fit_width),
  fullWidth: tight(S_width_full),
  moveUp: tight(S_arrow_upward),
  moveDown: tight(S_arrow_downward),
  moveLeft: tight(S_arrow_back),
  moveRight: tight(S_arrow_forward),
  eraser: tight(S_ink_eraser),
  sortAsc: C_sort_az,
  sortDesc: C_sort_za,
  // Settings page (24 px)
  theme: tight(S_imagesearch_roller),
  font: C_font,
  markdown: C_tags,
  askRich: C_circle_exclamation,
  restoreSession: tight(S_upload),
};

const DEFAULT_VIEWBOX = '0 -960 960 960'; // Material Symbols

/** { viewBox, inner } of an SVG file; fill attributes are dropped so the glyph follows currentColor. */
function parse(svg) {
  const s = String(svg ?? '');
  const open = s.indexOf('<svg');
  const start = s.indexOf('>', open);
  const end = s.lastIndexOf('</svg>');
  if (open < 0 || start < 0 || end <= start) return null;
  const vb = /\sviewBox="([^"]+)"/.exec(s.slice(open, start));
  const inner = s.slice(start + 1, end).trim().replace(/\s(?:fill|stroke)="[^"]*"/g, '');
  return inner ? { viewBox: vb ? vb[1] : DEFAULT_VIEWBOX, inner } : null;
}

/**
 * A file drawn in two colors, white and red: the red part takes the accent color in menus and settings.
 * → { viewBox, inner }, or null for a file in one color.
 */
function parseColored(svg) {
  const s = String(svg ?? '');
  const m = /<svg\b([^>]*)>([\s\S]*)<\/svg>/.exec(s);
  if (!m || !/="#f(?:00|f0000)"/i.test(m[2])) return null;
  const inner = m[2].trim().replace(/>\s+</g, '><')
    .replace(/ fill="#f(?:00|f0000)"/gi, ' class="ico-accent"')
    .replace(/ stroke="#f(?:00|f0000)"/gi, ' stroke="currentColor" class="ico-accent-stroke"')
    .replace(/ fill="#f(?:ff|fffff)"/gi, '')
    .replace(/ stroke="#f(?:ff|fffff)"/gi, ' stroke="currentColor"');
  return { viewBox: /\sviewBox="([^"]+)"/.exec(m[1])[1], inner };
}

/** The drawing of an icon for small sizes. */
function parseSmall(name) {
  const colored = parseColored(SMALL_ICONS[name]);
  if (!colored) return parseColored(String(SMALL_ICONS[name]).replace('</svg>', '<path fill="#f00" d=""/></svg>'));
  // The highlighter's red bar shows the last highlight color in the toolbar.
  if (name === 'highlight') colored.inner = colored.inner.replace('class="ico-accent"', 'class="ico-accent ico-bar" style="stroke-width: 0.4"');
  return colored;
}

/** The highlighter glyph's baseline bar is its last subpath: class "ico-bar" lets CSS recolor it. */
function splitHighlight(inner) {
  const m = /\sd="([^"]+)"/.exec(inner);
  const subs = m && splitSubpaths(m[1]);
  if (!subs || subs.length < 2) return inner;
  return `<path d="${subs.slice(0, -1).join('')}"/><path class="ico-bar ico-accent" d="${subs[subs.length - 1]}"/>`;
}

// ---- Two-tone menu icons ---------------------------------------------------------------------------
// Like Windows 11 / Office menu icons, an icon shown in a menu (.ctx-menu, .tb-menu) or on the settings page
// (.set-icon) draws its main glyph in the text color and ONE meaningful detail in --icon-accent (icons.css).
// Everywhere else (toolbar, tabs, status bar, find bar, document widgets) it looks exactly as before.
//
// A file drawn in white and red (every 16 px drawing, and the newer large ones) needs nothing more: its red part is the
// accent (parseColored). The rest of this section is for the large drawings in one color.
//
// Markup of a two-tone icon:
//   <svg class="icon icon-NAME icon-duo">
//     <path class="ico-mono" d="ORIGINAL"/>                  shown outside menus (and for disabled items)
//     <g class="ico-duo" display="none"><path …base…/><path class="ico-accent" …/></g>   shown in menus / settings
//   </svg>
// so the default rendering is byte-for-byte the original glyph (no anti-aliasing seams). The display="none"
// presentation attribute keeps .ico-duo hidden even where icons.css is absent; CSS rules override it.
//
// Every source file is ONE <path> made of several subpaths (nonzero winding, holes are separate subpaths
// wound the other way). Two ways to pick the accent part, in the glyph's own viewBox units:
//   sub:  [i, …]  subpaths moved from the base path to the accent path. List a shape TOGETHER with its holes.
//   clip: [shape, …]  for parts that are not separate subpaths: the whole glyph is drawn twice, the accent
//                 copy clipped to the union of the shapes and the base copy masked by their complement.
//                 shape = ['r', x, y, w, h] | ['c', cx, cy, r] | ['p', x1, y1, x2, y2, …] (polygon).
//                 Each rendered instance gets its own clipPath / mask ids.
// The highlighter's baseline bar (.ico-bar, recolored by the toolbar) is also tagged .ico-accent.
// Font Awesome "-slash" glyphs: the slash is the band |y − x| ≤ 24 (45°, 48 units thick); the glyph's body
// abuts its upper edge, so the band must hug that edge.
const SLASH_640 = ['p', -10, -44.2, 650, 615.8, 650, 684.2, -10, 24.2];
const ACCENTS = {
  // Edit menu / context menus
  undo: { clip: [['r', 0, -960, 330, 640]] }, // the arrowhead
  redo: { clip: [['r', 630, -960, 330, 640]] },
  cut: { clip: [['c', 6, 6, 4.1], ['c', 6, 18, 4.1]] }, // the handles (rings of radius 4)
  copy: { sub: [2] }, // the copy behind
  copyMarkdown: { sub: [3] }, // the "M"
  paste: { clip: [['r', 6.6, 0, 10.8, 7.4]] }, // the clipboard clip
  pasteMarkdown: { sub: [0] }, // the "M" badge
  selectAll: { sub: [16, 17] }, // the selected block (the marching dots stay neutral)
  replace: { sub: [0] }, // the replacing arrow
  refresh: { clip: [['r', 380, 40, 260, 236]] }, // the arrowhead
  link: { sub: [0] }, // one chain link
  linkEdit: { sub: [3, 4, 5, 6] }, // the pencil
  folderEdit: { sub: [1, 2, 3, 4] }, // the pencil
  edit: { clip: [['p', 387, -960, 960, -960, 960, -387]] }, // the end of the pencil
  open: { sub: [1] }, // the arrow
  openExternal: { sub: [0] }, // the arrow
  folder: { clip: [['r', 0, 0, 640, 200]] }, // the tab band
  folderOpen: { clip: [['r', 0, 0, 640, 240]] }, // the back of the folder
  palette: { sub: [2, 3, 4, 5] }, // the paint dots
  lineWeight: { sub: [2] },
  lineStyle: { sub: [8, 9] },
  group: { sub: [0, 1, 2] }, // the grouped lines
  ungroup: { sub: [0] }, // the arrow
  collapseAll: { sub: [2, 3] }, // the arrows
  expandAll: { sub: [1] },
  arrowUp: { sub: [1] },
  arrowDown: { sub: [1] },
  // File menu (Carnet's drawings: 0 = main shape, then details in drawing order)
  statusBar: { sub: [0] }, // the bar
  outline: { sub: [0] },
  save: { sub: [3] }, // the label
  saveAs: { sub: [2, 3, 4, 5] }, // the pencil (with its hole)
  exportFile: { sub: [1] }, // the arrow
  print: { clip: [['r', 12, 26.4, 24, 16]] }, // the paper tray
  history: { sub: [1] }, // the clock hands
  exit: { sub: [1] }, // the arrow
  convertToText: { sub: [2] }, // the conversion arrow
  eye: { sub: [2, 3, 4] }, // the pupil
  // Formatting (toolbar dropdowns, context menu)
  underline: { sub: [1] },
  strike: { clip: [['r', 0, 287.5, 640, 65]] }, // the strike bar (y 288–352)
  spoiler: { clip: [SLASH_640] }, // the slash
  highlightOff: { clip: [SLASH_640] }, // the slash
  clearFormat: { clip: [['p', -1, -1.05, 24, 23.95, 24, 26.85, -1, 1.85]] }, // the slash (band 0 ≤ y − x ≤ 2.8)
  codeBlock: { sub: [0, 1] }, // the brackets
  h1: { sub: [1] }, // the level digit
  h2: { sub: [1] },
  h3: { sub: [1] },
  subtext: { sub: [0] }, // the minus
  textFormat: { sub: [0] }, // the bar under the A
  bulletList: { sub: [2, 3] }, // the bullets
  orderedList: { sub: [0, 1] }, // the numbers
  checkList: { sub: [0, 1] }, // the check marks
  alignLeft: { sub: [0] }, // the margin rule
  alignRight: { sub: [0] },
  alignCenter: { clip: [['r', 11, 0, 2, 24]] }, // the center axis
  // Settings page
  theme: { clip: [['r', 70, -890, 153, 850], ['r', 70, -660, 820, 640]] }, // the roller's handle
  font: null,
  wordWrap: { sub: [0] }, // the wrapping arrow
  spellcheck: { sub: [5] }, // the check mark
  mic: { sub: [2] }, // the stand
  rephrase: { sub: [3, 4, 5, 6] }, // the pencil
  translate: { sub: [0, 2] }, // the A
  keyboard: null,
  globe: { sub: [0, 1] }, // the central meridian
  info: { sub: [0] }, // the dot
  markdown: { sub: [0] }, // the second tag
  restoreSession: null,
  settings: { sub: [2, 3] }, // the hub
};

const ARGC = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };
const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y;
const fmt = (n) => String(Math.round(n * 1000) / 1000);

/**
 * Splits a path "d" into standalone subpaths (each starting with an absolute "M", relative commands kept),
 * or null when the data can't be parsed. Handles implicit repeats and compact arc flags ("a1 1 0 0110 10").
 */
export function splitSubpaths(d) {
  const s = String(d || '');
  const segs = [];
  let i = 0;
  let cmd = null;
  const skip = () => { while (i < s.length && /[\s,]/.test(s[i])) i++; };
  for (;;) {
    skip();
    if (i >= s.length) break;
    if (/[a-zA-Z]/.test(s[i])) cmd = s[i++];
    else if (!cmd || cmd === 'z' || cmd === 'Z') return null;
    else if (cmd === 'm') cmd = 'l'; // implicit lineto after a moveto
    else if (cmd === 'M') cmd = 'L';
    const lc = cmd.toLowerCase();
    const n = ARGC[lc];
    if (n === undefined) return null;
    const args = [];
    for (let k = 0; k < n; k++) {
      skip();
      if (lc === 'a' && (k === 3 || k === 4)) { // arc flags: a single 0/1, maybe glued to the next number
        if (s[i] !== '0' && s[i] !== '1') return null;
        args.push(Number(s[i++]));
        continue;
      }
      NUMBER.lastIndex = i;
      const m = NUMBER.exec(s);
      if (!m) return null;
      args.push(Number(m[0]));
      i += m[0].length;
    }
    segs.push({ cmd, args });
  }
  const out = [];
  let cur = null;
  let x = 0; let y = 0; let sx = 0; let sy = 0;
  for (const { cmd: c, args: a } of segs) {
    const rel = c !== c.toUpperCase();
    const lc = c.toLowerCase();
    if (lc === 'm') {
      x = rel ? x + a[0] : a[0];
      y = rel ? y + a[1] : a[1];
      sx = x; sy = y;
      cur = [`M${fmt(x)} ${fmt(y)}`];
      out.push(cur);
      continue;
    }
    if (!cur) return null;
    cur.push(c + a.map(fmt).join(' '));
    if (lc === 'z') { x = sx; y = sy; } else if (lc === 'h') x = rel ? x + a[0] : a[0];
    else if (lc === 'v') y = rel ? y + a[0] : a[0];
    else {
      x = rel ? x + a[a.length - 2] : a[a.length - 2];
      y = rel ? y + a[a.length - 1] : a[a.length - 1];
    }
  }
  return out.map((p) => p.join(''));
}

function shapeMarkup(sh) {
  const [kind, ...v] = sh;
  if (kind === 'r') return `<rect x="${v[0]}" y="${v[1]}" width="${v[2]}" height="${v[3]}"/>`;
  if (kind === 'c') return `<circle cx="${v[0]}" cy="${v[1]}" r="${v[2]}"/>`;
  if (kind === 'p') return `<polygon points="${v.join(' ')}"/>`;
  return '';
}

export const ID_SLOT = '\u0000'; // replaced by a unique id prefix per rendered instance
let idCounter = 0;

/** Two-tone body of an icon, or null (stays monochrome) when its spec doesn't apply cleanly. */
function twoTone(inner, viewBox, spec) {
  if (!spec) return null;
  const paths = inner.match(/<path\b[^>]*>/g) || [];
  if (paths.length !== 1) return null;
  const dm = /\sd="([^"]+)"/.exec(paths[0]);
  if (!dm) return null;
  const d = dm[1];
  // A file may wrap its path in one <g transform>: keep it around both renderings.
  const tf = /<g transform="([^"]+)"/.exec(inner);
  if (tf) {
    const body = twoTone(paths[0], viewBox, spec);
    return body && `<g transform="${tf[1]}">${body}</g>`;
  }
  const mono = `<path class="ico-mono" d="${d}"/>`;
  if (spec.sub) {
    const subs = splitSubpaths(d);
    if (!subs || !spec.sub.every((k) => Number.isInteger(k) && k >= 0 && k < subs.length)) return null;
    const accent = spec.sub.map((k) => subs[k]).join('');
    const base = subs.filter((_, k) => !spec.sub.includes(k)).join('');
    return `${mono}<g class="ico-duo" display="none">${base ? `<path d="${base}"/>` : ''}<path class="ico-accent" d="${accent}"/></g>`;
  }
  if (spec.clip) {
    const shapes = spec.clip.map(shapeMarkup).join('');
    if (!shapes) return null;
    const [vx, vy, vw, vh] = viewBox.split(/[\s,]+/).map(Number);
    // Mask region: the viewBox with a generous margin (glyphs may overflow their box slightly).
    const box = `x="${fmt(vx - vw)}" y="${fmt(vy - vh)}" width="${fmt(vw * 3)}" height="${fmt(vh * 3)}"`;
    return `${mono}<g class="ico-duo" display="none"><defs>`
      + `<clipPath id="${ID_SLOT}a">${shapes}</clipPath>`
      + `<mask id="${ID_SLOT}b" maskUnits="userSpaceOnUse" ${box}><rect ${box} fill="#fff"/><g fill="#000">${shapes}</g></mask>`
      + `</defs><path mask="url(#${ID_SLOT}b)" d="${d}"/>`
      + `<path class="ico-accent" clip-path="url(#${ID_SLOT}a)" d="${d}"/></g>`;
  }
  return null;
}

const BODIES = Object.create(null);
const VIEWBOXES = Object.create(null);
const DUO = Object.create(null); // name → true when the body is two-tone
for (const [name, src] of Object.entries(SOURCES)) {
  const colored = parseColored(src);
  const parsed = colored || parse(src);
  if (!parsed) continue;
  VIEWBOXES[name] = parsed.viewBox;
  if (name === 'highlight') {
    BODIES[name] = splitHighlight(parsed.inner);
    continue;
  }
  if (colored) { BODIES[name] = parsed.inner; continue; }
  let duo = null;
  try { duo = twoTone(parsed.inner, parsed.viewBox, ACCENTS[name]); } catch { duo = null; }
  BODIES[name] = duo || parsed.inner;
  if (duo) DUO[name] = true;
}

const cache = new Map();

/** Icons shown below this size (px) use the drawing made for 16 px. */
const SMALL_BELOW = 20;
const SMALL = Object.create(null);
for (const name of Object.keys(BODIES)) if (SMALL_ICONS[name]) SMALL[name] = parseSmall(name);

/** Key of one of the two drawings of an icon in the map of the user's icons: "save" (large) or "save@16" (small). */
export const slotKey = (name, small) => (small ? `${name}@16` : name);
/** "save@16" → "save" */
export const iconOfSlot = (key) => key.replace(/@16$/, '');

/** Icons drawn by the user (app/customIcons.js): slot key → { viewBox, inner }, in place of the ones above. */
let custom = new Map();

const bodyOf = (name, size) => {
  const small = size < SMALL_BELOW;
  const own = custom.get(slotKey(name, small)) || (small && SMALL[name]);
  return own ? { viewBox: own.viewBox, body: own.inner, duo: false } : { viewBox: VIEWBOXES[name], body: BODIES[name], duo: !!DUO[name] };
};
// Clip / mask ids must be unique in the document: one fresh prefix per drawing.
const withIds = (markup) => (markup.includes(ID_SLOT) ? markup.split(ID_SLOT).join(`cico${++idCounter}`) : markup);

/** The drawing now used for a slot ("save", "save@16"): { viewBox, body }, with the classes explained above. */
export function drawingOfSlot(key) {
  const { viewBox, body } = bodyOf(iconOfSlot(key), key.endsWith('@16') ? 16 : 24);
  return { viewBox, body: withIds(body) };
}

/** Replaces the user's icons and redraws the ones on screen whose drawing changed. */
export function setCustomIcons(next) {
  const drawing = (map, name) => { const c = map.get(name); return c ? `${c.viewBox}|${c.inner}` : ''; };
  const changed = [...new Set([...custom.keys(), ...next.keys()])]
    .filter((key) => hasIcon(iconOfSlot(key)) && drawing(custom, key) !== drawing(next, key));
  custom = new Map([...next].filter(([key]) => hasIcon(iconOfSlot(key))));
  if (!changed.length) return;
  cache.clear();
  for (const name of new Set(changed.map(iconOfSlot))) {
    for (const svg of document.querySelectorAll(`svg.icon-${name}`)) {
      const { viewBox, body, duo } = bodyOf(name, Number(svg.getAttribute('width')) || 16);
      svg.setAttribute('viewBox', viewBox);
      svg.classList.toggle('icon-duo', duo);
      svg.innerHTML = withIds(body);
    }
  }
}

/**
 * @param {string} name   icon name (a key of SOURCES)
 * @param {number} [size] rendered size in px (square)
 * @returns {string} SVG markup, or '' when the name is unknown
 */
export function icon(name, size = 16) {
  try {
    if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(BODIES, name)) return '';
    const n = Number(size);
    const s = Number.isFinite(n) && n > 0 ? n : 16;
    const key = `${name}@${s}`;
    let out = cache.get(key);
    if (!out) {
      const { viewBox, body, duo } = bodyOf(name, s);
      out = `<svg class="icon icon-${name}${duo ? ' icon-duo' : ''}" width="${s}" height="${s}" viewBox="${viewBox}"`
        + ` fill="currentColor" aria-hidden="true" focusable="false">${body}</svg>`;
      cache.set(key, out);
    }
    return withIds(out);
  } catch {
    return '';
  }
}

/** Names of every available icon (useful for tests / galleries). */
export const ICON_NAMES = Object.freeze(Object.keys(BODIES));

/** True when `name` is a known icon. */
export function hasIcon(name) {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(BODIES, name);
}
