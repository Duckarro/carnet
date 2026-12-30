// Formatting toolbar — lives in the menu row, Windows 11 Notepad style.
//
// createToolbar(container, { getEditor, onCommand })
//   → { update(editor), setEnabled(bool), layout(), destroy(), openLinkDialog(), openFileLinkPicker(), openDividerDialog(), openTablePicker() }
//   - getEditor(): current TipTap editor or null (large-file mode)
//   - onCommand(id, { command, args, ok }): optional notification after every toolbar action
//
// Layout (v2): labeled, grouped controls instead of a long row of bare icons.
//   [Style ▾] | [G] [I] [S] [B] [Surligner|▾] | [Alignement ▾] [Mise en forme ▾] [Listes ▾] | [Insérer ▾]
// Dropdown buttons show icon + text label + chevron; their menus show icon + label + shortcut.
// Responsive: when the row gets narrow, the dropdown labels are hidden first (icon + tooltip stay),
// then whole groups move (from the right) into a "…" overflow menu.
//
// Every formatting action goes through the editor (chain().focus().<cmd>().run()); in plain mode the
// PlainGuard extension intercepts it and asks the user to convert the document — no special case here.

import { icon } from './icons.js';
import { showMenuAt, closeContextMenu } from './contextMenu.js';
import * as dialogs from './dialogs.js';
import { bridge } from '../bridge.js';
// Optional shortcut constants exported by the block/mark extensions (namespace imports: absent → no shortcut shown).
import * as spoilerExt from '../editor/ext/spoiler.js';
import * as subtextExt from '../editor/ext/subtext.js';
import * as dividerExt from '../editor/ext/divider.js';
import * as groupExt from '../editor/ext/group.js';
import * as editorModule from '../editor/createEditor.js';
import { t, onLanguageChange, hasCapitals } from '../i18n.js';
import { pickColor, getRecentColors } from './colorPicker.js';
import { createTablePicker } from './tablePicker.js';
import { TABLE_LIMITS, tableInfo } from '../editor/ext/table.js';
import { markActive } from '../editor/ext/tableSelection.js';
import { tableContextItems } from '../editor/ext/tableMenu.js'; // used at run time only (import cycle)
import { IS_MAC, IS_POSIX, platformKeys } from '../platform.js';

// UI language: every label below is French source text, translated with t() when it is shown (never cached),
// and createToolbar re-applies its texts on onLanguageChange.

/**
 * Named highlight colors offered by the toolbar (labels: French source, translated when shown). Below them,
 * like the divider's color submenu, a « Personnalisée… » entry opens the color picker (pickColor → '#rrggbb').
 */
export const HIGHLIGHT_PALETTE = Object.freeze([
  { id: 'yellow', label: 'Jaune' },
  { id: 'green', label: 'Vert' },
  { id: 'blue', label: 'Bleu' },
  { id: 'pink', label: 'Rose' },
  { id: 'purple', label: 'Violet' },
]);
/** Named colors still found in older documents but no longer offered. */
const LEGACY_HIGHLIGHTS = { orange: 'Orange' };
const DEFAULT_CUSTOM_HIGHLIGHT = '#ff9f40';
const isCustomColor = (c) => /^#[0-9a-f]{6}$/i.test(String(c ?? ''));

/** Icon sizes per surface (Material Symbols, same style everywhere). */
const TB_ICON = 16;   // toolbar buttons
const MENU_ICON = 16; // menus / flyouts

/** 'Mod-Shift-x' → 'Ctrl+Maj+X' (French Windows notation); '' for anything unusable. */
export function formatShortcut(pm) {
  if (typeof pm !== 'string' || !pm) return '';
  const parts = pm.split(/-(?!$)/);
  const key = parts.pop();
  const names = { Mod: 'Ctrl', Ctrl: 'Ctrl', Control: 'Ctrl', Alt: 'Alt', Shift: 'Maj', Meta: 'Win' };
  const mods = parts.map((m) => names[m]).filter(Boolean);
  if (mods.length !== parts.length || !key) return '';
  return [...mods, key.length === 1 ? key.toUpperCase() : key].join('+');
}

/** French shortcut notation ('Ctrl+Maj+5', 'Suppr') → the current UI language ('Ctrl+Shift+5', 'Del'). */
export function shortcutLabel(fr) {
  if (!fr) return '';
  return platformKeys(String(fr).split('+').map((k) => {
    switch (k) {
      case 'Maj': return t('Maj');
      case 'Suppr': return t('Suppr');
      case 'Échap': return t('Échap');
      case 'Entrée': return t('Entrée');
      default: return k;
    }
  }).join('+'));
}
const kbd = shortcutLabel;

const STYLE_SHORTCUTS = editorModule.STYLE_SHORTCUTS
  || { h1: 'Ctrl+Maj+1', h2: 'Ctrl+Maj+2', h3: 'Ctrl+Maj+3', paragraph: 'Ctrl+Maj+0' };

const SHORTCUTS = {
  bold: 'Ctrl+B',
  italic: 'Ctrl+I',
  underline: 'Ctrl+U',
  strike: formatShortcut(editorModule.STRIKE_SHORTCUT) || 'Ctrl+Maj+5',
  highlight: 'Ctrl+Maj+H',
  spoiler: formatShortcut(spoilerExt.SPOILER_SHORTCUT),
  code: 'Ctrl+E',
  subtext: formatShortcut(subtextExt.SUBTEXT_SHORTCUT),
  divider: formatShortcut(dividerExt.DIVIDER_SHORTCUT),
  group: formatShortcut(groupExt.GROUP_SHORTCUTS?.wrap),
  codeBlock: 'Ctrl+Alt+C',
  blockquote: 'Ctrl+Maj+B',
  bulletList: 'Ctrl+Maj+8',
  // StarterKit's Mod-Shift-7 is the æ/œ accent dead key (Ctrl+&): the ordered list is rebound to Mod-Shift-9.
  orderedList: 'Ctrl+Maj+9',
  taskList: formatShortcut(editorModule.CHECK_LIST_SHORTCUT) || 'Ctrl+Maj+4',
  link: 'Ctrl+K',
};

const STYLES = [
  { id: 'h1', label: 'Grand titre', icon: 'h1', hint: '#', shortcut: STYLE_SHORTCUTS.h1, node: 'heading', attrs: { level: 1 },
    apply: [['setHeading', { level: 1 }], ['toggleHeading', { level: 1 }]] },
  { id: 'h2', label: 'Titre moyen', icon: 'h2', hint: '##', shortcut: STYLE_SHORTCUTS.h2, node: 'heading', attrs: { level: 2 },
    apply: [['setHeading', { level: 2 }], ['toggleHeading', { level: 2 }]] },
  { id: 'h3', label: 'Petit titre', icon: 'h3', hint: '###', shortcut: STYLE_SHORTCUTS.h3, node: 'heading', attrs: { level: 3 },
    apply: [['setHeading', { level: 3 }], ['toggleHeading', { level: 3 }]] },
  { id: 'paragraph', label: 'Texte normal', icon: 'paragraph', hint: '', shortcut: STYLE_SHORTCUTS.paragraph, node: 'paragraph',
    apply: [['setParagraph']] },
  { id: 'subtext', label: 'Mini texte', icon: 'subtext', hint: '-#', shortcut: SHORTCUTS.subtext, node: 'subtext',
    apply: [['setSubtext'], ['toggleSubtext']] },
];

/** Read-only states of the Style button for blocks that are not one of the five styles. */
const OTHER_BLOCKS = {
  codeBlock: { label: 'Bloc de code', icon: 'codeBlock' },
  divider: { label: 'Séparateur', icon: 'divider' },
  groupTitle: { label: 'Titre de groupe', icon: 'group' },
};

/** Alignment entries; `label` is the French source text (show it with t(label)). */
export const ALIGNMENTS = Object.freeze([
  { id: 'left', label: 'Gauche', icon: 'alignLeft', shortcut: 'Ctrl+Maj+L' },
  { id: 'center', label: 'Centre', icon: 'alignCenter', shortcut: 'Ctrl+Maj+E' },
  { id: 'right', label: 'Droite', icon: 'alignRight', shortcut: 'Ctrl+Maj+R' },
  { id: 'justify', label: 'Justifié', icon: 'alignJustify', shortcut: 'Ctrl+Maj+J' },
]);

// Last highlight color used: shared with the editor's Ctrl+Maj+H shortcut (createEditor.js).
const lastHighlightColor = () => editorModule.getLastHighlightColor?.() || 'yellow';

/** Tooltip "Label (shortcut)"; `shortcut` in French notation, localized here. */
const tip = (label, shortcut) => (shortcut ? `${label} (${kbd(shortcut)})` : label);

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/**
 * Round color swatch used as a menu icon — same look as the divider's color submenu (a 14 px disc, the check
 * mark drawn inside it on the current color). `color`: a named highlight id, a '#rrggbb' custom color (shown
 * theme-tinted like in the document, styles/highlight.css), or null = the « Personnalisée… » rainbow disc.
 */
export function hlSwatch(color, { checked = false } = {}) {
  const check = checked ? icon('check', 12) : '';
  if (color == null) return '<span class="hl-swatch is-rainbow" aria-hidden="true"></span>';
  if (isCustomColor(color)) {
    return `<span class="hl-swatch hl-custom${checked ? ' is-checked' : ''}" style="--hl-color:${color.toLowerCase()}" aria-hidden="true">${check}</span>`;
  }
  const id = /^[a-z]+$/.test(String(color)) ? color : 'yellow';
  return `<span class="hl-swatch${checked ? ' is-checked' : ''}" style="--swatch:var(--highlight-${id})" aria-hidden="true">${check}</span>`;
}

// ---------------------------------------------------------------------------------------------
// URL / path helpers (pure)

/** Returns a normalized absolute URL (http, https, mailto) or null. */
export function normalizeUrl(input) {
  let s = String(input ?? '').trim();
  s = s.replace(/^<(.*)>$/s, '$1').replace(/^"(.*)"$/s, '$1').replace(/^'(.*)'$/s, '$1').trim();
  if (!s || /\s/.test(s)) return null;
  if (/^mailto:/i.test(s)) {
    return /^mailto:[^@\s]+@[^@\s]+\.[^@\s]+$/i.test(s) ? s : null;
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    if (/^[^@/\s:]+@[^@/\s]+\.[\p{L}]{2,}$/iu.test(s)) return `mailto:${s}`;
    if (/^\/\//.test(s)) s = `https:${s}`;
    else if (/^(localhost|[\p{L}\p{N}_-]+(\.[\p{L}\p{N}_-]+)+)(:\d{1,5})?([/?#].*)?$/iu.test(s)) s = `https://${s}`;
    else return null;
  }
  let url;
  try { url = new URL(s); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname;
  if (!host) return null;
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[');
  if (!isIp && host !== 'localhost' && !/\.[a-z0-9-]{2,}$/i.test(host) && !/\.xn--/i.test(host)) return null;
  return url.href;
}

/** Returns a normalized absolute path (Windows: drive or UNC; macOS and Linux: "/…" or "~/…") or null. */
export function normalizeWindowsPath(input) {
  let s = String(input ?? '').trim();
  s = s.replace(/^"(.*)"$/s, '$1').replace(/^'(.*)'$/s, '$1').trim();
  if (/^file:\/\/\//i.test(s)) {
    try { s = decodeURIComponent(s.slice(IS_POSIX ? 7 : 8)); } catch { return null; }
  }
  if (IS_POSIX && /^~?\//.test(s)) {
    if (/[\n\r\0]/.test(s)) return null;
    s = s.replace(/\/{2,}/g, '/');
    return s.length > 2 ? s.replace(/\/$/, '') : s;
  }
  if (!s || /[\n\r<>|*?"]/.test(s)) return null;
  s = s.replace(/\//g, '\\');
  if (/^[a-zA-Z]:\\/.test(s)) {
    s = s[0].toUpperCase() + s.slice(1);
    if (/:/.test(s.slice(2))) return null;
  } else if (/^\\\\[^\\]+\\[^\\]+/.test(s)) {
    if (/:/.test(s)) return null;
  } else {
    return null;
  }
  s = s.replace(/(?!^)\\{2,}/g, '\\');
  if (s.length > 3 && s.endsWith('\\')) s = s.replace(/\\+$/, '');
  return s;
}

// ---------------------------------------------------------------------------------------------
// Lightweight flyout (dropdown menus, highlight palette). Same look as the context menu, custom content.

let activeFlyout = null;

function closeFlyout({ restoreFocus = false } = {}) {
  const f = activeFlyout;
  if (!f) return;
  activeFlyout = null;
  f.el.remove();
  f.anchor.setAttribute('aria-expanded', 'false');
  f.anchor.classList.remove('is-open');
  document.removeEventListener('pointerdown', f.onOutside, true);
  document.removeEventListener('keydown', f.onKey, true);
  window.removeEventListener('blur', f.onBlur);
  window.removeEventListener('resize', f.onBlur);
  if (restoreFocus && f.anchor.isConnected) f.anchor.focus({ preventScroll: true });
  f.onClose?.();
}

/**
 * @param {HTMLElement} anchor
 * @param {HTMLElement} el            flyout element (already filled)
 * @param {object} opts
 * @param {boolean} opts.focus        move the focus into the flyout (keyboard invocation)
 * @param {() => HTMLElement[]} opts.items  focusable items for keyboard navigation
 * @param {'vertical'|'grid'} [opts.nav]
 * @param {HTMLElement} [opts.alignTo]  element whose box positions the flyout (defaults to anchor)
 * @param {(e: KeyboardEvent) => boolean} [opts.onKeydown]  keys of a flyout that is not a menu; true = handled
 */
function openFlyout(anchor, el, { focus, items, nav = 'vertical', onClose, alignTo = anchor, onKeydown } = {}) {
  closeFlyout();
  closeContextMenu();
  el.classList.add('tb-flyout');
  el.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
  document.body.appendChild(el);

  const r = alignTo.getBoundingClientRect();
  const { width, height } = el.getBoundingClientRect();
  let left = r.left;
  let top = r.bottom + 4;
  if (left + width > window.innerWidth - 4) left = Math.max(4, window.innerWidth - width - 4);
  if (top + height > window.innerHeight - 4) top = Math.max(4, r.top - height - 4);
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;

  anchor.setAttribute('aria-expanded', 'true');
  anchor.classList.add('is-open');

  const focusables = () => items().filter((b) => !b.disabled && b.offsetParent !== null);
  const preferred = () => focusables().find((b) => b.getAttribute('aria-checked') === 'true') || focusables()[0];

  const f = {
    el,
    anchor,
    onClose,
    onOutside(e) {
      if (el.contains(e.target)) return;
      if (anchor.contains(e.target)) anchor._tbSuppressClick = true;
      closeFlyout();
    },
    onBlur() { closeFlyout(); },
    onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        closeFlyout({ restoreFocus: el.contains(document.activeElement) });
        return;
      }
      if (onKeydown) {
        if (onKeydown(e)) { e.preventDefault(); e.stopPropagation(); }
        return;
      }
      if (e.key === 'Tab') { closeFlyout({ restoreFocus: el.contains(document.activeElement) }); e.preventDefault(); return; }
      const list = focusables();
      if (!list.length) return;
      const inside = el.contains(document.activeElement);
      const idx = list.indexOf(document.activeElement);
      const move = (next) => { e.preventDefault(); e.stopPropagation(); list[(next + list.length) % list.length].focus(); };
      const forward = nav === 'grid' ? ['ArrowRight', 'ArrowDown'] : ['ArrowDown'];
      const backward = nav === 'grid' ? ['ArrowLeft', 'ArrowUp'] : ['ArrowUp'];
      if (forward.includes(e.key)) {
        if (!inside) { e.preventDefault(); e.stopPropagation(); preferred()?.focus(); return; }
        move(idx + 1);
      } else if (backward.includes(e.key)) {
        if (!inside) { e.preventDefault(); e.stopPropagation(); preferred()?.focus(); return; }
        move(idx - 1);
      } else if (inside && e.key === 'Home') move(0);
      else if (inside && e.key === 'End') move(list.length - 1);
    },
  };
  activeFlyout = f;
  if (focus) preferred()?.focus({ preventScroll: true });
  setTimeout(() => {
    if (activeFlyout !== f) return;
    document.addEventListener('pointerdown', f.onOutside, true);
    document.addEventListener('keydown', f.onKey, true);
    window.addEventListener('blur', f.onBlur);
    window.addEventListener('resize', f.onBlur);
  }, 0);
}

/**
 * Builds a dropdown menu: entries are { icon, label, shortcut, checked?, radio?, disabled?, title?, className?, run,
 * flyout? (opens another flyout: chevron, → works too) } or 'separator'. Checked entries get the Fluent accent pill (the icon stays visible).
 */
function buildMenu(entries, ariaLabel, extraClass = '') {
  const el = document.createElement('div');
  el.setAttribute('role', 'menu');
  el.setAttribute('aria-label', ariaLabel);
  el.className = `tb-menu ${extraClass}`.trim();
  const buttons = [];
  entries.forEach((it) => {
    if (it === 'separator') {
      const s = document.createElement('div');
      s.className = 'tb-menu-sep';
      s.setAttribute('role', 'separator');
      el.appendChild(s);
      return;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `tb-menu-item ${it.className || ''}`.trim();
    const role = it.radio ? 'menuitemradio' : it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem';
    b.setAttribute('role', role);
    if (it.checked !== undefined) b.setAttribute('aria-checked', String(!!it.checked));
    if (it.shortcut) b.setAttribute('aria-keyshortcuts', ariaShortcut(it.shortcut));
    b.disabled = !!it.disabled;
    if (it.title) b.title = it.title;
    b.innerHTML = `<span class="tb-menu-icon">${it.icon ? icon(it.icon, MENU_ICON) : ''}</span>`
      + `<span class="tb-menu-label">${escapeHtml(it.label)}</span>`
      + (it.flyout ? `<span class="tb-chevron">${icon('chevronRight', MENU_ICON)}</span>`
        : `<span class="tb-menu-shortcut">${escapeHtml(kbd(it.shortcut || ''))}</span>`);
    b.addEventListener('click', () => {
      closeFlyout();
      try { it.run?.(); } catch (err) { console.error(err); }
    });
    if (it.flyout) {
      b.setAttribute('aria-haspopup', 'dialog');
      b.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') { e.preventDefault(); b.click(); } });
    }
    el.appendChild(b);
    buttons.push(b);
  });
  return { el, buttons };
}

/** Converts a dropdown entry to a contextMenu.js item (used by the "…" overflow menu). */
function toContextItem(it) {
  if (it === 'separator') return it;
  const item = { label: it.label, icon: it.icon ? icon(it.icon, MENU_ICON) : '', shortcut: kbd(it.shortcut), disabled: !!it.disabled, action: it.run };
  if (it.checked !== undefined) item.checked = !!it.checked;
  return item;
}

function ariaShortcut(s) {
  return String(s).replace(/Ctrl/g, IS_MAC ? 'Meta' : 'Control').replace(/Maj/g, 'Shift');
}

// ---------------------------------------------------------------------------------------------

export function createToolbar(container, { getEditor, onCommand } = {}) {
  let enabled = true;
  let lastEditor = null;
  let destroyed = false;
  let menuAnchorOpen = null; // anchor of the context menu ("…") last opened

  const liveEditor = () => {
    let ed = null;
    try { ed = getEditor?.() ?? null; } catch { ed = null; }
    return ed && !ed.isDestroyed ? ed : null;
  };
  const hasCommand = (ed, name) => !!ed && typeof ed.commands?.[name] === 'function';
  const notify = (id, info) => { try { onCommand?.(id, info); } catch (err) { console.error(err); } };
  const usableEditor = () => {
    const ed = liveEditor();
    return enabled && ed && ed.isEditable !== false ? ed : null;
  };

  /** Runs one chain command (`name(...args)`) with focus. */
  function exec(id, name, ...args) {
    const ed = liveEditor();
    if (!ed || !enabled || !hasCommand(ed, name)) return false;
    let ok = false;
    try { ok = ed.chain().focus()[name](...args).run(); } catch (err) { console.error(`[toolbar] ${name} failed`, err); }
    notify(id, { command: name, args, ok });
    queueRefresh();
    return ok;
  }

  /** Runs the first available command among candidates [[name, ...args], …]. */
  function execFirst(id, candidates) {
    const ed = liveEditor();
    if (!ed) return false;
    const found = candidates.find(([name]) => hasCommand(ed, name));
    return found ? exec(id, ...found) : false;
  }

  function focusEditor() {
    const ed = liveEditor();
    try { ed?.commands.focus(); } catch { /* editor may be gone */ }
  }

  let refreshQueued = false;
  function queueRefresh() {
    if (refreshQueued) return;
    refreshQueued = true;
    requestAnimationFrame(() => { refreshQueued = false; if (!destroyed) update(liveEditor()); });
  }

  function safeActive(fn, ed) { try { return !!fn(ed); } catch { return false; } }
  function safeCan(fn) { try { return fn() !== false; } catch { return true; } }
  /** `ed.can().<name>(...args)`; true when the editor cannot answer (best effort). */
  function canRun(ed, name, ...args) {
    if (!hasCommand(ed, name)) return false;
    try {
      const can = ed.can();
      return typeof can[name] === 'function' ? can[name](...args) !== false : true;
    } catch { return true; }
  }
  const isActive = (ed, name, attrs) => { try { return !!ed?.isActive(name, attrs); } catch { return false; } };

  // ---- DOM --------------------------------------------------------------------------------
  container.classList.add('tb');
  container.setAttribute('role', 'toolbar');
  container.textContent = '';

  const row = document.createElement('div');
  row.className = 'tb-row';
  container.appendChild(row);

  const groups = [];    // { id, el, menuItems: () => contextMenu items[] }
  const controls = [];  // { el, isEnabled(ed, can), isActive?(ed) }
  const dropdowns = []; // dropdown buttons with a text label (hidden first when narrow), in hiding order

  function makeGroup(id, menuItems, { sep = true } = {}) {
    const el = document.createElement('div');
    el.className = `tb-group tb-group-${id}`;
    el.setAttribute('role', 'presentation');
    if (sep) {
      const s = document.createElement('div');
      s.className = 'tb-sep';
      s.setAttribute('role', 'separator');
      s.setAttribute('aria-orientation', 'vertical');
      el.appendChild(s);
    } else {
      el.classList.add('tb-group-nosep');
    }
    row.appendChild(el);
    const g = { id, el, menuItems };
    groups.push(g);
    return g;
  }

  /** `label` (French source text) and `shortcut` are applied by setButtonText, again on every language change. */
  function makeButton({ cls = '', iconName, label, shortcut, html }) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `tb-btn ${cls}`.trim();
    b.tabIndex = -1;
    if (shortcut) b.setAttribute('aria-keyshortcuts', ariaShortcut(shortcut));
    b.innerHTML = html ?? icon(iconName, TB_ICON);
    if (label) {
      b._tbText = { label, shortcut };
      setButtonText(b);
    }
    return b;
  }
  function setButtonText(b) {
    if (!b._tbText) return;
    const label = t(b._tbText.label);
    b.title = tip(label, b._tbText.shortcut);
    b.setAttribute('aria-label', label);
  }

  // Buttons that should not steal the editor selection.
  container.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });

  /**
   * Labeled dropdown button: [icon] [label] [chevron]. `entries()` builds the menu model, shared by the
   * flyout and by the overflow menu. Returns { btn, setIcon(name), setLabel(text), entries }.
   */
  /** `label`: French source text of the dropdown name (menu aria-label, overflow submenu, visible label). */
  function makeDropdown({ id, label, iconName, entries, menuClass = '' }) {
    const btn = makeButton({
      cls: `tb-dd tb-dd-${id}`,
      label,
      html: `<span class="tb-dd-icon">${icon(iconName, TB_ICON)}</span>`
        + `<span class="tb-dd-label">${escapeHtml(t(label))}</span>`
        + `<span class="tb-chevron">${icon('chevronDown', MENU_ICON)}</span>`,
    });
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'false');
    const iconEl = btn.querySelector('.tb-dd-icon');
    const labelEl = btn.querySelector('.tb-dd-label');
    let curIcon = iconName;
    const dd = {
      id,
      btn,
      frLabel: label,
      get label() { return t(dd.frLabel); },
      entries,
      setIcon(name) {
        if (name === curIcon) return;
        curIcon = name;
        iconEl.innerHTML = icon(name, TB_ICON);
      },
      get icon() { return curIcon; },
      setLabel(text) { if (labelEl.textContent !== text) labelEl.textContent = text; },
      open(viaKeyboard) {
        const { el, buttons } = buildMenu(entries(), dd.label, menuClass);
        openFlyout(btn, el, { focus: viaKeyboard, items: () => buttons });
      },
    };
    bindDropdown(btn, (kb) => dd.open(kb));
    return dd;
  }

  /** Overflow representation of a dropdown: one entry with a submenu. */
  const dropdownAsSubmenu = (dd) => () => [{
    label: dd.label,
    icon: icon(dd.icon, MENU_ICON),
    disabled: !enabled || dd.btn.disabled,
    submenu: dd.entries().map(toContextItem),
  }];

  // ---- Style dropdown ---------------------------------------------------------------------
  let currentStyle = 'paragraph';

  function styleEnabled(ed, s) {
    return s.apply.some(([name]) => hasCommand(ed, name));
  }
  function applyStyle(s) { execFirst(`style:${s.id}`, s.apply.map(([n, a]) => (a ? [n, a] : [n]))); }

  function styleEntries() {
    const ed = usableEditor();
    const out = STYLES.map((s) => ({
      icon: s.icon,
      label: t(s.label),
      shortcut: s.shortcut,
      radio: true,
      checked: currentStyle === s.id,
      disabled: !ed || !styleEnabled(ed, s),
      title: s.hint ? t('Raccourci Markdown : {hint} suivi d’un espace', { hint: s.hint }) : undefined,
      className: `tb-style-item tb-style-${s.id}`,
      run: () => applyStyle(s),
    }));
    const other = OTHER_BLOCKS[currentStyle];
    if (other) {
      out.push('separator', {
        icon: other.icon, label: t(other.label), radio: true, checked: true, disabled: true, className: 'tb-style-item tb-style-other',
      });
    }
    return out;
  }

  // The Style button shows the current style name; « Style » names the menu (aria, overflow submenu).
  const ddStyle = makeDropdown({ id: 'style', label: 'Style', iconName: 'paragraph', entries: styleEntries, menuClass: 'tb-style-menu' });
  ddStyle.btn._tbText = { label: 'Style de texte' };
  setButtonText(ddStyle.btn);
  const gStyle = makeGroup('style', dropdownAsSubmenu(ddStyle), { sep: false });
  gStyle.el.appendChild(ddStyle.btn);
  controls.push({ el: ddStyle.btn, isEnabled: (ed) => STYLES.some((s) => styleEnabled(ed, s)) });

  // ---- Quick toggles (icon buttons) ---------------------------------------------------------
  function addSimple(group, def) {
    const b = makeButton({ iconName: def.icon, label: def.label, shortcut: def.shortcut });
    if (def.toggle) b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => def.run());
    group.el.appendChild(b);
    controls.push({
      el: b,
      def,
      isEnabled: (ed, can) => {
        if (!def.commands.every((n) => hasCommand(ed, n))) return false;
        if (def.can && can) {
          try { return def.can(can, ed) !== false; } catch { return true; }
        }
        return true;
      },
      isActive: def.toggle ? def.isActive : null,
    });
    return b;
  }

  function simpleMenuItem(def) {
    const ed = liveEditor();
    const ctl = controls.find((c) => c.def === def);
    const disabled = !enabled || !ed || (ctl ? ctl.el.disabled : true);
    const item = { label: t(def.label), icon: icon(def.icon, MENU_ICON), shortcut: kbd(def.shortcut), disabled, action: () => def.run() };
    if (def.toggle) item.checked = !!(ed && safeActive(def.isActive, ed));
    return item;
  }

  const markDef = (id, label, shortcut, iconName, command, mark) => ({
    id, label, shortcut, icon: iconName, toggle: true, commands: [command],
    // can.toggle…() without its own ed.isActive(mark): a mark that is there can be removed.
    can: (can, ed) => markActive(ed, mark) || can[command.replace('toggle', 'set')](),
    isActive: (ed) => markActive(ed, mark),
    run: () => exec(id, command),
  });

  const markDefs = [
    markDef('bold', 'Gras', SHORTCUTS.bold, 'bold', 'toggleBold', 'bold'),
    markDef('italic', 'Italique', SHORTCUTS.italic, 'italic', 'toggleItalic', 'italic'),
    markDef('underline', 'Souligné', SHORTCUTS.underline, 'underline', 'toggleUnderline', 'underline'),
    markDef('strike', 'Barré', SHORTCUTS.strike, 'strike', 'toggleStrike', 'strike'),
  ];
  const gMarks = makeGroup('marks', () => markDefs.map(simpleMenuItem));
  markDefs.forEach((d) => addSimple(gMarks, d));

  // ---- Highlight split button -------------------------------------------------------------
  const split = document.createElement('div');
  split.className = 'tb-split';
  split.setAttribute('role', 'group');
  const hlMain = makeButton({ cls: 'tb-split-main', iconName: 'highlight', label: 'Surligner', shortcut: SHORTCUTS.highlight });
  hlMain.setAttribute('aria-pressed', 'false');
  const hlMore = makeButton({ cls: 'tb-split-chevron', label: 'Couleurs de surlignage', html: icon('chevronDown', MENU_ICON) });
  hlMore.setAttribute('aria-haspopup', 'menu');
  hlMore.setAttribute('aria-expanded', 'false');
  split.append(hlMain, hlMore);

  const colorLabel = (id) => {
    const fr = HIGHLIGHT_PALETTE.find((c) => c.id === id)?.label ?? LEGACY_HIGHLIGHTS[id];
    return fr ? t(fr) : String(id);
  };
  /** Split button: the icon's bar shows the last color used; labels are rebuilt on every update (language). */
  function syncHighlightSwatch() {
    const custom = isCustomColor(lastHighlightColor());
    split.classList.toggle('hl-custom', custom);
    if (custom) split.style.setProperty('--hl-color', lastHighlightColor());
    else split.style.removeProperty('--hl-color');
    split.style.setProperty('--tb-hl', custom ? 'var(--hl-bg)' : `var(--highlight-${lastHighlightColor()})`);
    const label = custom
      ? t('Surligner en couleur personnalisée ({hex})', { hex: lastHighlightColor() })
      : t('Surligner en {color}', { color: hasCapitals() ? colorLabel(lastHighlightColor()) : colorLabel(lastHighlightColor()).toLowerCase() });
    const title = tip(label, SHORTCUTS.highlight);
    if (hlMain.title !== title) hlMain.title = title;
    split.setAttribute('aria-label', t('Surligner'));
    hlMain.setAttribute('aria-label', t('Surligner'));
    hlMore.setAttribute('aria-label', t('Couleurs de surlignage'));
    hlMore.title = t('Couleurs de surlignage');
  }
  syncHighlightSwatch();

  const currentHighlight = (ed) => {
    try {
      if (!ed?.isActive('highlight')) return null;
      return ed.getAttributes('highlight')?.color || 'yellow';
    } catch { return null; }
  };

  function applyHighlight(color) {
    editorModule.setLastHighlightColor?.(color);
    syncHighlightSwatch();
    exec(`highlight:${isCustomColor(color) ? 'custom' : color}`, 'setHighlight', { color });
  }

  /** « Couleur personnalisée… »: opens the color picker next to `anchorEl`, then applies the chosen color. */
  async function pickCustomHighlight(anchorEl) {
    const ed = liveEditor();
    if (!ed || !enabled || !hasCommand(ed, 'setHighlight')) return;
    const cur = currentHighlight(ed);
    const value = [cur, lastHighlightColor(), getRecentColors()[0]].find(isCustomColor) || DEFAULT_CUSTOM_HIGHLIGHT;
    const anchor = anchorEl && anchorEl.isConnected && !anchorEl.closest('[hidden]') ? anchorEl : split;
    let color = null;
    try {
      color = await pickColor({ anchor, value, title: 'Couleur de surlignage' });
    } catch (err) { console.error('[toolbar] color picker failed', err); }
    if (destroyed) return;
    if (!color) { focusEditor(); return; }
    applyHighlight(color.toLowerCase());
  }
  function removeHighlight() { exec('highlight:none', 'unsetHighlight'); }
  function toggleLastHighlight() {
    const ed = liveEditor();
    if (!ed) return;
    if (ed.isActive('highlight', { color: lastHighlightColor() })) removeHighlight();
    else applyHighlight(lastHighlightColor());
  }
  hlMain.addEventListener('click', toggleLastHighlight);

  function openPalette(viaKeyboard) {
    const ed = liveEditor();
    const cur = currentHighlight(ed);
    const el = document.createElement('div');
    el.setAttribute('role', 'menu');
    el.setAttribute('aria-label', t('Couleurs de surlignage'));
    el.classList.add('tb-palette');
    const grid = document.createElement('div');
    grid.className = 'tb-swatches';
    const buttons = HIGHLIGHT_PALETTE.map((c) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tb-swatch';
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', String(cur === c.id));
      b.setAttribute('aria-label', t(c.label));
      b.title = t(c.label);
      b.style.setProperty('--swatch', `var(--highlight-${c.id})`);
      b.innerHTML = `<span class="tb-swatch-dot">${icon('check', 14)}</span>`;
      b.addEventListener('click', () => { closeFlyout(); applyHighlight(c.id); });
      grid.appendChild(b);
      return b;
    });
    const sep = document.createElement('div');
    sep.className = 'tb-menu-sep';
    sep.setAttribute('role', 'separator');
    // « Personnalisée… » (same entry as the divider's color submenu): rainbow disc, or the selection's custom
    // color with a check mark when it has one.
    const customCur = isCustomColor(cur) ? cur.toLowerCase() : null;
    const custom = document.createElement('button');
    custom.type = 'button';
    custom.className = 'tb-palette-row tb-palette-custom';
    custom.setAttribute('role', 'menuitemradio');
    custom.setAttribute('aria-checked', String(!!customCur));
    custom.setAttribute('aria-haspopup', 'dialog');
    custom.setAttribute('aria-label', customCur ? `${t('Couleur personnalisée…')} (${customCur})` : t('Couleur personnalisée…'));
    custom.title = customCur ? `${t('Couleur personnalisée…')} (${customCur})` : t('Couleur personnalisée…');
    custom.innerHTML = `<span class="tb-menu-icon">${hlSwatch(customCur, { checked: !!customCur })}</span>`
      + `<span class="tb-menu-label">${escapeHtml(t('Personnalisée…'))}</span>`;
    custom.addEventListener('click', () => { closeFlyout(); pickCustomHighlight(split); });
    buttons.push(custom);
    const none = document.createElement('button');
    none.type = 'button';
    none.className = 'tb-palette-row tb-palette-none';
    none.setAttribute('role', 'menuitem');
    none.disabled = !cur;
    none.innerHTML = `<span class="tb-menu-icon">${icon('highlightOff', MENU_ICON)}</span>`
      + `<span class="tb-menu-label">${escapeHtml(t('Aucun surlignage'))}</span>`;
    none.addEventListener('click', () => { closeFlyout(); removeHighlight(); });
    el.append(grid, sep, custom, none);
    openFlyout(hlMore, el, { focus: viaKeyboard, items: () => [...buttons, none], nav: 'grid', alignTo: split });
  }
  bindDropdown(hlMore, openPalette);

  const gHighlight = makeGroup('highlight', () => {
    const ed = liveEditor();
    const cur = currentHighlight(ed);
    const customCur = isCustomColor(cur) ? cur.toLowerCase() : null;
    const dis = !enabled || !ed || hlMain.disabled;
    return [{
      label: t('Surligner'),
      icon: icon('highlight', MENU_ICON),
      disabled: dis,
      submenu: [
        // Like the divider's « Couleur » submenu: the check mark is drawn inside the swatch (no check column).
        ...HIGHLIGHT_PALETTE.map((c) => ({
          label: t(c.label), icon: hlSwatch(c.id, { checked: cur === c.id }), action: () => applyHighlight(c.id),
        })),
        'separator',
        {
          label: t('Personnalisée…'),
          icon: hlSwatch(customCur, { checked: !!customCur }),
          action: () => pickCustomHighlight(moreWrap.hidden ? split : moreBtn),
        },
        { label: t('Aucun surlignage'), icon: icon('highlightOff', MENU_ICON), disabled: !cur, action: removeHighlight },
      ],
    }];
  }, { sep: false });
  gHighlight.el.appendChild(split);
  controls.push({
    el: hlMain,
    isEnabled: (ed, can) => hasCommand(ed, 'setHighlight') && (!can || safeCan(() => can.setHighlight({ color: lastHighlightColor() }))),
    isActive: (ed) => markActive(ed, 'highlight'),
  });
  controls.push({ el: hlMore, isEnabled: (ed) => hasCommand(ed, 'setHighlight') });

  // ---- Alignment dropdown ------------------------------------------------------------------
  function currentAlign(ed) {
    try {
      const sel = ed.state.selection;
      let node = sel.node && sel.node.isTextblock ? sel.node : null;
      if (sel.$anchorCell) sel.$anchorCell.nodeAfter.descendants((n) => { node ||= n.isTextblock ? n : null; return !node; });
      if (node) return ALIGNMENTS.some((a) => a.id === node.attrs.textAlign) ? node.attrs.textAlign : 'left';
      const { $from } = sel;
      for (let d = $from.depth; d >= 0; d -= 1) {
        const n = $from.node(d);
        if (n.isTextblock) {
          const a = n.attrs?.textAlign;
          return ALIGNMENTS.some((x) => x.id === a) ? a : 'left';
        }
      }
    } catch { /* fall through */ }
    return 'left';
  }

  function applyAlign(id) { exec(`align:${id}`, 'setTextAlign', id); }

  function alignEntries() {
    const ed = usableEditor();
    const cur = ed ? currentAlign(ed) : 'left';
    return ALIGNMENTS.map((a) => ({
      icon: a.icon,
      label: t(a.label),
      shortcut: a.shortcut,
      radio: true,
      checked: cur === a.id,
      disabled: !ed || !canRun(ed, 'setTextAlign', a.id),
      run: () => applyAlign(a.id),
    }));
  }

  const ddAlign = makeDropdown({ id: 'align', label: 'Alignement', iconName: 'alignLeft', entries: alignEntries });
  const gAlign = makeGroup('align', dropdownAsSubmenu(ddAlign));
  gAlign.el.appendChild(ddAlign.btn);
  controls.push({ el: ddAlign.btn, isEnabled: (ed) => hasCommand(ed, 'setTextAlign') });

  // ---- "Mise en forme" dropdown: spoiler, inline code, quote, clear formatting -------------------
  function clearFormatting() {
    const ed = liveEditor();
    if (!ed || !enabled) return;
    let ok = false;
    try {
      let chain = ed.chain().focus();
      if (hasCommand(ed, 'unsetAllMarks')) chain = chain.unsetAllMarks();
      if (hasCommand(ed, 'clearNodes')) chain = chain.clearNodes();
      if (hasCommand(ed, 'unsetTextAlign')) chain = chain.unsetTextAlign();
      ok = chain.run();
    } catch (err) { console.error(err); }
    notify('clearFormat', { command: 'clearFormat', args: [], ok });
    queueRefresh();
  }

  function insideNode(ed, name) {
    const { $from } = ed.state.selection;
    for (let d = $from.depth; d > 0; d -= 1) if ($from.node(d).type.name === name) return true;
    return false;
  }

  function textEntries() {
    const ed = usableEditor();
    return [
      {
        icon: 'spoiler', label: t('Masqué'), shortcut: SHORTCUTS.spoiler, checked: isActive(ed, 'spoiler'),
        title: t('Texte caché tant qu’on ne clique pas dessus (comme un spoiler Discord)'),
        disabled: !ed || !canRun(ed, 'toggleSpoiler'), run: () => exec('spoiler', 'toggleSpoiler'),
      },
      {
        icon: 'code', label: t('Code en ligne'), shortcut: SHORTCUTS.code, checked: isActive(ed, 'code'),
        disabled: !ed || !canRun(ed, 'toggleCode'), run: () => exec('code', 'toggleCode'),
      },
      {
        icon: 'quote', label: t('Citation'), shortcut: SHORTCUTS.blockquote, checked: isActive(ed, 'blockquote'),
        disabled: !ed || !canRun(ed, 'toggleBlockquote'), run: () => exec('blockquote', 'toggleBlockquote'),
      },
      'separator',
      {
        icon: 'clearFormat', label: t('Effacer la mise en forme'), shortcut: '',
        disabled: !ed || !hasCommand(ed, 'unsetAllMarks'), run: clearFormatting,
      },
    ];
  }

  const ddText = makeDropdown({ id: 'text', label: 'Mise en forme', iconName: 'textFormat', entries: textEntries });
  const gText = makeGroup('text', dropdownAsSubmenu(ddText), { sep: false });
  gText.el.appendChild(ddText.btn);
  controls.push({
    el: ddText.btn,
    isEnabled: (ed) => ['toggleSpoiler', 'toggleCode', 'toggleBlockquote', 'unsetAllMarks'].some((n) => hasCommand(ed, n)),
    isActive: (ed) => markActive(ed, 'spoiler') || markActive(ed, 'code') || insideNode(ed, 'blockquote'),
  });

  // ---- "Listes" dropdown ----------------------------------------------------------------------
  const PARA_ITEMS = [
    { id: 'bulletList', node: 'bulletList', icon: 'bulletList', label: 'Liste à puces', shortcut: SHORTCUTS.bulletList, command: 'toggleBulletList' },
    { id: 'orderedList', node: 'orderedList', icon: 'orderedList', label: 'Liste numérotée', shortcut: SHORTCUTS.orderedList, command: 'toggleOrderedList' },
    // Check list: TaskList / TaskItem nodes (taskList / taskItem) — disabled while the command is unavailable.
    { id: 'taskList', node: 'taskList', icon: 'checkList', label: 'Liste de cases à cocher', shortcut: SHORTCUTS.taskList, command: 'toggleTaskList' },
  ];

  /** Innermost list around the caret, or null. */
  function currentPara(ed) {
    try {
      const { $from } = ed.state.selection;
      for (let d = $from.depth; d >= 0; d -= 1) {
        const name = $from.node(d).type.name;
        const hit = PARA_ITEMS.find((p) => p.node === name);
        if (hit) return hit;
      }
    } catch { /* ignore */ }
    return null;
  }

  function paraEntries() {
    const ed = usableEditor();
    return PARA_ITEMS.map((p) => ({
      icon: p.icon,
      label: t(p.label),
      shortcut: p.shortcut,
      checked: isActive(ed, p.node),
      disabled: !ed || !canRun(ed, p.command),
      run: () => exec(p.id, p.command),
    }));
  }

  const ddPara = makeDropdown({ id: 'para', label: 'Listes', iconName: 'lists', entries: paraEntries });
  const gPara = makeGroup('para', dropdownAsSubmenu(ddPara), { sep: false });
  gPara.el.appendChild(ddPara.btn);
  controls.push({
    el: ddPara.btn,
    isEnabled: (ed) => PARA_ITEMS.some((p) => hasCommand(ed, p.command)),
    isActive: (ed) => !!currentPara(ed),
  });

  // ---- Insert flows ---------------------------------------------------------------------------
  async function insertDividerFlow() {
    const ed = liveEditor();
    if (!ed || !hasCommand(ed, 'insertDivider')) return;
    let title = '';
    if (typeof dialogs.promptDialog === 'function') {
      const res = await dialogs.promptDialog({
        title: t('Insérer un séparateur'),
        message: t('Titre du séparateur (facultatif)'),
        value: '',
        placeholder: t('Par exemple : Chapitre 2'),
        confirmText: t('Insérer'),
      });
      if (res == null) { focusEditor(); return; }
      title = String(res).replace(/\s+/g, ' ').trim();
    }
    exec('divider', 'insertDivider', { title });
  }

  function selectedText(ed) {
    try {
      const { ranges, empty } = ed.state.selection; // one range per selected table cell, in any order
      return empty ? '' : [...ranges].sort((a, b) => a.$from.pos - b.$from.pos).map((r) => ed.state.doc.textBetween(r.$from.pos, r.$to.pos, '\n', '')).join('\n').trim();
    } catch { return ''; }
  }

  /** Inserts smart link(s); when the selection is plain text that is not the link itself, keeps it. */
  function insertLinks(id, links, replaceSelection) {
    const ed = liveEditor();
    if (!ed || !hasCommand(ed, 'insertSmartLink') || !links.length) return false;
    let ok = false;
    try {
      let chain = ed.chain().focus();
      if (!replaceSelection && !ed.state.selection.empty) {
        chain = chain.setTextSelection(ed.state.selection.to);
        const prev = ed.state.doc.textBetween(Math.max(0, ed.state.selection.to - 1), ed.state.selection.to, '\n', '\ufffc');
        if (prev && !/\s/.test(prev)) chain = chain.insertContent(' ');
      }
      links.forEach((l, i) => {
        if (i > 0) chain = chain.insertContent(' ');
        chain = chain.insertSmartLink(l);
      });
      ok = chain.run();
    } catch (err) { console.error('[toolbar] insertSmartLink failed', err); }
    notify(id, { command: 'insertSmartLink', args: links, ok });
    queueRefresh();
    return ok;
  }

  async function insertUrlFlow() {
    const ed = liveEditor();
    if (!ed || typeof dialogs.promptDialog !== 'function') return;
    const sel = selectedText(ed);
    const selUrl = normalizeUrl(sel);
    let value = selUrl ? sel : '';
    let message = t('Adresse de la page web (elle s’affichera sous forme de bouton avec le titre de la page).');
    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      const res = await dialogs.promptDialog({
        title: t('Insérer un lien'),
        message,
        value,
        placeholder: t('https://www.exemple.fr'),
        confirmText: t('Insérer'),
        validate: (v) => (normalizeUrl(v) ? null : t('Saisissez une adresse web complète, par exemple https://www.exemple.fr')),
      });
      if (res == null) { focusEditor(); return; }
      const href = normalizeUrl(res);
      if (href) {
        insertLinks('link:url', [{ kind: 'url', href }], !!selUrl);
        return;
      }
      value = String(res);
      message = t('Cette adresse n’est pas valide. Saisissez une adresse web complète, par exemple https://www.youtube.com/watch?v=…');
    }
  }

  async function insertPathFlow() {
    const ed = liveEditor();
    if (!ed || typeof dialogs.promptDialog !== 'function') return;
    const sel = selectedText(ed);
    const selPath = normalizeWindowsPath(sel);
    let value = selPath ? sel : '';
    let message = t('Chemin complet du fichier ou du dossier (par exemple C:\\Users\\Moi\\Documents\\rapport.pdf).');
    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      const res = await dialogs.promptDialog({
        title: t('Lien vers un fichier'),
        message,
        value,
        placeholder: t('C:\\dossier\\fichier.ext'),
        confirmText: t('Insérer'),
        validate: (v) => (normalizeWindowsPath(v) ? null : t('Le chemin doit commencer par une lettre de lecteur (C:\\…) ou par \\\\serveur\\partage.')),
      });
      if (res == null) { focusEditor(); return; }
      const href = normalizeWindowsPath(res);
      if (href) {
        insertLinks('link:path', [{ kind: 'file', href }], !!selPath);
        warnIfMissing([href]);
        return;
      }
      value = String(res);
      message = t('Ce chemin n’est pas valide. Il doit commencer par une lettre de lecteur (C:\\…) ou par \\\\serveur\\partage.');
    }
  }

  async function warnIfMissing(list) {
    if (typeof bridge.pathInfo !== 'function' || typeof dialogs.toast !== 'function') return;
    // Network paths (\\server\…) are never touched without an explicit confirmation (SMB / NTLM).
    const paths = (list || []).filter((pth) => !/^[\\/]{2}/.test(String(pth).trim()));
    if (!paths.length) return;
    try {
      const infos = await Promise.all(paths.map((pth) => bridge.pathInfo(pth).catch(() => null)));
      const missing = paths.filter((_, i) => infos[i] && infos[i].exists === false);
      if (missing.length) {
        dialogs.toast(missing.length === 1
          ? t('Fichier introuvable : {path}', { path: missing[0] })
          : t('{n} fichiers introuvables.', { n: missing.length }),
          { kind: 'info', timeout: 5000 });
      }
    } catch { /* best effort */ }
  }

  function pickFilesFlow() {
    const ed = liveEditor();
    if (!ed) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.hidden = true;
    document.body.appendChild(input);
    const cleanup = () => { input.remove(); };
    input.addEventListener('cancel', () => { cleanup(); focusEditor(); });
    input.addEventListener('change', () => {
      const files = [...(input.files || [])];
      cleanup();
      const paths = files.map((f) => {
        try { return bridge.getPathForFile?.(f) || ''; } catch { return ''; }
      });
      const valid = paths.map(normalizeWindowsPath).filter(Boolean);
      if (!valid.length) {
        if (files.length) dialogs.toast?.(t('Impossible de déterminer l’emplacement de ce fichier.'), { kind: 'error', timeout: 5000 });
        focusEditor();
        return;
      }
      insertLinks('link:file', valid.map((href) => ({ kind: 'file', href })), false);
    }, { once: true });
    input.click();
  }

  /** Divider holding the caret: { pos, collapsed } or null. */
  function currentDivider(ed) {
    try {
      const sel = ed.state.selection;
      if (sel.node?.type.name === 'divider') return { pos: sel.from, collapsed: !!sel.node.attrs.collapsed };
      const { $from } = sel;
      for (let d = $from.depth; d > 0; d -= 1) {
        if ($from.node(d).type.name === 'divider') return { pos: $from.before(d), collapsed: !!$from.node(d).attrs.collapsed };
      }
    } catch { /* ignore */ }
    return null;
  }

  /** « Tableau » with the caret in a table: what can be done with it (same entries as a right click in the cell). */
  function openTableMenu() {
    const ed = usableEditor();
    if (!ed) return;
    const anchor = gInsert.el.hidden ? moreBtn : ddInsert.btn;
    const r = anchor.getBoundingClientRect();
    const items = tableContextItems(ed, null, { x: r.left, y: r.bottom + 2 });
    if (items.length) showMenuAt(anchor, items);
  }

  /** « Tableau »: size grid under the « Insérer » button (or « … » when it is hidden). */
  function openTablePicker() {
    const ed = usableEditor();
    if (!ed || !hasCommand(ed, 'insertTable')) return;
    const picker = createTablePicker({
      limits: TABLE_LIMITS,
      onPick: (size) => { closeFlyout(); exec('table', 'insertTable', size); },
    });
    const anchor = gInsert.el.hidden ? moreBtn : ddInsert.btn;
    openFlyout(anchor, picker.el, {
      items: () => [],
      onKeydown: picker.onKeydown,
      // The picker took the focus: it goes back to the document, unless something else has it by now.
      onClose: () => setTimeout(() => {
        if (!destroyed && [null, document.body, anchor].includes(document.activeElement)) focusEditor();
      }, 0),
    });
    picker.focus();
  }

  // ---- "Insérer" dropdown ---------------------------------------------------------------------
  function insertEntries() {
    const ed = usableEditor();
    const hasPrompt = typeof dialogs.promptDialog === 'function';
    const canLink = !!ed && hasCommand(ed, 'insertSmartLink');
    const inTable = !!ed && !!tableInfo(ed.state);
    const canTable = inTable || (!!ed && canRun(ed, 'insertTable', { rows: 1, cols: 1 }));
    const out = [
      {
        icon: 'table', label: t('Tableau'), flyout: true, run: inTable ? openTableMenu : openTablePicker, disabled: !canTable,
        title: ed && !canTable ? t('Impossible ici : placez le curseur dans une ligne de texte, hors d’un titre de groupe ou d’un bloc de code') : undefined,
      },
      {
        icon: 'codeBlock', label: t('Bloc de code'), shortcut: SHORTCUTS.codeBlock, checked: isActive(ed, 'codeBlock'),
        disabled: !ed || !canRun(ed, 'toggleCodeBlock'), run: () => exec('codeBlock', 'toggleCodeBlock'),
      },
      {
        icon: 'divider', label: t('Séparateur…'), shortcut: SHORTCUTS.divider,
        title: t('Ligne horizontale avec un titre facultatif ; elle peut réduire tout ce qui la suit jusqu’au séparateur suivant'),
        disabled: !ed || !hasCommand(ed, 'insertDivider'), run: insertDividerFlow,
      },
      {
        icon: 'group', label: t('Groupe'), shortcut: SHORTCUTS.group,
        title: t('Regroupe les lignes sélectionnées sous un titre que l’on peut réduire'),
        // The default title is written into the document in the UI language.
        disabled: !ed || !canRun(ed, 'wrapInGroup', { title: t('Groupe') }), run: () => exec('group', 'wrapInGroup', { title: t('Groupe') }),
      },
    ];
    if (ed && canRun(ed, 'convertSelectionToTable')) {
      out.splice(1, 0, { icon: 'tableConvert', label: t('Convertir en tableau'), run: () => exec('toTable', 'convertSelectionToTable') });
    }
    const div = ed ? currentDivider(ed) : null;
    if (div && hasCommand(ed, 'toggleDividerCollapsed')) {
      out.push({
        icon: div.collapsed ? 'expandAll' : 'collapseAll',
        label: div.collapsed ? t('Développer ce séparateur') : t('Réduire ce séparateur'),
        title: t('Masque ou affiche tout ce qui suit ce séparateur, jusqu’au séparateur suivant'),
        run: () => exec('dividerCollapse', 'toggleDividerCollapsed', div.pos),
      });
    }
    out.push(
      'separator',
      { icon: 'link', label: t('Lien…'), shortcut: SHORTCUTS.link, disabled: !canLink || !hasPrompt, run: insertUrlFlow },
      { icon: 'attachFile', label: t('Fichier…'), title: t('Choisir un ou plusieurs fichiers sur le disque'), disabled: !canLink, run: pickFilesFlow },
      { icon: 'folder', label: t('Chemin de fichier…'), title: t('Saisir ou coller le chemin d’un fichier ou d’un dossier'), disabled: !canLink || !hasPrompt, run: insertPathFlow },
    );
    return out;
  }

  const ddInsert = makeDropdown({ id: 'insert', label: 'Insérer', iconName: 'insert', entries: insertEntries });
  const gInsert = makeGroup('insert', dropdownAsSubmenu(ddInsert));
  gInsert.el.appendChild(ddInsert.btn);
  controls.push({
    el: ddInsert.btn,
    isEnabled: (ed) => ['insertTable', 'toggleCodeBlock', 'insertDivider', 'wrapInGroup', 'insertSmartLink'].some((n) => hasCommand(ed, n)),
  });

  // Labels are hidden in this order when the row gets too narrow: the alignment icon speaks for itself,
  // the style name (current block style) goes last.
  dropdowns.push(ddAlign, ddText, ddPara, ddInsert, ddStyle);

  // ---- Overflow ("…") -------------------------------------------------------------------------
  const moreWrap = document.createElement('div');
  moreWrap.className = 'tb-group tb-group-more';
  moreWrap.hidden = true;
  moreWrap.innerHTML = '<div class="tb-sep" role="separator" aria-orientation="vertical"></div>';
  const moreBtn = makeButton({ cls: 'tb-more', iconName: 'more', label: 'Plus d’options de mise en forme' });
  moreBtn.setAttribute('aria-haspopup', 'menu');
  moreWrap.appendChild(moreBtn);
  row.appendChild(moreWrap);
  controls.push({ el: moreBtn, isEnabled: () => true });
  let hiddenGroups = [];
  bindMenu(moreBtn, () => {
    // Consecutive submenus need no separator: the whole menu fits in the lowest window.
    const out = [];
    let long = false;
    hiddenGroups.forEach((g, i) => {
      const items = g.menuItems();
      if (i > 0 && (long || items.length > 1)) out.push('separator');
      out.push(...items);
      long = items.length > 1;
    });
    return out;
  });

  // ---- Dropdown / menu binding ------------------------------------------------------------------
  function bindDropdown(btn, open) {
    btn.addEventListener('click', (e) => {
      if (btn._tbSuppressClick) { btn._tbSuppressClick = false; return; }
      if (activeFlyout?.anchor === btn) { closeFlyout(); return; }
      open(e.detail === 0);
    });
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || (e.key === 'F4') || (e.altKey && e.key === 'ArrowDown')) {
        e.preventDefault();
        e.stopPropagation();
        open(true);
      }
    });
    // Menu-bar behaviour: while a toolbar flyout is open, hovering another dropdown opens that one.
    btn.addEventListener('mouseenter', () => {
      const f = activeFlyout;
      if (!f || f.anchor === btn || btn.disabled || !container.contains(f.anchor)) return;
      open(false);
    });
  }

  function bindMenu(btn, getItems) {
    const open = () => {
      closeFlyout();
      const items = getItems();
      if (!items.length) return;
      menuAnchorOpen = btn;
      btn.classList.add('is-open');
      showMenuAt(btn, items);
      // The context menu module has no close callback: observe its removal.
      const watch = () => {
        if (!document.querySelector('.ctx-menu')) {
          btn.classList.remove('is-open');
          if (menuAnchorOpen === btn) menuAnchorOpen = null;
          return;
        }
        requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
    };
    // Clicking the anchor while its menu is open closes it. The context menu's own outside-click
    // handler (document, capture) closes the menu before this click arrives, so the open state is
    // sampled earlier by a window-level capture listener (onWindowPointerDown below).
    btn.addEventListener('click', () => {
      const wasOpen = btn._tbMenuWasOpen;
      btn._tbMenuWasOpen = false;
      if (wasOpen) { closeContextMenu(); return; }
      open();
    });
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); open(); }
    });
  }
  // Remember whether the menu was open before the context menu's capture listener closes it.
  const onWindowPointerDown = (e) => {
    const btn = e.target?.closest?.('.tb-btn');
    if (btn && container.contains(btn)) btn._tbMenuWasOpen = menuAnchorOpen === btn && !!document.querySelector('.ctx-menu');
  };
  window.addEventListener('pointerdown', onWindowPointerDown, true);

  // ---- Roving tabindex / keyboard navigation -------------------------------------------------
  const focusableButtons = () => [...row.querySelectorAll('.tb-btn')]
    .filter((b) => !b.disabled && !b.closest('[hidden]'));

  function refreshRoving() {
    const list = focusableButtons();
    const current = list.find((b) => b.tabIndex === 0);
    row.querySelectorAll('.tb-btn').forEach((b) => { if (!list.includes(b)) b.tabIndex = -1; });
    if (!current && list[0]) list[0].tabIndex = 0;
    // When nothing is usable, keep the toolbar out of the tab order entirely.
  }

  container.addEventListener('focusin', (e) => {
    const b = e.target.closest?.('.tb-btn');
    if (!b) return;
    row.querySelectorAll('.tb-btn').forEach((x) => { x.tabIndex = x === b ? 0 : -1; });
  });

  container.addEventListener('keydown', (e) => {
    const list = focusableButtons();
    const idx = list.indexOf(document.activeElement);
    if (idx < 0) return;
    let next = null;
    if (e.key === 'ArrowRight') next = (idx + 1) % list.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + list.length) % list.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = list.length - 1;
    else if (e.key === 'Escape') { e.preventDefault(); focusEditor(); return; }
    if (next === null) return;
    e.preventDefault();
    list[next].focus();
  });

  // ---- Responsive layout ---------------------------------------------------------------------
  // Step 1: everything visible. Step 2: hide dropdown labels one by one (icons + tooltips stay).
  // Step 3: move whole groups, from the right, into the "…" overflow menu.
  let layoutQueued = false;
  let compactLevel = 0; // number of dropdown labels hidden
  const rowWidth = () => groups.reduce((sum, g) => sum + (g.el.hidden ? 0 : g.el.getBoundingClientRect().width), 0)
    + (moreWrap.hidden ? 0 : moreWrap.getBoundingClientRect().width);

  function setCompact(level) {
    compactLevel = level;
    dropdowns.forEach((dd, i) => dd.btn.classList.toggle('tb-nolabel', i < level));
    container.classList.toggle('tb-compact', level > 0);
  }

  function layout() {
    if (destroyed) return;
    const avail = container.clientWidth;
    groups.forEach((g) => { g.el.hidden = false; });
    moreWrap.hidden = true;
    hiddenGroups = [];
    setCompact(0);
    if (avail > 0) {
      const fits = () => rowWidth() <= avail + 0.5;
      let level = 0;
      while (!fits() && level < dropdowns.length) {
        level += 1;
        setCompact(level);
      }
      if (!fits()) {
        moreWrap.hidden = false;
        for (let i = groups.length - 1; i >= 0 && !fits(); i -= 1) {
          groups[i].el.hidden = true;
          hiddenGroups.unshift(groups[i]);
        }
      }
    }
    if (activeFlyout && activeFlyout.anchor.closest('[hidden]')) closeFlyout();
    refreshRoving();
  }
  function queueLayout() {
    if (layoutQueued) return;
    layoutQueued = true;
    requestAnimationFrame(() => { layoutQueued = false; layout(); });
  }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => layout()) : null;
  ro?.observe(container);
  if (!ro) window.addEventListener('resize', queueLayout);
  document.fonts?.ready?.then(() => queueLayout()).catch(() => {});
  queueLayout();

  // ---- State reflection ----------------------------------------------------------------------
  function setDisabled(el, disabled) {
    if (el.disabled !== disabled) el.disabled = disabled;
  }
  function setPressed(el, pressed) {
    if (el.hasAttribute('aria-pressed')) {
      const v = String(!!pressed);
      if (el.getAttribute('aria-pressed') !== v) el.setAttribute('aria-pressed', v);
    }
    el.classList.toggle('is-active', !!pressed);
  }

  function computeStyle(ed) {
    try {
      const found = STYLES.find((s) => ed.isActive(s.node, s.attrs));
      if (found) return { id: found.id, label: t(found.label), icon: found.icon };
      const $from = ed.state.selection.$from;
      for (let d = $from.depth; d >= 0; d -= 1) {
        const name = $from.node(d).type.name;
        if (OTHER_BLOCKS[name]) return { id: name, ...OTHER_BLOCKS[name], label: t(OTHER_BLOCKS[name].label) };
        if ($from.node(d).isTextblock) break;
      }
    } catch { /* fall through */ }
    return { id: 'paragraph', label: t('Texte normal'), icon: 'paragraph' };
  }

  function update(editor) {
    if (destroyed) return;
    const ed = editor && !editor.isDestroyed ? editor : null;
    lastEditor = ed;
    const usable = enabled && !!ed && ed.isEditable !== false;
    container.classList.toggle('is-disabled', !usable);
    let can = null;
    if (usable) { try { can = ed.can(); } catch { can = null; } }

    controls.forEach((c) => {
      const en = usable && safeCan(() => c.isEnabled(ed, can));
      setDisabled(c.el, !en);
      if (c.isActive) setPressed(c.el, usable && safeActive(c.isActive, ed));
    });

    // Style: current block style name + icon.
    const st = usable ? computeStyle(ed) : { id: 'paragraph', label: t('Texte normal'), icon: 'paragraph' };
    currentStyle = st.id;
    ddStyle.setLabel(st.label);
    ddStyle.setIcon(st.icon);
    ddStyle.btn.title = t('Style de texte : {style}', { style: st.label });

    // Alignment: the button icon shows the current alignment.
    const al = ALIGNMENTS.find((a) => a.id === (usable ? currentAlign(ed) : 'left')) || ALIGNMENTS[0];
    ddAlign.setIcon(al.icon);
    ddAlign.btn.title = t('Alignement : {align}', { align: t(al.label) });

    // Lists: the icon shows the kind of list around the caret.
    const para = usable ? currentPara(ed) : null;
    ddPara.setIcon(para ? para.icon : 'lists');
    ddPara.btn.title = para ? t('Listes : {type}', { type: t(para.label) }) : t('Listes');

    syncHighlightSwatch();
    ddText.btn.title = t('Mise en forme (masqué, code en ligne, citation, effacer)');
    ddInsert.btn.title = t('Insérer (tableau, bloc de code, séparateur, groupe, lien, fichier)');

    if (!usable && activeFlyout && container.contains(activeFlyout.anchor)) closeFlyout();
    refreshRoving();
  }

  function setEnabled(value) {
    if (enabled === !!value) return; // the app calls update() right after
    enabled = !!value;
    update(enabled ? (lastEditor || liveEditor()) : lastEditor);
  }

  // ---- UI language ---------------------------------------------------------------------------
  /** (Re)applies every static text of the toolbar in the current language; state comes from update(). */
  function applyTexts() {
    container.setAttribute('aria-label', t('Barre de mise en forme'));
    row.querySelectorAll('.tb-btn').forEach(setButtonText);
    [ddAlign, ddText, ddPara, ddInsert].forEach((dd) => dd.setLabel(dd.label));
  }
  applyTexts();
  const offLanguage = onLanguageChange(() => {
    if (destroyed) return;
    // Open menus were built in the previous language: close them (their state is not lost).
    if (activeFlyout && container.contains(activeFlyout.anchor)) closeFlyout();
    if (menuAnchorOpen) closeContextMenu();
    applyTexts();
    update(lastEditor || liveEditor());
    queueLayout(); // label widths changed
  });

  function destroy() {
    destroyed = true;
    offLanguage();
    ro?.disconnect();
    window.removeEventListener('resize', queueLayout);
    window.removeEventListener('pointerdown', onWindowPointerDown, true);
    if (activeFlyout && container.contains(activeFlyout.anchor)) closeFlyout();
    container.textContent = '';
    container.classList.remove('tb', 'is-disabled', 'tb-compact');
  }

  update(liveEditor());

  return {
    update,
    setEnabled,
    layout: queueLayout,
    destroy,
    // Entry points for menus / shortcuts owned by the app (e.g. Ctrl+K):
    openLinkDialog: () => insertUrlFlow(),
    openFileLinkPicker: () => pickFilesFlow(),
    openPathDialog: () => insertPathFlow(),
    openDividerDialog: () => insertDividerFlow(),
    openTablePicker,
    /** Current compact level (number of dropdown labels hidden) and overflowed group ids — for tests. */
    _layoutState: () => ({ compactLevel, hidden: hiddenGroups.map((g) => g.id) }),
  };
}
