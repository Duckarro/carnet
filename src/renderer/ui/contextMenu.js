// Generic Fluent-style context menu / flyout.
// showContextMenu(x, y, items) — item: { label, icon?, shortcut?, disabled?, checked?, danger?, strong?, action?, submenu? }
// | 'separator'. `icon` = SVG markup (icon(name, 16)); `checked` (bool) makes a menuitemcheckbox; `strong` = bold label
// (spelling suggestions).
//
// Icon column (WinUI MenuFlyout layout): every row keeps ONE 16 px icon slot, so labels align whether or not an
// item has an icon. A checked item without an icon of its own shows the check in that slot. A checked item WITH
// its own icon keeps it and shows its state like a Windows 11 toggle button: the icon sits in a small accent-tinted
// "pressed" square (class ctx-on on the row, ctx-icon-on on the slot; styles/icons.css) — no extra column, so
// rows never get indented when a format is active.

import { icon } from './icons.js';
import { platformKeys } from '../platform.js';

let openMenus = [];
let lastKey = 0; // time of the last key: a long menu then scrolls under a still pointer, which is not a hover
const scrolledByKey = () => performance.now() - lastKey < 300;

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function closeContextMenu() {
  openMenus.forEach((m) => m.remove());
  openMenus = [];
  document.removeEventListener('pointerdown', onOutside, true);
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('blur', closeContextMenu);
  window.removeEventListener('resize', closeContextMenu);
}

function onOutside(e) {
  if (!openMenus.some((m) => m.contains(e.target))) closeContextMenu();
}

/** Back from a submenu to the entry that opened it. */
function closeSubmenu() {
  const sub = openMenus.pop();
  sub.remove();
  sub._opener?.focus();
}

function onKey(e) {
  const menu = openMenus[openMenus.length - 1];
  if (!menu) return;
  lastKey = performance.now();
  const items = [...menu.querySelectorAll('.ctx-item:not(:disabled)')];
  const idx = items.indexOf(document.activeElement);
  if (e.key === 'Escape') {
    e.preventDefault(); e.stopPropagation();
    if (openMenus.length > 1) closeSubmenu();
    else closeContextMenu();
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault(); e.stopPropagation();
    const next = e.key === 'ArrowDown' ? (idx + 1) % items.length : (idx - 1 + items.length) % items.length;
    items[next]?.focus();
  } else if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault(); e.stopPropagation();
    items.at(e.key === 'Home' ? 0 : -1)?.focus();
  } else if (e.key === 'ArrowRight' && document.activeElement?.dataset.submenu) {
    e.preventDefault(); document.activeElement.click();
  } else if (e.key === 'ArrowLeft' && openMenus.length > 1) {
    e.preventDefault(); closeSubmenu();
  }
}

function buildMenu(items, level) {
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.setAttribute('role', 'menu');
  items.forEach((item) => {
    if (!item) return;
    if (item === 'separator') {
      const sep = document.createElement('div');
      sep.className = 'ctx-sep';
      menu.appendChild(sep);
      return;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    const on = !!item.checked && !!item.icon; // checked item with its own icon: "pressed" icon square
    btn.className = `ctx-item${item.danger ? ' danger' : ''}${item.strong ? ' ctx-strong' : ''}${on ? ' ctx-on' : ''}`;
    btn.setAttribute('role', item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem');
    if (item.checked !== undefined) btn.setAttribute('aria-checked', String(!!item.checked));
    btn.disabled = !!item.disabled;
    const lead = on
      ? `<span class="ctx-icon ctx-icon-on">${item.icon}</span>`
      : item.checked
        ? `<span class="ctx-icon ctx-check">${icon('check', 16)}</span>`
        : `<span class="ctx-icon">${item.icon || ''}</span>`;
    btn.innerHTML = `${lead}<span class="ctx-label">${escapeHtml(item.label)}</span>`
      + (item.shortcut ? `<span class="ctx-shortcut">${escapeHtml(platformKeys(item.shortcut))}</span>` : '')
      + (item.submenu ? `<span class="ctx-chevron">${icon('chevronRight', 16)}</span>` : '');
    if (item.submenu) {
      btn.dataset.submenu = '1';
      const openSub = () => {
        while (openMenus.length > level + 1) openMenus.pop().remove();
        const r = btn.getBoundingClientRect();
        const sub = buildMenu(item.submenu, level + 1);
        sub._opener = btn;
        place(sub, r.right - 2, r.top - 5, r.left);
      };
      btn.addEventListener('click', openSub);
      btn.addEventListener('mouseenter', () => { if (scrolledByKey()) return; clearTimeout(btn._t); btn._t = setTimeout(openSub, 250); });
      btn.addEventListener('mouseleave', () => clearTimeout(btn._t));
    } else {
      btn.addEventListener('mouseenter', () => { if (!scrolledByKey()) while (openMenus.length > level + 1) openMenus.pop().remove(); });
      btn.addEventListener('click', () => {
        closeContextMenu();
        try { item.action?.(); } catch (err) { console.error(err); }
      });
    }
    menu.appendChild(btn);
  });
  return menu;
}

function place(menu, x, y, flipX) {
  document.body.appendChild(menu);
  openMenus.push(menu);
  const { width, height } = menu.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = x;
  let top = y;
  if (left + width > vw - 4) left = flipX !== undefined ? Math.max(4, flipX - width + 2) : Math.max(4, vw - width - 4);
  if (top + height > vh - 4) top = Math.max(4, vh - height - 4);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.querySelector('.ctx-item:not(:disabled)')?.focus({ preventScroll: true });
}

export function showContextMenu(x, y, items) {
  closeContextMenu();
  const menu = buildMenu(items, 0);
  place(menu, x, y);
  setTimeout(() => {
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', closeContextMenu);
    window.addEventListener('resize', closeContextMenu);
  }, 0);
  return closeContextMenu;
}

/** Opens a menu anchored under an element (used by menu bar / toolbar dropdowns). */
export function showMenuAt(anchor, items) {
  const r = anchor.getBoundingClientRect();
  return showContextMenu(r.left, r.bottom + 2, items);
}
