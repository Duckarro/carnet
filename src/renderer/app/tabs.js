// Tab strip in the title bar (Windows 11 Notepad style).
import { bridge } from '../bridge.js';
import { showContextMenu } from '../ui/contextMenu.js';
import { toast } from '../ui/dialogs.js';
import { state, on, getTab } from './state.js';
import * as docs from './documents.js';
import { runCommand } from './commands.js';
import { ic } from './util.js';
import { t, onLanguageChange } from '../i18n.js';

const DRAG_THRESHOLD = 5;

export function createTabStrip(container) {
  container.innerHTML = `
    <div class="tabs-scroll" role="tablist"></div>
    <button class="tab-add" type="button">${ic('add', 16)}</button>
    <div class="tab-handle" aria-hidden="true"></div>`;
  const list = container.querySelector('.tabs-scroll');
  const addBtn = container.querySelector('.tab-add');
  const els = new Map();

  function applyStaticLabels() {
    list.setAttribute('aria-label', t('Onglets ouverts'));
    addBtn.title = t('Ajouter un onglet (Ctrl+T)');
    addBtn.setAttribute('aria-label', t('Ajouter un onglet'));
  }
  applyStaticLabels();

  addBtn.addEventListener('click', () => runCommand('newTab'));

  // ---- rendering ------------------------------------------------------------------------------

  function tooltip(tab) {
    const where = tab.path || t('{title} (non enregistré)', { title: docs.displayTitle(tab) });
    return tab.dirty ? `${where}\n${t('Modifications non enregistrées')}` : where;
  }

  function applyCloseLabels(el) {
    const btn = el.querySelector('.tab-close');
    btn.setAttribute('aria-label', t("Fermer l'onglet"));
    btn.title = t("Fermer l'onglet (Ctrl+W)");
  }

  function createEl(tab) {
    const el = document.createElement('div');
    el.className = 'tab';
    el.dataset.id = tab.id;
    el.setAttribute('role', 'tab');
    el.tabIndex = -1;
    el.innerHTML = `
      <span class="tab-title"></span>
      <button class="tab-close" type="button" tabindex="-1">
        <span class="tab-dot" aria-hidden="true"></span><span class="tab-x">${ic('close', 16)}</span>
      </button>`;
    el.querySelector('.tab-close').addEventListener('click', (e) => {
      e.stopPropagation();
      const t = getTab(el.dataset.id);
      if (t) docs.closeTab(t);
    });
    el.querySelector('.tab-close').addEventListener('pointerdown', (e) => e.stopPropagation());
    applyCloseLabels(el);
    return el;
  }

  function updateEl(tab) {
    const el = els.get(tab.id);
    if (!el) return;
    const title = docs.displayTitle(tab);
    el.querySelector('.tab-title').textContent = title;
    el.title = tooltip(tab);
    el.classList.toggle('dirty', !!tab.dirty);
    el.setAttribute('aria-label', tab.dirty ? t('{title}, modifié', { title }) : title);
    const sel = tab.id === state.activeId;
    el.classList.toggle('selected', sel);
    el.setAttribute('aria-selected', String(sel));
    el.tabIndex = sel ? 0 : -1;
  }

  function render() {
    const ids = new Set(state.tabs.map((t) => t.id));
    for (const [id, el] of els) if (!ids.has(id)) { el.remove(); els.delete(id); }
    state.tabs.forEach((tab, i) => {
      let el = els.get(tab.id);
      if (!el) { el = createEl(tab); els.set(tab.id, el); }
      if (list.children[i] !== el) list.insertBefore(el, list.children[i] || null);
      updateEl(tab);
    });
    container.classList.toggle('single', state.tabs.length <= 1);
    updateFades();
  }

  function revealActive() {
    const el = els.get(state.activeId);
    if (!el) return;
    const l = el.offsetLeft;
    const r = l + el.offsetWidth;
    if (l < list.scrollLeft + 8) list.scrollTo({ left: Math.max(0, l - 24), behavior: 'smooth' });
    else if (r > list.scrollLeft + list.clientWidth - 8) list.scrollTo({ left: r - list.clientWidth + 24, behavior: 'smooth' });
  }

  function updateFades() {
    const max = list.scrollWidth - list.clientWidth;
    list.classList.toggle('fade-start', list.scrollLeft > 1);
    list.classList.toggle('fade-end', max > 1 && list.scrollLeft < max - 1);
  }

  list.addEventListener('scroll', updateFades, { passive: true });
  new ResizeObserver(updateFades).observe(list);
  list.addEventListener('wheel', (e) => {
    if (e.ctrlKey) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && list.scrollWidth > list.clientWidth) {
      list.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }, { passive: false });

  // ---- pointer: activate, middle-click close, drag to reorder ----------------------------------

  let drag = null;

  list.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.tab');
    if (!el) return;
    if (e.button === 1) { e.preventDefault(); return; }
    if (e.button !== 0) return;
    e.preventDefault(); // keep the keyboard focus in the document (no focus ring on the tab)
    docs.activateTab(el.dataset.id);
    drag = { el, id: el.dataset.id, startX: e.clientX, originX: e.clientX, pointerId: e.pointerId, active: false };
  });

  list.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    // The button was released outside the strip (pointerup never reached the list): stop here
    // instead of letting a later button-less hover start a drag.
    if (!(e.buttons & 1)) { endDrag(); return; }
    const dx = e.clientX - drag.startX;
    if (!drag.active) {
      if (Math.abs(e.clientX - drag.originX) < DRAG_THRESHOLD) return;
      drag.active = true;
      drag.el.setPointerCapture(e.pointerId);
      drag.el.classList.add('dragging');
      list.classList.add('reordering');
    }
    const { el } = drag;
    el.style.transform = `translateX(${dx}px)`;
    const r = el.getBoundingClientRect();
    const next = el.nextElementSibling;
    const prev = el.previousElementSibling;
    if (next && dx > 0) {
      const nr = next.getBoundingClientRect();
      if (r.right > nr.left + nr.width / 2) {
        list.insertBefore(next, el);
        drag.startX += nr.width;
        el.style.transform = `translateX(${e.clientX - drag.startX}px)`;
      }
    } else if (prev && dx < 0) {
      const pr = prev.getBoundingClientRect();
      if (r.left < pr.left + pr.width / 2) {
        list.insertBefore(el, prev);
        drag.startX -= pr.width;
        el.style.transform = `translateX(${e.clientX - drag.startX}px)`;
      }
    }
    // Auto-scroll when dragging near the edges of an overflowing strip.
    const lr = list.getBoundingClientRect();
    if (e.clientX < lr.left + 24) list.scrollLeft -= 8;
    else if (e.clientX > lr.right - 24) list.scrollLeft += 8;
  });

  const endDrag = (e) => {
    if (!drag || (e && e.pointerId !== drag.pointerId)) return;
    const d = drag;
    drag = null;
    if (!d.active) return;
    d.el.classList.remove('dragging');
    list.classList.remove('reordering');
    d.el.style.transform = '';
    const order = [...list.children].map((c) => c.dataset.id);
    docs.moveTab(d.id, order.indexOf(d.id));
  };
  list.addEventListener('pointerup', endDrag);
  list.addEventListener('pointercancel', endDrag);
  list.addEventListener('lostpointercapture', endDrag);

  list.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    const el = e.target.closest('.tab');
    if (!el) return;
    e.preventDefault();
    const t = getTab(el.dataset.id);
    if (t) docs.closeTab(t);
  });

  list.addEventListener('dblclick', (e) => { if (!e.target.closest('.tab')) runCommand('newTab'); });

  // ---- context menu --------------------------------------------------------------------------

  list.addEventListener('contextmenu', (e) => {
    const el = e.target.closest('.tab');
    if (!el) return;
    e.preventDefault();
    const tab = getTab(el.dataset.id);
    if (!tab) return;
    const idx = state.tabs.indexOf(tab);
    const others = state.tabs.filter((t) => t !== tab);
    const right = state.tabs.slice(idx + 1);
    showContextMenu(e.clientX, e.clientY, [
      { label: t("Fermer l'onglet"), icon: ic('close', 16), shortcut: 'Ctrl+W', action: () => docs.closeTab(tab) },
      { label: t('Fermer les autres onglets'), icon: ic('close', 16), disabled: !others.length, action: () => docs.closeTabs(others) },
      { label: t('Fermer les onglets à droite'), icon: ic('close', 16), disabled: !right.length, action: () => docs.closeTabs(right) },
      'separator',
      {
        label: t('Copier le chemin'),
        icon: ic('copy', 16),
        disabled: !tab.path,
        action: () => navigator.clipboard.writeText(tab.path).catch(() => toast(t('Impossible de copier le chemin.'), { kind: 'error' })),
      },
      { label: t("Ouvrir dans l'Explorateur"), icon: ic('folderOpen', 16), disabled: !tab.path, action: () => bridge.showInFolder(tab.path) },
    ]);
  });

  // ---- keyboard (tablist pattern) -------------------------------------------------------------

  list.addEventListener('keydown', (e) => {
    const el = e.target.closest('.tab');
    if (!el) return;
    const i = state.tabs.findIndex((t) => t.id === el.dataset.id);
    let target = null;
    if (e.key === 'ArrowRight') target = state.tabs[(i + 1) % state.tabs.length];
    else if (e.key === 'ArrowLeft') target = state.tabs[(i - 1 + state.tabs.length) % state.tabs.length];
    else if (e.key === 'Home') target = state.tabs[0];
    else if (e.key === 'End') target = state.tabs[state.tabs.length - 1];
    else if (e.key === 'Delete') { e.preventDefault(); const t = getTab(el.dataset.id); if (t) docs.closeTab(t); return; }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); docs.activateTab(el.dataset.id); return; }
    if (!target) return;
    e.preventDefault();
    docs.activateTab(target.id, { focus: false });
    els.get(target.id)?.focus();
  });

  onLanguageChange(() => {
    applyStaticLabels();
    for (const el of els.values()) applyCloseLabels(el);
    for (const tab of state.tabs) updateEl(tab);
  });

  on('tabs', render);
  on('tab', (tab) => updateEl(tab));
  on('active', () => {
    for (const t of state.tabs) updateEl(t);
    requestAnimationFrame(revealActive);
  });
  render();

  return { render, element: container };
}
