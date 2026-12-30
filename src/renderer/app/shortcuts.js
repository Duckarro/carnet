// Global keyboard shortcuts (Notepad-compatible) and Ctrl+wheel zoom.
// The accent dead keys (Ctrl+' Ctrl+` Ctrl+^ Ctrl+: Ctrl+, Ctrl+~ Ctrl+& Ctrl+/ — app/accents.js) are handled
// by an earlier capture listener and never reach this one while the focus is in a text field.
import { state, services } from './state.js';
import { runCommand } from './commands.js';
import { IS_MAC } from '../platform.js';

function inOverlay(target) {
  return !!target?.closest?.('#overlay-root > *, [role="dialog"], [role="alertdialog"]');
}

function inTextInput(target) {
  return !!target?.closest?.('.ProseMirror, textarea, input, select, [contenteditable="true"]');
}

/** macOS: ⌘ in place of Ctrl, and the usual keys of the system where Windows' ones are taken (⌘H, ⌘,). */
function resolveMacShortcut(e) {
  const { metaKey: cmd, ctrlKey: ctrl, shiftKey: shift, altKey: alt, code } = e;
  if (ctrl && !cmd && !alt && e.key === 'Tab') return [shift ? 'prevTab' : 'nextTab'];
  if (!cmd || ctrl) return null;
  const key = e.key && e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (alt) { // ⌥ changes the character: physical key
    if (code === 'KeyS' && !shift) return ['saveAll'];
    if (code === 'KeyF' && !shift) return ['replace'];
    return null;
  }
  if (key === '=' || key === '+' || code === 'NumpadAdd') return ['zoomIn'];
  if (key === '-' || (key === '_' && shift) || code === 'NumpadSubtract') return ['zoomOut'];
  if (((code === 'Digit0' || key === '0') && !shift) || code === 'Numpad0') return ['zoomReset'];
  if (/^Digit[1-9]$/.test(code) && !shift) return ['goToTab', Number(code.slice(5))];
  if (key === 's') return [shift ? 'saveAs' : 'save'];
  if (key === 'o') return [shift ? 'toggleOutline' : 'open'];
  if (key === 'w') return [shift ? 'closeWindow' : 'closeTab'];
  if (key === 'g') return [shift ? 'findPrevious' : 'findNext'];
  if (key === 'd') return shift ? ['dictate'] : null;
  if (key === 'v') return shift && !inTextInput(e.target) ? ['pastePlain'] : null;
  if (shift) return null;
  const plain = { t: 'newTab', n: 'newWindow', p: 'print', f: 'find', l: 'goToLine', k: 'insertLink', ',': 'openSettings' }[key];
  return plain ? [plain] : null;
}

/** Maps a keydown to [command, ...args] or null. Exported for tests. */
export function resolveShortcut(e) {
  if (IS_MAC) return resolveMacShortcut(e) ?? null;
  const ctrl = e.ctrlKey || e.metaKey;
  const { shiftKey: shift, altKey: alt } = e;
  const key = e.key && e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const code = e.code || '';
  if (ctrl && !alt) {
    if (key === 'Tab' || code === 'Tab') return [shift ? 'prevTab' : 'nextTab'];
    // Zoom characters first: on AZERTY "-" shares the 6 key with the digit. "_" only counts with Shift
    // (QWERTY Ctrl+Maj+-): on AZERTY the unshifted 8 key types "_" and Ctrl+8 must go to tab 8.
    if (key === '=' || key === '+' || code === 'NumpadAdd') return ['zoomIn'];
    if (key === '-' || (key === '_' && shift) || code === 'NumpadSubtract') return ['zoomOut'];
    // Ctrl+Maj+0 is left to the editor ("Texte normal").
    if (((code === 'Digit0' || key === '0') && !shift) || code === 'Numpad0') return ['zoomReset'];
    if (/^Digit[1-9]$/.test(code) && !shift) return ['goToTab', Number(code.slice(5))];
    if (/^Numpad[1-9]$/.test(code) && !shift) return ['goToTab', Number(code.slice(6))];
    // Paramètres: Ctrl+Maj+, (physical key) — Ctrl+, is the cedilla accent dead key (app/accents.js).
    if (code === 'Comma' && shift) return ['openSettings'];
    switch (key) {
      case 't': return shift ? null : ['newTab'];
      case 'n': return shift ? null : ['newWindow'];
      case 'o': return [shift ? 'toggleOutline' : 'open'];
      case 's': return [shift ? 'saveAs' : 'save'];
      case 'w': return [shift ? 'closeWindow' : 'closeTab'];
      case 'p': return shift ? null : ['print'];
      case 'f': return shift ? null : ['find'];
      case 'h': return shift ? null : ['replace'];
      case 'g': return shift ? null : ['goToLine'];
      case 'd': return shift ? ['dictate'] : null;
      case ',': return null; // cedilla dead key (Ctrl+, then c → ç)
      case 'k': return shift ? null : ['insertLink'];
      case 'v': return shift && !inTextInput(e.target) ? ['pastePlain'] : null;
      default: return null;
    }
  }
  if (ctrl && alt && !shift && key === 's') return ['saveAll'];
  if (!ctrl && !alt) {
    if (key === 'F3') return [shift ? 'findPrevious' : 'findNext'];
    if (key === 'F5' && !shift) return ['timeDate'];
  }
  return null;
}

export function installShortcuts() {
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    if (document.querySelector('.ctx-menu')) return; // the open flyout owns the keyboard
    if (inOverlay(e.target)) return;
    if (e.getModifierState?.('AltGraph')) return;

    const ctrl = e.ctrlKey || e.metaKey;
    // Alt+F / Alt+E / Alt+V open the menus; F10 focuses the menu bar.
    // (Not on macOS, where ⌥ types characters.)
    if (!IS_MAC && e.altKey && !ctrl && !e.shiftKey && e.key && e.key.length === 1 && !state.settingsOpen) {
      if (services.menus?.openByKey(e.key)) { e.preventDefault(); e.stopPropagation(); }
      return;
    }
    if (e.key === 'F10' && !ctrl && !e.altKey && !e.shiftKey && !state.settingsOpen) {
      e.preventDefault();
      services.menus?.focus();
      return;
    }
    if (e.key === 'Escape' && state.settingsOpen) {
      e.preventDefault();
      runCommand('closeSettings');
      return;
    }
    const hit = resolveShortcut(e);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    runCommand(...hit);
  }, true);

  // Ctrl + mouse wheel / touchpad pinch zoom: exactly one 10% step per wheel notch.
  let acc = 0;
  let accTimer = null;
  window.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !(IS_MAC && e.metaKey)) return;
    e.preventDefault();
    const steps = wheelZoomSteps(e);
    for (let i = 0; i < Math.abs(steps); i++) runCommand(steps < 0 ? 'zoomIn' : 'zoomOut');
  }, { passive: false });

  /** Signed number of zoom steps for a wheel event (negative = zoom in). */
  function wheelZoomSteps(e) {
    const dy = e.deltaY;
    if (!dy) return 0;
    const dir = dy < 0 ? -1 : 1;
    if (e.deltaMode === 2) { acc = 0; return dir * Math.max(1, Math.round(Math.abs(dy))); } // pages
    if (e.deltaMode === 1) { acc = 0; return dir * Math.max(1, Math.round(Math.abs(dy) / 3)); } // lines (3 per notch)
    // Pixels. A classic notch is reported as ~100 px × display scale (125 at 125 %); coalesced notches as multiples.
    const notch = 100 * (window.devicePixelRatio || 1);
    if (Math.abs(dy) >= 50) { acc = 0; return dir * Math.max(1, Math.round(Math.abs(dy) / notch)); }
    // High-resolution wheels and touchpad pinch send small deltas: one step per notch worth of movement.
    if (acc && Math.sign(acc) !== dir) acc = 0;
    acc += dy;
    clearTimeout(accTimer);
    accTimer = setTimeout(() => { acc = 0; }, 250);
    let steps = 0;
    while (Math.abs(acc) >= notch - 0.5) { steps += dir; acc -= dir * notch; } // tolerance: 12 × 8.333… ≈ 99.99
    return steps;
  }
}
