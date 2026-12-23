// Fluent (WinUI ContentDialog / InfoBar) dialogs and toasts.
//
// Texts passed by callers are shown as given (callers translate them with t()); the default button texts
// (« OK », « Annuler ») and the toast close button are translated here, when the dialog opens.
//
// confirmDialog({ title, message, confirmText = t('OK'), cancelText = t('Annuler'), secondaryText?, danger?, checkbox? })
//   → Promise<'confirm' | 'secondary' | 'cancel'>
//   With `checkbox: { label, checked }` it resolves to { result, checked } instead (e.g. "Ne plus demander").
//   `cancelText: null` hides the close button (Esc still resolves 'cancel').
// promptDialog({ title, message, value, placeholder, confirmText = t('OK'), cancelText = t('Annuler'), validate? })
//   → Promise<string | null>  (null = cancelled). validate(value) → error string (translated) | null.
// toast(message, { kind = 'info' | 'success' | 'error', timeout = 3500, action?: { label, run } }) → { close() }
//   timeout 0 = stays until closed.
// isDialogOpen() → bool (global shortcuts should be ignored while true).
//
// Only one dialog is shown at a time: later calls are queued. Messages are plain text; "\n" = line break.
import { icon } from './icons.js';
import { t } from '../i18n.js';

const FALLBACK_ICONS = {
  close: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  info: '<svg width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M8 7v4.5" stroke="var(--text-on-accent)" stroke-width="1.3" stroke-linecap="round"/><circle cx="8" cy="4.8" r=".85" fill="var(--text-on-accent)"/></svg>',
  check: '<svg width="16" height="16" viewBox="0 0 16 16"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  warning: '<svg width="16" height="16" viewBox="0 0 16 16"><path d="M8 1.8L15 14H1z" fill="currentColor"/><path d="M8 6v4" stroke="var(--text-on-accent)" stroke-width="1.3" stroke-linecap="round"/><circle cx="8" cy="12" r=".8" fill="var(--text-on-accent)"/></svg>',
};

function ic(name, size = 16) {
  let svg = '';
  try { svg = icon(name, size); } catch { svg = ''; }
  return svg || FALLBACK_ICONS[name] || '';
}

function overlayRoot() {
  return document.getElementById('overlay-root') || document.body;
}

function el(tag, className, attrs = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    node.setAttribute(k, v === true ? '' : String(v));
  }
  return node;
}

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

let uid = 0;
let queue = Promise.resolve();
let openCount = 0;

export function isDialogOpen() {
  return openCount > 0;
}

function enqueue(show) {
  const run = queue.then(() => new Promise((resolve) => show(resolve)));
  queue = run.catch(() => {});
  return run;
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Shows a ContentDialog. `build(parts)` fills the body and returns { initialFocus, onConfirm? }.
 * buttons: [{ id, text, primary?, danger? }]. finish(id) closes the dialog with that id.
 */
function openDialog({ title, buttons, build, onClose }) {
  const id = ++uid;
  const previous = document.activeElement;
  const smoke = el('div', 'dlg-smoke');
  const card = el('div', 'dlg', {
    role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': `dlg-title-${id}`, tabindex: '-1',
  });
  const content = el('div', 'dlg-content');
  const h = el('h2', 'dlg-title', { id: `dlg-title-${id}` });
  h.textContent = title || '';
  content.appendChild(h);
  const footer = el('div', 'dlg-footer');
  footer.style.setProperty('--dlg-buttons', String(buttons.length));
  const btnEls = new Map();
  for (const b of buttons) {
    const btn = el('button', `dlg-btn${b.primary ? ' primary' : ''}${b.danger ? ' danger' : ''}`, { type: 'button' });
    btn.textContent = b.text;
    btn.dataset.id = b.id;
    btnEls.set(b.id, btn);
    footer.appendChild(btn);
  }
  card.append(content, footer);
  smoke.appendChild(card);

  let closed = false;
  const api = build({ content, card, id, buttons: btnEls });

  const finish = (result) => {
    if (closed) return;
    closed = true;
    openCount -= 1;
    window.removeEventListener('keydown', onKey, true);
    document.removeEventListener('focusin', onFocusIn, true);
    smoke.classList.add('closing');
    smoke.style.pointerEvents = 'none';
    const remove = () => smoke.remove();
    if (reducedMotion()) remove();
    else {
      smoke.addEventListener('animationend', remove, { once: true });
      setTimeout(remove, 250);
    }
    try {
      if (previous && previous.isConnected && typeof previous.focus === 'function') previous.focus({ preventScroll: true });
    } catch { /* element gone */ }
    onClose(result);
  };

  const tryConfirm = () => {
    if (api.onConfirm && api.onConfirm() === false) return;
    finish('confirm');
  };

  btnEls.forEach((btn, bid) => {
    btn.addEventListener('click', () => {
      if (bid === 'confirm') tryConfirm();
      else finish(bid);
    });
  });

  function focusables() {
    return [...card.querySelectorAll(FOCUSABLE)].filter((n) => n.offsetParent !== null || n === document.activeElement);
  }

  function onKey(e) {
    if (closed) return;
    // The dialog is modal: nothing else in the app may react to the keyboard.
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      finish('cancel');
    } else if (e.key === 'Enter' && !e.isComposing && !e.altKey && !e.ctrlKey && !e.metaKey) {
      if (e.repeat) { e.preventDefault(); return; } // the held key that opened the dialog must not answer it
      const a = document.activeElement;
      if (a && a.tagName === 'BUTTON' && card.contains(a)) {
        if (a.dataset.id === 'confirm') { e.preventDefault(); tryConfirm(); }
        return; // other buttons: native activation
      }
      if (a && a.tagName === 'TEXTAREA') return;
      e.preventDefault();
      if (!btnEls.get('confirm')?.disabled) tryConfirm();
    } else if (e.key === 'Tab') {
      const items = focusables();
      if (!items.length) { e.preventDefault(); card.focus(); return; }
      const i = items.indexOf(document.activeElement);
      e.preventDefault();
      const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i === -1 || i === items.length - 1 ? 0 : i + 1);
      items[next].focus();
    }
  }

  function onFocusIn(e) {
    if (closed || card.contains(e.target)) return;
    if (e.target?.closest?.('.ctx-menu, .toast-host')) return;
    (api.initialFocus || btnEls.get('confirm') || card).focus({ preventScroll: true });
  }

  // Clicking a non-focusable part of the dialog (or the smoke layer) must not blur the dialog.
  smoke.addEventListener('mousedown', (e) => {
    if (!e.target.closest?.(`${FOCUSABLE}, label`)) e.preventDefault();
  });

  overlayRoot().appendChild(smoke);
  openCount += 1;
  window.addEventListener('keydown', onKey, true);
  document.addEventListener('focusin', onFocusIn, true);
  requestAnimationFrame(() => {
    const target = api.initialFocus || btnEls.get('confirm') || card;
    target.focus({ preventScroll: true });
    if (target.tagName === 'INPUT' && typeof target.select === 'function') target.select();
  });
  // Synchronous focus too, so keystrokes typed right away land in the dialog.
  (api.initialFocus || btnEls.get('confirm') || card).focus({ preventScroll: true });
  return { finish };
}

function addMessage(content, message, id) {
  if (message === undefined || message === null || message === '') return null;
  const p = el('p', 'dlg-message', { id: `dlg-msg-${id}` });
  p.textContent = String(message);
  content.appendChild(p);
  return p;
}

/**
 * @returns {Promise<'confirm'|'secondary'|'cancel'|{result: string, checked: boolean}>}
 */
export function confirmDialog({
  title = '', message = '', confirmText, cancelText, secondaryText, danger = false, checkbox,
} = {}) {
  return enqueue((resolve) => {
    const buttons = [{ id: 'confirm', text: confirmText || t('OK'), primary: true, danger: !!danger }];
    if (secondaryText) buttons.push({ id: 'secondary', text: secondaryText });
    if (cancelText !== null) buttons.push({ id: 'cancel', text: cancelText || t('Annuler') });
    let box = null;
    openDialog({
      title,
      buttons,
      build: ({ content, card, id }) => {
        const msg = addMessage(content, message, id);
        if (msg) card.setAttribute('aria-describedby', msg.id);
        if (checkbox && typeof checkbox === 'object') {
          const label = el('label', 'dlg-check');
          box = el('input', 'dlg-check-input', { type: 'checkbox' });
          box.checked = !!checkbox.checked;
          const mark = el('span', 'dlg-check-box', { 'aria-hidden': 'true' });
          mark.innerHTML = icon('check', 14);
          const text = el('span', 'dlg-check-label');
          text.textContent = checkbox.label || '';
          label.append(box, mark, text);
          content.appendChild(label);
        }
        return { initialFocus: null };
      },
      onClose: (result) => {
        resolve(checkbox && typeof checkbox === 'object' ? { result, checked: !!box?.checked } : result);
      },
    });
  });
}

/**
 * Dialog around any content: `body` is a DOM element, scrolled when it is too tall. buttons: see openDialog.
 * @returns {Promise<string>} id of the button ('cancel' for Escape)
 */
export function contentDialog({ title = '', body, buttons, className = '' }) {
  return enqueue((resolve) => {
    openDialog({
      title,
      buttons,
      build: ({ content, card }) => {
        if (className) card.classList.add(className);
        content.appendChild(body);
        return { initialFocus: null };
      },
      onClose: resolve,
    });
  });
}

/** @returns {Promise<string|null>} */
export function promptDialog({
  title = '', message = '', value = '', placeholder = '', confirmText, cancelText, validate,
} = {}) {
  return enqueue((resolve) => {
    let input = null;
    let errorEl = null;
    let showErrors = false;
    const check = () => {
      if (typeof validate !== 'function') return null;
      try {
        const err = validate(input.value);
        return err ? String(err) : null;
      } catch (e) {
        return String(e?.message || e);
      }
    };
    const render = (err) => {
      errorEl.textContent = err || '';
      errorEl.hidden = !err;
      input.classList.toggle('invalid', !!err);
      input.setAttribute('aria-invalid', err ? 'true' : 'false');
    };
    openDialog({
      title,
      buttons: [
        { id: 'confirm', text: confirmText || t('OK'), primary: true },
        { id: 'cancel', text: cancelText || t('Annuler') },
      ],
      build: ({ content, id }) => {
        const msg = addMessage(content, message, id);
        if (msg) msg.classList.add('dlg-label');
        input = el('input', 'dlg-input', {
          type: 'text', spellcheck: 'false', autocomplete: 'off',
          placeholder: placeholder || null,
          'aria-labelledby': msg ? msg.id : `dlg-title-${id}`,
          'aria-describedby': `dlg-err-${id}`,
        });
        input.value = value ?? '';
        errorEl = el('div', 'dlg-error', { id: `dlg-err-${id}`, role: 'alert' });
        errorEl.hidden = true;
        content.append(input, errorEl);
        input.addEventListener('input', () => { if (showErrors) render(check()); });
        return {
          initialFocus: input,
          onConfirm: () => {
            const err = check();
            if (err) {
              showErrors = true;
              render(err);
              input.focus();
              input.select();
              return false;
            }
            return true;
          },
        };
      },
      onClose: (result) => resolve(result === 'confirm' ? input.value : null),
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Toasts (InfoBar-like, bottom center above the status bar)
// ---------------------------------------------------------------------------------------------

const MAX_TOASTS = 3;

function toastHost() {
  let host = document.querySelector('.toast-host');
  if (!host || !host.isConnected) {
    host = el('div', 'toast-host');
    overlayRoot().appendChild(host);
  }
  return host;
}

/**
 * @param {string} message
 * @param {{ kind?: 'info'|'success'|'error'|'warning', timeout?: number, action?: { label: string, run: Function } }} [opts]
 * @returns {{ close: () => void }}
 */
export function toast(message, { kind = 'info', timeout = 3500, action } = {}) {
  const k = ['info', 'success', 'error', 'warning'].includes(kind) ? kind : 'info';
  const host = toastHost();
  const node = el('div', `toast toast-${k}`, {
    role: k === 'error' ? 'alert' : 'status',
    'aria-live': k === 'error' ? 'assertive' : 'polite',
  });
  const iconName = { info: 'info', success: 'check', error: 'warning', warning: 'warning' }[k];
  const iconEl = el('span', 'toast-icon', { 'aria-hidden': 'true' });
  iconEl.innerHTML = ic(iconName, 16);
  const text = el('span', 'toast-text');
  text.textContent = String(message ?? '');
  node.append(iconEl, text);

  let timer = null;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    node.classList.add('closing');
    const remove = () => node.remove();
    if (reducedMotion()) remove();
    else {
      node.addEventListener('animationend', remove, { once: true });
      setTimeout(remove, 300);
    }
  };

  if (action && action.label && typeof action.run === 'function') {
    const btn = el('button', 'toast-action', { type: 'button' });
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      close();
      try { action.run(); } catch (err) { console.error(err); }
    });
    node.appendChild(btn);
  }
  const x = el('button', 'toast-close', { type: 'button', 'aria-label': t('Fermer'), title: t('Fermer') });
  x.innerHTML = ic('close', 16);
  x.addEventListener('click', close);
  node.appendChild(x);

  const arm = () => {
    clearTimeout(timer);
    if (timeout > 0 && Number.isFinite(timeout)) timer = setTimeout(close, timeout);
  };
  node.addEventListener('mouseenter', () => clearTimeout(timer));
  node.addEventListener('mouseleave', arm);
  node.addEventListener('focusin', () => clearTimeout(timer));
  node.addEventListener('focusout', (e) => { if (!node.contains(e.relatedTarget)) arm(); });

  host.appendChild(node);
  const live = [...host.querySelectorAll('.toast:not(.closing)')];
  if (live.length > MAX_TOASTS) live.slice(0, live.length - MAX_TOASTS).forEach((t) => t.querySelector('.toast-close')?.click());
  arm();
  return { close };
}
