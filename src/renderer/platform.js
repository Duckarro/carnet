// What changes from one system to another in the interface. The texts of the code are written for Windows;
// platformText() adapts them on macOS and Linux (shortcut names, file manager…). Nothing changes on Windows.
const ua = globalThis.navigator?.userAgent ?? '';
export const IS_MAC = /\bMacintosh\b/.test(ua);
export const IS_LINUX = !IS_MAC && /\bLinux\b/.test(ua) && !/Android/.test(ua);
/** Paths start with "/" instead of a drive letter. */
export const IS_POSIX = IS_MAC || IS_LINUX;

const FILES_FR = IS_MAC ? 'le Finder' : 'le gestionnaire de fichiers';
const FILES_EN = IS_MAC ? 'Finder' : 'the file manager';

/** French source text → [French, English] on macOS and Linux. */
const TEXTS = {
  "Ouvrir dans l'Explorateur": [`Afficher dans ${FILES_FR}`, `Show in ${FILES_EN}`],
  "Impossible d'afficher « {name} » dans l'Explorateur.": [`Impossible d'afficher « {name} » dans ${FILES_FR}.`, `Could not show “{name}” in ${FILES_EN}.`],
  "Ctrl + clic : montrer dans l'Explorateur": [`${IS_MAC ? '⌘' : 'Ctrl'} + clic : montrer dans ${FILES_FR}`, `${IS_MAC ? '⌘' : 'Ctrl'} + click: show in ${FILES_EN}`],
  "Pour modifier une icône de Carnet, enregistrez-la d'abord avec Maj + clic, en PNG ou en SVG. Ctrl + clic montre dans l'Explorateur le fichier qui remplace une icône.": [
    `Pour modifier une icône de Carnet, enregistrez-la d'abord avec Maj + clic, en PNG ou en SVG. ${IS_MAC ? '⌘' : 'Ctrl'} + clic montre dans ${FILES_FR} le fichier qui remplace une icône.`,
    `To edit an icon of Carnet, save it first with Shift + click, as PNG or SVG. ${IS_MAC ? '⌘' : 'Ctrl'} + click shows in ${FILES_EN} the file that replaces an icon.`],
  "Impossible d'ouvrir l'Explorateur : {error}": [`Impossible d'ouvrir ${FILES_FR} : {error}`, `Could not open ${FILES_EN}: {error}`],
  "Ce lien pointe vers l'ordinateur distant « {host} ». En y accédant, Windows peut lui transmettre automatiquement vos informations de connexion.": [
    "Ce lien pointe vers l'ordinateur distant « {host} ». En y accédant, votre ordinateur peut lui transmettre vos informations de connexion.",
    'This link points to the remote computer “{host}”. When you access it, your computer may send it your sign-in information.'],
  'Bloc-notes enrichi pour Windows 11 — texte brut, mise en forme façon Discord, séparateurs, groupes et liens intelligents.': [
    'Bloc-notes enrichi — texte brut, mise en forme façon Discord, séparateurs, groupes et liens intelligents.',
    'Rich notepad — plain text, Discord-style formatting, dividers, groups and smart links.'],
  'Couleur de Windows': ['Couleur du système', 'System color'],
  'Le bleu de Windows 11, celui des icônes de Carnet.': ['Le bleu des icônes de Carnet.', "The blue of Carnet's icons."],
  "Suit la couleur d'accent choisie dans Paramètres Windows › Personnalisation › Couleurs.": [
    "Suit la couleur d'accent choisie dans les réglages du système.", 'Follows the accent color chosen in the system settings.'],
  'Chemin non valide : il doit commencer par une lettre de lecteur (C:\\…) ou par \\\\serveur\\partage.': [
    'Chemin non valide : il doit commencer par / ou par ~/.', 'Invalid path: it must start with / or ~/.'],
  'Le chemin doit commencer par une lettre de lecteur (C:\\…) ou par \\\\serveur\\partage.': [
    'Le chemin doit commencer par / ou par ~/.', 'The path must start with / or ~/.'],
  'Ce chemin n’est pas valide. Il doit commencer par une lettre de lecteur (C:\\…) ou par \\\\serveur\\partage.': [
    'Ce chemin n’est pas valide. Il doit commencer par / ou par ~/.', 'This path is not valid. It must start with / or ~/.'],
  'Chemin complet du fichier ou du dossier (par exemple C:\\Users\\Moi\\Documents\\rapport.pdf).': [
    'Chemin complet du fichier ou du dossier (par exemple ~/Documents/rapport.pdf).', 'Full path of the file or folder (for example ~/Documents/report.pdf).'],
  'C:\\dossier\\fichier.ext': ['~/dossier/fichier.ext', '~/folder/file.ext'],
};

/** Shortcuts that are not the Windows one with ⌘ in place of Ctrl (app/shortcuts.js, editor/createEditor.js). */
const MAC_KEYS = { 'Ctrl+Y': '⇧⌘Z', 'Ctrl+H': '⌥⌘F', 'Ctrl+Maj+,': '⌘,', 'Ctrl+Shift+,': '⌘,' };
const MAC_NAMES = { Plus: '+', Moins: '−', Minus: '−', Entrée: '↩', Enter: '↩', Suppr: '⌫', Del: '⌫' };
// The accent keys (Ctrl+', « Ctrl+Maj+6 (^) »…) stay on the real Ctrl key: app/accents.js.
const CHORD = /Ctrl\+(?!(?:Maj|Shift)\+\S \()(?:(?:Maj|Shift)\+)?(?:Alt\+)?(?:\p{L}+|\d|,)(?![\p{L}\d+])/gu;

function macChord(chord) {
  if (chord === 'Ctrl+,') return chord;
  if (MAC_KEYS[chord]) return MAC_KEYS[chord];
  const keys = chord.split('+');
  const key = keys.pop();
  return `${keys.includes('Alt') ? '⌥' : ''}${/Maj|Shift/.test(chord) ? '⇧' : ''}⌘${MAC_NAMES[key] ?? key}`;
}

/** Shortcut name in the notation of the system: « Ctrl+Maj+S » → "⇧⌘S" on macOS. */
export const platformKeys = (text) => (IS_MAC && text ? String(text).replace(CHORD, macChord) : text);

/** `out` (translation of the French text `src`) in the words of the system. */
export function platformText(src, out, lang) {
  if (!IS_POSIX) return out;
  const own = Object.prototype.hasOwnProperty.call(TEXTS, src) ? TEXTS[src][lang === 'en' ? 1 : 0] : out;
  return platformKeys(own);
}
