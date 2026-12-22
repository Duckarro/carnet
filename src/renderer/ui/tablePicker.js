// Table size picker (« Insérer › Tableau »): the content of a toolbar flyout.
//
// createTablePicker({ onPick, limits }) → { el, focus(), onKeydown(event) → handled }
//   onPick({ rows, cols, withHeaderRow }): a size was chosen (click, Enter or the custom size form).
// Two pages: the 10 × 8 grid (mouse: hover then click; keyboard: arrows then Enter) with the « Ligne d’en-tête »
// check, and « Taille personnalisée… », two number fields. The caller owns the flyout (position, outside click, Échap).
import { icon } from './icons.js';
import { t } from '../i18n.js';

export const GRID_COLS = 10;
export const GRID_ROWS = 8;
const DEFAULT_SIZE = { cols: 3, rows: 3 };
const FOCUSABLE = '[tabindex="0"], button, input';

let headerRow = true; // last choice, kept while the window is open
let uid = 0;

function make(tag, className, attrs = {}) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

export function createTablePicker({ onPick, limits = { maxRows: 200, maxCols: 60 } }) {
  const id = `tp-${++uid}`;
  const el = make('div', 'tp', { role: 'dialog', 'aria-label': t('Insérer un tableau') });
  const pick = (rows, cols) => onPick({ rows, cols, withHeaderRow: headerRow });

  function headerCheck() {
    const label = make('label', 'dlg-check tp-check');
    const input = make('input', 'dlg-check-input', { type: 'checkbox' });
    input.checked = headerRow;
    const box = make('span', 'dlg-check-box', { 'aria-hidden': 'true' });
    box.innerHTML = icon('check', 14);
    const text = make('span', 'dlg-check-label');
    text.textContent = t('Ligne d’en-tête');
    label.append(input, box, text);
    input.addEventListener('change', () => {
      headerRow = input.checked;
      el.classList.toggle('has-header', headerRow);
    });
    return { label, input };
  }

  let page = null; // { focus(), onKeydown(e) }

  // ---- Grid ----------------------------------------------------------------------------------------
  function showGrid() {
    el.textContent = '';
    const head = make('div', 'tp-head');
    const title = make('span', 'tp-title');
    title.textContent = t('Insérer un tableau');
    const size = make('span', 'tp-size', { 'aria-hidden': 'true' });
    head.append(title, size);

    const grid = make('div', 'tp-grid', {
      role: 'grid', tabindex: 0, 'aria-label': t('Taille du tableau'), 'aria-colcount': GRID_COLS, 'aria-rowcount': GRID_ROWS,
    });
    const cells = [];
    for (let r = 1; r <= GRID_ROWS; r += 1) {
      const line = make('div', 'tp-row', { role: 'row' });
      for (let c = 1; c <= GRID_COLS; c += 1) {
        const cell = make('div', 'tp-cell', { role: 'gridcell', id: `${id}-${r}-${c}`, 'aria-label': t('Colonnes : {cols}, lignes : {rows}', { cols: c, rows: r }) });
        cell._tp = { rows: r, cols: c };
        cells.push(cell);
        line.appendChild(cell);
      }
      grid.appendChild(line);
    }

    let cur = null;
    const set = (rows, cols) => {
      cur = { rows, cols };
      size.textContent = `${cols} × ${rows}`;
      cells.forEach((cell) => {
        const on = cell._tp.rows <= rows && cell._tp.cols <= cols;
        cell.classList.toggle('is-on', on);
        cell.classList.toggle('is-head', on && cell._tp.rows === 1);
      });
      grid.setAttribute('aria-activedescendant', `${id}-${rows}-${cols}`);
    };
    // A pointer resting where the grid opens has not chosen anything (browsers send a move event for it).
    let rest = null;
    grid.addEventListener('pointermove', (e) => {
      const point = `${e.clientX},${e.clientY}`;
      rest ??= point;
      const at = point !== rest && e.target._tp;
      if (at && (at.rows !== cur.rows || at.cols !== cur.cols)) set(at.rows, at.cols);
    });
    grid.addEventListener('click', (e) => { if (e.target._tp) pick(e.target._tp.rows, e.target._tp.cols); });

    const check = headerCheck();
    const custom = make('button', 'tb-menu-item', { type: 'button' });
    custom.innerHTML = `<span class="tb-menu-icon">${icon('edit', 16)}</span><span class="tb-menu-label"></span>`;
    custom.querySelector('.tb-menu-label').textContent = t('Taille personnalisée…');
    custom.addEventListener('click', () => { showForm(cur); page.focus(); });

    el.append(head, grid, check.label, make('div', 'tb-menu-sep', { role: 'separator' }), custom);
    set(DEFAULT_SIZE.rows, DEFAULT_SIZE.cols);

    page = {
      focus: () => grid.focus({ preventScroll: true }),
      onKeydown(e) {
        const at = document.activeElement;
        if (at !== grid) {
          const list = [grid, check.input, custom];
          const i = list.indexOf(at);
          const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
          if (i < 0 || !step) return false;
          list[Math.min(list.length - 1, i + step)].focus();
          return true;
        }
        const { rows, cols } = cur;
        switch (e.key) {
          case 'ArrowRight': set(rows, Math.min(GRID_COLS, cols + 1)); return true;
          case 'ArrowLeft': set(rows, Math.max(1, cols - 1)); return true;
          case 'ArrowUp': set(Math.max(1, rows - 1), cols); return true;
          case 'ArrowDown':
            if (rows < GRID_ROWS) set(rows + 1, cols); else check.input.focus();
            return true;
          case 'Home': set(e.ctrlKey ? 1 : rows, 1); return true;
          case 'End': set(e.ctrlKey ? GRID_ROWS : rows, GRID_COLS); return true;
          case 'Enter':
          case ' ': pick(rows, cols); return true;
          default: return false;
        }
      },
    };
  }

  // ---- « Taille personnalisée… » ---------------------------------------------------------------------
  function showForm({ rows, cols }) {
    el.textContent = '';
    const head = make('div', 'tp-head');
    const title = make('span', 'tp-title');
    title.textContent = t('Taille personnalisée');
    head.append(title);

    const field = (label, value, max) => {
      const line = make('label', 'tp-field');
      const text = make('span');
      text.textContent = label;
      const input = make('input', 'dlg-input', { type: 'number', min: 1, max, step: 1, 'aria-describedby': `${id}-err` });
      input.value = String(value);
      input.addEventListener('focus', () => input.select());
      line.append(text, input);
      return { line, input, max };
    };
    const c = field(t('Colonnes'), cols, limits.maxCols);
    const r = field(t('Lignes'), rows, limits.maxRows);
    const error = make('div', 'dlg-error', { id: `${id}-err`, role: 'alert' });
    error.hidden = true;
    const check = headerCheck();

    const valid = ({ input, max }) => /^\d{1,4}$/.test(input.value) && Number(input.value) >= 1 && Number(input.value) <= max;
    const review = () => {
      const bad = [c, r].filter((f) => !valid(f));
      [c, r].forEach((f) => {
        f.input.classList.toggle('invalid', bad.includes(f));
        f.input.setAttribute('aria-invalid', String(bad.includes(f)));
      });
      error.hidden = !bad.length;
      error.textContent = bad.length ? t('De 1 à {cols} colonnes et de 1 à {rows} lignes.', { cols: limits.maxCols, rows: limits.maxRows }) : '';
      return bad[0] || null;
    };
    const confirm = () => {
      const bad = review();
      if (bad) { bad.input.focus(); bad.input.select(); return; }
      pick(Number(r.input.value), Number(c.input.value));
    };
    [c, r].forEach((f) => f.input.addEventListener('input', () => { if (!error.hidden) review(); }));

    const foot = make('div', 'tp-foot');
    const ok = make('button', 'dlg-btn primary', { type: 'button' });
    ok.textContent = t('Insérer');
    ok.addEventListener('click', confirm);
    const back = make('button', 'dlg-btn', { type: 'button' });
    back.textContent = t('Retour');
    back.addEventListener('click', () => { showGrid(); page.focus(); });
    foot.append(ok, back);
    el.append(head, c.line, r.line, error, check.label, foot);

    page = {
      focus: () => c.input.focus({ preventScroll: true }),
      onKeydown(e) {
        if (e.key !== 'Enter' || document.activeElement?.tagName === 'BUTTON') return false;
        confirm();
        return true;
      },
    };
  }

  el.classList.toggle('has-header', headerRow);
  showGrid();
  // Keys used here never reach the app's own shortcuts.
  el.addEventListener('keydown', (e) => e.stopPropagation());

  return {
    el,
    focus: () => page.focus(),
    onKeydown(e) {
      if (e.isComposing) return false;
      if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) {
        const list = [...el.querySelectorAll(FOCUSABLE)];
        const i = list.indexOf(document.activeElement);
        const next = e.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : (i + 1) % list.length;
        list[next].focus();
        return true;
      }
      return page.onKeydown(e);
    },
  };
}
