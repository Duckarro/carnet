// Color picker flyout (owner "colors-toolbar") — Windows 11 / Fluent color picker look:
// saturation × brightness spectrum, hue slider, old/new preview, hex box, recent custom colors, OK / Annuler.
//
// Contract (used by the toolbar highlight palette and the divider color menu):
//   pickColor({ x, y, anchor, value, title }) → Promise<'#rrggbb' | null>   (null = cancelled)
//     anchor: optional element to position against (below it, or above when there is no room), else x / y
//     (top-left corner at that point), else centered in the window. Always kept inside the window.
//     value: initial color ('#rgb' / '#rrggbb', with or without '#'); title: header text (French source, translated).
// Keyboard: arrows move the focused handle (Shift = bigger steps), Enter = OK, Échap = cancel, Tab cycles inside.
// An outside click cancels. Only one picker at a time: opening another one cancels the first.
// Colors confirmed with OK are remembered (most recent first, up to RECENT_MAX) in localStorage.

import { t } from '../i18n.js';
import { closeContextMenu } from './contextMenu.js';

const RECENT_KEY = 'carnet.recentColors';
export const RECENT_MAX = 8;
const DEFAULT_COLOR = '#4cc2ff';

// ---------------------------------------------------------------------------------------------
// Pure color helpers

/** '#rgb' / '#rrggbb' / 'rgb' / 'rrggbb' (any case, surrounding spaces) → '#rrggbb' (lower case), else null. */
export function normalizeHex(input) {
  let s = String(input ?? '').trim().toLowerCase();
  if (s.startsWith('#')) s = s.slice(1);
  if (/^[0-9a-f]{3}$/.test(s)) s = s.replace(/./g, (c) => c + c);
  return /^[0-9a-f]{6}$/.test(s) ? `#${s}` : null;
}

export function hexToRgb(hex) {
  const h = normalizeHex(hex);
  if (!h) return null;
  return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
}

export function rgbToHex(r, g, b) {
  return `#${[r, g, b].map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('')}`;
}

/** h in [0, 360), s and v in [0, 1] → [r, g, b] 0–255. */
export function hsvToRgb(h, s, v) {
  const f = (n) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5), f(3), f(1)].map((x) => Math.round(x * 255));
}

/** [r, g, b] 0–255 → { h: [0, 360), s: [0, 1], v: [0, 1] }. */
export function rgbToHsv(r, g, b) {
  const R = r / 255; const G = g / 255; const B = b / 255;
  const max = Math.max(R, G, B);
  const d = max - Math.min(R, G, B);
  let h = 0;
  if (d) {
    if (max === R) h = ((G - B) / d) % 6;
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

// ---------------------------------------------------------------------------------------------
// Recent custom colors (localStorage: small, per-profile, no settings key needed)

export function getRecentColors() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    if (!Array.isArray(list)) return [];
    const out = [];
    list.forEach((c) => { const h = normalizeHex(c); if (h && !out.includes(h)) out.push(h); });
    return out.slice(0, RECENT_MAX);
  } catch { return []; }
}

export function addRecentColor(color) {
  const h = normalizeHex(color);
  if (!h) return getRecentColors();
  const list = [h, ...getRecentColors().filter((c) => c !== h)].slice(0, RECENT_MAX);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* storage full / disabled */ }
  return list;
}

// ---------------------------------------------------------------------------------------------

let active = null; // { cancel() } of the open picker

const clamp01 = (n) => Math.max(0, Math.min(1, n));

function el(tag, className, attrs = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  Object.entries(attrs).forEach(([k, v]) => { if (v != null) node.setAttribute(k, String(v)); });
  return node;
}

/**
 * Opens the color picker flyout.
 * @returns {Promise<string|null>} '#rrggbb' or null when cancelled
 */
export function pickColor({ x, y, anchor, value, title } = {}) {
  active?.cancel();
  closeContextMenu();

  return new Promise((resolve) => {
    const recent = getRecentColors();
    const initial = normalizeHex(value) || recent[0] || DEFAULT_COLOR;
    const [r0, g0, b0] = hexToRgb(initial);
    let { h, s, v } = rgbToHsv(r0, g0, b0);
    let hex = initial;
    const prevFocus = document.activeElement;
    const headerText = title ? t(title) : t('Couleur personnalisée');

    // ---- DOM --------------------------------------------------------------------------------
    const root = el('div', 'cp-flyout', { role: 'dialog', 'aria-label': headerText });
    const header = el('div', 'cp-title');
    header.textContent = headerText;

    const spectrum = el('div', 'cp-spectrum', {
      tabindex: 0, role: 'slider', 'aria-label': t('Saturation et luminosité'),
      'aria-valuemin': 0, 'aria-valuemax': 100,
    });
    const spectrumThumb = el('div', 'cp-spectrum-thumb');
    spectrum.appendChild(spectrumThumb);

    const hue = el('div', 'cp-hue', {
      tabindex: 0, role: 'slider', 'aria-label': t('Teinte'), 'aria-valuemin': 0, 'aria-valuemax': 359,
      'aria-orientation': 'horizontal',
    });
    const hueThumb = el('div', 'cp-hue-thumb');
    hue.appendChild(hueThumb);

    const row = el('div', 'cp-row');
    const preview = el('div', 'cp-preview');
    const prevOld = el('button', 'cp-preview-old', { type: 'button', title: t('Couleur de départ (cliquer pour la reprendre)'), 'aria-label': t('Reprendre la couleur de départ {hex}', { hex: initial }) });
    prevOld.style.setProperty('--cp-color', initial);
    const prevNew = el('div', 'cp-preview-new', { title: t('Nouvelle couleur'), 'aria-hidden': 'true' });
    preview.append(prevOld, prevNew);

    const hexId = `cp-hex-${Math.random().toString(36).slice(2, 8)}`;
    const hexField = el('div', 'cp-hex-field');
    const hexLabel = el('label', 'cp-hex-label', { for: hexId });
    hexLabel.textContent = t('Hex');
    const hexInput = el('input', 'dlg-input cp-hex', {
      id: hexId, type: 'text', spellcheck: 'false', autocomplete: 'off', maxlength: 9,
      'aria-label': t('Code hexadécimal de la couleur'), title: t('Code hexadécimal : #rrggbb ou #rgb'),
    });
    hexField.append(hexLabel, hexInput);
    row.append(preview, hexField);

    let recentWrap = null;
    const recentButtons = [];
    if (recent.length) {
      recentWrap = el('div', 'cp-recent-wrap');
      const lbl = el('div', 'cp-label', { id: `${hexId}-recent` });
      lbl.textContent = t('Couleurs récentes');
      const list = el('div', 'cp-recent', { role: 'group', 'aria-labelledby': `${hexId}-recent` });
      recent.forEach((c) => {
        const b = el('button', 'cp-recent-swatch', { type: 'button', title: c, 'aria-label': c });
        b.style.setProperty('--cp-color', c);
        b.addEventListener('click', () => setHex(c));
        b.addEventListener('dblclick', () => { setHex(c); finish(true); });
        list.appendChild(b);
        recentButtons.push(b);
      });
      recentWrap.append(lbl, list);
    }

    const footer = el('div', 'cp-footer');
    const okBtn = el('button', 'dlg-btn primary cp-ok', { type: 'button' });
    okBtn.textContent = t('OK');
    const cancelBtn = el('button', 'dlg-btn cp-cancel', { type: 'button' });
    cancelBtn.textContent = t('Annuler');
    footer.append(okBtn, cancelBtn);

    root.append(header, spectrum, hue, row);
    if (recentWrap) root.appendChild(recentWrap);
    root.appendChild(footer);

    // ---- Rendering --------------------------------------------------------------------------
    function render({ fromInput = false } = {}) {
      root.style.setProperty('--cp-hue', String(Math.round(h)));
      root.style.setProperty('--cp-color', hex);
      spectrumThumb.style.left = `${s * 100}%`;
      spectrumThumb.style.top = `${(1 - v) * 100}%`;
      hueThumb.style.left = `${(h / 360) * 100}%`;
      spectrum.setAttribute('aria-valuenow', String(Math.round(s * 100)));
      spectrum.setAttribute('aria-valuetext', t('Saturation {s} %, luminosité {v} %', { s: Math.round(s * 100), v: Math.round(v * 100) }));
      hue.setAttribute('aria-valuenow', String(Math.round(h) % 360));
      hue.setAttribute('aria-valuetext', `${Math.round(h) % 360}°`);
      if (!fromInput) {
        hexInput.value = hex;
        setInvalid(false);
      }
      recentButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.title === hex)));
    }

    function fromHsv() {
      hex = rgbToHex(...hsvToRgb(h, s, v));
      render();
    }

    /** Sets the color from a hex string; keeps the hue (and saturation) when they are undefined (grays, black). */
    function setHex(value2, opts) {
      const nh = normalizeHex(value2);
      if (!nh) return false;
      const hsv = rgbToHsv(...hexToRgb(nh));
      if (hsv.v > 0 && hsv.s > 0) h = hsv.h;
      if (hsv.v > 0) s = hsv.s;
      v = hsv.v;
      hex = nh;
      render(opts);
      return true;
    }

    function setInvalid(bad) {
      hexInput.classList.toggle('invalid', bad);
      if (bad) hexInput.setAttribute('aria-invalid', 'true');
      else hexInput.removeAttribute('aria-invalid');
    }

    // ---- Pointer drag -----------------------------------------------------------------------
    function bindDrag(target, apply) {
      target.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        target.focus({ preventScroll: true });
        target.classList.add('is-dragging');
        apply(e);
        const move = (ev) => { ev.preventDefault(); apply(ev); };
        const up = () => {
          target.classList.remove('is-dragging');
          window.removeEventListener('pointermove', move, true);
          window.removeEventListener('pointerup', up, true);
          window.removeEventListener('pointercancel', up, true);
        };
        window.addEventListener('pointermove', move, true);
        window.addEventListener('pointerup', up, true);
        window.addEventListener('pointercancel', up, true);
      });
    }
    bindDrag(spectrum, (e) => {
      const r = spectrum.getBoundingClientRect();
      s = clamp01((e.clientX - r.left) / r.width);
      v = 1 - clamp01((e.clientY - r.top) / r.height);
      fromHsv();
    });
    bindDrag(hue, (e) => {
      const r = hue.getBoundingClientRect();
      h = Math.min(359.999, clamp01((e.clientX - r.left) / r.width) * 360);
      fromHsv();
    });

    // ---- Keyboard on the handles ------------------------------------------------------------
    spectrum.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.1 : 0.01;
      const moves = {
        ArrowLeft: () => { s = clamp01(s - step); },
        ArrowRight: () => { s = clamp01(s + step); },
        ArrowUp: () => { v = clamp01(v + step); },
        ArrowDown: () => { v = clamp01(v - step); },
        PageUp: () => { v = clamp01(v + 0.1); },
        PageDown: () => { v = clamp01(v - 0.1); },
        Home: () => { s = 0; },
        End: () => { s = 1; },
      };
      if (!moves[e.key] || e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      moves[e.key]();
      fromHsv();
    });
    hue.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 10 : 1;
      const moves = {
        ArrowLeft: () => h - step,
        ArrowDown: () => h - step,
        ArrowRight: () => h + step,
        ArrowUp: () => h + step,
        PageDown: () => h - 30,
        PageUp: () => h + 30,
        Home: () => 0,
        End: () => 359,
      };
      if (!moves[e.key] || e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      h = Math.max(0, Math.min(359, Math.round(moves[e.key]())));
      fromHsv();
    });

    // ---- Hex box ----------------------------------------------------------------------------
    hexInput.addEventListener('input', () => {
      const ok = setHex(hexInput.value, { fromInput: true });
      setInvalid(!ok && hexInput.value.trim() !== '');
    });
    // Leaving the box (or Enter elsewhere) shows the normalized code of the current color again.
    hexInput.addEventListener('blur', () => { if (root.isConnected) render(); });
    hexInput.addEventListener('change', () => { if (root.isConnected) render(); });
    hexInput.addEventListener('focus', () => hexInput.select());

    prevOld.addEventListener('click', () => setHex(initial));

    // ---- Closing ----------------------------------------------------------------------------
    let done = false;
    function finish(ok) {
      if (done) return;
      done = true;
      if (active?.root === root) active = null;
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', place);
      root.remove();
      if (ok) addRecentColor(hex);
      if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
        try { prevFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
      resolve(ok ? hex : null);
    }
    okBtn.addEventListener('click', () => finish(true));
    cancelBtn.addEventListener('click', () => finish(false));

    const focusables = () => [...root.querySelectorAll('[tabindex="0"], button, input')]
      .filter((n) => !n.disabled && n.offsetParent !== null);

    function onKey(e) {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
        return;
      }
      if (!root.contains(e.target)) return;
      if (e.key === 'Enter' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        // Buttons keep their own Enter (OK / Annuler / recent swatch / previous color).
        if (e.target.tagName === 'BUTTON') return;
        e.preventDefault();
        e.stopPropagation();
        // An unfinished / invalid code in the hex box is not silently replaced by the previous color.
        if (e.target === hexInput && hexInput.value.trim() && !normalizeHex(hexInput.value)) {
          setInvalid(true);
          return;
        }
        finish(true);
        return;
      }
      if (e.key === 'Tab') {
        const list = focusables();
        if (!list.length) return;
        const i = list.indexOf(document.activeElement);
        const next = e.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : (i + 1) % list.length;
        e.preventDefault();
        e.stopPropagation();
        list[next].focus();
      }
    }
    // Keys used inside the picker never reach the app's own shortcuts (F5 date, Ctrl+S…): the flyout is modal.
    root.addEventListener('keydown', (e) => e.stopPropagation());

    function onOutside(e) {
      if (!root.contains(e.target)) finish(false);
    }

    // ---- Positioning ------------------------------------------------------------------------
    function place() {
      const m = 8;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const { width, height } = root.getBoundingClientRect();
      let left;
      let top;
      if (anchor && anchor.isConnected) {
        const r = anchor.getBoundingClientRect();
        left = r.left;
        top = r.bottom + 4;
        if (top + height > vh - m && r.top - height - 4 >= m) top = r.top - height - 4;
      } else if (Number.isFinite(x) && Number.isFinite(y)) {
        left = x;
        top = y;
        if (top + height > vh - m && y - height >= m) top = y - height;
        if (left + width > vw - m && x - width >= m) left = x - width;
      } else {
        left = (vw - width) / 2;
        top = (vh - height) / 2;
      }
      left = Math.max(m, Math.min(left, vw - width - m));
      top = Math.max(m, Math.min(top, vh - height - m));
      root.style.left = `${Math.round(left)}px`;
      root.style.top = `${Math.round(top)}px`;
    }

    root.addEventListener('mousedown', (e) => {
      // Keep the focus where it is when clicking the flyout's background (the editor selection stays intact).
      if (e.target === root || e.target === header || e.target.classList?.contains('cp-label')) e.preventDefault();
    });

    document.body.appendChild(root);
    render();
    place();
    active = { root, cancel: () => finish(false) };
    spectrum.focus({ preventScroll: true });
    window.addEventListener('resize', place);
    document.addEventListener('keydown', onKey, true);
    // Registered after the current event: the click that opened the picker must not close it.
    setTimeout(() => { if (!done) document.addEventListener('pointerdown', onOutside, true); }, 0);
  });
}

/** Closes the open picker, if any (as a cancel). */
export function closeColorPicker() {
  active?.cancel();
}
