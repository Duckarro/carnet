// Update and « Changelog » buttons (menu row, left of the settings button) and the « Mises à jour » row of the settings page.
// All the work happens in src/main/updater.js; nothing is downloaded without a click.
import { bridge } from '../bridge.js';
import { t, onLanguageChange } from '../i18n.js';
import { toast } from '../ui/dialogs.js';

let current = { status: 'idle' };
const listeners = new Set();

export const updateState = () => current;
export function onUpdateState(cb) { listeners.add(cb); return () => listeners.delete(cb); }

/** Runs the next step: look for an update, download it, or restart to install it. */
export function updateAction() {
  switch (current.status) {
    case 'available': return bridge.updateDownload?.();
    case 'ready': return bridge.updateInstall?.();
    case 'checking': case 'downloading': return undefined;
    default: return bridge.updateCheck?.();
  }
}

/** { text, action, busy } in the UI language, for the settings row. */
export function updateTexts(s = current) {
  const v = { version: s.version || '', percent: s.percent || 0 };
  switch (s.status) {
    case 'checking': return { text: t('Recherche en cours…'), action: t('Vérifier'), busy: true };
    case 'none': return { text: t('Carnet est à jour.'), action: t('Vérifier'), busy: false };
    // macOS: the application is not signed, so the new version is downloaded from the browser.
    case 'available': return { text: s.manual ? t('La version {version} est disponible sur la page de téléchargement.', v) : t('La version {version} est disponible.', v), action: t('Télécharger'), busy: false };
    case 'downloading': return { text: t('Téléchargement de la version {version} : {percent} %', v), action: t('Télécharger'), busy: true };
    case 'ready': return { text: t('La version {version} est prête. Vos onglets seront rouverts après le redémarrage.', v), action: t('Redémarrer'), busy: false };
    case 'error': return { text: t('Impossible de rechercher les mises à jour. Vérifiez votre connexion.'), action: t('Réessayer'), busy: false };
    case 'unsupported': return { text: t("Disponible uniquement dans la version installée de Carnet."), action: t('Vérifier'), busy: true };
    default: return { text: t('Les nouvelles versions sont publiées sur GitHub.'), action: t('Vérifier'), busy: false };
  }
}

/** Creates the buttons in `container`, before `before`. Hidden while there is nothing to install. */
export function createUpdateButton(container, before, { showChangelog }) {
  const notesBtn = document.createElement('button');
  notesBtn.type = 'button';
  notesBtn.className = 'update-notes-btn';
  notesBtn.textContent = 'Changelog';
  notesBtn.hidden = true;
  container.insertBefore(notesBtn, before);
  notesBtn.addEventListener('click', () => showChangelog());
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'update-btn';
  btn.hidden = true;
  container.insertBefore(btn, before);
  btn.addEventListener('click', () => updateAction());

  const render = () => {
    const s = current;
    btn.hidden = !['available', 'downloading', 'ready'].includes(s.status);
    notesBtn.hidden = btn.hidden;
    if (btn.hidden) return;
    notesBtn.title = t('Voir ce que change la version {version}', { version: s.version || '' });
    btn.disabled = s.status === 'downloading';
    btn.textContent = s.status === 'available' ? t('Mettre à jour')
      : s.status === 'ready' ? t('Redémarrer pour mettre à jour') : t('{n} %', { n: s.percent || 0 });
    btn.dataset.short = s.status === 'ready' ? t('Redémarrer') : ''; // narrow windows (app.css)
    btn.title = updateTexts(s).text;
  };
  const apply = (s) => {
    if (!s || typeof s.status !== 'string') return;
    if (s.failed && !current.failed) toast(t('Le téléchargement de la mise à jour a échoué.'), { kind: 'error' });
    current = s;
    render();
    listeners.forEach((cb) => { try { cb(current); } catch (err) { console.error(err); } });
  };
  bridge.onUpdateState?.(apply);
  Promise.resolve(bridge.updateGet?.()).then(apply, () => {});
  onLanguageChange(render);
}
