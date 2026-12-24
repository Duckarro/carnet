// Settings › « Icônes »: every icon of Carnet; a click replaces one with an SVG or PNG file of the user,
// Shift + click saves the drawing now in use, Ctrl + click shows the file of the user in its folder (app/customIcons.js).
// app/settingsView.js draws the page and calls refreshIconsPage() / iconsPageAction().
import { bridge } from '../bridge.js';
import { t, tp } from '../i18n.js';
import { ICON_NAMES, iconOfSlot, slotKey } from '../ui/icons.js';
import { confirmDialog, toast } from '../ui/dialogs.js';
import { ic, escapeHtml, basename } from './util.js';
import { customIconState, customIconLinks, iconsForFile, isSmallDrawing, linkIcons, unlinkAllIcons, exportIcon } from './customIcons.js';
import { pngToSvg } from './pngIcon.js';

/** "newTab" → "New Tab" (the names are the same in every language). */
const labelOf = (name) => name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
const NAMES = [...ICON_NAMES].sort((a, b) => labelOf(a).localeCompare(labelOf(b), 'en'));

let filter = '';

function slotHtml(name, small) {
  const slot = slotKey(name, small);
  const what = `${labelOf(name)}, ${small ? 16 : 24} px`;
  return `
      <div class="ci-slot" data-slot="${slot}">
        <button type="button" class="ci-pick" data-action="icon-pick" data-focus-id="icon-${slot}" aria-label="${escapeHtml(what)}">
          <span class="ci-look">${small ? `<span class="ci-small">${ic(name, 16)}</span>` : `<span class="set-icon">${ic(name, 24)}</span>`}</span>
          <span class="ci-size" aria-hidden="true">${small ? 16 : 24} px</span>
        </button>
        <button type="button" class="ci-reset" data-action="icon-reset" data-focus-id="icon-reset-${slot}" hidden
          title="${escapeHtml(t("Remettre l'icône d'origine"))}" aria-label="${escapeHtml(t("Remettre l'icône d'origine : {name}", { name: what }))}">${ic('undo', 16)}</button>
      </div>`;
}

function tileHtml(name) {
  return `
    <div class="ci-tile" data-icon="${name}">
      <div class="ci-slots">${slotHtml(name, true)}${slotHtml(name, false)}</div>
      <span class="ci-name">${escapeHtml(labelOf(name))}</span>
      <span class="ci-file"></span>
    </div>`;
}

export function iconsPageHtml() {
  return `
        <p class="set-desc ci-help">${escapeHtml(t("Chaque icône a deux dessins : 16 px pour les menus et les barres, 24 px pour les paramètres. Cliquez sur l'un d'eux pour le remplacer par un de vos fichiers PNG ou SVG, ou déposez le fichier dessus. Carnet suit ce fichier : chaque fois que vous l'enregistrez, l'icône change partout, sans redémarrer."))}</p>
        <p class="set-desc ci-help">${escapeHtml(t("Pour modifier une icône de Carnet, enregistrez-la d'abord avec Maj + clic, en PNG ou en SVG. Ctrl + clic montre dans l'Explorateur le fichier qui remplace une icône."))}</p>
        <p class="set-desc ci-help">${escapeHtml(t("Le blanc, le noir et le gris prennent la couleur du texte. Une partie dessinée dans une autre couleur prend la couleur d'accent dans les menus et les paramètres."))}</p>
        <div class="ci-bar">
          <input type="search" class="ci-filter" data-focus-id="icon-filter" value="${escapeHtml(filter)}" spellcheck="false"
            placeholder="${escapeHtml(t('Rechercher une icône'))}" aria-label="${escapeHtml(t('Rechercher une icône'))}" />
          <button type="button" class="te-btn" data-action="icons-add" data-focus-id="icons-add"
            title="${escapeHtml(t("Chaque fichier remplace l'icône qui porte le même nom. Un dessin fait sur 16 px, ou rangé dans un dossier « 16 », va dans la version 16 px."))}">${escapeHtml(t('Ajouter plusieurs fichiers…'))}</button>
          <button type="button" class="te-btn" data-action="icons-reset" data-focus-id="icons-reset">${escapeHtml(t('Tout réinitialiser'))}</button>
        </div>
        <div class="ci-grid">${NAMES.map(tileHtml).join('')}</div>
        <p class="set-desc ci-none" hidden>${escapeHtml(t('Aucune icône ne porte ce nom.'))}</p>`;
}

/** Files, buttons and filter, in place (the icons themselves are redrawn by ui/icons.js). */
export function refreshIconsPage(view) {
  const links = customIconLinks();
  const wanted = filter.trim().toLowerCase().replace(/\s+/g, '');
  const focused = view.contains(document.activeElement) ? document.activeElement : null;
  let visible = 0;
  for (const tile of view.querySelectorAll('.ci-tile')) {
    const name = tile.dataset.icon;
    const files = [];
    const errors = [];
    for (const el of tile.querySelectorAll('.ci-slot')) {
      const { slot } = el.dataset;
      const path = links[slot];
      const status = (path && customIconState(slot)?.status) || 'ok';
      if (path) files.push(basename(path));
      const error = status === 'ok' ? '' : status === 'missing' ? t('Fichier introuvable') : t('Fichier illisible');
      if (error) errors.push(`${slot === name ? 24 : 16} px – ${error}`);
      el.classList.toggle('ci-custom', !!path);
      el.classList.toggle('ci-error', status !== 'ok');
      const pick = el.querySelector('.ci-pick');
      pick.title = [error, path || t('Remplacer cette icône…'), t('Maj + clic : enregistrer cette icône'), path && t("Ctrl + clic : montrer dans l'Explorateur")]
        .filter(Boolean).join('\n');
      const reset = el.querySelector('.ci-reset');
      if (!path && reset === document.activeElement) pick.focus({ preventScroll: true });
      reset.hidden = !path;
    }
    const file = [...new Set(files)].join(', ');
    tile.classList.toggle('ci-tile-error', errors.length > 0);
    tile.querySelector('.ci-file').textContent = errors.join(', ') || file;
    tile.hidden = !!wanted && !`${name} ${file.replace(/\s+/g, '')}`.toLowerCase().includes(wanted);
    if (!tile.hidden) visible += 1;
  }
  const none = view.querySelector('.ci-none');
  if (none) none.hidden = visible > 0;
  const resetAll = view.querySelector('[data-action="icons-reset"]');
  if (resetAll) resetAll.disabled = !Object.keys(links).length;
  const now = document.activeElement;
  if (focused && (!view.contains(now) || now.disabled || now.closest('[hidden]'))) view.querySelector('.ci-filter')?.focus({ preventScroll: true });
}

export function setIconsFilter(view, value) {
  filter = value;
  refreshIconsPage(view);
}

/** SVG and PNG files among `files` (File objects) → [{ path, small: made for 16 px }] */
async function drawingsOf(files) {
  const found = [...files].map((file) => ({ file, path: bridge.getPathForFile(file) })).filter((f) => /\.(svg|png)$/i.test(f.path || ''));
  return Promise.all(found.map(async ({ file, path }) => {
    let text = '';
    try {
      text = /\.png$/i.test(path) ? await pngToSvg(new Uint8Array(await file.arrayBuffer())) : await file.slice(0, 20000).text();
    } catch { /* read later, by loadIcons */ }
    return { path, small: isSmallDrawing(path, text) };
  }));
}

function pickFiles(multiple) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.svg,.png';
    input.multiple = multiple;
    input.addEventListener('change', () => resolve(drawingsOf(input.files)));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

const wrongFile = () => toast(t('Choisissez un fichier PNG ou SVG.'), { kind: 'error' });

function linkByName(drawings) {
  const links = {};
  const unknown = [];
  const found = drawings.map((f) => ({ ...f, ...iconsForFile(f.path) }));
  // The files bearing the very name of an icon come last: they win over the ones that only resemble it.
  for (const f of [...found.filter((x) => !x.exact), ...found.filter((x) => x.exact)]) {
    if (f.names.length) f.names.forEach((n) => { links[slotKey(n, f.small)] = f.path; });
    else unknown.push(basename(f.path));
  }
  const count = new Set(Object.keys(links).map(iconOfSlot)).size;
  if (count) linkIcons(links);
  const parts = [];
  if (count) parts.push(tp(count, '{n} icône remplacée.', '{n} icônes remplacées.'));
  if (unknown.length) {
    const list = unknown.slice(0, 5).join(', ') + (unknown.length > 5 ? '…' : '');
    parts.push(t("Sans icône du même nom : {list}. Cliquez sur l'icône voulue pour choisir le fichier.", { list }));
  }
  toast(parts.join(' '), { kind: count ? 'info' : 'error', timeout: unknown.length ? 9000 : 3500 });
}

/** Saves the drawing now used for a slot; the file can then replace it, to see each change made to it. */
async function saveSlot(slot, show) {
  const small = slot !== iconOfSlot(slot);
  const links = customIconLinks();
  const near = links[slot] || Object.values(links)[0] || '';
  const source = customIconState(slot)?.status === 'ok' ? links[slot] : ''; // the file of the user, copied as it is
  let res;
  try {
    res = await bridge.saveIcon({
      name: `${labelOf(iconOfSlot(slot))} ${small ? 16 : 24}`,
      folder: near.replace(/[\\/][^\\/]*$/, ''),
      source,
      ...await exportIcon(slot),
    });
  } catch (err) { res = { error: err.message }; }
  if (res?.error) { toast(t("Impossible d'enregistrer l'icône : {error}", { error: res.error }), { kind: 'error' }); return; }
  if (!res?.path) return;
  if (show) showFile(res.path);
  const linked = links[slot] === res.path;
  toast(t('Icône enregistrée : {name}', { name: basename(res.path) }), {
    kind: 'success',
    timeout: 12000,
    action: linked ? undefined : { label: t('Utiliser ce fichier'), run: () => linkIcons({ [slot]: res.path }) },
  });
}

async function showFile(path) {
  const res = await bridge.showInFolder(path);
  if (res && !res.ok) toast(res.error, { kind: 'error' });
}

export async function iconsPageAction(action, el, e) {
  const slot = el.closest('.ci-slot')?.dataset.slot;
  if (action === 'icon-pick' && (e?.shiftKey || e?.ctrlKey || e?.metaKey)) {
    const path = customIconLinks()[slot];
    if (e.shiftKey || !path) saveSlot(slot, !e.shiftKey); // (an icon of Carnet has no file to show yet)
    else showFile(path);
  } else if (action === 'icon-pick') {
    const drawings = await pickFiles(false);
    if (drawings?.length) linkIcons({ [slot]: drawings[0].path });
    else if (drawings) wrongFile();
  } else if (action === 'icon-reset') {
    linkIcons({ [slot]: null });
  } else if (action === 'icons-add') {
    const drawings = await pickFiles(true);
    if (drawings?.length) linkByName(drawings);
    else if (drawings) wrongFile();
  } else if (action === 'icons-reset') {
    const answer = await confirmDialog({
      title: t("Remettre toutes les icônes d'origine ?"),
      message: t('Vos fichiers ne sont pas supprimés, mais Carnet ne les utilisera plus.'),
      confirmText: t('Réinitialiser'),
    });
    if (answer === 'confirm') unlinkAllIcons();
  }
}

/** Files dropped on the page: one file on a drawing replaces it; elsewhere, or several, they are matched by name and size. */
export async function iconsPageDrop(e) {
  const slot = e.target.closest?.('.ci-slot')?.dataset.slot;
  const name = e.target.closest?.('.ci-tile')?.dataset.icon;
  const drawings = await drawingsOf(e.dataTransfer?.files || []);
  if (!drawings.length) wrongFile();
  else if (name && drawings.length === 1) linkIcons({ [slot || slotKey(name, drawings[0].small)]: drawings[0].path });
  else linkByName(drawings);
}
