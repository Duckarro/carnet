// Outline side panel "Plan".
//
// createOutline(container /* <aside id="outline"> */, { getEditor })
//   → { update(editor), setVisible(bool), isVisible(), refresh(), destroy() }
//
// Lists headings (indented by level), dividers and groups (tree; collapsed groups and collapsed divider
// sections hide their content). Groups and dividers show a chevron that toggles their collapsed state.
// Clicking an entry moves the caret there and scrolls the block near the top of the editor.
// The close button dispatches a bubbling `outline-close` CustomEvent on the container (the app updates
// the "outline" setting) and hides the panel.

import { TextSelection } from '@tiptap/pm/state';
import { icon } from './icons.js';
import { t, onLanguageChange } from '../i18n.js';
import { shownText } from '../editor/ext/smartlink.js';

const MIN_WIDTH = 200;
const MAX_WIDTH = 480;
const DEFAULT_WIDTH = 260;
const REBUILD_DELAY = 200;
const INDENT = 14; // px per level

// Width is remembered in memory for the lifetime of the window (shared by all instances).
let panelWidth = DEFAULT_WIDTH;

const clampWidth = (w) => Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w)));
const cleanText = (s) => String(s ?? '').replace(/[\s\u00a0]+/g, ' ').trim();
const escapeAttr = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Pure: walks a ProseMirror doc and returns the outline entries.
 * @returns {{ entries: Array<{type:'heading'|'divider'|'group', level:number, text:string, pos:number,
 *   depth:number, indent:number, scopeEnd:number, collapsed?:boolean, collapsible?:boolean}>,
 *   groups:number, collapsedGroups:number, dividers:number, collapsedDividers:number }}
 *   `depth` = number of enclosing groups; `indent` = visual indent level; `scopeEnd` = end of the
 *   enclosing group (or of the group itself for group entries) — used to find the entry holding the caret.
 *   Dividers: `collapsible` = their section is not empty; `dividers` counts the collapsible ones,
 *   `collapsedDividers` every collapsed one.
 */
export function collectOutline(doc) {
  const entries = [];
  let groups = 0;
  let collapsedGroups = 0;
  let dividers = 0;
  let collapsedDividers = 0;

  const walk = (node, contentStart, depth, scopeEnd, parentHidden) => {
    let sectionHidden = false; // inside the section of a collapsed divider (siblings up to the next divider)
    node.forEach((child, offset, index) => {
      const pos = contentStart + offset;
      const name = child.type.name;
      if (name === 'divider') {
        const collapsed = !!child.attrs.collapsed;
        const collapsible = index < node.childCount - 1 && node.child(index + 1).type.name !== 'divider';
        if (collapsible) dividers += 1;
        if (collapsed) collapsedDividers += 1;
        sectionHidden = collapsed;
        if (!parentHidden) {
          entries.push({ type: 'divider', level: 0, text: cleanText(child.textContent), pos, depth, indent: depth, scopeEnd, collapsed, collapsible });
        }
        return;
      }
      const hidden = parentHidden || sectionHidden;
      if (name === 'heading') {
        const level = Math.min(6, Math.max(1, Number(child.attrs.level) || 1));
        if (!hidden) {
          entries.push({ type: 'heading', level, text: cleanText(shownText(child)), pos, depth, indent: depth + level - 1, scopeEnd });
        }
        return;
      }
      if (name === 'group') {
        groups += 1;
        const collapsed = !!child.attrs.collapsed;
        if (collapsed) collapsedGroups += 1;
        const end = pos + child.nodeSize;
        const titleNode = child.firstChild && child.firstChild.type.name === 'groupTitle' ? child.firstChild : null;
        if (!hidden) {
          entries.push({ type: 'group', level: 0, text: cleanText(titleNode && shownText(titleNode)), pos, depth, indent: depth, scopeEnd: end, collapsed });
        }
        walk(child, pos + 1, depth + 1, end, hidden || collapsed);
        return;
      }
      // Descend through containers (blockquotes, lists…), never into textblocks or atoms.
      if (!child.isTextblock && !child.isLeaf && !child.isAtom && child.childCount) {
        walk(child, pos + 1, depth, scopeEnd, hidden);
      }
    });
  };
  walk(doc, 0, 0, doc.content.size, false);
  return { entries, groups, collapsedGroups, dividers, collapsedDividers };
}

/** Pure: index of the entry "containing" position `head` (last entry starting before it, within its scope). */
export function findCurrentEntry(entries, head) {
  let found = -1;
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i];
    if (e.pos > head) break;
    if (head <= e.scopeEnd) found = i;
  }
  return found;
}

const entrySignature = (e) => `${e.type}|${e.level}|${e.indent}|${e.collapsed ? 1 : 0}|${e.collapsible ? 1 : 0}|${e.text}`;
const EMPTY_DATA = Object.freeze({ entries: [], groups: 0, collapsedGroups: 0, dividers: 0, collapsedDividers: 0 });
/** Entry with a chevron (group, or divider whose section is not empty / is collapsed). */
const isToggleable = (e) => !!e && (e.type === 'group' || (e.type === 'divider' && (e.collapsible || e.collapsed)));

function findScroller(el) {
  for (let n = el?.parentElement; n && n !== document.body; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY;
    if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && n.scrollHeight > n.clientHeight) return n;
  }
  return document.scrollingElement || document.documentElement;
}

export function createOutline(container, { getEditor } = {}) {
  let visible = !container.hidden;
  let destroyed = false;
  let builtEditor = null;
  let builtDoc = null;
  let data = EMPTY_DATA;
  let signature = null;
  let currentIndex = -1;
  let rebuildTimer = null;
  let pendingEditor = null;

  const liveEditor = () => {
    let ed = null;
    try { ed = getEditor?.() ?? null; } catch { ed = null; }
    return ed && !ed.isDestroyed ? ed : null;
  };
  const hasCommand = (ed, name) => !!ed && typeof ed.commands?.[name] === 'function';

  // ---- DOM ------------------------------------------------------------------------------------
  container.classList.add('ol-panel');
  container.textContent = '';
  container.style.width = `${panelWidth}px`;

  const resizer = document.createElement('div');
  resizer.className = 'ol-resizer';
  resizer.tabIndex = 0;
  resizer.setAttribute('role', 'separator');
  resizer.setAttribute('aria-orientation', 'vertical');
  resizer.setAttribute('aria-valuemin', String(MIN_WIDTH));
  resizer.setAttribute('aria-valuemax', String(MAX_WIDTH));

  const header = document.createElement('div');
  header.className = 'ol-header';
  const titleId = `ol-title-${Math.random().toString(36).slice(2, 8)}`;
  header.innerHTML = `<h2 class="ol-title" id="${titleId}"></h2><div class="ol-actions"></div>`;
  const titleEl = header.querySelector('.ol-title');
  const actions = header.querySelector('.ol-actions');

  /** `label`: French source text, applied (translated) by applyTexts. */
  const mkBtn = (name, label, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ol-btn';
    b.dataset.label = label;
    b.innerHTML = icon(name, 16);
    b.addEventListener('click', onClick);
    actions.appendChild(b);
    return b;
  };
  const collapseAllBtn = mkBtn('collapseAll', 'Tout réduire', () => setAllCollapsed(true));
  const expandAllBtn = mkBtn('expandAll', 'Tout développer', () => setAllCollapsed(false));
  const closeBtn = mkBtn('closeLarge', 'Fermer le plan', () => {
    container.dispatchEvent(new CustomEvent('outline-close', { bubbles: true }));
    setVisible(false);
    focusEditor();
  });
  closeBtn.classList.add('ol-close');

  const body = document.createElement('div');
  body.className = 'ol-body';
  const list = document.createElement('div');
  list.className = 'ol-list';
  list.setAttribute('role', 'tree');
  list.setAttribute('aria-labelledby', titleId);
  const empty = document.createElement('p');
  empty.className = 'ol-empty';
  empty.hidden = true;
  body.append(list, empty);

  container.append(resizer, header, body);

  // ---- UI language -----------------------------------------------------------------------------
  let emptyKey = ''; // French source of the empty-state message ('' = none)
  function applyTexts() {
    container.setAttribute('aria-label', t('Plan du document'));
    resizer.setAttribute('aria-label', t('Redimensionner le plan'));
    resizer.title = t('Faire glisser pour redimensionner (double-clic : taille par défaut)');
    titleEl.textContent = t('Plan');
    actions.querySelectorAll('.ol-btn').forEach((b) => {
      const label = t(b.dataset.label);
      b.title = label;
      b.setAttribute('aria-label', label);
    });
  }
  applyTexts();

  // ---- Width / resizing ------------------------------------------------------------------------
  function applyWidth(w) {
    panelWidth = clampWidth(w);
    container.style.width = `${panelWidth}px`;
    resizer.setAttribute('aria-valuenow', String(panelWidth));
  }
  applyWidth(panelWidth);

  resizer.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = container.getBoundingClientRect().width;
    resizer.setPointerCapture(e.pointerId);
    container.classList.add('is-resizing');
    const onMove = (ev) => applyWidth(startW + (startX - ev.clientX));
    const onUp = () => {
      resizer.removeEventListener('pointermove', onMove);
      resizer.removeEventListener('pointerup', onUp);
      resizer.removeEventListener('pointercancel', onUp);
      container.classList.remove('is-resizing');
    };
    resizer.addEventListener('pointermove', onMove);
    resizer.addEventListener('pointerup', onUp);
    resizer.addEventListener('pointercancel', onUp);
  });
  resizer.addEventListener('dblclick', () => applyWidth(DEFAULT_WIDTH));
  resizer.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 48 : 16;
    if (e.key === 'ArrowLeft') applyWidth(panelWidth + step);
    else if (e.key === 'ArrowRight') applyWidth(panelWidth - step);
    else if (e.key === 'Home') applyWidth(MIN_WIDTH);
    else if (e.key === 'End') applyWidth(MAX_WIDTH);
    else return;
    e.preventDefault();
  });

  // ---- Rendering -------------------------------------------------------------------------------
  function renderEntries() {
    const focusedIndex = list.contains(document.activeElement) ? Number(document.activeElement.dataset.index) : -1;
    list.textContent = '';
    const frag = document.createDocumentFragment();
    data.entries.forEach((e, i) => {
      const item = document.createElement('div');
      item.className = `ol-item ol-${e.type}${e.type === 'heading' ? ` ol-h${e.level}` : ''}`;
      item.setAttribute('role', 'treeitem');
      item.setAttribute('aria-level', String(e.indent + 1));
      item.dataset.index = String(i);
      item.tabIndex = -1;
      item.style.setProperty('--ol-indent', `${e.indent * INDENT}px`);

      let glyph = '';
      let text = e.text;
      let placeholder = false;
      const chevron = () => {
        item.setAttribute('aria-expanded', String(!e.collapsed));
        let tipText;
        if (e.type === 'group') tipText = e.collapsed ? t('Développer le groupe') : t('Réduire le groupe');
        else tipText = e.collapsed ? t('Développer la section') : t('Réduire la section');
        return `<span class="ol-chevron" title="${escapeAttr(tipText)}" aria-hidden="true">`
          + `${icon(e.collapsed ? 'chevronRight' : 'chevronDown', 16)}</span>`;
      };
      if (e.type === 'group') {
        glyph = chevron();
        if (!text) { text = t('Groupe sans titre'); placeholder = true; }
      } else if (e.type === 'divider') {
        glyph = (isToggleable(e) ? chevron() : '<span class="ol-chevron ol-chevron-spacer" aria-hidden="true"></span>')
          + '<span class="ol-glyph ol-rule" aria-hidden="true"></span>';
        if (!text) { text = t('Séparateur'); placeholder = true; }
      } else {
        glyph = `<span class="ol-glyph ol-level" aria-hidden="true">H${e.level}</span>`;
        if (!text) { text = t('Titre vide'); placeholder = true; }
      }
      item.innerHTML = `${glyph}<span class="ol-text"></span>`;
      const textEl = item.querySelector('.ol-text');
      textEl.textContent = text;
      if (placeholder) textEl.classList.add('is-placeholder');
      item.title = text;
      frag.appendChild(item);
    });
    list.appendChild(frag);
    currentIndex = -1;

    const items = list.children;
    if (focusedIndex >= 0 && items.length) {
      const target = items[Math.min(focusedIndex, items.length - 1)];
      target.tabIndex = 0;
      target.focus({ preventScroll: true });
    } else if (items.length) {
      items[0].tabIndex = 0;
    }
  }

  /** `key`: French source of the message ('' hides it); translated now and again on language change. */
  function renderEmpty(key) {
    emptyKey = key;
    const message = key ? t(key) : '';
    empty.textContent = message;
    empty.hidden = !message;
    list.hidden = !!message;
  }

  function updateHeaderButtons(ed) {
    const groupsCmd = hasCommand(ed, 'setAllGroupsCollapsed');
    const dividersCmd = hasCommand(ed, 'setAllDividersCollapsed');
    const canCollapse = (groupsCmd && data.groups > data.collapsedGroups)
      || (dividersCmd && data.dividers > 0 && data.entries.some((x) => x.type === 'divider' && x.collapsible && !x.collapsed));
    const canExpand = (groupsCmd && data.collapsedGroups > 0) || (dividersCmd && data.collapsedDividers > 0);
    collapseAllBtn.disabled = !canCollapse;
    expandAllBtn.disabled = !canExpand;
  }

  function rebuildNow(editor = liveEditor()) {
    clearTimeout(rebuildTimer);
    rebuildTimer = null;
    if (destroyed) return;
    const ed = editor && !editor.isDestroyed ? editor : null;
    builtEditor = ed;
    if (!ed) {
      builtDoc = null;
      data = EMPTY_DATA;
      signature = null;
      list.textContent = '';
      renderEmpty('Le plan n’est pas disponible pour ce document.');
      updateHeaderButtons(null);
      return;
    }
    builtDoc = ed.state.doc;
    data = collectOutline(builtDoc);
    const sig = data.entries.map(entrySignature).join('\n');
    if (sig !== signature) {
      signature = sig;
      renderEntries();
    }
    renderEmpty(data.entries.length ? '' : 'Ajoutez des titres, séparateurs ou groupes pour construire le plan.');
    updateHeaderButtons(ed);
    updateCurrent(ed);
  }

  function scheduleRebuild() {
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => rebuildNow(liveEditor()), REBUILD_DELAY);
  }

  function updateCurrent(ed) {
    if (!ed || ed.state.doc !== builtDoc) return;
    const idx = findCurrentEntry(data.entries, ed.state.selection.head);
    if (idx === currentIndex) return;
    list.querySelector('.ol-item.is-current')?.classList.remove('is-current');
    list.querySelector('.ol-item[aria-current]')?.removeAttribute('aria-current');
    currentIndex = idx;
    const el = idx >= 0 ? list.children[idx] : null;
    if (el) {
      el.classList.add('is-current');
      el.setAttribute('aria-current', 'location');
      if (!list.contains(document.activeElement)) {
        // Keep the highlighted entry visible without moving the page.
        const b = body.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        if (r.top < b.top || r.bottom > b.bottom) body.scrollTop += r.top - b.top - (b.height - r.height) / 2;
      }
    }
  }

  // ---- Actions ---------------------------------------------------------------------------------
  /** Fresh entry for item `index` (re-collects when the document changed since the last render). */
  function resolveEntry(ed, index) {
    const e = data.entries[index];
    if (!e) return null;
    if (ed.state.doc === builtDoc && builtEditor === ed) return e;
    const fresh = collectOutline(ed.state.doc).entries;
    const sameIndex = fresh[index];
    if (sameIndex && sameIndex.type === e.type && sameIndex.text === e.text) return sameIndex;
    return fresh.find((f) => f.type === e.type && f.text === e.text) || null;
  }

  function focusEditor() {
    const ed = liveEditor();
    try { ed?.view.focus(); } catch { /* ignore */ }
  }

  function navigate(index) {
    const ed = liveEditor();
    if (!ed) return;
    const e = resolveEntry(ed, index);
    if (!e) { rebuildNow(ed); return; }
    const { state, view } = ed;
    const node = state.doc.nodeAt(e.pos);
    if (!node) return;
    // Caret at the start of the heading / divider title / group title.
    const inside = e.type === 'group' ? e.pos + 2 : e.pos + 1;
    try {
      const $pos = state.doc.resolve(Math.min(inside, state.doc.content.size));
      const sel = TextSelection.near($pos);
      view.dispatch(state.tr.setSelection(sel));
    } catch (err) {
      console.warn('[outline] selection failed', err);
    }
    view.focus();
    scrollToPos(view, e.pos);
    updateCurrent(ed);
  }

  function scrollToPos(view, pos) {
    let target = null;
    try { target = view.nodeDOM(pos); } catch { target = null; }
    let top;
    const scroller = findScroller(view.dom);
    const sRect = scroller === document.scrollingElement || scroller === document.documentElement
      ? { top: 0 } : scroller.getBoundingClientRect();
    if (target instanceof Element) {
      top = target.getBoundingClientRect().top;
    } else {
      try { top = view.coordsAtPos(Math.min(pos + 1, view.state.doc.content.size)).top; } catch { return; }
    }
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const dest = Math.max(0, scroller.scrollTop + (top - sRect.top) - 16);
    scroller.scrollTo({ top: dest, behavior: reduce ? 'auto' : 'smooth' });
  }

  /** Toggles the group / divider section of entry `index`. */
  function toggleEntry(index) {
    const ed = liveEditor();
    if (!ed) return;
    const e = resolveEntry(ed, index);
    if (!isToggleable(e)) return;
    const command = e.type === 'group' ? 'toggleGroupCollapsed' : 'toggleDividerCollapsed';
    if (!hasCommand(ed, command)) return;
    try { ed.chain()[command](e.pos).run(); } catch (err) { console.error(err); }
    rebuildNow(ed);
    // Keep keyboard focus on the same entry.
    const again = data.entries.findIndex((x) => x.type === e.type && x.pos === e.pos);
    if (again >= 0 && list.contains(document.activeElement)) focusItem(again);
  }

  function setAllCollapsed(collapsed) {
    const ed = liveEditor();
    if (!ed) return;
    const groupsCmd = hasCommand(ed, 'setAllGroupsCollapsed');
    const dividersCmd = hasCommand(ed, 'setAllDividersCollapsed');
    if (!groupsCmd && !dividersCmd) return;
    try {
      let chain = ed.chain();
      if (groupsCmd) chain = chain.setAllGroupsCollapsed(collapsed);
      if (dividersCmd) chain = chain.setAllDividersCollapsed(collapsed);
      if (hasCommand(ed, 'setAllCodeBlocksCollapsed')) chain = chain.setAllCodeBlocksCollapsed(collapsed);
      chain.run();
    } catch (err) { console.error(err); }
    rebuildNow(ed);
  }

  function focusItem(index) {
    const items = [...list.children];
    if (!items.length) return;
    const i = Math.max(0, Math.min(items.length - 1, index));
    items.forEach((el, j) => { el.tabIndex = j === i ? 0 : -1; });
    items[i].focus();
    items[i].scrollIntoView({ block: 'nearest' });
  }

  list.addEventListener('mousedown', (e) => {
    // Avoid a focus flash on the list item: the editor gets the focus right after.
    if (e.button === 0 && e.target.closest('.ol-item')) e.preventDefault();
  });
  list.addEventListener('click', (e) => {
    const item = e.target.closest('.ol-item');
    if (!item) return;
    const index = Number(item.dataset.index);
    if (e.target.closest('.ol-chevron:not(.ol-chevron-spacer)')) toggleEntry(index);
    else navigate(index);
  });
  list.addEventListener('keydown', (e) => {
    const item = e.target.closest('.ol-item');
    if (!item) return;
    const index = Number(item.dataset.index);
    const entry = data.entries[index];
    switch (e.key) {
      case 'ArrowDown': focusItem(index + 1); break;
      case 'ArrowUp': focusItem(index - 1); break;
      case 'Home': focusItem(0); break;
      case 'End': focusItem(list.children.length - 1); break;
      case 'Enter':
      case ' ':
        navigate(index); break;
      case 'ArrowRight':
        if (isToggleable(entry) && entry.collapsed) toggleEntry(index);
        else if (isToggleable(entry)) focusItem(index + 1);
        break;
      case 'ArrowLeft':
        if (isToggleable(entry) && !entry.collapsed) toggleEntry(index);
        else {
          // Move to the enclosing group entry, if any.
          for (let i = index - 1; i >= 0; i -= 1) {
            const p = data.entries[i];
            if (p.type === 'group' && p.pos < entry.pos && entry.pos < p.scopeEnd) { focusItem(i); break; }
          }
        }
        break;
      case 'Escape': focusEditor(); break;
      default: return;
    }
    e.preventDefault();
  });
  list.addEventListener('focusin', (e) => {
    const item = e.target.closest('.ol-item');
    if (!item) return;
    [...list.children].forEach((el) => { el.tabIndex = el === item ? 0 : -1; });
  });

  // ---- Public API --------------------------------------------------------------------------------
  function update(editor) {
    if (destroyed) return;
    const ed = editor && !editor.isDestroyed ? editor : null;
    if (!visible) { pendingEditor = ed; return; }
    if (ed !== builtEditor) { rebuildNow(ed); return; }
    if (!ed) return;
    if (ed.state.doc !== builtDoc) scheduleRebuild();
    else updateCurrent(ed);
  }

  function setVisible(value) {
    const v = !!value;
    if (v === visible && container.hidden === !v) return;
    visible = v;
    container.hidden = !v;
    if (v) {
      rebuildNow(pendingEditor || liveEditor());
      pendingEditor = null;
    } else {
      clearTimeout(rebuildTimer);
      rebuildTimer = null;
      builtEditor = null; // force a full rebuild when shown again
      builtDoc = null;
    }
  }

  const offLanguage = onLanguageChange(() => {
    if (destroyed) return;
    applyTexts();
    renderEmpty(emptyKey);
    signature = null; // entries carry translated placeholders / tooltips: render them again
    if (visible && builtEditor && !builtEditor.isDestroyed) {
      rebuildNow(builtEditor);
    } else if (data.entries.length) {
      renderEntries();
    }
  });

  function destroy() {
    destroyed = true;
    offLanguage();
    clearTimeout(rebuildTimer);
    container.textContent = '';
    container.classList.remove('ol-panel', 'is-resizing');
  }

  if (visible) rebuildNow(liveEditor());

  return {
    update,
    setVisible,
    isVisible: () => visible,
    refresh: () => rebuildNow(liveEditor()),
    destroy,
  };
}
