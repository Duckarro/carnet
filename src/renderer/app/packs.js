// Optional downloads of the dictation and of « Corriger » / « Reformuler » (src/main/packs.js): the window that asks for
// them the first time and shows the progress, and their state for the status bar and the settings page.
import { bridge } from '../bridge.js';
import { contentDialog, confirmDialog, toast } from '../ui/dialogs.js';
import { t } from '../i18n.js';
import { formatNumber } from './util.js';

export const PACK_IDS = ['dictation', 'writing'];
const states = {};
const listeners = new Set();
let shown = null; // { id, render, close } while the window of a download is open

export const packState = (id) => states[id] || { id, status: 'absent', percent: 0, size: 0, supported: false };
export function onPacks(cb) { listeners.add(cb); return () => listeners.delete(cb); }

/** « 684 Mo », « 2,7 Go » in the UI language. */
export function sizeText(bytes) {
  const mb = bytes / 1e6;
  return mb < 1000 ? t('{n} Mo', { n: formatNumber(Math.round(mb)) }) : t('{n} Go', { n: formatNumber(Math.round(mb / 100) / 10) });
}

export const packName = (id) => (id === 'dictation' ? t('Dictée') : t('Correction, reformulation et traduction'));

const ERRORS = {
  network: 'Le téléchargement a été interrompu. Vérifiez votre connexion.',
  space: "Il n'y a pas assez de place sur le disque.",
  files: 'Le fichier téléchargé est incorrect ou inutilisable.',
};
export const packError = (code) => t(ERRORS[code] || ERRORS.files);

export function initPacks() {
  const apply = (s) => {
    if (!s?.id) return;
    const before = states[s.id];
    states[s.id] = s;
    if (shown?.id === s.id) shown.render(s);
    else if (before?.status === 'downloading' && s.status === 'ready') toast(t('{name} : prêt à être utilisé.', { name: packName(s.id) }), { kind: 'success', timeout: 6000 });
    else if (before?.status === 'downloading' && s.error) toast(packError(s.error), { kind: 'error', timeout: 8000, action: { label: t('Réessayer'), run: () => installPack(s.id) } });
    listeners.forEach((cb) => { try { cb(s); } catch (err) { console.error(err); } });
  };
  bridge.onPackState?.(apply);
  return Promise.all(PACK_IDS.map(async (id) => { try { apply(await bridge.packGet?.(id)); } catch (err) { console.warn(err); } }));
}

export const installPack = (id) => bridge.packInstall?.(id);
export const cancelPack = (id) => bridge.packCancel?.(id);

export async function removePack(id) {
  const ok = await confirmDialog({
    title: t('Supprimer les fichiers ?'),
    message: t('{name} : {size} seront libérés. Il faudra les télécharger à nouveau pour vous en resservir.', { name: packName(id), size: sizeText(packState(id).status === 'ready' ? packState(id).size : packState(id).partial) }),
    confirmText: t('Supprimer'), danger: true,
  });
  if (ok === 'confirm') await bridge.packRemove?.(id);
}

/** True when the files are there. Otherwise offers the download, and resolves once it is done or left. */
export async function ensurePack(id) {
  if (packState(id).status === 'ready') return true;
  if (!packState(id).supported) {
    toast(t("Cette fonction n'est pas disponible sur cet ordinateur."), { kind: 'error' });
    return false;
  }
  if (packState(id).status !== 'downloading') {
    const answer = await confirmDialog({
      title: packName(id),
      message: `${id === 'dictation'
        ? t("Parlez, Carnet écrit. Pour cela, il doit d'abord télécharger un modèle de reconnaissance vocale ({size}), une seule fois.", { size: sizeText(packState(id).size) })
        : t("Pour corriger, reformuler et traduire vos textes, Carnet doit d'abord télécharger un modèle de langue ({size}), une seule fois.", { size: sizeText(packState(id).size) })}\n\n${
        id === 'dictation'
          ? t("C'est gratuit et sans limite. Votre voix reste sur votre ordinateur.")
          : t("C'est gratuit et sans limite. Vos textes restent sur votre ordinateur.")}`,
      confirmText: t('Télécharger ({size})', { size: sizeText(packState(id).size) }),
    });
    if (answer !== 'confirm') return false;
    installPack(id);
  }
  return showDownload(id);
}

/** Progress window: resolves true when the download ends while it is open. */
export function showDownload(id) {
  const body = document.createElement('div');
  body.className = 'pack-progress';
  body.innerHTML = '<div class="pack-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></div><div class="pack-text" aria-live="polite"></div>';
  const render = (s) => {
    const failed = !!s.error;
    body.classList.toggle('failed', failed);
    body.querySelector('i').style.width = `${s.status === 'ready' ? 100 : s.percent || 0}%`;
    body.querySelector('.pack-bar').setAttribute('aria-valuenow', String(s.percent || 0));
    body.querySelector('.pack-text').textContent = failed ? packError(s.error) : t('{n} % de {size}', { n: s.percent || 0, size: sizeText(s.size) });
    if (s.status !== 'downloading' && !failed) press(s.status === 'ready' ? 'ready' : 'hide');
  };
  let done = null;
  const press = (how) => { done = how; body.closest('.dlg')?.querySelector('[data-id=hide]')?.click(); };
  shown = { id, render };
  const result = contentDialog({
    title: t('Téléchargement'),
    body,
    buttons: [{ id: 'hide', text: t('Masquer'), primary: true }, { id: 'stop', text: t('Arrêter le téléchargement') }],
  }).then((answer) => {
    shown = null;
    if (answer === 'stop' && !done) cancelPack(id);
    return done === 'ready';
  });
  if (packState(id).status === 'downloading') render(packState(id));
  else body.querySelector('.pack-text').textContent = t('{n} % de {size}', { n: 0, size: sizeText(packState(id).size) });
  return result;
}
