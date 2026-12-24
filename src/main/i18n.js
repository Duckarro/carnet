'use strict';
// UI language of the main process (native dialogs, message boxes, error texts sent to the renderer).
// Same model as the renderer's src/renderer/i18n.js: the French source text is the key, English lives in
// the EN dictionary below; a missing key falls back to the French text (never throws).
//
//   t('Ouvrir')                                   → 'Open' in English
//   t('« {name} » existe déjà.', { name })        → placeholders {name} filled in both languages
//
// The current language comes from the saved settings at startup (main.js reads state 'settings'.language)
// and from the renderer afterwards (bridge.setLanguage(lang) → IPC 'app:setLanguage').
// Never translate document content, file names or the text written into files.
// No Electron import here: this module can be required from plain Node (unit checks).

const LANGUAGES = Object.freeze(['fr', 'en']);
const DEFAULT_LANGUAGE = 'fr';

/* eslint-disable quote-props */
const EN = Object.freeze({
  // --- fs errors (files.js frenchError) ---------------------------------------------------------
  'Dossier introuvable': 'Folder not found',
  'Fichier introuvable': 'File not found',
  'Chemin introuvable': 'Path not found',
  'Accès refusé': 'Access denied',
  'Le fichier est utilisé par un autre programme': 'The file is being used by another program',
  'Ce chemin désigne un dossier, pas un fichier': 'This path is a folder, not a file',
  'Espace disque insuffisant': 'Not enough disk space',
  'Le support est en lecture seule': 'The drive is read-only',
  'Le chemin est trop long': 'The path is too long',
  'Chemin non valide': 'Invalid path',
  'Trop de fichiers ouverts': 'Too many open files',
  'Emplacement réseau inaccessible': 'Network location unavailable',
  'Un fichier portant ce nom existe déjà': 'A file with this name already exists',
  'Erreur de lecture ou d\'écriture sur le support': 'Read or write error on the drive',
  'Erreur inattendue ({code})': 'Unexpected error ({code})',
  'Erreur inattendue': 'Unexpected error',
  // --- reading / saving (files.js) -------------------------------------------------------------
  '{error} : {path}': '{error}: {path}',
  'Ce chemin désigne un dossier, pas un fichier : {path}': 'This path is a folder, not a file: {path}',
  'Le fichier « {name} » est trop volumineux ({size} Mo). Carnet ouvre les fichiers jusqu\'à {max} Mo.':
    'The file "{name}" is too large ({size} MB). Carnet opens files up to {max} MB.',
  '{error}. L\'enregistrement a échoué et le fichier est peut-être incomplet ; une copie de son ancien contenu a été conservée : {path}':
    '{error}. The save failed and the file may be incomplete; a copy of its previous content was kept: {path}',
  'Contenu non valide': 'Invalid content',
  // --- native dialogs (files.js) ---------------------------------------------------------------
  'Documents Carnet et texte': 'Carnet and text documents',
  'Documents Carnet': 'Carnet documents',
  'Documents texte': 'Text documents',
  'Documents Markdown': 'Markdown documents',
  'Tous les fichiers': 'All files',
  'Ouvrir': 'Open',
  'Enregistrer sous': 'Save as',
  'Enregistrer': 'Save',
  "Enregistrer l'icône": 'Save icon',
  'Un fichier porte déjà ce nom': 'A file already has this name',
  'Image PNG': 'PNG image',
  'Dessin SVG': 'SVG drawing',
  'Sans titre': 'Untitled',
  'Confirmer l\'enregistrement': 'Confirm Save As',
  '« {name} » existe déjà.\nVoulez-vous le remplacer ?': '"{name}" already exists.\nDo you want to replace it?',
  'Impossible d\'ouvrir certains fichiers': 'Some files could not be opened',
  'OK': 'OK',
  'Oui': 'Yes',
  'Non': 'No',
  'Annuler': 'Cancel',
  // --- shell actions (paths.js) ----------------------------------------------------------------
  'Chemin non valide (un chemin absolu est requis)': 'Invalid path (an absolute path is required)',
  'par sécurité, Carnet n\'ouvre pas les programmes, scripts ou raccourcis situés sur un emplacement réseau ({path}). Si vous faites confiance à ce fichier, ouvrez-le depuis l\'Explorateur.':
    'for security reasons, Carnet doesn\'t open programs, scripts or shortcuts located on a network location ({path}). If you trust this file, open it from File Explorer.',
  'Ouvrir ce programme ?': 'Open this program?',
  '« {name} » est un programme, un script ou un raccourci : l\'ouvrir peut exécuter du code sur votre ordinateur. Ne l\'ouvrez que si vous faites confiance à sa provenance.':
    '"{name}" is a program, a script or a shortcut: opening it can run code on your computer. Only open it if you trust where it came from.',
  'Ouvrir ce document ?': 'Open this document?',
  '« {name} » est un document Office qui peut contenir des macros. Ne l\'ouvrez que si vous faites confiance à sa provenance.':
    '"{name}" is an Office document that can contain macros. Only open it if you trust where it came from.',
  '« {name} » est un document Office qui peut contenir des macros et se trouve sur un emplacement réseau. Ne l\'ouvrez que si vous faites confiance à sa provenance.':
    '"{name}" is an Office document that can contain macros and is located on a network location. Only open it if you trust where it came from.',
  'Ouvrir ce fichier réseau ?': 'Open this network file?',
  '« {name} » se trouve sur un emplacement réseau. Ne l\'ouvrez que si vous faites confiance à sa provenance.':
    '"{name}" is located on a network location. Only open it if you trust where it came from.',
  'Ouverture annulée': 'Opening canceled',
  'Impossible d\'ouvrir le fichier : {error}': 'Could not open the file: {error}',
  'Impossible d\'ouvrir le dossier : {error}': 'Could not open the folder: {error}',
  'Adresse non valide': 'Invalid address',
  'Seuls les liens web (http, https) et e-mail (mailto) peuvent être ouverts':
    'Only web (http, https) and email (mailto) links can be opened',
  'Impossible d\'ouvrir le lien : {error}': 'Could not open the link: {error}',
  'erreur inconnue': 'unknown error',
  // --- windows (main.js) -----------------------------------------------------------------------
  'Carnet ne répond pas': 'Carnet isn\'t responding',
  'Cette fenêtre ne répond pas à la demande de fermeture. Si vous la fermez maintenant, les modifications faites depuis le dernier enregistrement automatique de la session risquent d\'être perdues.':
    'This window isn\'t responding to the request to close. If you close it now, changes made since the session was last saved automatically may be lost.',
  'Fermer': 'Close',
  'Attendre': 'Wait',
  'Carnet a rencontré un problème': 'Carnet ran into a problem',
  'L\'affichage de cette fenêtre s\'est arrêté de façon inattendue. Ses documents non enregistrés seront restaurés au rechargement (les toutes dernières secondes de saisie peuvent manquer).':
    'This window stopped displaying unexpectedly. Its unsaved documents will be restored when it reloads (the last few seconds of typing may be missing).',
  'L\'affichage de cette fenêtre s\'est arrêté de façon inattendue. Ses modifications non enregistrées n\'ont pas pu être conservées.':
    'This window stopped displaying unexpectedly. Its unsaved changes could not be kept.',
  'Recharger': 'Reload',
  'Fermer la fenêtre': 'Close window',
  'Interface introuvable : {path}\nExécutez « npm run build » avant de lancer l\'application.':
    'Interface not found: {path}\nRun "npm run build" before starting the app.',
  'Impression impossible': 'Could not print',
  // --- macOS menu bar (main.js) ------------------------------------------------------------------
  'À propos de Carnet': 'About Carnet',
  'Masquer Carnet': 'Hide Carnet',
  'Masquer les autres': 'Hide Others',
  'Tout afficher': 'Show All',
  'Quitter Carnet': 'Quit Carnet',
  'Édition': 'Edit',
  'Annuler la frappe': 'Undo',
  'Rétablir': 'Redo',
  'Couper': 'Cut',
  'Copier': 'Copy',
  'Coller': 'Paste',
  'Tout sélectionner': 'Select All',
  'Fenêtre': 'Window',
  'Placer dans le Dock': 'Minimize',
  'Réduire/Agrandir': 'Zoom',
  'Plein écran': 'Full Screen',
  'Tout ramener au premier plan': 'Bring All to Front',
  'Impression impossible : {error}': 'Could not print: {error}',
  // --- smart link site names that are words, not brands (linkmeta.js localSiteName) ---------------
  'Wikipédia': 'Wikipedia',
  'Wiktionnaire': 'Wiktionary',
  'Google Agenda': 'Google Calendar',
  'Google Traduction': 'Google Translate',
});
/* eslint-enable quote-props */

const DICTS = { fr: null, en: EN };
let lang = DEFAULT_LANGUAGE;
const listeners = new Set();
const missing = new Set();

function normalizeLanguage(value) {
  return LANGUAGES.includes(value) ? value : DEFAULT_LANGUAGE;
}

function getLanguage() { return lang; }

/** BCP 47 tag for toLocaleString / Intl. */
function getLocale() { return lang === 'en' ? 'en-US' : 'fr-FR'; }

/** Switches the language (unknown values → French). Returns true when it changed. */
function setLanguage(value) {
  const next = normalizeLanguage(value);
  if (next === lang) return false;
  lang = next;
  listeners.forEach((cb) => { try { cb(lang); } catch (err) { console.error(err); } });
  return true;
}

/** cb(lang) after every change; returns unsubscribe. */
function onLanguageChange(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function fill(str, vars) {
  if (!vars) return str;
  return str.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
}

/** Translates the French source text into the current language, then fills {placeholders}. */
function t(fr, vars) {
  const src = String(fr == null ? '' : fr);
  const dict = DICTS[lang];
  let out = src;
  if (dict) {
    if (Object.prototype.hasOwnProperty.call(dict, src)) out = dict[src];
    else if (src && !missing.has(src)) { missing.add(src); console.warn('[i18n:main] missing', lang, JSON.stringify(src)); }
  }
  return fill(out, vars);
}

module.exports = {
  LANGUAGES, DEFAULT_LANGUAGE, EN, normalizeLanguage, getLanguage, getLocale, setLanguage, onLanguageChange, t,
};
