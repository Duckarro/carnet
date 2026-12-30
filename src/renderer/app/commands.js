// Every user-facing action of the shell, by name. Used by menus, keyboard shortcuts, status bar,
// context menus and the toolbar's onCommand callback.
import { bridge } from '../bridge.js';
import { expandedCopyRange, pasteMarkdownText } from '../editor/ext/clipboard.js';
import { docToMarkdown, textToDocJSON } from '../editor/serialize.js';
import { t } from '../i18n.js';
import { toast } from '../ui/dialogs.js';
import { getSetting, setSetting } from './settings.js';
import { state, services, activeTab, getEditor } from './state.js';
import * as docs from './documents.js';
import { insertIntoTextarea, largeFind, largeFindNext, largeGoToLine } from './largeFile.js';
import { requestWindowClose } from './session.js';
import { showGoToLine } from './findbar.js';
import { formatTimeDate } from './util.js';
import { toggleDictation } from './dictation.js';
import { improve } from './writing.js';

export const ZOOM_MIN = 10;
export const ZOOM_MAX = 500;
export const ZOOM_PRESETS = [500, 400, 300, 200, 175, 150, 125, 110, 100, 90, 75, 50, 25];

export function setZoom(z) {
  const v = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(Number(z) || 100)));
  setSetting('zoom', v);
}
export function zoomIn() {
  const z = getSetting('zoom') || 100;
  setZoom(Math.floor(z / 10) * 10 + 10);
}
export function zoomOut() {
  const z = getSetting('zoom') || 100;
  setZoom(Math.ceil(z / 10) * 10 - 10);
}

// ---- clipboard --------------------------------------------------------------------------------

function focusActive() {
  const tab = activeTab();
  if (tab) docs.focusTab(tab);
  return tab;
}

async function readClipboardText() {
  try { return await navigator.clipboard.readText(); } catch { return null; }
}

/**
 * text/html (+ text/plain) of the clipboard through the async Clipboard API, or null. Asks for the
 * UNSANITIZED HTML first: Chromium's sanitized read may drop the data-* attributes that carry Carnet's
 * structure (groups, dividers, ProseMirror's data-pm-slice); older Chromium ignore the option.
 */
async function readClipboardHtml() {
  if (!navigator.clipboard?.read) return null;
  let items = null;
  try { items = await navigator.clipboard.read({ unsanitized: ['text/html'] }); } catch { items = null; }
  if (!items) {
    try { items = await navigator.clipboard.read(); } catch { return null; }
  }
  try {
    for (const item of items || []) {
      if (!item.types?.includes('text/html')) continue;
      const html = await (await item.getType('text/html')).text();
      let text = '';
      if (item.types.includes('text/plain')) {
        try { text = await (await item.getType('text/plain')).text(); } catch { text = ''; }
      }
      return html ? { html, text } : null;
    }
  } catch { /* unreadable: plain text */ }
  return null;
}

/** A paste event carrying `html` / `text` like a Ctrl+V one (handlers read event.clipboardData). */
function pasteEvent({ html, text }) {
  try {
    const dt = new DataTransfer();
    if (html) dt.setData('text/html', html);
    if (text) dt.setData('text/plain', text);
    return new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
  } catch {
    return undefined;
  }
}

function clipboardDenied() {
  toast(t("Impossible d'accéder au Presse-papiers depuis le menu. Utilisez Ctrl+V."), { kind: 'error' });
}

async function paste() {
  const tab = focusActive();
  if (!tab) return;
  try { if (document.execCommand('paste')) return; } catch { /* not allowed */ }
  if (tab.large) {
    const text = await readClipboardText();
    if (text === null) return clipboardDenied();
    insertIntoTextarea(tab.large.textarea, text);
    return;
  }
  const ed = tab.editor;
  // HTML on the clipboard (plain AND rich documents): replayed as a real paste event carrying text/html +
  // text/plain, so every paste handler runs exactly as for Ctrl+V — PlainGuard (plain text, or the rich
  // conversion prompt for copied groups / dividers / code blocks), StructureClipboard, smart links…
  const data = await readClipboardHtml();
  if (data?.html) {
    ed.view.focus();
    ed.view.pasteHTML(data.html, pasteEvent(data));
    return;
  }
  const text = await readClipboardText();
  if (text === null) return clipboardDenied();
  if (!text) return;
  ed.view.focus();
  ed.view.pasteText(text, Object.assign(pasteEvent({ text }) || {}, { fromMenu: true })); // Markdown is recognized from the event, like with Ctrl+V
}

async function pastePlain() {
  const tab = focusActive();
  if (!tab) return;
  const text = await readClipboardText();
  if (text === null) return clipboardDenied();
  if (!text) return;
  if (tab.large) { insertIntoTextarea(tab.large.textarea, text); return; }
  const ed = tab.editor;
  ed.view.focus();
  if (typeof ed.view.pasteText === 'function') ed.view.pasteText(text);
  else ed.chain().focus().insertContent(textToDocJSON(text).content || []).run();
}

async function pasteMarkdown() {
  const tab = focusActive();
  if (!tab?.editor) return;
  const text = await readClipboardText();
  if (text === null) return clipboardDenied();
  if (!text.trim()) return;
  // In plain mode PlainGuard cancels this and asks to switch to rich mode, then retries.
  tab.editor.view.focus();
  if (tab.editor.state.selection.$from.parent.type.spec.code || !pasteMarkdownText(tab.editor.view, text)) tab.editor.view.pasteText(text);
}

/** Selected text, in document order: selected table cells are one range each, the last one clicked first. */
export function selectionToText({ state: { doc, selection } }) {
  if (selection.empty) return '';
  return [...selection.ranges].sort((a, b) => a.$from.pos - b.$from.pos)
    .map((r) => doc.textBetween(r.$from.pos, r.$to.pos, '\n', ' ')).join('\n');
}

/**
 * Discord-flavoured markdown of the editor's selection ('' when the selection is empty). The selection is cut
 * with its ancestors (a word inside a list item stays "- word", a line of a code block stays fenced).
 */
export function selectionToMarkdown(ed) {
  if (!ed || ed.isDestroyed) return '';
  const { state: st } = ed;
  const sel = st.selection;
  if (sel.empty) return '';
  const range = expandedCopyRange(sel); // running out of a table: whole rows, like when copying
  const { content } = range?.rows ? st.doc.slice(range.from, range.to, true) : sel.content();
  let doc = null;
  try { doc = st.schema.topNodeType.createAndFill(null, content); } catch { doc = null; }
  if (!doc) {
    try { doc = st.schema.topNodeType.create(null, content); } catch { doc = null; }
  }
  let md = '';
  try { md = doc ? docToMarkdown(doc) : ''; } catch (err) { console.error(err); md = ''; }
  if (!md) md = selectionToText(ed);
  return md.replace(/\n+$/, '');
}

/** Writes plain text only (no text/html), so pasting into Discord & co. gives the markdown source. */
async function writeClipboardText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* not focused / not allowed: try the copy event */ }
  let done = false;
  const onCopy = (e) => {
    e.clipboardData.setData('text/plain', text);
    e.preventDefault();
    e.stopImmediatePropagation(); // keep ProseMirror's own copy handler out of it
    done = true;
  };
  document.addEventListener('copy', onCopy, true);
  try { document.execCommand('copy'); } catch { /* not allowed */ } finally {
    document.removeEventListener('copy', onCopy, true);
  }
  return done;
}

async function copyMarkdown() {
  const tab = activeTab();
  if (!tab?.editor || tab.large || tab.mode !== 'rich') return;
  const md = selectionToMarkdown(tab.editor);
  if (!md) return;
  const ok = await writeClipboardText(md);
  docs.focusTab(tab);
  if (!ok) toast(t('Impossible de copier dans le Presse-papiers.'), { kind: 'error' });
}

function execOnActive(cmd) {
  const tab = focusActive();
  if (!tab) return;
  try { document.execCommand(cmd); } catch (err) { console.warn(err); }
}

// ---- text insertion ---------------------------------------------------------------------------

export function insertPlainText(text) {
  const tab = activeTab();
  if (!tab) return;
  if (tab.large) { insertIntoTextarea(tab.large.textarea, text); return; }
  const ed = tab.editor;
  if (!ed) return;
  ed.view.focus();
  const { state: s } = ed;
  ed.view.dispatch(s.tr.insertText(text).scrollIntoView());
}

// ---- find -------------------------------------------------------------------------------------

function openFind({ replace = false, term } = {}) {
  const tab = activeTab();
  if (!tab) return;
  if (tab.large) { services.findbar?.close?.({ focus: false }); largeFind(tab.large.textarea, { replace, term }); return; }
  // The find bar pre-fills a single-line selection by itself.
  services.findbar?.open?.(typeof term === 'string' ? { replace, term } : { replace });
}

function findStep(dir) {
  const tab = activeTab();
  if (!tab) return;
  if (tab.large) { largeFindNext(tab.large.textarea, dir); return; }
  const fb = services.findbar;
  if (!fb) return;
  // Works with the bar closed too (repeats the last search, or opens the bar when there is none).
  if (dir > 0) fb.findNext?.(); else fb.findPrevious?.();
}

// ---- sections ---------------------------------------------------------------------------------

/** "Réduire tout" / "Développer tout": groups, divider sections and code blocks, in one transaction. */
export function setAllSectionsCollapsed(ed, collapsed) {
  if (!ed || ed.isDestroyed) return false;
  const has = (name) => typeof ed.commands?.[name] === 'function';
  if (!has('setAllGroupsCollapsed') && !has('setAllDividersCollapsed')) return false;
  let chain = ed.chain();
  if (has('setAllGroupsCollapsed')) chain = chain.setAllGroupsCollapsed(!!collapsed);
  if (has('setAllDividersCollapsed')) chain = chain.setAllDividersCollapsed(!!collapsed);
  if (has('setAllCodeBlocksCollapsed')) chain = chain.setAllCodeBlocksCollapsed(!!collapsed);
  chain.run();
  return true;
}

/** Does the active document hold anything "Réduire tout / Développer tout" can act on (groups, dividers, code blocks)? */
export function docHasCollapsibles(ed) {
  if (!ed || ed.isDestroyed) return false;
  let found = false;
  ed.state.doc.descendants((node) => {
    if (found) return false;
    if (['group', 'divider', 'codeBlock'].includes(node.type.name)) { found = true; return false; }
    return !node.isTextblock;
  });
  return found;
}

// ---- registry ---------------------------------------------------------------------------------

const toggle = (key) => () => setSetting(key, !getSetting(key));

const COMMANDS = {
  // Fichier
  newTab: () => docs.newTab(),
  newWindow: () => bridge.newWindow(),
  open: () => docs.openWithDialog(),
  openRecent: (path) => docs.openPath(path),
  save: () => docs.saveTab(activeTab()),
  saveAs: () => docs.saveTab(activeTab(), { saveAs: true }),
  saveAll: () => docs.saveAll(),
  exportText: () => docs.exportTab(activeTab(), 'text'),
  exportMarkdown: () => docs.exportTab(activeTab(), 'markdown'),
  convertToPlain: () => docs.convertToPlain(activeTab()),
  enableRich: () => docs.requestRich(activeTab()),
  markdownSource: () => { const tab = activeTab(); if (tab?.mode === 'rich') docs.showMarkdownSource(tab); else docs.setMarkdownView(tab, true); },
  print: () => bridge.print(),
  closeTab: () => { const tab = activeTab(); if (tab) docs.closeTab(tab); },
  closeWindow: () => requestWindowClose(),
  quit: () => requestWindowClose(),
  // Modifier
  undo: () => {
    const tab = focusActive();
    if (tab?.editor) tab.editor.commands.undo?.(); else if (tab?.large) document.execCommand('undo');
  },
  redo: () => {
    const tab = focusActive();
    if (tab?.editor) tab.editor.commands.redo?.(); else if (tab?.large) document.execCommand('redo');
  },
  cut: () => execOnActive('cut'),
  copy: () => execOnActive('copy'),
  copyMarkdown,
  paste,
  pastePlain,
  pasteMarkdown,
  delete: () => {
    const tab = focusActive();
    if (tab?.editor) {
      const sel = tab.editor.state.selection;
      // Selected table cells: like the Suppr key (ext/table.js), they are emptied; all of them = the table goes.
      if (sel.$anchorCell) tab.editor.commands[sel.isRowSelection() && sel.isColSelection() ? 'deleteTable' : 'clearTableCells']();
      else if (!sel.empty) tab.editor.commands.deleteSelection();
      else document.execCommand('forwardDelete');
    } else if (tab?.large) document.execCommand('forwardDelete');
  },
  find: (term) => openFind({ term: typeof term === 'string' ? term : undefined }),
  replace: () => openFind({ replace: true }),
  findNext: () => findStep(1),
  findPrevious: () => findStep(-1),
  goToLine: () => {
    const tab = activeTab();
    if (!tab) return;
    if (tab.large) { largeGoToLine(tab.large.textarea); return; }
    if (tab.editor) showGoToLine(tab.editor);
  },
  selectAll: () => {
    const tab = focusActive();
    if (tab?.editor) tab.editor.commands.selectAll();
    else if (tab?.large) tab.large.textarea.select();
  },
  timeDate: () => insertPlainText(formatTimeDate()),
  dictate: toggleDictation,
  improve,
  insertLink: () => { if (getEditor()) services.toolbar?.openLinkDialog?.(); },
  font: () => services.settingsView?.open('font'),
  // Affichage
  zoomIn,
  zoomOut,
  zoomReset: () => setZoom(100),
  setZoom: (z) => setZoom(z),
  toggleStatusBar: toggle('statusBar'),
  toggleWordWrap: toggle('wordWrap'),
  toggleOutline: toggle('outline'),
  toggleSpoilers: toggle('showSpoilers'),
  collapseAll: () => setAllSectionsCollapsed(getEditor(), true),
  expandAll: () => setAllSectionsCollapsed(getEditor(), false),
  openSettings: (section) => services.settingsView?.open(typeof section === 'string' ? section : undefined),
  closeSettings: () => services.settingsView?.close(),
  // Onglets
  nextTab: () => docs.cycleTab(1),
  prevTab: () => docs.cycleTab(-1),
  goToTab: (i) => docs.activateIndex(i),
};

export function hasCommand(name) {
  return Object.prototype.hasOwnProperty.call(COMMANDS, name);
}

/** Runs a named command. Unknown names are ignored (returns false). */
export function runCommand(name, ...args) {
  const fn = COMMANDS[name];
  if (!fn) return false;
  if (state.settingsOpen && !['openSettings', 'closeSettings', 'newWindow', 'closeWindow', 'quit', 'zoomIn', 'zoomOut', 'zoomReset', 'setZoom', 'font'].includes(name)) {
    services.settingsView?.close();
  }
  try {
    const r = fn(...args);
    if (r && typeof r.catch === 'function') r.catch((err) => { console.error(err); toast(String(err?.message || err), { kind: 'error' }); });
  } catch (err) {
    console.error(err);
    toast(String(err?.message || err), { kind: 'error' });
  }
  return true;
}
