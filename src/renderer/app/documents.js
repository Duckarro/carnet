// Document / tab model: creating editors, opening, saving, converting, closing and reloading documents.
import { APP_VERSION } from '../version.js';
import { bridge } from '../bridge.js';
import { createEditor, getCarnetSchema } from '../editor/createEditor.js';
import {
  textToDocJSON, docToText, serializeCarnet, parseCarnet,
} from '../editor/serialize.js';
import {
  parseMarkdownFile, markdownSource, markdownSourceFor, writeMarkdownFile, markdownLosses, unfolded, linkAnchor, isWrittenLink,
} from '../editor/markdownFile.js';
import { confirmDialog, toast } from '../ui/dialogs.js';
import { getSetting, setSetting, addRecentFile } from './settings.js';
import { state, emit, getTab, activeTab, nextTabId } from './state.js';
import { createLargeHost, largeCaretInfo, relabelLargeHost } from './largeFile.js';
import { basename, dirname, extname, withExt, samePath, rafThrottle } from './util.js';
import { getLineStarts, lineNumberAt } from './findbar.js';
import { t, getLanguage } from '../i18n.js';
import { setSpellOptions, spellLanguage } from '../editor/ext/spellcheck.js';
import { repairTables } from '../editor/ext/table.js';
// Namespace import: hideAllSpoilers may be absent from older versions of spoiler.js.
import { goToHeading } from '../editor/ext/smartlink.js';
import * as spoilerExt from '../editor/ext/spoiler.js';
import { IS_POSIX } from '../platform.js';

/**
 * Title of a new document. Stored as is (tab.title, session) whatever the UI language: show it through
 * displayTitle(tab), which translates it (« Sans titre » → "Untitled").
 */
export const UNTITLED = 'Sans titre';
const APP_ID = `Carnet ${APP_VERSION}`;
const EOL_NAMES = { crlf: 'Windows (CRLF)', lf: 'Unix (LF)', cr: 'Macintosh (CR)' };
const eolName = (eol) => t(EOL_NAMES[eol] || EOL_NAMES.crlf);

/** Title of a tab as shown to the user (tab strip, window title, dialogs) in the UI language. */
export function displayTitle(tab) {
  if (!tab) return '';
  return !tab.path && tab.title === UNTITLED ? t(UNTITLED) : tab.title;
}

let editorsEl = null;

export function initDocuments({ editorsElement }) {
  editorsEl = editorsElement;
}

// ---------------------------------------------------------------------------------------------
// Tab creation
// ---------------------------------------------------------------------------------------------

const spellLangOf = (v) => (v === 'fr' || v === 'en' ? v : null);

/** Language the document is checked in: { lang: 'fr'|'en', auto } (null for a huge text file). */
export function documentLanguage(tab) {
  const st = tab?.editor && !tab.editor.isDestroyed ? tab.editor.storage.spellCheck : null;
  return st ? { lang: spellLanguage(st), auto: !tab.spellLang } : null;
}

/** lang: 'fr' | 'en' | null (automatic). Kept in the session and in .carnet files (meta.lang). */
export function setDocumentLanguage(tab, lang) {
  if (!tab) return;
  tab.spellLang = spellLangOf(lang);
  setSpellOptions(tab.editor, { lang: tab.spellLang });
  emit('docinfo', tab);
  emit('changed', tab);
}

function baseTab(opts) {
  const path = opts.path || null;
  return {
    id: nextTabId(),
    path,
    title: opts.title || (path ? basename(path) : UNTITLED),
    kind: opts.kind || 'text',
    mode: opts.mode || 'plain',
    encoding: opts.encoding || 'utf8',
    eol: opts.eol || (IS_POSIX ? 'lf' : 'crlf'),
    bom: !!opts.bom,
    dirty: false,
    docDirty: false,
    metaDirty: false,
    editor: null,
    large: null,
    host: null,
    mtimeMs: opts.mtimeMs || 0,
    scroll: { top: 0, left: 0 },
    savedDoc: null,
    savedMode: opts.mode || 'plain',
    meta: opts.meta || null,
    md: null, // formatted `.md`: source of each block (markdownFile.js)
    mdDisk: typeof opts.mdDisk === 'string' ? opts.mdDisk : null, // `.md`: text of the file as last read or saved
    mdLossesOk: new Set(), // what the user accepted to lose by saving as `.md`
    spellLang: spellLangOf(opts.spellLang ?? opts.meta?.lang), // null = guessed from the text
    missing: false,
    docVersion: 0,
    lastDoc: null,
    richPending: false,
    saving: false,
  };
}

function attachHost(tab, host, replace) {
  host.dataset.tabId = tab.id;
  host.hidden = state.activeId !== tab.id;
  host.addEventListener('scroll', () => {
    if (!host.hidden) tab.scroll = { top: host.scrollTop, left: host.scrollLeft };
    emit('scroll', tab);
  }, { passive: true });
  if (replace && replace.parentNode) replace.replaceWith(host);
  else editorsEl.appendChild(host);
  tab.host = host;
}

function mountEditor(tab, content, replaceHost = null) {
  const host = document.createElement('div');
  host.className = 'editor-host';
  attachHost(tab, host, replaceHost);
  let editor;
  try {
    editor = createEditor({
      element: host,
      content,
      mode: tab.mode,
      markdownShortcuts: getSetting('markdownShortcuts') !== false,
      // Returning the promise lets PlainGuard hold further requests until the user answered.
      onNeedsRich: (retry) => requestRich(tab, retry),
    });
  } catch (err) {
    if (replaceHost && !replaceHost.parentNode) host.replaceWith(replaceHost);
    else host.remove();
    throw err;
  }
  tab.editor = editor;
  // Markdown pasted in a document without formatting: offered in a new document, never in a file kept as text.
  editor.storage.plainGuard.acceptsMarkdown = () => !tab.path && tab.kind !== 'markdown';
  editor.storage.smartLink.isExact = (attrs) => !!tab.md && isWrittenLink(tab.md, attrs);
  tab.lastDoc = editor.state.doc;
  setSpellOptions(editor, {
    enabled: !!getSetting('spellcheck'), lang: tab.spellLang, fallback: getLanguage(), onLanguage: () => emit('docinfo', tab),
  });
  const dom = editor.view.dom;
  dom.setAttribute('aria-label', displayTitle(tab));
  dom.setAttribute('aria-multiline', 'true');
  if (!dom.getAttribute('role')) dom.setAttribute('role', 'textbox');
  editor.on('transaction', ({ transaction }) => onEditorTransaction(tab, transaction));
  editor.on('focus', () => emit('content', tab));
  return editor;
}

function mountLarge(tab, text, replaceHost = null) {
  const check = rafThrottle(() => recomputeDirty(tab));
  const { host, textarea } = createLargeHost(text, {
    wrap: getSetting('wordWrap') !== false,
    spellcheck: false,
    label: displayTitle(tab),
    onInput: () => { tab.docVersion += 1; check(); emit('content', tab); emit('changed', tab); },
    onSelection: () => emit('content', tab),
  });
  attachHost(tab, host, replaceHost);
  tab.large = { textarea, savedText: text };
}

function onEditorTransaction(tab, tr) {
  const ed = tab.editor;
  if (!ed || ed.isDestroyed) return;
  const doc = ed.state.doc;
  if (doc !== tab.lastDoc) {
    tab.lastDoc = doc;
    tab.docVersion += 1;
    if (tr.getMeta('carnetSilent') || !tr.docChanged) {
      // Cached data refresh (labels, detected language…) or a plugin normalization appended to a
      // transaction that did not touch the document (trailing paragraph, group auto-expand on a
      // selection change…): never dirties; keep the clean baseline in sync.
      if (!tab.docDirty) tab.savedDoc = doc;
    } else {
      recomputeDirty(tab);
    }
    emit('changed', tab);
  }
  // PlainGuard may switch mode through its own command: keep our copy in sync.
  const guardMode = ed.storage?.plainGuard?.mode;
  if ((guardMode === 'plain' || guardMode === 'rich') && guardMode !== tab.mode) {
    tab.mode = guardMode;
    recomputeDirty(tab);
    emit('docinfo', tab);
  }
  emit('content', tab);
}

/** A `.md` file does not store what is folded: folding never makes it "modified". */
const sameContent = (tab, a, b) => a.eq(b) || (tab.kind === 'markdown' && unfolded(a).eq(unfolded(b)));

/** Formatted `.md` whose text was changed in the source view in a way that does not show (« * » → « - »…). */
const sourceEdited = (tab) => tab.kind === 'markdown' && tab.mode === 'rich' && !!tab.md && tab.mdDisk !== null && tab.md.source !== tab.mdDisk;

export function recomputeDirty(tab) {
  if (tab.large) tab.docDirty = tab.large.textarea.value !== tab.large.savedText;
  else if (tab.editor && !tab.editor.isDestroyed) tab.docDirty = !(tab.savedDoc && sameContent(tab, tab.editor.state.doc, tab.savedDoc));
  // A file deleted / moved on disk: this tab holds the only copy, so closing it must ask.
  const dirty = tab.docDirty || tab.metaDirty || tab.mode !== tab.savedMode || !!tab.missing || !!tab.diskNewer || sourceEdited(tab);
  if (dirty !== tab.dirty) {
    tab.dirty = dirty;
    emit('tab', tab);
  }
}

/**
 * New clean baseline. `snap` ({ doc } or { text }) is what was actually written: edits made while the
 * write was in flight then keep the tab dirty. Without it, the current content is the baseline.
 */
function markSaved(tab, snap = null) {
  if (tab.large) {
    tab.large.savedText = typeof snap?.text === 'string' ? snap.text : tab.large.textarea.value;
  } else if (tab.editor && !tab.editor.isDestroyed) {
    let doc = snap?.doc || tab.editor.state.doc;
    if (doc.type.schema !== tab.editor.schema) { // editor rebuilt during the write
      try { doc = tab.editor.schema.nodeFromJSON(doc.toJSON()); } catch { doc = null; }
    }
    tab.savedDoc = doc;
  }
  tab.savedMode = tab.mode;
  tab.diskNewer = false;
  tab.metaDirty = false;
  tab.docDirty = false;
  recomputeDirty(tab);
}

/**
 * Clean baseline from on-disk PM JSON, normalized like a live editor (TrailingNode adds an empty
 * paragraph after a final heading, list, group…), so an untouched document compares equal.
 */
function baselineFromJSON(ed, json) {
  let node = repairTables(ed.schema.nodeFromJSON(json)); // as createEditor did with the content
  const para = ed.schema.nodes.paragraph;
  if (para && node.lastChild && node.lastChild.type !== para) node = node.copy(node.content.addToEnd(para.create()));
  return node;
}

// ---- `.md` files --------------------------------------------------------------------------------
// tab.kind 'markdown'. Two views of the same file: formatted (mode 'rich') and its source text (mode 'plain').

export const isMarkdownPath = (path) => ['.md', '.markdown'].includes(extname(path));

/** Longer files open as source text: thousands of formatted blocks make the editor slow. */
const MAX_FORMATTED_MD = 1024 * 1024;

/** { content, markdown } to show `text` with its formatting, null when it has to stay a source text. */
export function formattedMarkdown(text, path) {
  if (text.length > MAX_FORMATTED_MD) return null;
  try {
    const markdown = parseMarkdownFile(text, { dir: dirname(path) });
    repairTables(getCarnetSchema().nodeFromJSON(markdown.doc)).check();
    return { content: markdown.doc, markdown };
  } catch (err) {
    console.warn('[carnet] markdown file shown as text', err);
    return null;
  }
}

const rememberMarkdown = (tab, markdown) => { tab.md = markdownSource(markdown, baselineFromJSON(tab.editor, markdown.doc)); };

/** What saving the tab as `.md` writes: { text, memory } (memory: null for a source text). */
function markdownOf(tab, doc = tab.editor.state.doc, dir = null) {
  if (tab.mode !== 'rich') return { text: docToText(doc), memory: null };
  const memory = tab.md ? markdownSourceFor(tab.md, doc.type.schema) : null;
  return writeMarkdownFile(doc, memory, { dir: dir ?? undefined });
}

/** Puts another content in the tab (fresh undo history), at about the same place on screen. */
function remount(tab, content) {
  const { editor, host } = tab;
  const at = host.scrollTop / Math.max(1, host.scrollHeight - host.clientHeight);
  mountEditor(tab, content, host);
  try { editor.destroy(); } catch (err) { console.warn(err); }
  tab.host.hidden = host.hidden;
  tab.host.scrollTop = at * (tab.host.scrollHeight - tab.host.clientHeight);
}

/** Formatting of the tab a `.md` file cannot keep, one French label each, without what was accepted already. */
function newLosses(tab) {
  const { doc } = tab.editor.state;
  return markdownLosses(doc, tab.md ? markdownSourceFor(tab.md, doc.type.schema) : null).filter((l) => !tab.mdLossesOk.has(l));
}

const bullets = (losses) => losses.map((l) => `• ${t(l)}`).join('\n');

/** Switches a `.md` tab to its source text; asks first when that would drop formatting not saved anywhere. */
export async function showMarkdownSource(tab) {
  if (tab?.kind !== 'markdown' || !tab.editor || tab.mode !== 'rich') return false;
  const losses = tab.dirty ? newLosses(tab) : [];
  if (losses.length) {
    const r = await confirmDialog({
      title: t('Afficher la source Markdown ?'),
      message: `${t('Le Markdown ne peut pas conserver :')}\n${bullets(losses)}\n\n${t('Cette mise en forme sera retirée du document. Le texte est conservé.')}`,
      confirmText: t('Afficher la source'),
      cancelText: t('Annuler'),
    });
    if (r !== 'confirm' || !state.tabs.includes(tab)) return false;
  }
  return setMarkdownView(tab, false);
}

/** Switches a `.md` tab between its formatted view and its source text. Unsaved changes are kept. */
export function setMarkdownView(tab, formatted) {
  if (tab?.kind !== 'markdown' || !tab.editor || tab.saving || (tab.mode === 'rich') === formatted) return false;
  const { text } = markdownOf(tab);
  const next = formatted ? formattedMarkdown(text, tab.path) : { content: textToDocJSON(text) };
  if (!next) {
    toast(t('Ce fichier Markdown est trop long pour être affiché avec sa mise en forme.'), { kind: 'info' });
    return false;
  }
  tab.mode = formatted ? 'rich' : 'plain';
  tab.savedMode = tab.mode;
  tab.md = null;
  remount(tab, next.content);
  if (formatted) rememberMarkdown(tab, next.markdown);
  tab.savedDoc = tab.editor.state.doc;
  if (tab.mdDisk !== null && text !== tab.mdDisk) {
    const disk = formatted ? formattedMarkdown(tab.mdDisk, tab.path)?.content : textToDocJSON(tab.mdDisk);
    try { tab.savedDoc = disk ? baselineFromJSON(tab.editor, disk) : null; } catch { tab.savedDoc = null; }
  }
  recomputeDirty(tab);
  emit('docinfo', tab);
  emit('content', tab);
  if (state.activeId === tab.id) { emit('active', tab); focusTab(tab); }
  return true;
}

/**
 * Creates a tab (not yet inserted in the list).
 * opts: { path, title, kind, mode, encoding, eol, bom, mtimeMs, meta, content (PM JSON), largeText, savedContent }
 * savedContent: PM JSON of the clean on-disk state when it differs from `content` (session restore).
 * `.md` files: mdDisk (text of the file) and, for the formatted view, markdown (parseMarkdownFile of that text).
 */
export function createTab(opts = {}) {
  const tab = baseTab(opts);
  if (typeof opts.largeText === 'string') {
    mountLarge(tab, opts.largeText);
    if (typeof opts.savedText === 'string') tab.large.savedText = opts.savedText;
  } else {
    const ed = mountEditor(tab, opts.content || null);
    tab.savedDoc = ed.state.doc;
    if (opts.savedContent) {
      try { tab.savedDoc = baselineFromJSON(ed, opts.savedContent); } catch { tab.savedDoc = null; }
    }
    if (opts.markdown) rememberMarkdown(tab, opts.markdown);
  }
  if (opts.savedMode) tab.savedMode = opts.savedMode;
  if (opts.metaDirty) tab.metaDirty = true;
  if (opts.forceDirty && !opts.savedContent && typeof opts.savedText !== 'string') tab.savedDoc = null;
  recomputeDirty(tab);
  return tab;
}

/**
 * Tab from a FileData returned by the bridge. Throws a French Error on invalid content.
 * `view`: 'rich' | 'plain' for a `.md` file (default: the setting).
 */
export function tabFromFileData(fd, { view } = {}) {
  if (!fd || typeof fd.content !== 'string') throw new Error(t('Le contenu du fichier est illisible.'));
  const isCarnet = fd.kind === 'carnet' || extname(fd.path) === '.carnet';
  const common = {
    path: fd.path, title: fd.name || basename(fd.path), mtimeMs: fd.mtimeMs || 0,
    encoding: fd.encoding || 'utf8', eol: fd.eol || 'crlf', bom: !!fd.bom,
  };
  if (isCarnet) {
    // Validated against the editor schema: unknown nodes/marks fail the open instead of loading an empty doc.
    const { doc, meta } = parseCarnet(fd.content, getCarnetSchema());
    return createTab({ ...common, kind: 'carnet', mode: 'rich', encoding: 'utf8', bom: false, content: doc, meta: meta || null });
  }
  if (fd.tooLarge) return createTab({ ...common, kind: 'text', mode: 'plain', largeText: fd.content });
  if (isMarkdownPath(fd.path)) {
    const md = { ...common, kind: 'markdown', mdDisk: fd.content };
    const formatted = (view ?? (getSetting('markdownFormatted') !== false ? 'rich' : 'plain')) === 'rich'
      ? formattedMarkdown(fd.content, fd.path) : null;
    return createTab(formatted ? { ...md, mode: 'rich', ...formatted } : { ...md, mode: 'plain', content: textToDocJSON(fd.content) });
  }
  return createTab({ ...common, kind: 'text', mode: 'plain', content: textToDocJSON(fd.content) });
}

// ---------------------------------------------------------------------------------------------
// Tab list management
// ---------------------------------------------------------------------------------------------

export function insertTab(tab, { activate = true, index } = {}) {
  if (Number.isInteger(index) && index >= 0 && index <= state.tabs.length) state.tabs.splice(index, 0, tab);
  else state.tabs.push(tab);
  emit('tabs');
  if (activate || !state.activeId) activateTab(tab.id);
  return tab;
}

export function newTab({ activate = true } = {}) {
  return insertTab(createTab({}), { activate });
}

export function activateTab(id, { focus = true } = {}) {
  const tab = getTab(id);
  if (!tab) return;
  const prev = activeTab();
  // Spoilers revealed in the tab being left are hidden again (view state only: no undo step, not dirty).
  if (prev && prev !== tab) hideRevealedSpoilers(prev);
  if (prev && prev !== tab && prev.host && !prev.host.hidden) {
    prev.scroll = { top: prev.host.scrollTop, left: prev.host.scrollLeft };
    prev.host.hidden = true;
  }
  state.activeId = id;
  for (const t of state.tabs) if (t !== tab && t.host) t.host.hidden = true;
  if (tab.host) {
    tab.host.hidden = false;
    tab.host.scrollTop = tab.scroll.top;
    tab.host.scrollLeft = tab.scroll.left;
  }
  emit('active', tab);
  if (focus && !state.settingsOpen) focusTab(tab);
}

function hideRevealedSpoilers(tab) {
  const ed = tab?.editor;
  if (!ed || ed.isDestroyed || typeof spoilerExt.hideAllSpoilers !== 'function') return;
  try { spoilerExt.hideAllSpoilers(ed); } catch (err) { console.error(err); }
}

export function focusTab(tab = activeTab()) {
  if (!tab) return;
  if (tab.large) tab.large.textarea.focus({ preventScroll: true });
  else if (tab.editor && !tab.editor.isDestroyed) {
    const { top, left } = tab.host ? { top: tab.host.scrollTop, left: tab.host.scrollLeft } : {};
    tab.editor.view.focus();
    if (tab.host && top !== undefined) { tab.host.scrollTop = top; tab.host.scrollLeft = left; }
  }
}

export function cycleTab(delta) {
  const n = state.tabs.length;
  if (n < 2) return;
  const i = state.tabs.findIndex((t) => t.id === state.activeId);
  activateTab(state.tabs[(i + delta + n) % n].id);
}

export function activateIndex(i) {
  if (!state.tabs.length) return;
  const idx = i === 9 ? state.tabs.length - 1 : Math.min(i - 1, state.tabs.length - 1);
  activateTab(state.tabs[idx].id);
}

export function moveTab(id, toIndex) {
  const from = state.tabs.findIndex((t) => t.id === id);
  if (from < 0) return;
  const [tab] = state.tabs.splice(from, 1);
  state.tabs.splice(Math.max(0, Math.min(toIndex, state.tabs.length)), 0, tab);
  emit('tabs');
}

export function isPristine(tab) {
  if (!tab || tab.path || tab.dirty || tab.large || !tab.editor) return false;
  return tab.editor.isEmpty && tab.mode === 'plain';
}

/** Releases the editor / DOM of a tab that was never inserted in the list. */
export function disposeTab(tab) {
  try { tab.editor?.destroy(); } catch (err) { console.warn(err); }
  tab.editor = null;
  tab.host?.remove();
}

/** Removes a tab without asking anything. */
export function destroyTab(tab) {
  const idx = state.tabs.indexOf(tab);
  if (idx < 0) { disposeTab(tab); return; }
  state.tabs.splice(idx, 1);
  try { tab.editor?.destroy(); } catch (err) { console.warn(err); }
  tab.editor = null;
  tab.host?.remove();
  if (state.activeId === tab.id) {
    state.activeId = null;
    const next = state.tabs[Math.min(idx, state.tabs.length - 1)];
    if (next) activateTab(next.id);
  }
  emit('tabs');
  if (!state.tabs.length) emit('empty');
}

/** 'save' | 'discard' | 'cancel' */
export async function askSaveChanges(tab) {
  const r = await confirmDialog({
    title: 'Carnet',
    message: t('Voulez-vous enregistrer les modifications apportées à « {name} » ?', { name: displayTitle(tab) }),
    confirmText: t('Enregistrer'),
    secondaryText: t('Ne pas enregistrer'),
    cancelText: t('Annuler'),
  });
  if (r !== 'confirm' && r !== 'secondary') return 'cancel';
  // Several prompts can be queued for the same tab (Ctrl+W then the window close button): when this
  // one is answered the tab may already be closed or saved. Nothing is left to save then.
  if (!state.tabs.includes(tab) || !tab.dirty) return 'discard';
  return r === 'confirm' ? 'save' : 'discard';
}

/** Asks to save when dirty. Resolves true when the tab is gone. */
export async function closeTab(tab, { prompt = true } = {}) {
  if (!tab || !state.tabs.includes(tab)) return true;
  if (prompt && tab.dirty) {
    if (state.activeId !== tab.id) activateTab(tab.id, { focus: false });
    const r = await askSaveChanges(tab);
    if (r === 'cancel') return false;
    if (r === 'save' && !(await saveTab(tab))) return false;
  }
  destroyTab(tab);
  return true;
}

export async function closeTabs(tabs) {
  for (const t of [...tabs]) {
    if (!(await closeTab(t))) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------------------------

export function findTabByPath(path) {
  return state.tabs.find((t) => t.path && samePath(t.path, path)) || null;
}

/** Opens a FileData in a tab (or focuses the tab already showing it). */
export function openFileData(fd, { activate = true, reusePristine = true } = {}) {
  if (!fd?.path) return null;
  const existing = findTabByPath(fd.path);
  if (existing) {
    if (activate) activateTab(existing.id);
    return existing;
  }
  let tab;
  try {
    tab = tabFromFileData(fd);
  } catch (err) {
    toast(t("Impossible d'ouvrir « {name} » : {error}", { name: fd.name || basename(fd.path), error: err?.message || err }), { kind: 'error' });
    return null;
  }
  const pristine = reusePristine ? activeTab() : null;
  const reuse = pristine && isPristine(pristine) ? pristine : null;
  const index = reuse ? state.tabs.indexOf(reuse) : undefined;
  insertTab(tab, { activate: activate || !!reuse, index });
  if (reuse) destroyTab(reuse);
  addRecentFile(fd.path);
  if (fd.lossy && tab.kind !== 'carnet') {
    toast(t("« {name} » contient des octets qui ne correspondent pas à son encodage ({encoding}) : l'enregistrer modifiera ces octets.", { name: tab.title, encoding: fd.encoding || t('inconnu') }), { kind: 'info', timeout: 10000 });
  }
  if (fd.mixedEol && tab.kind !== 'carnet') {
    toast(t("« {name} » : ce fichier mélange plusieurs types de fins de ligne ; elles seront unifiées en {eol} à l'enregistrement.", { name: tab.title, eol: eolName(tab.eol) }), { kind: 'info', timeout: 8000 });
  }
  return tab;
}

export function openFiles(list, opts = {}) {
  const files = (list || []).filter(Boolean);
  let last = null;
  files.forEach((fd, i) => {
    const t = openFileData(fd, { ...opts, activate: i === files.length - 1 ? opts.activate !== false : false });
    if (t) last = t;
  });
  return last;
}

/** Link to another `.md` file clicked in a `.md` tab: opened here, at its "#title". null: not for Carnet. */
export async function openLinkedDocument(attrs, path) {
  const from = activeTab();
  if (from?.kind !== 'markdown' || !isMarkdownPath(path)) return null;
  const anchor = from.md ? linkAnchor(from.md, attrs) : null;
  const tab = samePath(path, from.path) ? from : await openPath(path);
  if (tab && anchor && tab.mode === 'rich') goToHeading(tab.editor.view, anchor);
  return !!tab;
}

export async function openPath(path, opts = {}) {
  const existing = findTabByPath(path);
  if (existing) { activateTab(existing.id); return existing; }
  try {
    const fd = await bridge.readFile(path);
    return openFileData(fd, opts);
  } catch (err) {
    toast(t("Impossible d'ouvrir « {name} » : {error}", { name: basename(path), error: err?.message || err }), { kind: 'error' });
    return null;
  }
}

export async function openWithDialog() {
  let files = [];
  try { files = await bridge.openFileDialog(); } catch (err) {
    toast(t('Ouverture impossible : {error}', { error: err?.message || err }), { kind: 'error' });
  }
  return openFiles(files);
}

// ---------------------------------------------------------------------------------------------
// Rich / plain mode
// ---------------------------------------------------------------------------------------------

function enableRich(tab) {
  if (!tab.editor) return;
  tab.mode = 'rich';
  tab.editor.commands.setDocMode?.('rich');
  recomputeDirty(tab);
  emit('docinfo', tab);
}

/** Called by PlainGuard (retry given) or from the UI (retry null). Resolves true when rich. */
export async function requestRich(tab, retry = null) {
  if (!tab?.editor || tab.large) return false;
  if (tab.mode === 'rich') { try { retry?.(); } catch (err) { console.error(err); } return true; }
  if (tab.kind === 'markdown') { // source text of a `.md` file: formatting is for its other view
    if (setMarkdownView(tab, true) && retry) {
      toast(t('Le fichier est maintenant affiché avec sa mise en forme. Sélectionnez le texte à mettre en forme.'), { kind: 'info' });
    }
    return true;
  }
  if (tab.richPending) return false;
  tab.richPending = true;
  try {
    if (tab.kind !== 'carnet' && getSetting('askBeforeRich') !== false) {
      const isFile = !!tab.path;
      const ext = isFile ? extname(tab.path) || '.txt' : '.txt';
      const message = isFile
        ? t("« {name} » est un document en texte brut : la mise en forme (gras, titres, listes, groupes, blocs de code…) ne peut pas être stockée dans un fichier {ext}.\n\nSi vous continuez, le document sera enregistré au format Carnet (.carnet) lors du prochain enregistrement. Le fichier {ext} d'origine restera intact.", { name: tab.title, ext })
        : t('Ce document est en texte brut : la mise en forme (gras, titres, listes, groupes, blocs de code…) ne peut pas être stockée dans un fichier .txt.\n\nSi vous continuez, le document sera enregistré au format Carnet (.carnet).');
      const r = await confirmDialog({
        title: t('Activer la mise en forme ?'),
        message,
        confirmText: t('Activer la mise en forme'),
        secondaryText: t('Toujours activer'),
        cancelText: t('Annuler'),
      });
      if (r === 'cancel' || !r) {
        if (state.activeId === tab.id) focusTab(tab);
        return false;
      }
      if (r === 'secondary') setSetting('askBeforeRich', false);
    }
    if (!tab.editor || tab.editor.isDestroyed) return false;
    enableRich(tab);
    try { retry?.(); } catch (err) { console.error(err); }
    if (state.activeId === tab.id) focusTab(tab);
    return true;
  } finally {
    tab.richPending = false;
  }
}

export async function convertToPlain(tab) {
  if (!tab?.editor || tab.mode !== 'rich') return false;
  if (tab.kind === 'markdown') return showMarkdownSource(tab);
  const r = await confirmDialog({
    title: t('Convertir en texte brut ?'),
    message: t('Toute la mise en forme (titres, gras, listes, groupes, blocs de code, couleurs…) sera supprimée. Le texte et les liens sont conservés.\n\nVous pourrez annuler la conversion avec Ctrl+Z.'),
    confirmText: t('Convertir'),
    cancelText: t('Annuler'),
    danger: true,
  });
  if (r !== 'confirm') return false;
  const ed = tab.editor;
  const text = docToText(ed.state.doc);
  ed.commands.setContent(textToDocJSON(text), { emitUpdate: true });
  tab.mode = 'plain';
  ed.commands.setDocMode?.('plain');
  recomputeDirty(tab);
  emit('docinfo', tab);
  focusTab(tab);
  return true;
}

// ---------------------------------------------------------------------------------------------
// Encoding / line endings
// ---------------------------------------------------------------------------------------------

export function setEncoding(tab, encoding, bom) {
  if (!tab || (tab.encoding === encoding && tab.bom === !!bom)) return;
  tab.encoding = encoding;
  tab.bom = !!bom;
  tab.metaDirty = true;
  recomputeDirty(tab);
  emit('docinfo', tab);
}

export function setEol(tab, eol) {
  if (!tab || tab.eol === eol) return;
  tab.eol = eol;
  tab.metaDirty = true;
  recomputeDirty(tab);
  emit('docinfo', tab);
}

// ---------------------------------------------------------------------------------------------
// Saving / exporting
// ---------------------------------------------------------------------------------------------

export function tabText(tab) {
  if (tab.large) return tab.large.textarea.value;
  if (!tab.editor || tab.editor.isDestroyed) throw new Error(t("Le document n'est plus disponible."));
  return docToText(tab.editor.state.doc);
}

/** First meaningful line, sanitized, used as file name suggestion for untitled documents. */
function suggestedBaseName(tab) {
  if (tab.path) return basename(tab.path).replace(/\.[^.]+$/, '');
  const text = tab.large ? tab.large.textarea.value.slice(0, 500) : (tab.editor ? tab.editor.state.doc.textBetween(0, Math.min(tab.editor.state.doc.content.size, 2000), '\n', '\n') : '');
  const first = text.split('\n').map((l) => l.trim()).find(Boolean) || '';
  const clean = first.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50).trim().replace(/[. ]+$/, '');
  return clean || t(UNTITLED);
}

function defaultPathFor(tab, ext) {
  return tab.path ? withExt(tab.path, ext) : `${suggestedBaseName(tab)}${ext}`;
}

/** Export target suggestion: never the document's own file (exporting a .md/.txt tab to its own format). */
function exportDefaultPath(tab, ext) {
  const p = defaultPathFor(tab, ext);
  return tab.path && samePath(p, tab.path) ? withExt(tab.path, ` (export)${ext}`) : p;
}

/** 'carnet' | 'markdown' (formatted `.md`) | 'text' (written as it is): how the document is saved. */
export function saveFormat(tab) {
  if (tab.large) return 'text';
  if (tab.mode === 'rich') return tab.kind === 'markdown' ? 'markdown' : 'carnet';
  return tab.kind === 'carnet' ? 'carnet' : 'text';
}

// Characters Windows-1252 maps to bytes 0x80..0x9F (undefined slots round-trip as the C1 control), as in main.
const CP1252_HIGH = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f'
  + '\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178';
const NOT_CP1252 = new RegExp(`[^\\u0000-\\u007f\\u00a0-\\u00ff${CP1252_HIGH}]`, 'gu');

/** 'ok' | 'lossy' (write ANSI, unrepresentable characters replaced) | 'cancel' */
async function checkAnsi(tab, content) {
  NOT_CP1252.lastIndex = 0;
  if (tab.encoding !== 'latin1' || !NOT_CP1252.test(content)) return 'ok';
  const r = await confirmDialog({
    title: t('Caractères non pris en charge'),
    message: t("« {name} » contient des caractères qui ne peuvent pas être enregistrés avec l'encodage ANSI et seraient perdus.\n\nVoulez-vous enregistrer le fichier en UTF-8 ?", { name: displayTitle(tab) }),
    confirmText: t('Enregistrer en UTF-8'),
    secondaryText: t('Enregistrer en ANSI'),
    cancelText: t('Annuler'),
  });
  if (r === 'confirm') { tab.encoding = 'utf8'; tab.bom = false; emit('docinfo', tab); return 'ok'; }
  return r === 'secondary' ? 'lossy' : 'cancel';
}

/** True when `path` still holds the version the clean tab was loaded from / last saved to. */
async function unchangedOnDisk(tab, path) {
  let info = null;
  try { info = await bridge.pathInfo(path); } catch { return false; }
  if (!info?.exists || info.isDir) return false;
  return !info.mtimeMs || !tab.mtimeMs || info.mtimeMs <= tab.mtimeMs + 1;
}

/**
 * Asks before writing a `.md` file that cannot keep some of the formatting.
 * 'ok' | 'carnet' (save as .carnet instead) | 'cancel'
 */
async function checkMarkdown(tab) {
  const losses = newLosses(tab);
  if (!losses.length) return 'ok';
  if (state.activeId !== tab.id) activateTab(tab.id, { focus: false }); // « Enregistrer tout »
  const r = await confirmDialog({
    title: t('Enregistrer en Markdown ?'),
    message: `${t('« {name} » sera enregistré en .md, un format qui ne peut pas conserver :', { name: displayTitle(tab) })}\n${bullets(losses)}\n\n${t('Le texte est conservé. Le format Carnet (.carnet) garde toute la mise en forme.')}`,
    confirmText: t('Enregistrer en .md'),
    secondaryText: t('Enregistrer en .carnet'),
    cancelText: t('Annuler'),
  });
  if (r === 'confirm') { for (const l of losses) tab.mdLossesOk.add(l); return 'ok'; }
  return r === 'secondary' ? 'carnet' : 'cancel';
}

/** Saves the tab. Resolves true on success. */
export async function saveTab(tab = activeTab(), { saveAs = false } = {}) {
  if (!tab || tab.saving || !state.tabs.includes(tab)) return false;
  // A closed tab (editor destroyed) must never be written: its text would be empty.
  if (!tab.large && (!tab.editor || tab.editor.isDestroyed)) return false;
  tab.saving = true;
  try {
    let format = saveAs && !tab.large && tab.mode !== 'rich' ? 'text' : saveFormat(tab);
    let path = tab.path;
    let needsDialog = saveAs || !path || (format === 'carnet' && extname(path) !== '.carnet');
    if (format === 'markdown' && !needsDialog && tab.dirty) {
      const answer = await checkMarkdown(tab);
      if (answer === 'cancel') return false;
      if (answer === 'carnet') { format = 'carnet'; needsDialog = true; }
    }
    while (needsDialog) {
      needsDialog = false;
      let defaultPath;
      if (format === 'carnet') defaultPath = defaultPathFor(tab, '.carnet');
      else if (format === 'markdown') defaultPath = isMarkdownPath(tab.path) ? tab.path : defaultPathFor(tab, '.md');
      else if (tab.path && extname(tab.path) !== '.carnet') defaultPath = tab.path;
      else defaultPath = defaultPathFor(tab, '.txt');
      let chosen = null;
      try { chosen = await bridge.saveFileDialog({ defaultPath, kind: format, rich: true }); } catch (err) {
        toast(t('Enregistrement impossible : {error}', { error: err?.message || err }), { kind: 'error' });
        return false;
      }
      if (!chosen) return false;
      path = chosen;
      if (format !== 'text') { // .carnet or .md: the name chosen decides
        format = isMarkdownPath(path) ? 'markdown' : 'carnet';
        if (format === 'carnet' && extname(path) !== '.carnet') path = `${path}.carnet`;
      }
      if (format === 'text' && extname(path) === '.carnet' && !tab.large) format = 'carnet';
      const other = findTabByPath(path);
      if (other && other !== tab) {
        toast(t("« {name} » est déjà ouvert dans un autre onglet. Fermez-le avant de l'écraser.", { name: basename(path) }), { kind: 'error' });
        return false;
      }
      if (format === 'markdown') {
        const answer = await checkMarkdown(tab);
        if (answer === 'cancel') return false;
        if (answer === 'carnet') { format = 'carnet'; needsDialog = true; }
      }
    }
    if (samePath(path, tab.path) && !saveAs && !tab.dirty && !tab.missing && (await unchangedOnDisk(tab, path))) {
      // Clean document already on disk: nothing to write (keeps the file byte-identical, e.g. mixed line endings).
      return true;
    }
    if (!state.tabs.includes(tab) || (!tab.large && (!tab.editor || tab.editor.isDestroyed))) return false;

    // Snapshot: exactly what is written becomes the clean baseline (typing during the write stays dirty).
    const snap = tab.large ? { text: tab.large.textarea.value } : { doc: tab.editor.state.doc };
    let content;
    let opts;
    let meta = null;
    let memory = null;
    const now = new Date().toISOString();
    if (format === 'carnet') {
      meta = { created: tab.meta?.created || now, modified: now, app: APP_ID, ...(tab.spellLang ? { lang: tab.spellLang } : {}) };
      content = serializeCarnet(snap.doc.toJSON(), meta);
      opts = { encoding: 'utf8', bom: false, eol: 'lf' };
    } else {
      if (tab.large) content = snap.text;
      else if (format === 'markdown') ({ text: content, memory } = markdownOf(tab, snap.doc, dirname(path)));
      else content = docToText(snap.doc);
      const ansi = await checkAnsi(tab, content);
      if (ansi === 'cancel') return false;
      if (ansi === 'lossy') content = content.replace(NOT_CP1252, '?');
      opts = { encoding: tab.encoding, bom: tab.bom, eol: tab.eol };
    }

    let res;
    try { res = await bridge.saveFile({ path, content, ...opts }); } catch (err) { res = { ok: false, error: err?.message || String(err) }; }
    if (!res?.ok) {
      toast(t("Impossible d'enregistrer « {name} » : {error}", { name: basename(path), error: res?.error || t('erreur inconnue') }), { kind: 'error', timeout: 8000 });
      return false;
    }
    const finalPath = res.path || path;
    const renamed = !samePath(finalPath, tab.path);
    tab.path = finalPath;
    tab.title = basename(finalPath);
    tab.kind = format === 'carnet' ? 'carnet' : isMarkdownPath(finalPath) && !tab.large ? 'markdown' : 'text';
    tab.md = memory;
    tab.mdDisk = tab.kind === 'markdown' ? memory?.source ?? content : null; // (ANSI: `content` may hold « ? »)
    tab.mtimeMs = res.mtimeMs || Date.now();
    tab.missing = false;
    if (meta) tab.meta = meta;
    // What main actually wrote (it falls back to UTF-8 when the text does not fit in ANSI).
    if (typeof res.encoding === 'string' && res.encoding) {
      if (format !== 'carnet' && res.encoding !== opts.encoding) {
        toast(t('« {name} » a été enregistré en UTF-8 : certains caractères ne peuvent pas être représentés en ANSI.', { name: tab.title }), { kind: 'info', timeout: 8000 });
      }
      tab.encoding = res.encoding;
    }
    if (typeof res.bom === 'boolean') tab.bom = res.bom;
    if (tab.editor) tab.editor.view.dom.setAttribute('aria-label', displayTitle(tab));
    markSaved(tab, snap);
    addRecentFile(finalPath);
    emit('tab', tab);
    emit('docinfo', tab);
    if (renamed) emit('tabs');
    return true;
  } finally {
    tab.saving = false;
  }
}

export async function saveAll() {
  for (const t of [...state.tabs]) {
    if (!t.dirty || !state.tabs.includes(t)) continue;
    if (!t.path && state.activeId !== t.id) activateTab(t.id, { focus: false });
    if (!(await saveTab(t))) return false;
  }
  return true;
}

/** format: 'text' | 'markdown' */
export async function exportTab(tab, format) {
  if (!tab) return false;
  const isMd = format === 'markdown';
  const ext = isMd ? '.md' : '.txt';
  let content;
  try {
    content = isMd && tab.editor && (tab.kind !== 'markdown' || tab.mode === 'rich')
      ? writeMarkdownFile(tab.editor.state.doc, tab.md && markdownSourceFor(tab.md, tab.editor.schema)).text
      : tabText(tab);
  } catch (err) {
    toast(t('Exportation impossible : {error}', { error: err?.message || err }), { kind: 'error' });
    return false;
  }
  let path = null;
  try { path = await bridge.saveFileDialog({ defaultPath: exportDefaultPath(tab, ext), kind: isMd ? 'markdown' : 'text' }); } catch { path = null; }
  if (!path) return false;
  if (tab.path && samePath(path, tab.path)) {
    toast(t('Choisissez un autre nom : ce fichier est le document en cours.'), { kind: 'error' });
    return false;
  }
  const res = await bridge.saveFile({
    path, content, encoding: isMd ? 'utf8' : tab.encoding, bom: isMd ? false : tab.bom, eol: tab.eol,
  }).catch((err) => ({ ok: false, error: err?.message || String(err) }));
  if (!res?.ok) {
    toast(t('Exportation impossible : {error}', { error: res?.error || t('erreur inconnue') }), { kind: 'error' });
    return false;
  }
  const same = findTabByPath(res.path || path);
  if (same && same !== tab) toast(t("« {name} » est ouvert dans un autre onglet : rechargez-le pour voir l'export.", { name: basename(path) }), { kind: 'info' });
  else if (same === tab) tab.mtimeMs = res.mtimeMs || Date.now();
  toast(t('Exporté vers « {name} ».', { name: basename(res.path || path) }), { kind: 'info' });
  return true;
}

// ---------------------------------------------------------------------------------------------
// Reload / external changes
// ---------------------------------------------------------------------------------------------

/** Replaces the tab content with FileData (fresh undo history). */
export function replaceTabContent(tab, fd) {
  const isCarnet = tab.kind === 'carnet' || extname(fd.path) === '.carnet';
  let content = null;
  let markdown = null;
  if (isCarnet) {
    const parsed = parseCarnet(fd.content, getCarnetSchema());
    content = parsed.doc;
    tab.meta = parsed.meta || tab.meta;
    tab.spellLang = spellLangOf(tab.meta?.lang) || tab.spellLang;
    tab.mode = 'rich';
    tab.kind = 'carnet';
  } else if (!fd.tooLarge) {
    const md = isMarkdownPath(fd.path);
    const formatted = md && tab.mode === 'rich' ? formattedMarkdown(fd.content, fd.path) : null;
    content = formatted?.content ?? textToDocJSON(fd.content);
    markdown = formatted?.markdown ?? null;
    tab.mode = formatted ? 'rich' : 'plain';
    tab.kind = md ? 'markdown' : 'text';
    tab.mdDisk = md ? fd.content : null;
  } else tab.kind = 'text';
  tab.md = null;
  tab.encoding = isCarnet ? 'utf8' : (fd.encoding || tab.encoding);
  tab.bom = isCarnet ? false : !!fd.bom;
  tab.eol = fd.eol || tab.eol;
  tab.mtimeMs = fd.mtimeMs || Date.now();
  tab.missing = false;
  const oldEditor = tab.editor;
  const oldHost = tab.host;
  const wasHidden = oldHost?.hidden;
  if (content === null) {
    tab.editor = null;
    tab.large = null;
    mountLarge(tab, fd.content, oldHost);
  } else {
    tab.large = null;
    mountEditor(tab, content, oldHost);
    if (markdown) rememberMarkdown(tab, markdown);
  }
  try { oldEditor?.destroy(); } catch (err) { console.warn(err); }
  if (tab.host) tab.host.hidden = !!wasHidden;
  markSaved(tab);
  emit('docinfo', tab);
  emit('content', tab);
  if (state.activeId === tab.id) emit('active', tab);
}

export async function reloadTab(tab) {
  if (!tab?.path) return false;
  try {
    const fd = await bridge.readFile(tab.path);
    replaceTabContent(tab, fd);
    return true;
  } catch (err) {
    toast(t('Impossible de recharger « {name} » : {error}', { name: displayTitle(tab), error: err?.message || err }), { kind: 'error' });
    return false;
  }
}

/**
 * Recreates every TipTap editor (keeps content, clean baseline, selection and scroll).
 * Needed when a setting baked into the editor at creation changes (Markdown shortcuts).
 */
export function rebuildEditors() {
  for (const tab of state.tabs) {
    if (!tab.editor || tab.editor.isDestroyed) continue;
    const old = tab.editor;
    const json = old.getJSON();
    const savedJSON = tab.savedDoc ? tab.savedDoc.toJSON() : null;
    const { from, to } = old.state.selection;
    const oldHost = tab.host;
    const hidden = oldHost.hidden;
    const scroll = { top: oldHost.scrollTop, left: oldHost.scrollLeft };
    const hadFocus = oldHost.contains(document.activeElement);
    mountEditor(tab, json, oldHost);
    try { old.destroy(); } catch (err) { console.warn(err); }
    const ed = tab.editor;
    if (tab.mode === 'rich') ed.commands.setDocMode?.('rich');
    try { tab.savedDoc = savedJSON ? baselineFromJSON(ed, savedJSON) : null; } catch { tab.savedDoc = null; }
    try {
      const max = ed.state.doc.content.size;
      ed.commands.setTextSelection({ from: Math.min(from, max), to: Math.min(to, max) });
    } catch { /* selection out of range */ }
    tab.host.hidden = hidden;
    if (!hidden) { tab.host.scrollTop = scroll.top; tab.host.scrollLeft = scroll.left; }
    recomputeDirty(tab);
    if (hadFocus) focusTab(tab);
  }
  const a = activeTab();
  if (a) emit('active', a);
}

/**
 * Redraws every node view of `editor` (dividers, groups, code blocks, smart links, check lists…) so the texts
 * they build once (buttons, tooltips, placeholders) follow a language change. The document, its undo history
 * and the selection are untouched: the view's `nodeViews` prop gets new function identities, which makes
 * ProseMirror (EditorView.updateStateInner → changedNodeViews) rebuild its whole DOM tree from the same state.
 * In the same update the state is reconfigured with a copy of its plugin list (every plugin state — history,
 * collapsed sections… — is kept by EditorState.reconfigure): ProseMirror then recreates the plugin views
 * too, so the ones that decorate the DOM directly (divider.js puts `divider-hidden` on the top-level blocks
 * of collapsed sections) mark the new DOM instead of skipping an "unchanged" state.
 */
export function refreshNodeViews(editor) {
  if (!editor || editor.isDestroyed || !editor.view || editor.view.isDestroyed) return false;
  const view = editor.view;
  const host = view.dom.closest('.editor-host');
  const scroll = host ? { top: host.scrollTop, left: host.scrollLeft } : null;
  try {
    // New wrapper functions around the same node view constructors.
    const wrap = (map) => Object.fromEntries(Object.entries(map || {}).map(([k, fn]) => [k, (...a) => fn(...a)]));
    const em = editor.extensionManager;
    const nodeViews = em && em.nodeViews ? em.nodeViews : wrap(view.props.nodeViews);
    const markViews = em && em.markViews ? em.markViews : wrap(view.props.markViews);
    const state = view.state.reconfigure({ plugins: [...view.state.plugins] });
    view.setProps({ state, nodeViews, markViews });
  } catch (err) {
    console.error('[carnet] node view refresh failed', err);
    return false;
  }
  if (host && scroll && !host.hidden) { host.scrollTop = scroll.top; host.scrollLeft = scroll.left; }
  return true;
}

/** Language switch: re-labels every open document (node views, accessible names, large-file banners). */
export function refreshDocumentsLanguage() {
  for (const tab of state.tabs) {
    const label = displayTitle(tab);
    if (tab.editor && !tab.editor.isDestroyed) {
      refreshNodeViews(tab.editor);
      tab.editor.view.dom.setAttribute('aria-label', label);
    }
    if (tab.large) relabelLargeHost(tab.host, label);
  }
}

let checking = false;
/** Called when the window regains focus: detects files modified / removed by other programs. */
export async function checkDiskChanges() {
  if (checking) return;
  checking = true;
  try {
    for (const tab of [...state.tabs]) {
      if (!tab.path || !state.tabs.includes(tab) || tab.saving) continue;
      let info;
      try { info = await bridge.pathInfo(tab.path); } catch { continue; }
      if (!info) continue;
      if (!info.exists) {
        if (!tab.missing) {
          tab.missing = true;
          recomputeDirty(tab);
          toast(t('« {name} » a été supprimé ou déplacé. Enregistrez-le pour le conserver.', { name: displayTitle(tab) }), { kind: 'info', timeout: 8000 });
        }
        continue;
      }
      if (tab.missing) { tab.missing = false; recomputeDirty(tab); }
      if (!info.mtimeMs || !tab.mtimeMs || info.mtimeMs <= tab.mtimeMs + 1) continue;
      tab.mtimeMs = info.mtimeMs;
      if (tab.dirty) {
        tab.diskNewer = true; // undoing these changes does not give the file on disk back
        toast(t('« {name} » a été modifié par un autre programme. Vos modifications non enregistrées sont conservées.', { name: displayTitle(tab) }), { kind: 'info', timeout: 8000 });
        continue;
      }
      activateTab(tab.id, { focus: false });
      const r = await confirmDialog({
        title: t('Fichier modifié'),
        message: t('« {name} » a été modifié par un autre programme.\n\nVoulez-vous le recharger ?', { name: displayTitle(tab) }),
        confirmText: t('Recharger'),
        cancelText: t('Ignorer'),
      });
      if (r === 'confirm' && state.tabs.includes(tab)) await reloadTab(tab);
    }
  } finally {
    checking = false;
  }
}

// ---------------------------------------------------------------------------------------------
// Caret information for the status bar
// ---------------------------------------------------------------------------------------------

function leafText(node) {
  if (node.type.name === 'hardBreak') return '\n';
  if (node.type.name === 'smartLink') return node.attrs?.href || '';
  return '';
}

const countCache = new WeakMap();
const lineStartsCache = new WeakMap();

/** Line starts as "Atteindre la ligne" counts them (code blocks: one line per "\n"), cached per doc. */
function lineStartsOf(doc) {
  let starts = lineStartsCache.get(doc);
  if (!starts) { starts = getLineStarts(doc); lineStartsCache.set(doc, starts); }
  return starts;
}

/** { line, col, selected, total } for the active document. */
export function caretInfo(tab) {
  if (!tab) return null;
  if (tab.large) return largeCaretInfo(tab.large.textarea);
  const ed = tab.editor;
  if (!ed || ed.isDestroyed) return null;
  const { doc, selection } = ed.state;
  const head = Math.max(0, Math.min(selection.head, doc.content.size));
  const starts = lineStartsOf(doc);
  const line = lineNumberAt(doc, head, starts);
  const $head = selection.$head;
  // Column in the text as written to the file: smart links count as their full href.
  let col = 1;
  if ($head.parent.isTextblock) {
    const start = Math.max(starts[line - 1] ?? 0, $head.start());
    if (start <= head) col = doc.textBetween(start, head, '\n', leafText).length + 1;
  }
  let total = countCache.get(doc);
  if (total === undefined) {
    total = doc.textBetween(0, doc.content.size, '\n', leafText).length;
    countCache.set(doc, total);
  }
  // Selected table cells are one range each.
  const selected = selection.empty ? 0
    : selection.ranges.reduce((n, { $from, $to }) => n + ($from.sameParent($to)
      ? $from.parent.textBetween($from.parentOffset, $to.parentOffset, '\n', leafText) // not from the start of the document for each cell
      : doc.textBetween($from.pos, $to.pos, '\n', leafText)).length, 0);
  return { line: Math.max(1, line), col, selected, total };
}
