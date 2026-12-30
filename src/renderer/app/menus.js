// Menu bar ("Fichier", "Modifier", "Affichage") drawn as Fluent flyouts, plus the editor context menu.
import { showMenuAt, showContextMenu, closeContextMenu } from '../ui/contextMenu.js';
import { getSetting, setSetting } from './settings.js';
import { state, activeTab, getEditor } from './state.js';
import * as docs from './documents.js';
import { runCommand, docHasCollapsibles, selectionToText, ZOOM_MIN, ZOOM_MAX } from './commands.js';
import { basename, dirname, ic, tc } from './util.js';
import { bridge } from '../bridge.js';
import { toast } from '../ui/dialogs.js';
import { t, onLanguageChange } from '../i18n.js';
// Namespace imports: dividerContextItems / groupContextItems / spoilerContextItems / codeBlockContextItems may be
// absent from older versions of these modules.
import * as dividerExt from '../editor/ext/divider.js';
import * as groupExt from '../editor/ext/group.js';
import * as spoilerExt from '../editor/ext/spoiler.js';
import * as codeBlockExt from '../editor/ext/codeblock.js';
import { renumberContextItems } from '../editor/ext/renumber.js';
import { tableContextItems, convertToTableItems, keepCellSelection } from '../editor/ext/tableMenu.js';
import { spellErrorAt, spellLanguage, forgetWord } from '../editor/ext/spellcheck.js';
import { rankSuggestions } from '../editor/spellRank.js';
import { getLastHighlightColor } from '../editor/createEditor.js';
import { writingRange, TRANSLATE_TO } from './writing.js';
import { isDictating } from './dictation.js';

const cmd = (name, ...args) => () => runCommand(name, ...args);

const ico = (name) => ic(name, 16);

function selectionInfo() {
  const tab = activeTab();
  if (!tab) return { tab: null, hasSel: false, text: '' };
  if (tab.large) {
    const ta = tab.large.textarea;
    const text = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    return { tab, hasSel: !!text, text };
  }
  const ed = tab.editor;
  if (!ed) return { tab, hasSel: false, text: '' };
  return { tab, hasSel: !ed.state.selection.empty, text: selectionToText(ed) };
}

function can(ed, name) {
  try { return !!ed?.can()[name]?.(); } catch { return false; }
}

// ---- menu definitions -------------------------------------------------------------------------

/** « Traduire »: English and French first, the others by name. */
function languages() {
  const [first, second, ...others] = Object.entries(TRANSLATE_TO)
    .map(([target, name]) => ({ label: t(name), action: cmd('improve', 'translate', { target }) }));
  return [first, second, 'separator', ...others.sort((a, b) => a.label.localeCompare(b.label))];
}

function recentSubmenu() {
  const list = (getSetting('recentFiles') || []).filter(Boolean);
  if (!list.length) return [{ label: t('Aucun fichier récent'), disabled: true }];
  return [
    ...list.map((p) => {
      const dir = dirname(p);
      return { label: dir ? `${basename(p)} — ${dir}` : basename(p), icon: ico('file'), action: cmd('openRecent', p) };
    }),
    'separator',
    { label: t('Effacer la liste des fichiers récents'), action: () => setSetting('recentFiles', []) },
  ];
}

function fileMenu() {
  const tab = activeTab();
  const ed = getEditor();
  return [
    { label: t('Nouvel onglet'), icon: ico('newTab'), shortcut: 'Ctrl+T', action: cmd('newTab') },
    { label: t('Nouvelle fenêtre'), icon: ico('newWindow'), shortcut: 'Ctrl+N', action: cmd('newWindow') },
    { label: t('Ouvrir…'), icon: ico('open'), shortcut: 'Ctrl+O', action: cmd('open') },
    ...(getSetting('rememberRecent') ? [{ label: t('Fichiers récents'), icon: ico('history'), submenu: recentSubmenu() }] : []),
    'separator',
    { label: t('Enregistrer'), icon: ico('save'), shortcut: 'Ctrl+S', disabled: !tab, action: cmd('save') },
    { label: t('Enregistrer sous…'), icon: ico('saveAs'), shortcut: t('Ctrl+Maj+S'), disabled: !tab, action: cmd('saveAs') },
    // No "save all" glyph in the set: the floppy again (Office uses the same disk for both).
    { label: t('Enregistrer tout'), icon: ico('save'), shortcut: 'Ctrl+Alt+S', disabled: !state.tabs.some((x) => x.dirty), action: cmd('saveAll') },
    { label: t('Exporter'), icon: ico('exportFile'), disabled: !tab, submenu: [
      { label: t('Texte brut (.txt)…'), icon: ico('text'), action: cmd('exportText') },
      { label: t('Markdown (.md)…'), icon: ico('copyMarkdown'), disabled: !ed, action: cmd('exportMarkdown') },
    ] },
    { label: t('Convertir en texte brut'), icon: ico('convertToText'), disabled: !ed || tab?.mode !== 'rich' || tab.kind === 'markdown', action: cmd('convertToPlain') },
    'separator',
    { label: t('Imprimer…'), icon: ico('print'), shortcut: 'Ctrl+P', disabled: !tab, action: cmd('print') },
    'separator',
    { label: t("Fermer l'onglet"), icon: ico('closeTab'), shortcut: 'Ctrl+W', disabled: !tab, action: cmd('closeTab') },
    { label: t('Fermer la fenêtre'), icon: ico('closeWindow'), shortcut: t('Ctrl+Maj+W'), action: cmd('closeWindow') },
    { label: t('Quitter'), icon: ico('exit'), action: cmd('quit') },
  ];
}

// « Rechercher le suivant / précédent » (F3 / Maj+F3), « Atteindre… » (Ctrl+G) and « Heure/Date » (F5) are no
// longer listed: their shortcuts still work (shortcuts.js). The font lives in the settings page.
// « Copier en Markdown » is for formatted documents only (like the context menu): in a plain document the
// text has no formatting to convert, and escaping its * # _ would change what the user typed.
function editMenu() {
  const { tab, hasSel } = selectionInfo();
  const ed = getEditor();
  const large = !!tab?.large;
  const any = !!tab;
  return [
    // « Annuler » is also the dialogs' Cancel button: the Undo meaning has its own dictionary key.
    { label: tc('menu', 'Annuler'), icon: ico('undo'), shortcut: 'Ctrl+Z', disabled: !(large || can(ed, 'undo')), action: cmd('undo') },
    { label: t('Rétablir'), icon: ico('redo'), shortcut: 'Ctrl+Y', disabled: !(large || can(ed, 'redo')), action: cmd('redo') },
    'separator',
    { label: t('Couper'), icon: ico('cut'), shortcut: 'Ctrl+X', disabled: !hasSel, action: cmd('cut') },
    { label: t('Copier'), icon: ico('copy'), shortcut: 'Ctrl+C', disabled: !hasSel, action: cmd('copy') },
    { label: t('Copier en Markdown'), icon: ico('copyMarkdown'), disabled: !hasSel || large || !ed || tab?.mode !== 'rich', action: cmd('copyMarkdown') },
    { label: t('Coller'), icon: ico('paste'), shortcut: 'Ctrl+V', disabled: !any, action: cmd('paste') },
    { label: t('Coller en texte brut'), icon: ico('text'), shortcut: t('Ctrl+Maj+V'), disabled: !any, action: cmd('pastePlain') },
    { label: t('Coller en Markdown'), icon: ico('pasteMarkdown'), disabled: !ed, action: cmd('pasteMarkdown') },
    { label: t('Supprimer'), icon: ico('trash'), shortcut: t('Suppr'), disabled: !any, action: cmd('delete') },
    'separator',
    { label: t('Rechercher…'), icon: ico('search'), shortcut: 'Ctrl+F', disabled: !any, action: cmd('find') },
    { label: t('Remplacer…'), icon: ico('replace'), shortcut: 'Ctrl+H', disabled: !any, action: cmd('replace') },
    'separator',
    { label: t('Dictée'), icon: ico('mic'), shortcut: t('Ctrl+Maj+D'), checked: isDictating(), disabled: !any, action: cmd('dictate') },
    { label: t('Sélectionner tout'), icon: ico('selectAll'), shortcut: 'Ctrl+A', disabled: !any, action: cmd('selectAll') },
  ];
}

// Toggles keep their icon (drawn in a "pressed" square when on, contextMenu.js).
function viewMenu() {
  const tab = activeTab();
  const ed = getEditor();
  const sections = docHasCollapsibles(ed);
  const z = getSetting('zoom') || 100;
  return [
    { label: t('Zoom'), icon: ico('zoom'), submenu: [
      { label: t('Zoom avant'), icon: ico('zoomIn'), shortcut: t('Ctrl+Plus'), disabled: z >= ZOOM_MAX, action: cmd('zoomIn') },
      { label: t('Zoom arrière'), icon: ico('zoomOut'), shortcut: t('Ctrl+Moins'), disabled: z <= ZOOM_MIN, action: cmd('zoomOut') },
      { label: t('Restaurer le zoom par défaut'), shortcut: 'Ctrl+0', action: cmd('zoomReset') },
    ] },
    { label: t("Barre d'état"), icon: ico('statusBar'), checked: !!getSetting('statusBar'), action: cmd('toggleStatusBar') },
    { label: t('Retour automatique à la ligne'), icon: ico('wordWrap'), checked: !!getSetting('wordWrap'), action: cmd('toggleWordWrap') },
    { label: t('Plan du document'), icon: ico('outline'), shortcut: t('Ctrl+Maj+O'), checked: !!getSetting('outline'), action: cmd('toggleOutline') },
    { label: t('Afficher le contenu masqué'), icon: ico('eye'), checked: !!getSetting('showSpoilers'), action: cmd('toggleSpoilers') },
    ...(tab?.kind === 'markdown' ? [{ label: t('Source Markdown'), icon: ico('markdown'), checked: tab.mode !== 'rich', action: cmd('markdownSource') }] : []),
    'separator',
    { label: t('Réduire tout'), icon: ico('collapseAll'), disabled: !sections, action: cmd('collapseAll') },
    { label: t('Développer tout'), icon: ico('expandAll'), disabled: !sections, action: cmd('expandAll') },
  ];
}

// Labels are French source texts, translated when drawn (see renderLabels in createMenuBar).
const MENUS = [
  { id: 'file', label: 'Fichier', key: 'f', build: fileMenu },
  { id: 'edit', label: 'Modifier', key: 'e', build: editMenu },
  { id: 'view', label: 'Affichage', key: 'v', build: viewMenu },
];

// ---- menu bar ---------------------------------------------------------------------------------

export function createMenuBar(container) {
  container.setAttribute('role', 'menubar');
  container.setAttribute('aria-label', t('Menu principal'));
  const buttons = MENUS.map((m, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'menubar-item';
    b.setAttribute('role', 'menuitem');
    b.setAttribute('aria-haspopup', 'menu');
    b.setAttribute('aria-expanded', 'false');
    b.setAttribute('aria-keyshortcuts', `Alt+${m.key.toUpperCase()}`);
    b.tabIndex = i === 0 ? 0 : -1;
    b.textContent = t(m.label);
    container.appendChild(b);
    return b;
  });
  onLanguageChange(() => {
    container.setAttribute('aria-label', t('Menu principal'));
    buttons.forEach((b, i) => { b.textContent = t(MENUS[i].label); });
  });

  let current = null;
  let pressedOpen = null;

  function setCurrent(i) {
    current = i;
    buttons.forEach((b, k) => {
      b.classList.toggle('open', k === i);
      b.setAttribute('aria-expanded', String(k === i));
    });
  }

  function open(i) {
    const n = MENUS.length;
    const idx = ((i % n) + n) % n;
    let items;
    try { items = MENUS[idx].build(); } catch (err) { console.error(err); return; }
    showMenuAt(buttons[idx], items);
    setCurrent(idx);
  }

  // Detect when the flyout closes (outside click, Esc, action).
  new MutationObserver(() => {
    if (current !== null && !document.querySelector('.ctx-menu')) {
      setCurrent(null);
      const ae = document.activeElement;
      if ((!ae || ae === document.body) && !state.settingsOpen) docs.focusTab();
    }
  }).observe(document.body, { childList: true });

  // Runs before the flyout's own outside-click handler (window capture precedes document capture).
  window.addEventListener('pointerdown', (e) => {
    const k = buttons.indexOf(e.target.closest?.('.menubar-item'));
    pressedOpen = k >= 0 && current === k ? k : null;
  }, true);

  buttons.forEach((b, i) => {
    b.addEventListener('click', () => {
      if (pressedOpen === i) { pressedOpen = null; return; }
      open(i);
    });
    b.addEventListener('mouseenter', () => {
      if (current !== null && current !== i && document.querySelector('.ctx-menu')) open(i);
    });
    b.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const k = (i + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
        buttons.forEach((x, j) => { x.tabIndex = j === k ? 0 : -1; });
        buttons[k].focus();
      } else if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open(i);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        docs.focusTab();
      }
    });
  });

  // Left / Right inside an open top-level flyout switch to the neighbouring menu.
  window.addEventListener('keydown', (e) => {
    if (current === null) return;
    const menus = document.querySelectorAll('.ctx-menu');
    if (menus.length !== 1) return;
    if (e.key === 'ArrowLeft' || (e.key === 'ArrowRight' && !document.activeElement?.dataset?.submenu)) {
      e.preventDefault();
      e.stopPropagation();
      open(current + (e.key === 'ArrowRight' ? 1 : -1));
    }
  }, true);

  return {
    /** Alt+letter. Returns true when a menu matched. */
    openByKey(letter) {
      const i = MENUS.findIndex((m) => m.key === String(letter).toLowerCase());
      if (i < 0) return false;
      open(i);
      return true;
    },
    open,
    focus() { buttons[0].focus(); },
    isOpen: () => current !== null,
    close() { closeContextMenu(); },
  };
}

// ---- editor context menu ----------------------------------------------------------------------

function truncate(s, n = 24) {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

// ---- spelling suggestions -----------------------------------------------------------------------

const MAX_SUGGESTIONS = 5;
const SUGGEST_WAIT_MS = 1500;

/** Lets ProseMirror read the DOM selection the browser has just set (caret moved by the right-click). */
function syncSelectionFromDom(ed) {
  try { if (ed && !ed.isDestroyed && ed.view.hasFocus()) ed.view.domObserver.flush(); } catch { /* internal API */ }
}

function replaceMisspelled(ed, spell, replacement) {
  if (!ed || ed.isDestroyed) return;
  const size = ed.state.doc.content.size;
  if (spell.to <= size && ed.state.doc.textBetween(spell.from, spell.to, '\n', ' ') === spell.word) {
    // A real transaction: undoable, keeps the marks of the word, works in plain and rich mode.
    const tr = ed.state.tr.insertText(replacement, spell.from, spell.to);
    ed.view.dispatch(tr.scrollIntoView());
  }
  ed.commands.focus();
}

async function addToDictionary(ed, word) {
  let ok = false;
  try { ok = await bridge.addToDictionary?.(word); } catch { ok = false; }
  if (ok) forgetWord();
  else toast(t("Impossible d'ajouter « {word} » au dictionnaire.", { word }), { kind: 'error' });
  if (ed && !ed.isDestroyed) ed.commands.focus();
}

/** @param spell { from, to, word, suggestions } or null */
function spellItems(ed, spell) {
  if (!ed || !spell) return [];
  const items = spell.suggestions.length
    ? spell.suggestions.map((s) => ({ label: s, strong: true, action: () => replaceMisspelled(ed, spell, s) }))
    : [{ label: t('Aucune suggestion'), disabled: true }];
  items.push(
    { label: t('Ajouter au dictionnaire'), icon: ico('dictionaryAdd'), action: () => { addToDictionary(ed, spell.word); } },
    'separator',
  );
  return items;
}

/** The marked word at `pos` with its ranked corrections, or null. */
async function spellAt(ed, pos) {
  const hit = spellErrorAt(ed, pos);
  if (!hit) return null;
  const lang = spellLanguage(ed.storage.spellCheck);
  let list = [];
  try {
    list = await Promise.race([bridge.spellSuggest?.(lang, hit.word), new Promise((r) => { setTimeout(r, SUGGEST_WAIT_MS, []); })]);
  } catch { list = []; }
  return { ...hit, suggestions: rankSuggestions(hit.word, Array.isArray(list) ? list : [], lang, MAX_SUGGESTIONS) };
}

/**
 * Items contributed by an extension (dividers, groups, spoilers): fn(editor, targetEl, coords) → items[].
 * Never lets a failing or missing provider break the menu.
 */
function extItems(fn, ed, ctx) {
  if (typeof fn !== 'function' || !ed || ed.isDestroyed || !ctx) return [];
  try {
    const out = fn(ed, ctx.target || null, { x: ctx.x, y: ctx.y });
    return Array.isArray(out) ? out.filter(Boolean) : [];
  } catch (err) {
    console.error(err);
    return [];
  }
}

/** Appends `block` preceded by a separator (none at the very top, never two in a row). */
function pushBlock(items, block) {
  if (!block.length) return;
  const last = items[items.length - 1];
  if (items.length && last !== 'separator') items.push('separator');
  items.push(...block);
}

// Height of a flyout row / separator / frame (base.css .ctx-item, .ctx-sep, .ctx-menu).
const ROW_PX = 32;
const SEP_PX = 9;
const FRAME_PX = 10;
const menuHeight = (items) => items.reduce((h, it) => h + (it === 'separator' ? SEP_PX : ROW_PX), FRAME_PX);

/** A whole block as one entry with a submenu ([] stays []). */
const folded = (label, iconName, block) => (block.length ? [{ label, icon: ico(iconName), submenu: block }] : []);

/**
 * Items of the document context menu. In a table cell the table's own block takes most of the room: the code block,
 * the group and the formatting are then submenus, and so is the table block when the window is too low for the rest.
 * @param spell misspelled word under the pointer, from spellAt() (or null)
 * @param ctx   { target, x, y } of the contextmenu event (divider / group items need the clicked element;
 *              target null = menu opened from the keyboard: they then use the selection)
 */
export function editorContextItems(spell = null, ctx = null) {
  const { tab, hasSel, text } = selectionInfo();
  if (!tab) return [];
  const ed = tab.editor && !tab.editor.isDestroyed ? tab.editor : null;
  const items = [...spellItems(ed, spell)];

  // Clipboard.
  const clip = [
    { label: t('Couper'), icon: ico('cut'), shortcut: 'Ctrl+X', disabled: !hasSel, action: cmd('cut') },
    { label: t('Copier'), icon: ico('copy'), shortcut: 'Ctrl+C', disabled: !hasSel, action: cmd('copy') },
  ];
  if (ed && hasSel && tab.mode === 'rich') {
    clip.push({ label: t('Copier en Markdown'), icon: ico('copyMarkdown'), action: cmd('copyMarkdown') });
  }
  clip.push(
    { label: t('Coller'), icon: ico('paste'), shortcut: 'Ctrl+V', action: cmd('paste') },
    { label: t('Sélectionner tout'), icon: ico('selectAll'), shortcut: 'Ctrl+A', action: cmd('selectAll') },
  );
  items.push(...clip);

  // « Corriger » / « Reformuler » / « Traduire »: the selection, else the paragraph.
  const range = writingRange(ed);
  if (range) {
    pushBlock(items, [
      { label: range.selected ? t('Corriger') : t('Corriger le paragraphe'), icon: ico('spellcheck'), action: cmd('improve', 'correct') },
      { label: range.selected ? t('Reformuler') : t('Reformuler le paragraphe'), icon: ico('rephrase'), action: cmd('improve', 'rephrase') },
      { label: range.selected ? t('Traduire') : t('Traduire le paragraphe'), icon: ico('translate'), submenu: languages() },
    ]);
  }

  if (ed) pushBlock(items, [...extItems(renumberContextItems, ed, ctx), ...extItems(convertToTableItems, ed, ctx)]);

  const table = ed && ctx ? extItems(tableContextItems, ed, ctx) : [];
  const inTable = table.length > 0;

  // Structure: the code block / table / divider / group under the pointer, innermost first (each provider returns []
  // when not applicable).
  let onDivider = false;
  let tableAt = -1;
  const around = []; // in a table: the submenus of the other blocks
  if (ed && ctx) {
    const code = extItems(codeBlockExt.codeBlockContextItems, ed, ctx);
    const group = extItems(groupExt.groupContextItems, ed, ctx);
    if (inTable) {
      pushBlock(items, table);
      tableAt = items.length - table.length;
      around.push(...folded(t('Bloc de code'), 'codeBlock', code), ...folded(t('Groupe'), 'group', group));
    } else {
      pushBlock(items, code);
      const dividerBlock = extItems(dividerExt.dividerContextItems, ed, ctx);
      onDivider = dividerBlock.length > 0;
      pushBlock(items, dividerBlock);
      pushBlock(items, group);
    }
  }

  // The spoiler under the pointer (or holding the selection): « Masquer » / « Révéler » / « Retirer le masquage »,
  // just above the formatting block. Not on a divider (its title takes no marks).
  const spoiler = ed && ctx && !onDivider ? extItems(spoilerExt.spoilerContextItems, ed, ctx) : [];
  if (!inTable) pushBlock(items, spoiler);

  // Formatting (not on a divider: its title takes no marks).
  if (ed && !onDivider) {
    const run = (fn) => () => { try { fn(ed.chain().focus()).run(); } catch (err) { console.error(err); } };
    const active = (name, attrs) => { try { return !!ed.isActive(name, attrs); } catch { return false; } };
    // Plain documents: allowed (PlainGuard then offers the rich conversion). Rich: disabled where marks can't go
    // (divider titles, code blocks).
    const possible = (fn) => {
      if (tab.mode !== 'rich') return true;
      try { return !!fn(ed.can().chain()).run(); } catch { return true; }
    };
    const fmt = [
      { label: t('Gras'), icon: ico('bold'), shortcut: 'Ctrl+B', checked: active('bold'), disabled: !possible((c) => c.toggleBold()), action: run((c) => c.toggleBold()) },
      { label: t('Italique'), icon: ico('italic'), shortcut: 'Ctrl+I', checked: active('italic'), disabled: !possible((c) => c.toggleItalic()), action: run((c) => c.toggleItalic()) },
    ];
    if (ed.commands.toggleSpoiler) {
      fmt.push({ label: t('Masqué'), icon: ico('spoiler'), checked: active('spoiler'), disabled: !possible((c) => c.toggleSpoiler()), action: run((c) => c.toggleSpoiler()) });
    }
    if (ed.commands.toggleHighlight || ed.commands.setHighlight) {
      const on = active('highlight');
      const color = getLastHighlightColor(); // same color as Ctrl+Maj+H and the toolbar's main button
      fmt.push({
        label: t('Surligner'),
        icon: ico('highlight'),
        shortcut: t('Ctrl+Maj+H'),
        checked: on,
        disabled: !on && !possible((c) => c.setHighlight({ color })),
        action: run((c) => (on ? c.unsetHighlight() : c.setHighlight({ color }))),
      });
    }
    if (inTable) {
      const format = [...spoiler];
      pushBlock(format, fmt);
      around.push(...folded(t('Mise en forme'), 'textFormat', format));
    } else pushBlock(items, fmt);
  }
  pushBlock(items, around);

  if (hasSel && text.trim()) {
    const term = text.split('\n').find((s) => s.trim()).slice(0, 200);
    pushBlock(items, [{ label: t('Rechercher « {text} »', { text: truncate(term) }), icon: ico('search'), action: cmd('find', term) }]);
  }
  if (inTable && menuHeight(items) > window.innerHeight - 8) items.splice(tableAt, table.length, ...folded(t('Tableau'), 'table', table));
  return items;
}

/** Right-click on the document area (smart links / code headers stop propagation themselves). */
export function installEditorContextMenu(editorsEl) {
  let seq = 0;
  editorsEl.addEventListener('mousedown', (e) => keepCellSelection(activeTab()?.editor, e), true);
  const show = (x, y, spell, target) => {
    // Suggestions are drawn in bold (item.strong), like Word / Notepad.
    const items = editorContextItems(spell, { target, x, y });
    if (items.length) showContextMenu(x, y, items);
  };
  editorsEl.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) return;
    const inDoc = e.target.closest('.carnet-doc, .large-textarea');
    if (!inDoc) return;
    const x = e.clientX;
    const y = e.clientY;
    // Context-menu key / Maj+F10 report button 0: the providers then look at the selection, not the target.
    const target = e.button === 2 ? e.target : null;
    const id = ++seq;
    e.preventDefault();
    const ed = activeTab()?.editor;
    if (!ed || ed.isDestroyed) { show(x, y, null, target); return; }
    // The right-click has moved the caret: let the menu see that selection.
    syncSelectionFromDom(ed);
    let pos = null;
    try { pos = target ? ed.view.posAtCoords({ left: x, top: y })?.pos ?? null : ed.state.selection.head; } catch { pos = null; }
    // The word itself must be under the pointer, not the empty space after the line.
    if (target && !target.closest?.('.spell-error')) pos = null;
    spellAt(ed, pos).then((spell) => { if (id === seq) show(x, y, spell, target); });
  });
}
