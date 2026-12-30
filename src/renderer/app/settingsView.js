// Full-page settings view (like Windows 11 Notepad's settings page). Every text goes through t() at render
// time: a language change re-renders the page in place (scroll position, open sections and focus kept).
// Two pages: the main page and « Personnaliser le thème » (accent color + detailed colors per theme), reached
// from the Apparence section, with a breadcrumb header and a back arrow like Windows 11 Settings sub-pages.
import { APP_VERSION } from '../version.js';
import { updateAction, updateTexts, onUpdateState } from './updates.js';
import { showChangelog } from './changelog.js';
import { PACK_IDS, packState, packName, packError, sizeText, onPacks, installPack, cancelPack, removePack } from './packs.js';
import { getSettings, setSetting, onSettingsChange } from './settings.js';
import { state, emit } from './state.js';
import * as docs from './documents.js';
import { ic, escapeHtml } from './util.js';
import { DEAD_KEYS, composeAccent, deadKeyLabel, deadKeyChord } from './accents.js';
import {
  THEME_TOKENS, THEME_TOKEN_GROUPS, CARNET_ACCENT, getAccentMode, getSystemAccent, accentPalette,
  currentAccentPalette, currentThemeName, themeVarsFor, tokenState, withThemeOverride, hasThemeCustomizations,
  onThemeApplied, normalizeHex,
} from './theme.js';
import { pickColor } from '../ui/colorPicker.js';
import { confirmDialog, isDialogOpen } from '../ui/dialogs.js';
import { t, tp, getLanguage, getLocale, onLanguageChange, LANGUAGES, normalizeLanguage } from '../i18n.js';
import { IS_POSIX } from '../platform.js';
import { iconsPageHtml, refreshIconsPage, iconsPageAction, iconsPageDrop, setIconsFilter } from './iconsPage.js';
import { customIconLinks, onCustomIcons } from './customIcons.js';
import { iconOfSlot } from '../ui/icons.js';

const FALLBACK_FONTS = IS_POSIX ? [
  'system-ui', 'Helvetica Neue', 'Arial', 'Georgia', 'Times New Roman', 'Verdana', 'Menlo', 'DejaVu Sans', 'DejaVu Sans Mono', 'Courier New',
] : [
  'Segoe UI Variable Text', 'Segoe UI', 'Calibri', 'Cambria', 'Consolas', 'Cascadia Code', 'Cascadia Mono',
  'Arial', 'Georgia', 'Times New Roman', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Courier New',
];
const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 32, 36, 40, 48, 56, 64, 72];
const previewText = () => t('Portez ce vieux whisky au juge blond qui fume. 0123456789');

// French source texts of the theme choices (translated when drawn).
const THEME_LABELS = Object.freeze({ light: 'Clair', dark: 'Sombre', system: 'Utiliser le paramètre système' });
const themeLabel = (value) => t(THEME_LABELS[value] || THEME_LABELS.system);

const ACCENT_LABELS = Object.freeze({ carnet: 'Carnet (bleu)', system: 'Couleur de Windows', custom: 'Personnalisée' });

/** Help card listing the accent dead keys (app/accents.js), generated from the live table. */
function accentRowsHtml() {
  return DEAD_KEYS.filter((d) => d.enabled).map((d) => {
    const letters = Object.keys(d.map).map((l) => composeAccent(d.id, l)).filter(Boolean).join(' ');
    return `<div class="set-subrow set-accent-row"><span class="set-accent-chord">${escapeHtml(deadKeyChord(d))}</span>`
      + `<span class="set-accent-label">${escapeHtml(deadKeyLabel(d))}</span><span class="set-accent-letters">${escapeHtml(letters)}</span></div>`;
  }).join('');
}

let fontListPromise = null;
function loadFontFamilies() {
  if (!fontListPromise) {
    fontListPromise = (async () => {
      const set = new Set(FALLBACK_FONTS);
      try {
        if (typeof window.queryLocalFonts === 'function') {
          const fonts = await window.queryLocalFonts();
          for (const f of fonts) if (f?.family) set.add(f.family);
        }
      } catch { /* permission denied or unsupported: fallback list */ }
      return [...set].sort((a, b) => a.localeCompare(b, getLocale(), { sensitivity: 'base' }));
    })();
  }
  return fontListPromise;
}

function toggleHtml(key, title, desc, icon) {
  return `
    <div class="set-card set-row">
      <span class="set-icon">${ic(icon, 24)}</span>
      <div class="set-text">
        <div class="set-title" id="lbl-${key}">${escapeHtml(title)}</div>
        ${desc ? `<div class="set-desc" id="desc-${key}">${escapeHtml(desc)}</div>` : ''}
      </div>
      <button type="button" class="set-toggle" role="switch" data-key="${key}" aria-checked="false"
        aria-labelledby="lbl-${key}"${desc ? ` aria-describedby="desc-${key}"` : ''}>
        <span class="set-toggle-state"></span><span class="set-toggle-track"><span class="set-toggle-thumb"></span></span>
      </button>
    </div>`;
}

function themeCard(value) {
  return `
    <label class="theme-card" data-value="${value}">
      <span class="theme-preview theme-preview-${value}" aria-hidden="true">
        <span class="tp-bar"></span><span class="tp-line"></span><span class="tp-line short"></span>
      </span>
      <span class="theme-choice">
        <input type="radio" name="carnet-theme" value="${value}" />
        <span>${escapeHtml(themeLabel(value))}</span>
      </span>
    </label>`;
}

/** Language row: each language is always named in its own language (« Français », "English"). */
function languageHtml() {
  const options = LANGUAGES.map((l) => `<option value="${l.id}" lang="${l.id}">${escapeHtml(l.label)}</option>`).join('');
  return `
    <div class="set-card set-row set-language">
      <span class="set-icon">${ic('globe', 24)}</span>
      <div class="set-text">
        <label class="set-title" id="lbl-language" for="set-language">${escapeHtml(t('Langue'))}</label>
        <div class="set-desc" id="desc-language">${escapeHtml(t("Langue des menus, des boîtes de dialogue et des paramètres. Le contenu de vos documents ne change pas."))}</div>
      </div>
      <span class="set-select-wrap"><select id="set-language" class="set-select set-select-lang" aria-describedby="desc-language">${options}</select></span>
    </div>`;
}

/** One of the optional downloads: its state and the button that fits it (filled by refreshPacks). */
function packRowHtml(id) {
  return `
    <div class="set-card set-row" data-pack="${id}">
      <span class="set-icon">${ic(id === 'dictation' ? 'mic' : 'rephrase', 24)}</span>
      <div class="set-text">
        <div class="set-title">${escapeHtml(packName(id))}</div>
        <div class="set-desc set-pack-text" aria-live="polite"></div>
      </div>
      <button type="button" class="te-btn set-pack-clear" data-action="pack-clear" data-pack-id="${id}" data-focus-id="pack-clear-${id}" hidden></button>
      <button type="button" class="te-btn set-pack-btn" data-action="pack" data-pack-id="${id}" data-focus-id="pack-${id}"></button>
    </div>`;
}

function pageHtml() {
  return `
    <header class="settings-header">
      <button type="button" class="settings-back" aria-label="${escapeHtml(t('Retour au document'))}" title="${escapeHtml(t('Retour (Échap)'))}">${ic('back', 16)}</button>
      <h1>${escapeHtml(t('Paramètres'))}</h1>
    </header>
    <div class="settings-scroll">
      <div class="settings-content">
        <h2 class="set-section">${escapeHtml(t('Apparence'))}</h2>
        ${languageHtml()}
        ${getLanguage() === 'en' ? toggleHtml('titleCase', t('Majuscule à chaque mot'), t('Dans les menus, les boutons et les titres : « Save As… » au lieu de « Save as… ».'), 'text') : ''}
        <div class="set-card set-expander" data-section="theme">
          <button type="button" class="set-row set-expander-head" aria-expanded="false" aria-controls="set-theme-body">
            <span class="set-icon">${ic('theme', 24)}</span>
            <span class="set-text">
              <span class="set-title">${escapeHtml(t("Thème de l'application"))}</span>
              <span class="set-desc">${escapeHtml(t("Sélectionnez le thème de l'application à afficher"))}</span>
            </span>
            <span class="set-value set-theme-value"></span>
            <span class="set-chevron">${ic('chevronDown', 16)}</span>
          </button>
          <div class="set-expander-body" id="set-theme-body" hidden>
            <div class="theme-cards" role="radiogroup" aria-label="${escapeHtml(t("Thème de l'application"))}">
              ${themeCard('light')}
              ${themeCard('dark')}
              ${themeCard('system')}
            </div>
          </div>
        </div>
        <div class="set-card">
          <button type="button" class="set-row set-nav" data-nav="theme-editor" data-focus-id="nav-theme-editor">
            <span class="set-icon">${ic('palette', 24)}</span>
            <span class="set-text">
              <span class="set-title">${escapeHtml(t('Personnaliser le thème'))}</span>
              <span class="set-desc">${escapeHtml(t("Couleur d'accent et couleurs détaillées : fenêtre, texte, liens, code, surlignages…"))}</span>
            </span>
            <span class="set-value set-nav-value"><span class="te-swatch te-swatch-small set-accent-swatch" aria-hidden="true"></span><span class="set-accent-name"></span></span>
            <span class="set-chevron">${ic('chevronRight', 16)}</span>
          </button>
        </div>
        <div class="set-card">
          <button type="button" class="set-row set-nav" data-nav="icons" data-focus-id="nav-icons">
            <span class="set-icon">${ic('edit', 24)}</span>
            <span class="set-text">
              <span class="set-title">${escapeHtml(t('Icônes'))}</span>
              <span class="set-desc">${escapeHtml(t('Remplacez les icônes de Carnet par vos propres dessins, en PNG ou en SVG.'))}</span>
            </span>
            <span class="set-value set-nav-value set-icons-count"></span>
            <span class="set-chevron">${ic('chevronRight', 16)}</span>
          </button>
        </div>

        <h2 class="set-section">${escapeHtml(t('Police'))}</h2>
        <div class="set-card set-expander" data-section="font">
          <button type="button" class="set-row set-expander-head" aria-expanded="false" aria-controls="set-font-body">
            <span class="set-icon">${ic('font', 24)}</span>
            <span class="set-text">
              <span class="set-title">${escapeHtml(t('Police'))}</span>
              <span class="set-desc set-font-summary"></span>
            </span>
            <span class="set-chevron">${ic('chevronDown', 16)}</span>
          </button>
          <div class="set-expander-body" id="set-font-body" hidden>
            <div class="set-subrow">
              <label for="set-font-family">${escapeHtml(t('Famille'))}</label>
              <span class="set-select-wrap"><select id="set-font-family" class="set-select"></select></span>
            </div>
            <div class="set-subrow">
              <label for="set-font-size">${escapeHtml(t('Taille'))}</label>
              <span class="set-select-wrap"><select id="set-font-size" class="set-select set-select-small"></select></span>
            </div>
            <div class="set-preview" aria-live="polite">
              <div class="set-preview-label">${escapeHtml(t('Aperçu'))}</div>
              <div class="set-preview-text">${escapeHtml(previewText())}</div>
            </div>
          </div>
        </div>

        <h2 class="set-section">${escapeHtml(t('Texte'))}</h2>
        ${toggleHtml('wordWrap', t('Retour automatique à la ligne'), t('Ajuste les lignes longues à la largeur de la fenêtre.'), 'wordWrap')}
        ${toggleHtml('spellcheck', t('Correcteur orthographique'), t('Souligne les mots mal orthographiés pendant la saisie.'), 'spellcheck')}
        ${toggleHtml('searchUnfold', t('Déplier automatiquement pendant la recherche'), t("Ouvre les groupes, séparateurs et blocs de code repliés quand un résultat s'y trouve. Désactivé, la recherche passe ces résultats."), 'unfoldSearch')}
        ${toggleHtml('markdownShortcuts', t('Raccourcis Markdown automatiques'), t('Taper **gras**, *italique*, # Titre, > citation ou - liste applique la mise en forme automatiquement.'), 'markdown')}
        ${toggleHtml('markdownFormatted', t('Afficher les fichiers Markdown avec leur mise en forme'), t("Un fichier .md s'ouvre comme un document mis en forme et reste enregistré en .md. Désactivé, il s'ouvre comme du texte. Le choix se change aussi pour chaque fichier dans la barre d'état."), 'textFormat')}
        <div class="set-card set-expander" data-section="accents">
          <button type="button" class="set-row set-expander-head" aria-expanded="false" aria-controls="set-accents-body">
            <span class="set-icon">${ic('keyboard', 24)}</span>
            <span class="set-text">
              <span class="set-title">${escapeHtml(t("Raccourcis d'accents"))}</span>
              <span class="set-desc">${escapeHtml(t("Sur un clavier QWERTY : Ctrl+' puis e donne é, Ctrl+` puis e donne è…"))}</span>
            </span>
            <span class="set-chevron">${ic('chevronDown', 16)}</span>
          </button>
          <div class="set-expander-body" id="set-accents-body" hidden>
            <p class="set-desc">${escapeHtml(t("Appuyez sur le raccourci, relâchez-le, puis tapez la lettre. Maj (ou Verr. Maj) donne la majuscule (Ctrl+' puis Maj+E → É). Espace insère l'accent seul ; Échap annule."))}</p>
            ${accentRowsHtml()}
          </div>
        </div>
        ${toggleHtml('askBeforeRich', t("Demander avant d'activer la mise en forme"), t("Affiche une confirmation la première fois qu'un document en texte brut reçoit de la mise en forme (il sera alors enregistré au format .carnet)."), 'askRich')}

        <h2 class="set-section">${escapeHtml(t('Dictée et correction'))}</h2>
        ${PACK_IDS.map(packRowHtml).join('')}

        <h2 class="set-section">${escapeHtml(t('Liens'))}</h2>
        ${toggleHtml('fetchLinkTitles', t('Récupérer le titre des pages web'), t('Affiche le nom du site et le titre de la page sur les boutons de lien (par exemple « YouTube - Me at the zoo »). Carnet contacte alors les sites concernés pour lire leur titre.'), 'link')}

        <h2 class="set-section">${escapeHtml(t('Fichiers'))}</h2>
        ${toggleHtml('rememberRecent', t('Fichiers récents'), t("Garde la liste des derniers fichiers ouverts dans le menu Fichier. Désactiver l'option efface cette liste."), 'history')}

        <h2 class="set-section">${escapeHtml(t('Démarrage'))}</h2>
        ${toggleHtml('restoreSession', t('Restaurer les onglets de la session précédente'), t('Rouvre vos onglets au prochain lancement, y compris les documents non enregistrés, sans rien demander à la fermeture.'), 'restoreSession')}

        <h2 class="set-section">${escapeHtml(t('Mises à jour'))}</h2>
        <div class="set-card set-row">
          <span class="set-icon">${ic('refresh', 24)}</span>
          <div class="set-text">
            <div class="set-title">${escapeHtml(t('Version de Carnet'))}</div>
            <div class="set-desc set-update-text" aria-live="polite"></div>
          </div>
          <button type="button" class="te-btn" data-action="changelog">Changelog</button>
          <button type="button" class="te-btn set-update-btn" data-action="update"></button>
        </div>
        ${toggleHtml('autoUpdateCheck', t('Rechercher les mises à jour au démarrage'), t("Demande à GitHub s'il existe une nouvelle version. Rien n'est téléchargé sans votre accord."), 'globe')}

        <h2 class="set-section">${escapeHtml(t('À propos'))}</h2>
        <div class="set-card set-row set-about">
          <span class="set-icon">${ic('info', 24)}</span>
          <div class="set-text">
            <div class="set-title">Carnet ${APP_VERSION}</div>
            <div class="set-desc">${escapeHtml(t('Bloc-notes enrichi pour Windows 11 — texte brut, mise en forme façon Discord, séparateurs, groupes et liens intelligents.'))}</div>
          </div>
        </div>
      </div>
    </div>`;
}

// ---- « Personnaliser le thème » sub-page --------------------------------------------------------------

/** Escapes a translated sentence, then puts HTML fragments in its {placeholders}. */
function fillHtml(text, parts) {
  return escapeHtml(text).replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(parts, k) ? parts[k] : m));
}

/** Mini window drawn with the colors of the edited theme (inline custom properties set by refreshThemePage). */
function sampleHtml() {
  const hl = ['yellow', 'green', 'blue', 'pink', 'purple', 'orange'];
  return `
    <div class="te-sample theme-scope" data-theme="light" role="img" aria-label="${escapeHtml(t('Aperçu du thème'))}">
      <div class="te-s-chrome">
        <span class="te-s-tab te-s-tab-on">Notes.carnet</span>
        <span class="te-s-tab">${escapeHtml(t('Sans titre'))}</span>
      </div>
      <div class="te-s-menurow"><span>${escapeHtml(t('Fichier'))}</span><span>${escapeHtml(t('Modifier'))}</span><span>${escapeHtml(t('Affichage'))}</span></div>
      <div class="te-s-body">
        <div class="te-s-doc">
          <div class="te-s-h">${escapeHtml(t('Aperçu du thème'))}</div>
          <p>${fillHtml(t('Un {link}, un {file}, du {code} et du texte {selected}.'), {
            link: `<span class="te-s-link">${escapeHtml(t('lien web'))}</span>`,
            file: `<span class="te-s-file">${escapeHtml(t('fichier.pdf'))}</span>`,
            code: `<code class="te-s-code">${escapeHtml(t('code en ligne'))}</code>`,
            selected: `<span class="te-s-sel">${escapeHtml(t('sélectionné'))}</span>`,
          })}</p>
          <div class="te-s-quote">${escapeHtml(t('Une citation, avec sa barre à gauche.'))}</div>
          <p class="te-s-marks">${hl.map((c) => `<mark style="background: var(--highlight-${c})">${escapeHtml(t(c === 'yellow' ? 'Jaune' : c === 'green' ? 'Vert' : c === 'blue' ? 'Bleu' : c === 'pink' ? 'Rose' : c === 'purple' ? 'Violet' : 'Orange'))}</mark>`).join(' ')}
            <span class="te-s-spoiler">${escapeHtml(t('masqué'))}</span></p>
          <div class="te-s-codeblock">const carnet = true;</div>
          <p class="te-s-secondary">${escapeHtml(t('Texte secondaire'))}</p>
        </div>
        <div class="te-s-flyout">
          <div class="te-s-item"><span class="te-s-check">${ic('check', 12)}</span>${escapeHtml(t('Option activée'))}</div>
          <div class="te-s-toggle"><span class="te-s-track"><span class="te-s-thumb"></span></span></div>
          <div class="te-s-footer"><span class="te-s-btn te-s-btn-primary">${escapeHtml(t('OK'))}</span><span class="te-s-btn">${escapeHtml(t('Annuler'))}</span></div>
        </div>
      </div>
      <div class="te-s-status"><span>${escapeHtml(t('Ln {line}, Col {col}', { line: 1, col: 1 }))}</span><span>${escapeHtml(t('{n} %', { n: 100 }))}</span><span>UTF-8</span></div>
    </div>`;
}

function accentOptionHtml(mode) {
  const desc = {
    carnet: t('Le bleu de Windows 11, celui des icônes de Carnet.'),
    system: t("Suit la couleur d'accent choisie dans Paramètres Windows › Personnalisation › Couleurs."),
    custom: t('Une couleur de votre choix.'),
  }[mode];
  const extra = mode === 'custom'
    ? `<button type="button" class="te-btn te-pick-accent" data-action="pick-accent" data-focus-id="pick-accent"
         aria-describedby="te-accent-desc-custom"><span class="te-swatch te-swatch-small" aria-hidden="true"></span><span class="te-pick-accent-label"></span></button>`
    : '';
  return `
    <div class="te-accent-option" data-mode="${mode}">
      <label class="te-accent-label">
        <input type="radio" name="carnet-accent" value="${mode}" data-focus-id="accent-${mode}" aria-describedby="te-accent-desc-${mode}" />
        <span class="te-swatch" aria-hidden="true"></span>
        <span class="set-text">
          <span class="set-title">${escapeHtml(t(ACCENT_LABELS[mode]))}</span>
          <span class="set-desc" id="te-accent-desc-${mode}">${escapeHtml(desc)}</span>
        </span>
      </label>
      ${extra}
    </div>`;
}

function colorRowHtml(tk) {
  return `
    <div class="te-color-row" data-token="${tk.id}">
      <span class="set-text">
        <span class="set-title" id="te-lbl-${tk.id}">${escapeHtml(t(tk.label))}</span>
        <span class="set-desc te-row-state" id="te-state-${tk.id}"></span>
      </span>
      <button type="button" class="te-btn te-reset" data-action="reset-token" data-token="${tk.id}" data-focus-id="reset-${tk.id}"
        aria-describedby="te-lbl-${tk.id}" hidden>${escapeHtml(t('Réinitialiser'))}</button>
      <button type="button" class="te-swatch-btn" data-action="pick-token" data-token="${tk.id}" data-focus-id="pick-${tk.id}"
        aria-label="${escapeHtml(t('Changer la couleur : {name}', { name: t(tk.label) }))}" aria-describedby="te-state-${tk.id}">
        <span class="te-swatch" aria-hidden="true"></span><span class="te-swatch-chevron" aria-hidden="true">${ic('chevronDown', 12)}</span>
      </button>
    </div>`;
}

/** Header of a sub-page: back arrow and « Paramètres › Title ». */
function subPageHeader(title) {
  return `
    <header class="settings-header">
      <button type="button" class="settings-back" aria-label="${escapeHtml(t('Retour aux paramètres'))}" title="${escapeHtml(t('Retour (Échap)'))}">${ic('back', 16)}</button>
      <h1 class="settings-crumbs">
        <button type="button" class="settings-crumb" data-focus-id="crumb">${escapeHtml(t('Paramètres'))}</button>
        <span class="settings-crumb-sep" aria-hidden="true">${ic('chevronRight', 16)}</span>
        <span class="settings-crumb-current" aria-current="page">${escapeHtml(title)}</span>
      </h1>
    </header>`;
}

function themePageHtml() {
  const groups = THEME_TOKEN_GROUPS.map((g) => `
        <h3 class="set-subsection">${escapeHtml(t(g.label))}</h3>
        <div class="set-card te-color-list">
          ${THEME_TOKENS.filter((tk) => tk.group === g.id).map(colorRowHtml).join('')}
        </div>`).join('');
  return `${subPageHeader(t('Personnaliser le thème'))}
    <div class="settings-scroll">
      <div class="settings-content te-page">
        ${sampleHtml()}

        <h2 class="set-section" id="te-accent-h">${escapeHtml(t("Couleur d'accent"))}</h2>
        <div class="set-card te-accent" role="radiogroup" aria-labelledby="te-accent-h">
          ${accentOptionHtml('carnet')}
          ${accentOptionHtml('system')}
          ${accentOptionHtml('custom')}
          <div class="te-accent-note">
            <span class="set-desc">${escapeHtml(t('Les variantes du thème clair et du thème sombre sont calculées automatiquement pour rester lisibles :'))}</span>
            <span class="te-chip"><span class="te-swatch te-swatch-small te-chip-light" aria-hidden="true"></span>${escapeHtml(t('Clair'))} <span class="te-chip-hex te-chip-light-hex"></span></span>
            <span class="te-chip"><span class="te-swatch te-swatch-small te-chip-dark" aria-hidden="true"></span>${escapeHtml(t('Sombre'))} <span class="te-chip-hex te-chip-dark-hex"></span></span>
          </div>
        </div>

        <h2 class="set-section" id="te-colors-h">${escapeHtml(t('Couleurs détaillées'))}</h2>
        <div class="te-themebar">
          <div class="te-seg" role="radiogroup" aria-label="${escapeHtml(t('Thème à modifier'))}">
            <button type="button" role="radio" class="te-seg-btn" data-edit-theme="light" data-focus-id="seg-light"><span>${escapeHtml(t('Clair'))}</span></button>
            <button type="button" role="radio" class="te-seg-btn" data-edit-theme="dark" data-focus-id="seg-dark"><span>${escapeHtml(t('Sombre'))}</span></button>
          </div>
          <span class="set-desc te-themebar-note" aria-live="polite"></span>
        </div>
        ${groups}

        <h2 class="set-section">${escapeHtml(t('Réinitialisation'))}</h2>
        <div class="set-card set-row te-reset-all-row">
          <span class="set-icon">${ic('refresh', 24)}</span>
          <div class="set-text">
            <div class="set-title" id="te-reset-all-lbl">${escapeHtml(t('Réinitialiser tout le thème'))}</div>
            <div class="set-desc" id="te-reset-all-desc">${escapeHtml(t("Revient au bleu de Carnet et aux couleurs d'origine des thèmes clair et sombre."))}</div>
          </div>
          <button type="button" class="te-btn" data-action="reset-all" data-focus-id="reset-all"
            aria-labelledby="te-reset-all-lbl" aria-describedby="te-reset-all-desc">${escapeHtml(t('Réinitialiser'))}</button>
        </div>
      </div>
    </div>`;
}

/** Selector that finds `el` again after a re-render (focus restore), or null. */
function focusSelector(el) {
  if (!el || el.nodeType !== 1) return null;
  if (el.id) return `#${CSS.escape(el.id)}`;
  if (el.dataset.focusId) return `[data-focus-id="${CSS.escape(el.dataset.focusId)}"]`;
  if (el.classList.contains('settings-back')) return '.settings-back';
  if (el.classList.contains('set-toggle') && el.dataset.key) return `.set-toggle[data-key="${CSS.escape(el.dataset.key)}"]`;
  if (el.classList.contains('set-expander-head')) {
    const section = el.closest('.set-expander')?.dataset.section;
    if (section) return `.set-expander[data-section="${CSS.escape(section)}"] .set-expander-head`;
  }
  if (el.name === 'carnet-theme') return `input[name="carnet-theme"][value="${CSS.escape(el.value)}"]`;
  return null;
}

export function createSettingsView(appEl) {
  const view = document.createElement('section');
  view.className = 'settings-view';
  view.hidden = true;
  appEl.appendChild(view);

  const $ = (s) => view.querySelector(s);
  let familyList = null; // sorted font families once loaded
  let lastFocus = null;
  let page = 'main';     // 'main' | 'theme' | 'icons'
  let editTheme = null;  // theme whose detailed colors are edited ('light' | 'dark')
  let mainScroll = 0;    // scroll position of the main page while the sub-page is shown

  function render() {
    view.setAttribute('aria-label', page === 'theme' ? t('Personnaliser le thème') : page === 'icons' ? t('Icônes') : t('Paramètres'));
    view.innerHTML = page === 'theme' ? themePageHtml() : page === 'icons'
      ? `${subPageHeader(t('Icônes'))}<div class="settings-scroll"><div class="settings-content">${iconsPageHtml()}</div></div>` : pageHtml();
  }

  // ---- expanders ------------------------------------------------------------------------------
  function setExpanded(section, expanded) {
    const card = view.querySelector(`.set-expander[data-section="${section}"]`);
    if (!card) return;
    const head = card.querySelector('.set-expander-head');
    head.setAttribute('aria-expanded', String(expanded));
    card.classList.toggle('expanded', expanded);
    card.querySelector('.set-expander-body').hidden = !expanded;
  }

  // ---- font -----------------------------------------------------------------------------------
  function fillSizes() {
    const sizeSel = $('#set-font-size');
    if (!sizeSel) return;
    const cur = Number(getSettings().fontSize) || 11;
    const sizes = FONT_SIZES.includes(cur) ? FONT_SIZES : [...FONT_SIZES, cur].sort((a, b) => a - b);
    sizeSel.innerHTML = sizes.map((s) => `<option value="${s}">${s}</option>`).join('');
    sizeSel.value = String(cur);
  }

  function fillFamilies(list) {
    const famSel = $('#set-font-family');
    if (!famSel) return;
    const cur = getSettings().fontFamily;
    const all = list.includes(cur) || !cur ? list : [cur, ...list];
    famSel.innerHTML = all.map((f) => `<option value="${escapeHtml(f)}">${escapeHtml(f === 'system-ui' ? t('Police du système') : f)}</option>`).join('');
    famSel.value = cur;
  }

  // ---- pages ----------------------------------------------------------------------------------
  let expandedMain = [];
  function showPage(next, { focus } = {}) {
    if (next === page) return;
    if (page === 'main') {
      mainScroll = $('.settings-scroll')?.scrollTop || 0;
      expandedMain = [...view.querySelectorAll('.set-expander.expanded')].map((c) => c.dataset.section);
    }
    page = next;
    if (page === 'theme' && !editTheme) editTheme = currentThemeName();
    render();
    if (page === 'main') expandedMain.forEach((s) => setExpanded(s, true));
    populate();
    const scroller = $('.settings-scroll');
    if (scroller) scroller.scrollTop = page === 'main' ? mainScroll : 0;
    // Synchronous: the button that was clicked is gone, the focus must not fall back to <body>.
    const target = focus ? view.querySelector(focus) : null;
    (target || $('.settings-back'))?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  }
  const openThemeEditor = () => { editTheme = currentThemeName(); showPage('theme'); };
  const backToMain = () => showPage('main', { focus: `[data-focus-id="nav-${page === 'icons' ? 'icons' : 'theme-editor'}"]` });

  // ---- theme editor actions -------------------------------------------------------------------
  async function pickAccent(anchor) {
    const s = getSettings();
    const value = normalizeHex(s.accentColor) || currentAccentPalette(currentThemeName()).accent;
    const color = await pickColor({ anchor, value, title: "Couleur d'accent" });
    if (color) setSetting({ accentMode: 'custom', accentColor: color });
    else refreshThemePage(); // a cancelled first pick leaves the previous mode selected
  }

  async function pickToken(btn) {
    const id = btn.dataset.token;
    const tk = THEME_TOKENS.find((x) => x.id === id);
    if (!tk) return;
    const theme = editTheme;
    const { value } = tokenState(theme, id);
    const color = await pickColor({ anchor: btn, value, title: tk.label });
    if (!color) return;
    setSetting('themeOverrides', withThemeOverride(theme, id, color));
  }

  function resetToken(btn) {
    const id = btn.dataset.token;
    // The button disappears: the focus moves to the color button of the same row.
    const swatch = btn.closest('.te-color-row')?.querySelector('.te-swatch-btn');
    if (btn === document.activeElement) swatch?.focus({ preventScroll: true });
    setSetting('themeOverrides', withThemeOverride(editTheme, id, null));
  }

  async function resetAll() {
    if (!hasThemeCustomizations()) return;
    const answer = await confirmDialog({
      title: t('Réinitialiser tout le thème ?'),
      message: t("La couleur d'accent redevient le bleu de Carnet et toutes les couleurs personnalisées des thèmes clair et sombre sont supprimées."),
      confirmText: t('Réinitialiser'),
    });
    if (answer !== 'confirm') return;
    // The dialog gave the focus back to « Réinitialiser tout le thème », which the reset disables: move it to
    // the (now selected) Carnet accent radio so keyboard users keep their place.
    const btn = view.querySelector('[data-action="reset-all"]');
    const hadFocus = !!btn && (document.activeElement === btn || document.activeElement === document.body);
    setSetting({ accentMode: 'carnet', accentColor: null, themeOverrides: { light: {}, dark: {} } });
    if (hadFocus && page === 'theme' && (document.activeElement === document.body || document.activeElement?.disabled)) {
      view.querySelector('[data-focus-id="accent-carnet"]')?.focus({ preventScroll: true });
    }
  }

  function setEditTheme(theme, focus) {
    if (theme !== 'light' && theme !== 'dark') return;
    editTheme = theme;
    refreshThemePage();
    if (focus) view.querySelector(`[data-edit-theme="${theme}"]`)?.focus();
  }

  // ---- events (delegated: they survive the re-render of a language change) --------------------
  view.addEventListener('click', (e) => {
    if (e.target.closest('.settings-back')) { if (page !== 'main') backToMain(); else close(); return; }
    if (e.target.closest('.settings-crumb')) { backToMain(); return; }
    if (e.target.closest('[data-nav="theme-editor"]')) { openThemeEditor(); return; }
    if (e.target.closest('[data-nav="icons"]')) { showPage('icons'); return; }
    const action = e.target.closest('[data-action]');
    if (action) {
      const a = action.dataset.action;
      if (a === 'update') updateAction();
      else if (a === 'changelog') showChangelog();
      else if (a === 'pack') packAction(action.dataset.packId);
      else if (a === 'pack-clear') removePack(action.dataset.packId);
      else if (a === 'pick-accent') pickAccent(action);
      else if (a === 'pick-token') pickToken(action);
      else if (a === 'reset-token') resetToken(action);
      else if (a === 'reset-all') resetAll();
      else if (a.startsWith('icon')) iconsPageAction(a, action, e);
      return;
    }
    const seg = e.target.closest('[data-edit-theme]');
    if (seg) { setEditTheme(seg.dataset.editTheme); return; }
    const head = e.target.closest('.set-expander-head');
    if (head) {
      const card = head.closest('.set-expander');
      setExpanded(card.dataset.section, head.getAttribute('aria-expanded') !== 'true');
      return;
    }
    const toggle = e.target.closest('.set-toggle');
    if (toggle) {
      const key = toggle.dataset.key;
      const on = !getSettings()[key];
      setSetting(key === 'rememberRecent' && !on ? { rememberRecent: false, recentFiles: [] } : { [key]: on });
    }
  });

  view.addEventListener('input', (e) => { if (e.target.matches('.ci-filter')) setIconsFilter(view, e.target.value); });
  // Files dropped here are icons, not documents to open (app.js opens what is dropped anywhere else).
  view.addEventListener('drop', (e) => {
    if (page !== 'icons' || !e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    iconsPageDrop(e);
  });

  view.addEventListener('change', (e) => {
    const el = e.target;
    if (el.name === 'carnet-theme') { if (el.checked) setSetting('theme', el.value); return; }
    if (el.name === 'carnet-accent') {
      if (!el.checked) return;
      if (el.value === 'custom' && !normalizeHex(getSettings().accentColor)) { pickAccent($('.te-pick-accent')); return; }
      setSetting('accentMode', el.value);
      return;
    }
    if (el.id === 'set-font-family') { setSetting('fontFamily', el.value); return; }
    if (el.id === 'set-font-size') { setSetting('fontSize', Number(el.value)); return; }
    if (el.id === 'set-language') setSetting('language', normalizeLanguage(el.value));
  });

  // ---- sync with settings ---------------------------------------------------------------------
  function accentName(s = getSettings()) {
    const mode = getAccentMode(s);
    return mode === 'custom' ? `${t(ACCENT_LABELS.custom)} (${normalizeHex(s.accentColor)})` : t(ACCENT_LABELS[mode]);
  }

  function syncMain() {
    const s = getSettings();
    const famSel = $('#set-font-family');
    const sizeSel = $('#set-font-size');
    const preview = $('.set-preview-text');
    const langSel = $('#set-language');
    if (!famSel || !sizeSel || !preview) return;
    if (langSel) langSel.value = normalizeLanguage(s.language);
    view.querySelectorAll('input[name="carnet-theme"]').forEach((i) => {
      i.checked = i.value === (s.theme || 'system');
      i.closest('.theme-card').classList.toggle('selected', i.checked);
    });
    $('.set-theme-value').textContent = themeLabel(s.theme);
    const icons = new Set(Object.keys(customIconLinks()).map(iconOfSlot)).size;
    $('.set-icons-count').textContent = icons ? tp(icons, '{n} remplacée', '{n} remplacées') : '';
    const sw = $('.set-accent-swatch');
    if (sw) sw.style.setProperty('--sw', currentAccentPalette(currentThemeName(), s).accent);
    const an = $('.set-accent-name');
    if (an) an.textContent = accentName(s);
    view.querySelectorAll('.set-toggle').forEach((btn) => {
      const on = !!s[btn.dataset.key];
      btn.setAttribute('aria-checked', String(on));
      btn.querySelector('.set-toggle-state').textContent = on ? t('Activé') : t('Désactivé');
    });
    $('.set-font-summary').textContent = t('{family}, {size} pt', { family: s.fontFamily, size: s.fontSize });
    if (famSel.value !== s.fontFamily && familyList) {
      if (![...famSel.options].some((o) => o.value === s.fontFamily)) {
        famSel.insertAdjacentHTML('afterbegin', `<option value="${escapeHtml(s.fontFamily)}">${escapeHtml(s.fontFamily)}</option>`);
      }
      famSel.value = s.fontFamily;
    }
    if (sizeSel.value !== String(s.fontSize)) fillSizes();
    preview.style.fontFamily = 'var(--editor-font)';
    preview.style.fontSize = `${(Number(s.fontSize) * 4) / 3}px`;
  }

  /** Updates the sub-page in place (focus, scroll and open picker are kept). */
  function refreshThemePage() {
    if (page !== 'theme') return;
    const s = getSettings();
    const shown = currentThemeName();
    if (editTheme !== 'light' && editTheme !== 'dark') editTheme = shown;

    // Preview: the edited theme with its accent and overrides.
    const sample = $('.te-sample');
    if (sample) {
      sample.dataset.theme = editTheme;
      sample.removeAttribute('style');
      for (const [k, v] of Object.entries(themeVarsFor(editTheme, s))) sample.style.setProperty(k, v);
    }

    // Accent choice.
    const mode = getAccentMode(s);
    const dark = shown === 'dark';
    const bases = { carnet: CARNET_ACCENT.base, system: getSystemAccent(), custom: normalizeHex(s.accentColor) };
    view.querySelectorAll('.te-accent-option').forEach((opt) => {
      const m = opt.dataset.mode;
      const input = opt.querySelector('input');
      input.checked = m === mode;
      opt.classList.toggle('selected', m === mode);
      const sw = opt.querySelector('.te-accent-label .te-swatch');
      const base = bases[m];
      sw.classList.toggle('te-swatch-empty', !base);
      sw.style.setProperty('--sw', base ? accentPalette(base, dark, m === 'custom' ? { keepIfLegible: true } : {}).accent : 'transparent');
    });
    const pickBtn = $('.te-pick-accent');
    if (pickBtn) {
      const custom = bases.custom;
      pickBtn.querySelector('.te-swatch').style.setProperty('--sw', custom || 'transparent');
      pickBtn.querySelector('.te-swatch').classList.toggle('te-swatch-empty', !custom);
      pickBtn.querySelector('.te-pick-accent-label').textContent = custom ? custom.toUpperCase() : t('Choisir…');
      pickBtn.setAttribute('aria-label', custom ? t('Changer la couleur personnalisée ({hex})', { hex: custom.toUpperCase() }) : t('Choisir une couleur personnalisée'));
    }
    const light = currentAccentPalette('light', s).accent;
    const darkFill = currentAccentPalette('dark', s).accent;
    const setChip = (cls, hex) => {
      const el = $(`.${cls}`);
      if (el) el.style.setProperty('--sw', hex);
      const txt = $(`.${cls}-hex`);
      if (txt) txt.textContent = hex.toUpperCase();
    };
    setChip('te-chip-light', light);
    setChip('te-chip-dark', darkFill);

    // Theme being edited.
    view.querySelectorAll('[data-edit-theme]').forEach((b) => {
      const on = b.dataset.editTheme === editTheme;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    const note = $('.te-themebar-note');
    if (note) {
      note.textContent = editTheme === shown
        ? t('Vous modifiez le thème affiché actuellement.')
        : t("Vous modifiez le thème {theme}, qui n'est pas affiché : l'aperçu ci-dessus le montre.", { theme: t(THEME_LABELS[editTheme]).toLowerCase() });
    }

    // Color rows.
    view.querySelectorAll('.te-color-row').forEach((row) => {
      const id = row.dataset.token;
      const st = tokenState(editTheme, id, s);
      row.classList.toggle('overridden', st.overridden);
      row.querySelector('.te-swatch-btn .te-swatch').style.setProperty('--sw', st.value);
      row.querySelector('.te-row-state').textContent = st.overridden
        ? t('Personnalisée · {hex}', { hex: st.value.toUpperCase() })
        : t('Par défaut · {hex}', { hex: st.value.toUpperCase() });
      const reset = row.querySelector('.te-reset');
      if (!st.overridden && reset === document.activeElement) row.querySelector('.te-swatch-btn')?.focus({ preventScroll: true });
      reset.hidden = !st.overridden;
    });
    const resetAllBtn = $('[data-action="reset-all"]');
    if (resetAllBtn) resetAllBtn.disabled = !hasThemeCustomizations(s);
  }

  function syncUpdate() {
    const btn = $('.set-update-btn');
    if (!btn) return;
    const { text, action, busy } = updateTexts();
    $('.set-update-text').textContent = text;
    btn.textContent = action;
    btn.disabled = busy;
  }
  onUpdateState(syncUpdate);

  function packAction(id) {
    const { status } = packState(id);
    if (status === 'ready') removePack(id);
    else if (status === 'downloading') cancelPack(id);
    else installPack(id);
  }

  function syncPacks() {
    view.querySelectorAll('[data-pack]').forEach((row) => {
      const s = packState(row.dataset.pack);
      const size = sizeText(s.size);
      const btn = row.querySelector('.set-pack-btn');
      row.querySelector('.set-pack-text').textContent = !s.supported ? t("Cette fonction n'est pas disponible sur cet ordinateur.")
        : s.error ? packError(s.error)
          : s.status === 'ready' ? t('Téléchargé · {size}', { size })
            : s.status === 'downloading' ? t('{n} % de {size}', { n: s.percent || 0, size })
              : s.id === 'dictation' ? t('Écrit ce que vous dites, en français ou en anglais. Fonctionne sur votre ordinateur, sans Internet.')
                : t('Avec un clic droit sur le texte. Fonctionne sur votre ordinateur, sans Internet.');
      btn.textContent = s.status === 'ready' ? t('Supprimer') : s.status === 'downloading' ? t('Arrêter') : t('Télécharger ({size})', { size });
      btn.hidden = !s.supported;
      // Stopped halfway (connection lost, Carnet closed…): go on, or free the space.
      const half = s.status === 'absent' && s.partial > 1e6;
      if (half) btn.textContent = t('Reprendre');
      if (half && !s.error) row.querySelector('.set-pack-text').textContent = t('{n} % de {size}', { n: Math.min(99, Math.floor((100 * s.partial) / s.size)), size });
      const clear = row.querySelector('.set-pack-clear');
      clear.textContent = t('Supprimer');
      clear.hidden = !half;
    });
  }
  onPacks(syncPacks);

  function sync() {
    if (page === 'theme') refreshThemePage();
    else if (page === 'icons') refreshIconsPage(view);
    else syncMain();
  }
  onSettingsChange(sync);
  onCustomIcons(sync);
  // Windows accent / light-dark switch: swatches and the default colors change.
  onThemeApplied(() => { if (!view.hidden || state.settingsOpen) sync(); });

  /** Fills the controls of a freshly rendered page. */
  function populate() {
    if (page !== 'main') { sync(); return; }
    fillFamilies(familyList || FALLBACK_FONTS);
    fillSizes();
    syncMain();
    syncUpdate();
    syncPacks();
  }

  // ---- language switch: re-render in place ----------------------------------------------------
  function rerender() {
    const top = $('.settings-scroll')?.scrollTop || 0;
    const expanded = [...view.querySelectorAll('.set-expander.expanded')].map((c) => c.dataset.section);
    const ae = document.activeElement;
    const focusSel = ae && view.contains(ae) ? focusSelector(ae) : null;
    render();
    expanded.forEach((s) => setExpanded(s, true));
    populate();
    const scroller = $('.settings-scroll');
    if (scroller) scroller.scrollTop = top;
    if (focusSel) view.querySelector(focusSel)?.focus({ preventScroll: true });
  }
  onLanguageChange(rerender);

  render();
  populate();

  // ---- open / close ---------------------------------------------------------------------------
  function open(section) {
    const wasOpen = state.settingsOpen;
    if (section === 'theme-editor') {
      if (page !== 'theme') { editTheme = currentThemeName(); showPage('theme'); }
    } else if (page !== 'main' && (section || !wasOpen)) {
      page = 'main';
      render();
      populate();
    }
    if (!familyList) {
      loadFontFamilies().then((list) => { familyList = list; if (page === 'main') { fillFamilies(list); syncMain(); } });
    }
    if (page === 'main') { fillSizes(); syncMain(); } else sync();
    if (!wasOpen) {
      lastFocus = document.activeElement;
      state.settingsOpen = true;
      view.hidden = false;
      appEl.classList.add('settings-open');
      emit('view');
    }
    if (section && section !== 'theme-editor') {
      setExpanded(section, true);
      const card = view.querySelector(`.set-expander[data-section="${section}"]`);
      requestAnimationFrame(() => {
        card?.scrollIntoView({ block: 'start', behavior: 'smooth' });
        (section === 'font' ? $('#set-font-family') : card?.querySelector('button'))?.focus({ preventScroll: true });
      });
    } else if (!section) {
      requestAnimationFrame(() => $('.settings-back')?.focus());
    }
  }

  function close() {
    if (!state.settingsOpen) return;
    state.settingsOpen = false;
    view.hidden = true;
    appEl.classList.remove('settings-open');
    emit('view');
    if (lastFocus && document.contains(lastFocus) && lastFocus !== document.body) lastFocus.focus({ preventScroll: true });
    else docs.focusTab();
  }

  view.addEventListener('keydown', (e) => {
    // Segmented « Clair / Sombre » switch: arrows move the selection (radio group).
    const seg = e.target.closest?.('[data-edit-theme]');
    // Modified arrows (Alt+Gauche = back…) are not radio-group navigation.
    if (seg && !e.altKey && !e.ctrlKey && !e.metaKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const next = e.key === 'Home' ? 'light' : e.key === 'End' ? 'dark' : (seg.dataset.editTheme === 'light' ? 'dark' : 'light');
      setEditTheme(next, true);
      return;
    }
    const back = () => { if (page !== 'main') backToMain(); else close(); };
    if (e.key === 'Escape' && !e.defaultPrevented && e.target.tagName !== 'SELECT') { e.preventDefault(); back(); }
    if (e.key === 'BrowserBack' || (e.altKey && e.key === 'ArrowLeft')) { e.preventDefault(); back(); }
  });
  // Échap on the sub-page goes back to the main page. Window capture listener registered before the app's
  // shortcut handler (which closes the whole settings page on Échap); flyouts and dialogs keep their own Échap.
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || page === 'main' || !state.settingsOpen || e.defaultPrevented || e.isComposing) return;
    if (document.querySelector('.cp-flyout, .ctx-menu') || isDialogOpen()) return;
    if (e.target !== document.body && !view.contains(e.target)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    backToMain();
  }, true);
  view.addEventListener('mouseup', (e) => { if (e.button === 3) { if (page !== 'main') backToMain(); else close(); } });

  return { open, close, isOpen: () => state.settingsOpen, element: view };
}
