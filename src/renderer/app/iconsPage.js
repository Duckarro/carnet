// Settings › « Icônes »: every icon of Carnet; a click replaces one with an SVG file of the user (app/customIcons.js).
// app/settingsView.js draws the page and calls refreshIconsPage() / iconsPageAction().
import { bridge } from '../bridge.js';
import { t, tp } from '../i18n.js';
import { ICON_NAMES, iconOfSlot, slotKey } from '../ui/icons.js';
import { confirmDialog, toast } from '../ui/dialogs.js';
import { ic, escapeHtml, basename } from './util.js';
import { customIconState, customIconLinks, iconsForFile, isSmallDrawing, linkIcons, unlinkAllIcons } from './customIcons.js';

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
        <p class="set-desc ci-help">${escapeHtml(t("Chaque icône a deux dessins : 16 px pour les menus et les barres, 24 px pour les paramètres. Cliquez sur l'un d'eux pour le remplacer par un de vos fichiers SVG, ou déposez le fichier dessus. Carnet suit ce fichier : chaque fois que vous l'enregistrez, l'icône change partout, sans redémarrer."))}</p>
        <p class="set-desc ci-help">${escapeHtml(t("Le blanc, le noir et le gris prennent la couleur du texte. Une partie dessinée dans une autre couleur prend la couleur d'accent dans les menus et les paramètres."))}</p>
        <div class="ci-bar">
          <input type="search" class="ci-filter" data-focus-id="icon-filter" value="${escapeHtml(filter)}" spellcheck="false"
            placeholder="${escapeHtml(t('Rechercher une icône'))}" aria-label="${escapeHtml(t('Rechercher une icône'))}" />
          <button type="button" class="te-btn" data-action="icons-add" data-focus-id="icons-add"
            title="${escapeHtml(t("Chaque fichier remplace l'icône qui porte le même nom. Un dessin fait sur 16 px, ou rangé dans un dossier « 16 », va dans la version 16 px."))}">${escapeHtml(t('Ajouter plusieurs SVG…'))}</button>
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
      const error = status === 'ok' ? '' : status === 'missing' ? t('Fichier introuvable') : t('SVG illisible');
      if (error) errors.push(`${slot === name ? 24 : 16} px – ${error}`);
      el.classList.toggle('ci-custom', !!path);
      el.classList.toggle('ci-error', status !== 'ok');
      const pick = el.querySelector('.ci-pick');
      pick.title = [error, path || t('Remplacer cette icône…')].filter(Boolean).join('\n');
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

/** SVG files among `files` (File objects) → [{ path, small: made for 16 px }] */
async function svgsOf(files) {
  const found = [...files].map((file) => ({ file, path: bridge.getPathForFile(file) })).filter((f) => /\.svg$/i.test(f.path || ''));
  return Promise.all(found.map(async ({ file, path }) => {
    let text = '';
    try { text = await file.slice(0, 20000).text(); } catch { /* read later, by loadIcons */ }
    return { path, small: isSmallDrawing(path, text) };
  }));
}

function pickFiles(multiple) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.svg';
    input.multiple = multiple;
    input.addEventListener('change', () => resolve(svgsOf(input.files)));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

const notSvg = () => toast(t('Choisissez un fichier SVG.'), { kind: 'error' });

function linkByName(svgs) {
  const links = {};
  const unknown = [];
  const found = svgs.map((f) => ({ ...f, ...iconsForFile(f.path) }));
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

export async function iconsPageAction(action, el) {
  const slot = el.closest('.ci-slot')?.dataset.slot;
  if (action === 'icon-pick') {
    const svgs = await pickFiles(false);
    if (svgs?.length) linkIcons({ [slot]: svgs[0].path });
    else if (svgs) notSvg();
  } else if (action === 'icon-reset') {
    linkIcons({ [slot]: null });
  } else if (action === 'icons-add') {
    const svgs = await pickFiles(true);
    if (svgs?.length) linkByName(svgs);
    else if (svgs) notSvg();
  } else if (action === 'icons-reset') {
    const answer = await confirmDialog({
      title: t("Remettre toutes les icônes d'origine ?"),
      message: t('Vos fichiers SVG ne sont pas supprimés, mais Carnet ne les utilisera plus.'),
      confirmText: t('Réinitialiser'),
    });
    if (answer === 'confirm') unlinkAllIcons();
  }
}

/** Files dropped on the page: one file on a drawing replaces it; elsewhere, or several, they are matched by name and size. */
export async function iconsPageDrop(e) {
  const slot = e.target.closest?.('.ci-slot')?.dataset.slot;
  const name = e.target.closest?.('.ci-tile')?.dataset.icon;
  const svgs = await svgsOf(e.dataTransfer?.files || []);
  if (!svgs.length) notSvg();
  else if (name && svgs.length === 1) linkIcons({ [slot || slotKey(name, svgs[0].small)]: svgs[0].path });
  else linkByName(svgs);
}
