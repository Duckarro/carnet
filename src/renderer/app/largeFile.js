// "Large file" mode: files > 3 MB are edited in a plain <textarea> (no formatting), with a minimal
// find / replace / go-to-line implementation since the find bar only drives TipTap editors.
import { promptDialog, toast } from '../ui/dialogs.js';
import { ic, escapeHtml, formatNumber } from './util.js';
import { t, tp } from '../i18n.js';

const bannerText = () => t("Fichier volumineux : la mise en forme et les liens enrichis sont désactivés pour garder l'édition fluide.");

let lastTerm = '';

/**
 * Builds the host element for a large-file tab.
 * @returns {{ host: HTMLElement, textarea: HTMLTextAreaElement }}
 */
export function createLargeHost(text, { wrap, spellcheck, onInput, onSelection, label }) {
  const host = document.createElement('div');
  host.className = 'editor-host large-host';
  host.innerHTML = `
    <div class="large-banner" role="note">${ic('info', 16)}<span class="large-banner-text">${escapeHtml(bannerText())}</span></div>
    <textarea class="large-textarea" spellcheck="${spellcheck ? 'true' : 'false'}" autocomplete="off" autocapitalize="off"
      aria-label="${escapeHtml(label || t('Document'))}" aria-multiline="true"></textarea>`;
  const textarea = host.querySelector('textarea');
  textarea.value = text;
  textarea.wrap = wrap ? 'soft' : 'off';
  textarea.addEventListener('input', () => onInput?.());
  const sel = () => onSelection?.();
  for (const evt of ['keyup', 'mouseup', 'select', 'focus']) textarea.addEventListener(evt, sel);
  textarea.addEventListener('selectionchange', sel);
  textarea.addEventListener('keydown', (e) => {
    // Tab inserts a tab character like Notepad instead of moving focus.
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      insertIntoTextarea(textarea, '\t');
    }
  });
  return { host, textarea };
}

/** Printing: a textarea only prints the lines it shows, so the active one is printed as a copy (app.css, @media print). */
export function setupLargePrint() {
  window.addEventListener('beforeprint', () => {
    const textarea = document.querySelector('.large-host:not([hidden]) > .large-textarea');
    if (!textarea) return;
    const copy = document.createElement('div');
    copy.className = 'print-copy';
    copy.textContent = textarea.value;
    textarea.after(copy);
  });
  window.addEventListener('afterprint', () => document.querySelectorAll('.print-copy').forEach((el) => el.remove()));
}

/** Language switch: re-labels the banner of a large-file host (the textarea and its undo history are kept). */
export function relabelLargeHost(host, label) {
  const span = host?.querySelector?.('.large-banner-text');
  if (span) span.textContent = bannerText();
  const ta = host?.querySelector?.('.large-textarea');
  if (ta && label) ta.setAttribute('aria-label', label);
}

/** Undo-friendly insertion at the caret (replaces the selection). */
export function insertIntoTextarea(textarea, text) {
  textarea.focus();
  let ok = false;
  try { ok = document.execCommand('insertText', false, text); } catch { ok = false; }
  if (!ok) {
    textarea.setRangeText(text, textarea.selectionStart, textarea.selectionEnd, 'end');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

function lineOf(value, pos) {
  let line = 1;
  let lastNl = -1;
  let i = value.indexOf('\n');
  while (i !== -1 && i < pos) {
    line += 1;
    lastNl = i;
    i = value.indexOf('\n', i + 1);
  }
  return { line, col: pos - lastNl };
}

/** { line, col, selected, total } for the status bar. */
export function largeCaretInfo(textarea) {
  const v = textarea.value;
  const head = textarea.selectionDirection === 'backward' ? textarea.selectionStart : textarea.selectionEnd;
  const { line, col } = lineOf(v, head);
  return { line, col, selected: Math.abs(textarea.selectionEnd - textarea.selectionStart), total: v.length };
}

function selectRange(textarea, from, to) {
  // Blur + focus makes Chromium scroll the selection into view.
  textarea.blur();
  textarea.setSelectionRange(from, to);
  textarea.focus();
}

function findFrom(textarea, term, direction) {
  const hay = textarea.value.toLowerCase();
  const needle = term.toLowerCase();
  if (!needle) return -1;
  if (direction >= 0) {
    let i = hay.indexOf(needle, textarea.selectionEnd);
    if (i === -1) i = hay.indexOf(needle, 0);
    return i;
  }
  const start = textarea.selectionStart - 1;
  let i = start >= 0 ? hay.lastIndexOf(needle, start) : -1;
  if (i === -1) i = hay.lastIndexOf(needle);
  return i;
}

/** Repeats the last search (F3 / Shift+F3), or asks for a term when there is none. */
export async function largeFindNext(textarea, direction = 1) {
  if (!lastTerm) return largeFind(textarea, {});
  const i = findFrom(textarea, lastTerm, direction);
  if (i === -1) { toast(t('Impossible de trouver « {term} ».', { term: lastTerm }), { kind: 'info' }); return false; }
  selectRange(textarea, i, i + lastTerm.length);
  return true;
}

/** Ctrl+F / Ctrl+H in large-file mode. */
export async function largeFind(textarea, { replace = false, term } = {}) {
  const selected = textarea.value.slice(textarea.selectionStart, textarea.selectionEnd);
  const initial = term ?? (selected && !selected.includes('\n') && selected.length < 200 ? selected : lastTerm);
  const what = await promptDialog({
    title: replace ? t('Remplacer') : t('Rechercher'),
    message: t('Recherche simple (sans respect de la casse) dans ce fichier volumineux.'),
    value: initial || '',
    placeholder: t('Rechercher'),
    confirmText: replace ? t('Suivant') : t('Rechercher'),
    cancelText: t('Annuler'),
  });
  if (!what) { textarea.focus(); return false; }
  lastTerm = what;
  if (!replace) return largeFindNext(textarea, 1);

  const by = await promptDialog({
    title: t('Remplacer tout'),
    message: t('Remplacer toutes les occurrences de « {term} » par :', { term: what }),
    value: '',
    placeholder: t('Remplacer par'),
    confirmText: t('Remplacer tout'),
    cancelText: t('Annuler'),
  });
  if (by === null || by === undefined) { textarea.focus(); return false; }
  const re = new RegExp(what.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  const v = textarea.value;
  let count = 0;
  const next = v.replace(re, () => { count += 1; return by; });
  if (!count) { toast(t('Impossible de trouver « {term} ».', { term: what }), { kind: 'info' }); textarea.focus(); return false; }
  textarea.focus();
  textarea.select();
  insertIntoTextarea(textarea, next);
  textarea.setSelectionRange(0, 0);
  toast(tp(count, '{n} occurrence remplacée.', '{n} occurrences remplacées.', { n: formatNumber(count) }), { kind: 'info' });
  return true;
}

/** Ctrl+G in large-file mode. */
export async function largeGoToLine(textarea) {
  const v = textarea.value;
  let total = 1;
  for (let i = v.indexOf('\n'); i !== -1; i = v.indexOf('\n', i + 1)) total += 1;
  const { line } = lineOf(v, textarea.selectionStart);
  const answer = await promptDialog({
    title: t('Atteindre la ligne'),
    message: t('Numéro de ligne (1 à {total}) :', { total: formatNumber(total) }),
    value: String(line),
    placeholder: t('Numéro de ligne'),
    confirmText: t('Atteindre'),
    cancelText: t('Annuler'),
  });
  if (answer === null || answer === undefined) { textarea.focus(); return; }
  const n = Number.parseInt(String(answer).trim(), 10);
  if (!Number.isFinite(n) || n < 1 || n > total) {
    toast(t('Le numéro de ligne dépasse le nombre total de lignes.'), { kind: 'error' });
    textarea.focus();
    return;
  }
  let pos = 0;
  for (let k = 1; k < n; k += 1) pos = v.indexOf('\n', pos) + 1;
  selectRange(textarea, pos, pos);
}
