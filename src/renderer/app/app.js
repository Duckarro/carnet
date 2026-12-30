// App shell bootstrap: wires the DOM of index.html, settings, documents, menus, toolbar, outline,
// find bar, status bar, session, drag & drop and window integration.
import { bridge } from '../bridge.js';
import { createToolbar } from '../ui/toolbar.js';
import { createOutline } from '../ui/outline.js';
import { toast } from '../ui/dialogs.js';
import { createFindBar } from './findbar.js';
import { loadSettings, getSettings, setSetting, onSettingsChange } from './settings.js';
import { state, services, on, activeTab, getEditor } from './state.js';
import * as docs from './documents.js';
import { initTheme, applyTheme, applyEditorVars } from './theme.js';
import { createTabStrip } from './tabs.js';
import { createMenuBar, installEditorContextMenu } from './menus.js';
import { createStatusBar } from './statusbar.js';
import { createSettingsView } from './settingsView.js';
import { initCustomIcons } from './customIcons.js';
import { installShortcuts } from './shortcuts.js';
import { installAccentKeys } from './accents.js';
import { runCommand } from './commands.js';
import { createUpdateButton } from './updates.js';
import { showChangelog } from './changelog.js';
import { setupLargePrint } from './largeFile.js';
import { initPacks } from './packs.js';
import { initDictation, onDictating } from './dictation.js';
import { initWriting, stopWriting } from './writing.js';
import { setSpellOptions } from '../editor/ext/spellcheck.js';
import { setDocumentOpener } from '../editor/ext/smartlink.js';
import {
  watchSession, restoreSession, requestWindowClose, closeWindowWhenEmpty, saveSessionNow,
} from './session.js';
import { ic, rafThrottle, debounce, basename } from './util.js';
import { t, setLanguage, setTitleCase, getLanguage, onLanguageChange } from '../i18n.js';
import { IS_MAC } from '../platform.js';

const $ = (id) => document.getElementById(id);

function safeCreate(name, fn) {
  try {
    return fn() || null;
  } catch (err) {
    console.error(`[carnet] ${name} failed to initialise`, err);
    return null;
  }
}

/** UI language: <html lang>, every onLanguageChange listener, and main (native dialogs / menus). */
function applyLanguage(lang) {
  setLanguage(lang);
  try { bridge.setLanguage?.(getLanguage()); } catch (err) { console.warn(err); }
}

export async function startApp() {
  const root = document.documentElement;
  if (bridge.isElectron) root.classList.add('electron');
  root.classList.toggle('mac', IS_MAC);
  // First keydown listener of the window: the accent dead keys (Ctrl+' then e → é…) win over every shortcut.
  installAccentKeys();

  await loadSettings();
  initCustomIcons();
  // Before any UI is built: every module reads its texts through t() from here on.
  setTitleCase(getSettings().titleCase);
  applyLanguage(getSettings().language);
  await initTheme();
  setupLargePrint();

  const appEl = $('app');
  const editorsEl = $('editors');
  const outlineEl = $('outline');
  const toolbarEl = $('toolbar');
  const statusEl = $('statusbar');

  docs.initDocuments({ editorsElement: editorsEl });

  // ---- UI refresh (toolbar / outline), rAF-throttled -------------------------------------------
  const updateUi = () => {
    const ed = state.settingsOpen ? null : getEditor();
    toolbarEl.classList.toggle('is-disabled', !ed);
    try {
      if (services.toolbar?.setEnabled) services.toolbar.setEnabled(!!ed);
      else toolbarEl.toggleAttribute('inert', !ed);
      services.toolbar?.update?.(ed);
    } catch (err) { console.error(err); }
    if (getSettings().outline) {
      try { services.outline?.update?.(ed); } catch (err) { console.error(err); }
    }
  };
  const scheduleUi = rafThrottle(updateUi);

  // ---- chrome ---------------------------------------------------------------------------------
  services.tabstrip = createTabStrip($('tabstrip'));
  services.menus = createMenuBar($('menubar'));

  const end = $('menurow-end');
  end.innerHTML = `<button type="button" class="menurow-btn mic-btn" aria-pressed="false">${ic('mic', 16)}</button>`
    + `<button type="button" class="menurow-btn settings-btn" aria-keyshortcuts="Control+Shift+,">${ic('settings', 16)}</button>`;
  const labelSettingsButton = () => {
    const btn = end.querySelector('.settings-btn');
    btn.title = t('Paramètres (Ctrl+Maj+,)');
    btn.setAttribute('aria-label', t('Paramètres'));
    const mic = end.querySelector('.mic-btn');
    mic.title = t('Dictée (Ctrl+Maj+D)');
    mic.setAttribute('aria-label', t('Dictée'));
  };
  labelSettingsButton();
  createUpdateButton(end, end.querySelector('.mic-btn'), { showChangelog });
  end.querySelector('.settings-btn').addEventListener('click', () => {
    if (state.settingsOpen) runCommand('closeSettings'); else runCommand('openSettings');
  });

  const micBtn = end.querySelector('.mic-btn');
  micBtn.addEventListener('mousedown', (e) => e.preventDefault()); // the caret stays where the text goes
  micBtn.addEventListener('click', () => runCommand('dictate'));
  onDictating((on) => { micBtn.classList.toggle('listening', on); micBtn.setAttribute('aria-pressed', String(on)); });
  initPacks();
  initDictation();
  initWriting();
  services.stopWriting = stopWriting;

  services.toolbar = safeCreate('toolbar', () => createToolbar(toolbarEl, {
    getEditor,
    // Pure notification after each toolbar action: just refresh the dependent UI.
    onCommand: () => scheduleUi(),
  }));
  services.outline = safeCreate('outline', () => createOutline(outlineEl, { getEditor }));
  // The outline's own close button hides the panel: keep the setting in sync.
  outlineEl.addEventListener('outline-close', () => setSetting('outline', false));
  services.findbar = safeCreate('findbar', () => createFindBar($('findbar'), { getEditor }));
  services.statusbar = createStatusBar(statusEl);
  services.settingsView = createSettingsView(appEl);

  installEditorContextMenu(editorsEl);
  installShortcuts();
  installDragAndDrop();

  // ---- window title ---------------------------------------------------------------------------
  let lastTitle = '';
  const updateTitle = () => {
    const tab = activeTab();
    const title = tab ? `${tab.dirty ? '*' : ''}${docs.displayTitle(tab)} - Carnet` : 'Carnet';
    if (title !== lastTitle) {
      lastTitle = title;
      document.title = title;
      try { bridge.setTitle(title); } catch { /* ignore */ }
    }
  };

  // ---- state wiring ---------------------------------------------------------------------------
  on('active', (tab) => {
    updateTitle();
    scheduleUi();
    const fb = services.findbar;
    if (fb) {
      if (tab?.large && fb.isOpen?.()) fb.close?.({ focus: false });
      else try { fb.refresh?.(); } catch (err) { console.error(err); }
    }
  });
  on('tab', (tab) => {
    if (tab.id === state.activeId) updateTitle();
    const label = docs.displayTitle(tab);
    if (tab.editor && !tab.editor.isDestroyed) tab.editor.view.dom.setAttribute('aria-label', label);
    if (tab.large) tab.large.textarea.setAttribute('aria-label', label);
  });
  on('content', (tab) => { if (tab?.id === state.activeId) scheduleUi(); });
  on('docinfo', (tab) => { if (tab?.id === state.activeId) scheduleUi(); });
  on('tabs', updateTitle);
  on('view', () => {
    scheduleUi();
    $('menurow-end').querySelector('.settings-btn').classList.toggle('active', state.settingsOpen);
  });
  on('empty', () => {
    if (bridge.isElectron) closeWindowWhenEmpty();
    else docs.newTab();
  });

  // ---- settings → DOM -------------------------------------------------------------------------
  const applySettings = (s, changed) => {
    const all = !changed;
    const has = (k) => all || k in changed;
    if (has('theme')) applyTheme();
    if (has('fontFamily') || has('fontSize') || has('zoom')) { applyEditorVars(); services.statusbar?.update(); }
    if (has('wordWrap')) {
      editorsEl.classList.toggle('nowrap', !s.wordWrap);
      for (const t of state.tabs) if (t.large) t.large.textarea.wrap = s.wordWrap ? 'soft' : 'off';
    }
    if (has('showSpoilers')) editorsEl.classList.toggle('show-spoilers', !!s.showSpoilers);
    if (has('statusBar')) services.statusbar?.setVisible(s.statusBar !== false);
    if (has('outline')) {
      if (services.outline?.setVisible) services.outline.setVisible(!!s.outline);
      else outlineEl.hidden = !s.outline;
      scheduleUi();
    }
    if (!all && has('markdownShortcuts')) docs.rebuildEditors();
    if (!all && has('spellcheck')) for (const t of state.tabs) setSpellOptions(t.editor, { enabled: !!s.spellcheck });
    if (!all && has('restoreSession')) saveSessionNow();
    if (!all && has('titleCase')) setTitleCase(s.titleCase);
    if (!all && has('language')) applyLanguage(s.language);
  };
  applySettings(getSettings(), null);
  onSettingsChange(applySettings);

  // ---- language switch: everything visible follows at once (nothing is reloaded) ---------------
  // Menus, tabs, status bar, settings page, find bar, toolbar and outline subscribe to onLanguageChange
  // themselves; here: the shell's own texts and the open documents (node views redrawn, history kept).
  onLanguageChange(() => {
    labelSettingsButton();
    lastTitle = '';
    updateTitle();
    docs.refreshDocumentsLanguage();
    for (const tab of state.tabs) setSpellOptions(tab.editor, { fallback: getLanguage() });
    services.statusbar?.update();
    scheduleUi();
  });

  // ---- window integration ---------------------------------------------------------------------
  bridge.onCloseRequested?.(() => { requestWindowClose(); });
  const onRegainFocus = debounce(() => docs.checkDiskChanges(), 300);
  window.addEventListener('focus', onRegainFocus);
  window.addEventListener('beforeunload', () => { saveSessionNow(); });

  bridge.onMenuCommand?.((payload) => {
    const raw = typeof payload === 'string' ? payload : payload?.command;
    if (!raw) return;
    const aliases = { 'open-file': 'open', 'save-file': 'save', 'save-as': 'saveAs', 'new-tab': 'newTab', 'new-window': 'newWindow' };
    const name = aliases[raw] || raw.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    runCommand(name, ...(Array.isArray(payload?.args) ? payload.args : []));
  });

  // ---- documents: session, command line, second instance --------------------------------------
  watchSession();
  try { await restoreSession(); } catch (err) { console.error('[carnet] session restore failed', err); }

  let initial = [];
  try { initial = (await bridge.getInitialFiles()) || []; } catch (err) { console.warn(err); }
  setDocumentOpener(docs.openLinkedDocument);
  if (initial.length) docs.openFiles(initial);
  if (!state.tabs.length) docs.newTab();
  if (!state.activeId && state.tabs.length) docs.activateTab(state.tabs[0].id);

  bridge.onOpenFiles?.((list) => {
    if (state.settingsOpen) services.settingsView?.close();
    docs.openFiles(list || []);
  });

  updateTitle();
  updateUi();
  services.statusbar?.update();
}

// ---------------------------------------------------------------------------------------------
// Drag & drop of files onto the window (outside the ProseMirror document, which is handled by E)
// ---------------------------------------------------------------------------------------------

function hasFiles(e) {
  const types = e.dataTransfer?.types;
  return !!types && [...types].includes('Files');
}

async function fileDataFromBrowserFile(file) {
  const content = (await file.text()).replace(/\r\n?/g, '\n');
  const lower = file.name.toLowerCase();
  return {
    path: `C:\\Mock\\${file.name}`, name: file.name, content, encoding: 'utf8', bom: false, eol: 'crlf',
    size: file.size, mtimeMs: file.lastModified, kind: lower.endsWith('.carnet') ? 'carnet' : 'text',
    tooLarge: file.size > 3 * 1024 * 1024,
  };
}

function installDragAndDrop() {
  let dragDepth = 0;
  const setHint = (v) => document.getElementById('app')?.classList.toggle('drop-target', v);

  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    dragDepth += 1;
    if (!e.target.closest?.('.carnet-doc')) setHint(true);
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) setHint(false);
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    setHint(!e.target.closest?.('.carnet-doc'));
  });
  // Bubble phase: the ProseMirror drop handler (smart links) runs first and prevents default when it
  // inserts links; anything else dropped on the window opens as tabs.
  window.addEventListener('drop', async (e) => {
    dragDepth = 0;
    setHint(false);
    if (!hasFiles(e)) {
      if (!e.target.closest?.('.ProseMirror, textarea, input')) e.preventDefault();
      return;
    }
    if (e.defaultPrevented) return;
    e.preventDefault();
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    if (state.settingsOpen) services.settingsView?.close();
    if (!bridge.isElectron) {
      const list = await Promise.all(files.map((f) => fileDataFromBrowserFile(f).catch(() => null)));
      docs.openFiles(list.filter(Boolean));
      return;
    }
    const paths = files.map((f) => bridge.getPathForFile(f)).filter(Boolean);
    if (!paths.length) {
      toast(t('Impossible de déterminer le chemin du fichier déposé.'), { kind: 'error' });
      return;
    }
    for (const p of paths) {
      let info = null;
      try { info = await bridge.pathInfo(p); } catch { info = null; }
      if (info?.isDir) { toast(t('« {name} » est un dossier et ne peut pas être ouvert.', { name: basename(p) }), { kind: 'info' }); continue; }
      await docs.openPath(p);
    }
  });
}
