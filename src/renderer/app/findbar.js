// Notepad-like find / replace bar + "Atteindre la ligne" dialog.
//
// createFindBar(container /* #findbar */, { getEditor }) →
//   { open({ replace = false, term } = {}), close({ focus = true } = {}), isOpen(), refresh(), findNext(), findPrevious() }
// showGoToLine(editor) → Promise<boolean>
// getLineStarts(doc) → number[] (position of the start of every line), lineNumberAt(doc, pos) → 1-based line
//
// The bar floats at the top-right of the editor area (position: fixed, placed from #editors' rectangle).
import { TextSelection } from '@tiptap/pm/state';
import { icon } from '../ui/icons.js';
import { showMenuAt, closeContextMenu } from '../ui/contextMenu.js';
import { promptDialog, toast } from '../ui/dialogs.js';
import { searchPluginKey, onlyFoldedResults, expandGroupsAround, textblockText, scrollRangeIntoView } from '../editor/ext/search.js';
import { onSettingsChange } from './settings.js';
import { t, tp, getLocale, onLanguageChange } from '../i18n.js';

// Options and last terms live for the whole session (all tabs share them, like Notepad).
const searchOptions = { caseSensitive: false, wholeWord: false, regex: false };
let lastTerm = '';
let lastReplacement = '';

const ONLY_FOLDED = 'Tous les résultats sont dans des éléments repliés.';
const LARGE_DOC = 150000; // doc.content.size above which typing in the box is debounced

function ic(name, size = 16) {
  try { return icon(name, size) || ''; } catch { return ''; }
}

function usable(ed) {
  return ed && !ed.isDestroyed && ed.view && typeof ed.commands?.setSearch === 'function' ? ed : null;
}

const fmt = (n) => n.toLocaleString(getLocale());

function selectedSingleLine(ed) {
  const { from, to, empty, ranges } = ed.state.selection;
  if (empty || ranges.length > 1 || to - from > 500) return ''; // several table cells: no single text to look for
  const text = ed.state.doc.textBetween(from, to, '\n', '\n');
  return text && !text.includes('\n') ? text : '';
}

export function createFindBar(container, { getEditor } = {}) {
  if (!container) throw new Error('createFindBar: conteneur manquant');
  container.classList.add('findbar');
  container.setAttribute('role', 'search');
  // Texts are filled by applyTexts() (current UI language), again on every language change.
  container.innerHTML = `
    <div class="fb-card">
      <div class="fb-row fb-row-find">
        <button type="button" class="fb-btn fb-toggle" aria-expanded="false" aria-controls="fb-replace-row">${ic('chevronDown')}</button>
        <div class="fb-field">
          <input type="text" class="fb-input fb-find" spellcheck="false" autocomplete="off" />
          <span class="fb-count" aria-live="polite"></span>
        </div>
        <button type="button" class="fb-btn fb-prev">${ic('arrowUp')}</button>
        <button type="button" class="fb-btn fb-next">${ic('arrowDown')}</button>
        <button type="button" class="fb-btn fb-options" aria-haspopup="menu">${ic('more')}</button>
        <button type="button" class="fb-btn fb-close">${ic('closeLarge')}</button>
      </div>
      <div class="fb-row fb-row-replace" id="fb-replace-row" hidden>
        <span class="fb-spacer" aria-hidden="true"></span>
        <div class="fb-field">
          <input type="text" class="fb-input fb-replace" spellcheck="false" autocomplete="off" />
        </div>
        <button type="button" class="fb-text-btn fb-replace-one"></button>
        <button type="button" class="fb-text-btn fb-replace-all"></button>
      </div>
      <div class="fb-message" hidden></div>
    </div>`;

  const $ = (sel) => container.querySelector(sel);
  const card = $('.fb-card');
  const toggleBtn = $('.fb-toggle');
  const findInput = $('.fb-find');
  const replaceInput = $('.fb-replace');
  const countEl = $('.fb-count');
  const findField = findInput.parentElement;
  const prevBtn = $('.fb-prev');
  const nextBtn = $('.fb-next');
  const optionsBtn = $('.fb-options');
  const closeBtn = $('.fb-close');
  const replaceRow = $('.fb-row-replace');
  const replaceOneBtn = $('.fb-replace-one');
  const replaceAllBtn = $('.fb-replace-all');
  const messageEl = $('.fb-message');

  const setTip = (el, aria, title = aria) => {
    el.setAttribute('aria-label', aria);
    el.title = title;
  };
  /** Static texts in the current UI language (dynamic ones come from setReplaceVisible / updateUI). */
  function applyTexts() {
    container.setAttribute('aria-label', t('Rechercher et remplacer'));
    findInput.placeholder = t('Rechercher');
    findInput.setAttribute('aria-label', t('Rechercher'));
    replaceInput.placeholder = t('Remplacer');
    replaceInput.setAttribute('aria-label', t('Remplacer'));
    setTip(prevBtn, t('Résultat précédent'), t('Précédent (Maj+Entrée)'));
    setTip(nextBtn, t('Résultat suivant'), t('Suivant (Entrée)'));
    setTip(optionsBtn, t('Options de recherche'));
    setTip(closeBtn, t('Fermer'), t('Fermer (Échap)'));
    replaceOneBtn.textContent = t('Remplacer');
    replaceOneBtn.title = t('Remplacer (Entrée)');
    replaceAllBtn.textContent = t('Remplacer tout');
    replaceAllBtn.title = t('Remplacer tout (Ctrl+Alt+Entrée)');
  }
  applyTexts();

  let opened = false;
  let replaceVisible = false;
  let bound = null; // editor whose transactions we follow
  let unbind = null;
  let anchor = null; // doc position the incremental search starts from
  let debounce = null;
  let uiFrame = 0;

  const currentEditor = () => usable(getEditor?.());

  // ---- positioning ---------------------------------------------------------------------------
  function place() {
    if (!opened) return;
    const area = document.getElementById('editors') || document.getElementById('workspace');
    if (!area) return;
    const r = area.getBoundingClientRect();
    if (!r.width && !r.height) return;
    container.style.top = `${Math.round(r.top + 8)}px`;
    container.style.right = `${Math.round(Math.max(8, window.innerWidth - r.right + 20))}px`;
    container.style.maxWidth = `${Math.max(240, Math.round(r.width - 28))}px`;
  }
  window.addEventListener('resize', place);
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => place());
    const ws = document.getElementById('workspace');
    const eds = document.getElementById('editors');
    if (ws) ro.observe(ws);
    if (eds) ro.observe(eds);
  }

  // ---- editor binding ------------------------------------------------------------------------
  function onTransaction({ transaction }) {
    if (!transaction.getMeta(searchPluginKey) && (transaction.docChanged || transaction.selectionSet)) anchor = null;
    scheduleUI();
  }
  function onDestroy() {
    if (unbind) unbind();
    bound = null;
    unbind = null;
  }
  function bind(ed) {
    if (bound === ed) return;
    if (bound) {
      if (!bound.isDestroyed) bound.commands.clearSearch();
      if (unbind) unbind();
    }
    bound = ed || null;
    unbind = null;
    anchor = null;
    if (ed) {
      const target = ed;
      target.on('transaction', onTransaction);
      target.on('destroy', onDestroy);
      unbind = () => {
        target.off('transaction', onTransaction);
        target.off('destroy', onDestroy);
      };
    }
  }

  // ---- search --------------------------------------------------------------------------------
  function runSearch({ select = false, scroll = true } = {}) {
    clearTimeout(debounce);
    debounce = null;
    const ed = currentEditor();
    if (!ed) { updateUI(); return; }
    bind(ed);
    const term = findInput.value;
    if (anchor === null) anchor = ed.state.selection.from;
    ed.commands.setSearch({ term, ...searchOptions, from: anchor, select: select && !!term, scroll });
    updateUI();
  }

  /** Makes sure the editor searches what the box shows (flushes a pending debounce). */
  function ensureSearch() {
    const ed = currentEditor();
    if (!ed) return null;
    bind(ed);
    const st = ed.storage.search;
    if (debounce || st.term !== findInput.value || st.caseSensitive !== searchOptions.caseSensitive
      || st.wholeWord !== searchOptions.wholeWord || st.regex !== searchOptions.regex) {
      runSearch({ select: false, scroll: false });
    }
    return ed;
  }

  function step(dir) {
    const ed = ensureSearch();
    if (!ed || !findInput.value) return false;
    const ok = dir > 0 ? ed.commands.findNext() : ed.commands.findPrevious();
    anchor = ed.state.selection.from;
    updateUI();
    return ok;
  }

  function replaceOne() {
    const ed = ensureSearch();
    if (!ed || !ed.isEditable) return;
    lastReplacement = replaceInput.value;
    if (!ed.commands.replaceCurrent(replaceInput.value)) ed.commands.findNext();
    anchor = ed.state.selection.from;
    updateUI();
  }

  function replaceAll() {
    const ed = ensureSearch();
    if (!ed || !ed.isEditable || !findInput.value) return;
    lastReplacement = replaceInput.value;
    ed.commands.replaceAll(replaceInput.value);
    const n = ed.storage.search.lastReplaceCount || 0;
    anchor = null;
    updateUI();
    if (n) toast(tp(n, '{n} remplacement effectué.', '{n} remplacements effectués.', { n: fmt(n) }), { kind: 'success' });
    else toast(t('Impossible de trouver « {term} ».', { term: findInput.value }), { kind: 'info' });
  }

  // ---- UI ------------------------------------------------------------------------------------
  function scheduleUI() {
    if (uiFrame) return;
    uiFrame = requestAnimationFrame(() => { uiFrame = 0; updateUI(); });
  }

  function setReplaceVisible(v) {
    replaceVisible = !!v;
    replaceRow.hidden = !replaceVisible;
    card.classList.toggle('with-replace', replaceVisible);
    toggleBtn.setAttribute('aria-expanded', String(replaceVisible));
    const label = replaceVisible ? t('Masquer le remplacement') : t('Afficher le remplacement');
    toggleBtn.setAttribute('aria-label', label);
    toggleBtn.title = label;
  }

  function updateUI() {
    if (!opened) return;
    const ed = currentEditor();
    const hasOptions = searchOptions.caseSensitive || searchOptions.wholeWord || searchOptions.regex;
    optionsBtn.classList.toggle('has-options', hasOptions);
    if (!ed) {
      card.classList.add('disabled');
      for (const n of [findInput, replaceInput, prevBtn, nextBtn, optionsBtn, toggleBtn, replaceOneBtn, replaceAllBtn]) n.disabled = true;
      countEl.textContent = '';
      findField.classList.remove('error');
      messageEl.hidden = false;
      messageEl.textContent = t('Recherche indisponible pour ce fichier volumineux.');
      return;
    }
    card.classList.remove('disabled');
    messageEl.hidden = true;
    findInput.disabled = false;
    replaceInput.disabled = false;
    optionsBtn.disabled = false;
    toggleBtn.disabled = false;
    const st = ed.storage.search;
    const pending = !!debounce || st.term !== findInput.value;
    const n = st.results?.length || 0;
    findField.classList.toggle('error', !!st.error && !pending);
    countEl.title = '';
    if (!findInput.value) countEl.textContent = '';
    else if (pending) countEl.textContent = countEl.textContent || '…';
    else if (st.error) { countEl.textContent = t('Expression non valide'); countEl.title = t(st.error); }
    else if (!n) countEl.textContent = t('Aucun résultat');
    else if (onlyFoldedResults(ed.state)) {
      countEl.textContent = tp(n, '{n} résultat replié', '{n} résultats repliés', { n: `${fmt(n)}${st.capped ? '+' : ''}` });
      countEl.title = t(ONLY_FOLDED);
    } else {
      const total = `${fmt(n)}${st.capped ? '+' : ''}`;
      countEl.textContent = st.index >= 0
        ? t('{i} sur {n}', { i: fmt(st.index + 1), n: total })
        : tp(st.capped ? 2 : n, '{n} résultat', '{n} résultats', { n: total });
    }
    findField.classList.toggle('no-results', !!findInput.value && !pending && !st.error && !n);
    const canStep = !!findInput.value && (pending || n > 0);
    prevBtn.disabled = !canStep;
    nextBtn.disabled = !canStep;
    const canReplace = canStep && ed.isEditable;
    replaceOneBtn.disabled = !canReplace;
    replaceAllBtn.disabled = !canReplace;
  }

  function toggleOption(key) {
    searchOptions[key] = !searchOptions[key];
    runSearch({ select: false, scroll: true });
  }

  function showOptions() {
    const items = [
      { label: t('Respecter la casse'), icon: ic('caseSensitive'), shortcut: 'Alt+C', checked: searchOptions.caseSensitive, action: () => { toggleOption('caseSensitive'); findInput.focus(); } },
      { label: t('Mot entier'), icon: ic('wholeWord'), shortcut: 'Alt+W', checked: searchOptions.wholeWord, action: () => { toggleOption('wholeWord'); findInput.focus(); } },
      { label: t('Expressions régulières'), icon: ic('regex'), shortcut: 'Alt+R', checked: searchOptions.regex, action: () => { toggleOption('regex'); findInput.focus(); } },
    ];
    showMenuAt(optionsBtn, items);
  }

  // ---- events --------------------------------------------------------------------------------
  findInput.addEventListener('input', () => {
    lastTerm = findInput.value;
    const ed = currentEditor();
    clearTimeout(debounce);
    debounce = null;
    if (ed && ed.state.doc.content.size > LARGE_DOC) {
      debounce = setTimeout(() => runSearch({ select: true }), 180);
      updateUI();
    } else runSearch({ select: true });
  });
  replaceInput.addEventListener('input', () => { lastReplacement = replaceInput.value; });

  function commonKeys(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      api.close();
      return true;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      const k = e.key.toLowerCase();
      const map = { c: 'caseSensitive', w: 'wholeWord', r: 'regex' };
      if (map[k]) {
        e.preventDefault();
        e.stopPropagation();
        toggleOption(map[k]);
        return true;
      }
    }
    return false;
  }

  findInput.addEventListener('keydown', (e) => {
    if (commonKeys(e)) return;
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      if ((e.ctrlKey || e.metaKey) && e.altKey) { replaceAll(); return; }
      step(e.shiftKey ? -1 : 1);
    }
  });
  replaceInput.addEventListener('keydown', (e) => {
    if (commonKeys(e)) return;
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      if ((e.ctrlKey || e.metaKey) && e.altKey) replaceAll();
      else if (e.shiftKey) step(-1);
      else replaceOne();
    }
  });
  card.addEventListener('keydown', (e) => {
    if (e.target === findInput || e.target === replaceInput) return;
    commonKeys(e);
  });

  toggleBtn.addEventListener('click', () => {
    setReplaceVisible(!replaceVisible);
    (replaceVisible ? replaceInput : findInput).focus();
    place();
  });
  prevBtn.addEventListener('click', () => step(-1));
  nextBtn.addEventListener('click', () => step(1));
  optionsBtn.addEventListener('click', showOptions);
  closeBtn.addEventListener('click', () => api.close());
  replaceOneBtn.addEventListener('click', replaceOne);
  replaceAllBtn.addEventListener('click', replaceAll);

  // ---- public API ----------------------------------------------------------------------------
  const api = {
    open({ replace = false, term } = {}) {
      const wasOpen = opened;
      const ed = currentEditor();
      opened = true;
      container.hidden = false;
      setReplaceVisible(replace ? true : wasOpen && replaceVisible);
      if (ed) bind(ed);
      const prefill = typeof term === 'string' ? term : (ed ? selectedSingleLine(ed) : '');
      if (prefill) findInput.value = prefill;
      else if (!findInput.value && lastTerm) findInput.value = lastTerm;
      lastTerm = findInput.value;
      if (!replaceInput.value && lastReplacement) replaceInput.value = lastReplacement;
      place();
      if (ed) {
        anchor = ed.state.selection.from;
        runSearch({ select: false, scroll: false });
      } else updateUI();
      const focusTarget = replace && findInput.value && !findInput.disabled ? replaceInput : findInput;
      if (!focusTarget.disabled) {
        focusTarget.focus();
        focusTarget.select();
      } else closeBtn.focus();
    },

    close({ focus = true } = {}) {
      if (!opened) return;
      opened = false;
      clearTimeout(debounce);
      debounce = null;
      if (uiFrame) { cancelAnimationFrame(uiFrame); uiFrame = 0; }
      const hadFocus = container.contains(document.activeElement);
      container.hidden = true;
      closeContextMenu();
      const ed = bound && !bound.isDestroyed ? bound : null;
      bind(null); // also clears the decorations of the bound editor
      const target = currentEditor() || ed;
      if (focus && target && (hadFocus || document.activeElement === document.body)) target.view.focus();
    },

    isOpen: () => opened,

    /** Call when the document or the active tab changed: rebinds and resyncs the counter. */
    refresh() {
      if (!opened) return;
      const ed = currentEditor();
      if (ed !== bound) {
        bind(ed);
        if (ed) runSearch({ select: false, scroll: false });
      }
      place();
      updateUI();
    },

    /** F3: next match. Works with the bar closed (repeats the last search silently). */
    findNext: () => repeat(1),
    /** Shift+F3: previous match. */
    findPrevious: () => repeat(-1),
  };

  function repeat(dir) {
    if (opened) {
      if (!findInput.value) { findInput.focus(); return false; }
      return step(dir);
    }
    const ed = currentEditor();
    if (!lastTerm || !ed) { api.open(); return false; }
    ed.commands.setSearch({ term: lastTerm, ...searchOptions, scroll: false });
    const ok = dir > 0 ? ed.commands.findNext() : ed.commands.findPrevious();
    const error = ed.storage.search.error;
    const folded = !ok && onlyFoldedResults(ed.state);
    ed.commands.clearSearch();
    if (error) toast(t(error), { kind: 'error' });
    else if (folded) toast(t(ONLY_FOLDED), { kind: 'info' });
    else if (!ok) toast(t('Impossible de trouver « {term} ».', { term: lastTerm }), { kind: 'info' });
    return ok;
  }

  // Live language switch: texts only — the terms, options, results and replace row stay as they are.
  onLanguageChange(() => {
    applyTexts();
    setReplaceVisible(replaceVisible);
    updateUI();
  });

  // « Déplier automatiquement pendant la recherche » switched while the bar is open: the counter depends on it.
  onSettingsChange((_s, changed) => {
    if (opened && 'searchUnfold' in changed) runSearch({ select: false, scroll: false });
  });

  container.hidden = true;
  setReplaceVisible(false);
  return api;
}

// ---------------------------------------------------------------------------------------------
// Lines & "Atteindre la ligne"
// ---------------------------------------------------------------------------------------------

/**
 * Start position of every line: one line per textblock in document order; code blocks count one line
 * per "\n"-separated line of their text.
 */
export function getLineStarts(doc) {
  const starts = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const base = pos + 1;
    starts.push(base);
    if (node.type.spec.code) {
      const text = textblockText(node);
      for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(base + i + 1);
    }
    return false;
  });
  if (!starts.length) starts.push(TextSelection.atStart(doc).from);
  return starts;
}

/** 1-based line number containing pos. */
export function lineNumberAt(doc, pos, starts = getLineStarts(doc)) {
  let lo = 0;
  let hi = starts.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= pos) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans + 1;
}

export async function showGoToLine(editor) {
  if (!editor || editor.isDestroyed || !editor.view) return false;
  const starts = getLineStarts(editor.state.doc);
  const max = starts.length;
  const current = lineNumberAt(editor.state.doc, editor.state.selection.head, starts);
  const answer = await promptDialog({
    title: t('Atteindre la ligne'),
    message: t('Numéro de ligne :'),
    value: String(current),
    placeholder: t('1 à {max}', { max: fmt(max) }),
    confirmText: t('Atteindre'),
    cancelText: t('Annuler'),
    validate: (v) => {
      const text = String(v).trim();
      if (!/^\d+$/.test(text)) return t('Saisissez un numéro de ligne valide.');
      const n = Number(text);
      if (n < 1) return t('Le numéro de ligne doit être supérieur ou égal à 1.');
      if (n > max) return t('Le numéro de ligne dépasse le nombre total de lignes');
      return null;
    },
  });
  if (editor.isDestroyed) return false;
  if (answer === null || answer === undefined) { editor.view.focus(); return false; }
  const fresh = getLineStarts(editor.state.doc);
  const n = Math.min(Math.max(1, parseInt(String(answer).trim(), 10) || 1), fresh.length);
  const pos = fresh[n - 1];
  editor.view.focus();
  const tr = editor.state.tr;
  expandGroupsAround(tr, pos);
  tr.setSelection(TextSelection.create(tr.doc, pos)).scrollIntoView();
  tr.setMeta('addToHistory', false);
  editor.view.dispatch(tr);
  scrollRangeIntoView(editor.view, pos, pos);
  return true;
}
