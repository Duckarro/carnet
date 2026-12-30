// Status bar: caret position, character count, zoom, line endings, encoding and document mode.
import { showMenuAt } from '../ui/contextMenu.js';
import { icon } from '../ui/icons.js';
import { getSetting, setSetting } from './settings.js';
import { state, on, activeTab } from './state.js';
import * as docs from './documents.js';
import { runCommand, ZOOM_PRESETS, ZOOM_MIN, ZOOM_MAX } from './commands.js';
import { rafThrottle, formatNumber } from './util.js';
import { PACK_IDS, packState, packName, onPacks, showDownload } from './packs.js';
import { t, tp, onLanguageChange } from '../i18n.js';

/** Line-ending names (French source texts, shown through eolLabel()). */
export const EOL_LABELS = Object.freeze({ crlf: 'Windows (CRLF)', lf: 'Unix (LF)', cr: 'Macintosh (CR)' });

/** Line-ending name in the UI language. */
export function eolLabel(eol) {
  return t(EOL_LABELS[eol] || EOL_LABELS.crlf);
}

export function encodingLabel(encoding, bom) {
  switch (encoding) {
    case 'utf16le': return 'UTF-16 LE';
    case 'utf16be': return 'UTF-16 BE';
    case 'latin1': return 'ANSI';
    default: return bom ? t('UTF-8 avec BOM') : 'UTF-8';
  }
}

/** Languages of the spell checker (French source texts). */
const DOC_LANGUAGES = Object.freeze({ fr: 'Français', en: 'Anglais' });

const ENCODINGS = [
  { encoding: 'utf8', bom: false },
  { encoding: 'utf8', bom: true },
  { encoding: 'utf16le', bom: true },
  { encoding: 'utf16be', bom: true },
  { encoding: 'latin1', bom: false },
];

export function createStatusBar(container) {
  container.setAttribute('role', 'status');
  container.setAttribute('aria-live', 'off');
  container.innerHTML = `
    <div class="sb-group sb-start">
      <span class="sb-item sb-pos"></span>
      <span class="sb-item sb-count"></span>
    </div>
    <div class="sb-group sb-end">
      <button type="button" class="sb-item sb-btn sb-pack" hidden></button>
      <button type="button" class="sb-item sb-btn sb-lang" aria-haspopup="menu"></button>
      <button type="button" class="sb-item sb-btn sb-zoom" aria-haspopup="menu"></button>
      <button type="button" class="sb-item sb-btn sb-eol" aria-haspopup="menu"></button>
      <button type="button" class="sb-item sb-btn sb-enc" aria-haspopup="menu"></button>
      <button type="button" class="sb-item sb-btn sb-mode" aria-haspopup="menu"></button>
    </div>`;
  const $ = (s) => container.querySelector(s);
  const pos = $('.sb-pos');
  const count = $('.sb-count');
  const lang = $('.sb-lang');
  const zoom = $('.sb-zoom');
  const eol = $('.sb-eol');
  const enc = $('.sb-enc');
  const mode = $('.sb-mode');

  function update() {
    const tab = activeTab();
    const z = getSetting('zoom') || 100;
    zoom.textContent = t('{n} %', { n: z });
    zoom.title = t('Zoom');
    zoom.setAttribute('aria-label', t('Zoom : {n} %', { n: z }));
    const hasTab = !!tab;
    for (const b of [eol, enc, mode]) b.hidden = !hasTab;
    const dl = hasTab ? docs.documentLanguage(tab) : null;
    lang.hidden = !dl;
    if (dl) {
      const name = t(DOC_LANGUAGES[dl.lang]);
      lang.textContent = dl.lang.toUpperCase();
      lang.title = dl.auto
        ? t('Langue du document : {name} (détection automatique)', { name })
        : t('Langue du document : {name}', { name });
      lang.setAttribute('aria-label', lang.title);
    }
    if (!tab) { pos.textContent = ''; count.textContent = ''; return; }

    let info = null;
    try { info = docs.caretInfo(tab); } catch (err) { console.warn(err); }
    if (info) {
      pos.textContent = info.selected
        ? tp(info.selected, '{n} caractère sélectionné', '{n} caractères sélectionnés', { n: formatNumber(info.selected) })
        : t('Ln {line}, Col {col}', { line: formatNumber(info.line), col: formatNumber(info.col) });
      count.textContent = tp(info.total, '{n} caractère', '{n} caractères', { n: formatNumber(info.total) });
    }
    eol.textContent = eolLabel(tab.eol);
    enc.textContent = encodingLabel(tab.encoding, tab.bom);
    const rich = tab.mode === 'rich';
    const md = tab.kind === 'markdown';
    mode.textContent = tab.large ? t('Fichier volumineux') : md ? (rich ? 'Markdown' : t('Source Markdown')) : rich ? 'Carnet' : t('Texte brut');
    mode.classList.toggle('rich', rich && !tab.large);
    mode.title = tab.large
      ? t('Fichier volumineux : édité en texte brut, sans mise en forme.')
      : md ? (rich
        ? t('Fichier Markdown affiché avec sa mise en forme. Il reste enregistré au format .md.')
        : t('Texte source du fichier Markdown, enregistré tel quel.'))
      : rich
        ? t('Document Carnet : la mise en forme est activée. Il est enregistré au format .carnet.')
        : t('Texte brut : aucune mise en forme, enregistré tel quel. Utiliser la mise en forme activera le format Carnet.');
    const carnet = docs.saveFormat(tab) === 'carnet';
    eol.title = carnet
      ? t('Fin de ligne (utilisée pour les exportations en texte ; les documents Carnet sont toujours en UTF-8)')
      : t('Fin de ligne');
    enc.title = carnet
      ? t('Encodage (utilisé pour les exportations en texte ; les documents Carnet sont toujours en UTF-8)')
      : t('Encodage');
  }

  const schedule = rafThrottle(update);

  // A download going on in the background (dictation, correction): a click shows it.
  const pack = $('.sb-pack');
  const showPack = () => {
    const s = PACK_IDS.map(packState).find((x) => x.status === 'downloading');
    pack.hidden = !s;
    if (!s) return;
    pack.dataset.id = s.id;
    pack.textContent = `${packName(s.id)} ${t('{n} %', { n: s.percent || 0 })}`;
    pack.title = t('Téléchargement');
  };
  pack.addEventListener('click', () => showDownload(pack.dataset.id));
  onPacks(showPack);
  onLanguageChange(showPack);

  lang.addEventListener('click', () => {
    const tab = activeTab();
    const dl = docs.documentLanguage(tab);
    if (!dl) return;
    const on = !!getSetting('spellcheck');
    showMenuAt(lang, [
      ...Object.keys(DOC_LANGUAGES).map((k) => ({
        label: t(DOC_LANGUAGES[k]), checked: !dl.auto && dl.lang === k, action: () => docs.setDocumentLanguage(tab, k),
      })),
      { label: t('Détection automatique'), checked: dl.auto, action: () => docs.setDocumentLanguage(tab, null) },
      'separator',
      { label: t('Correcteur orthographique'), icon: icon('spellcheck', 16), checked: on, action: () => setSetting('spellcheck', !on) },
    ]);
  });

  zoom.addEventListener('click', () => {
    const z = getSetting('zoom') || 100;
    showMenuAt(zoom, [
      { label: t('Zoom avant'), icon: icon('zoomIn', 16), shortcut: t('Ctrl+Plus'), disabled: z >= ZOOM_MAX, action: () => runCommand('zoomIn') },
      { label: t('Zoom arrière'), icon: icon('zoomOut', 16), shortcut: t('Ctrl+Moins'), disabled: z <= ZOOM_MIN, action: () => runCommand('zoomOut') },
      { label: t('Restaurer le zoom par défaut'), shortcut: 'Ctrl+0', action: () => runCommand('zoomReset') },
      'separator',
      ...ZOOM_PRESETS.map((p) => ({ label: t('{n} %', { n: p }), checked: p === z, action: () => runCommand('setZoom', p) })),
    ]);
  });

  eol.addEventListener('click', () => {
    const tab = activeTab();
    if (!tab) return;
    showMenuAt(eol, Object.keys(EOL_LABELS).map((k) => ({
      label: eolLabel(k), checked: tab.eol === k, action: () => docs.setEol(tab, k),
    })));
  });

  enc.addEventListener('click', () => {
    const tab = activeTab();
    if (!tab) return;
    showMenuAt(enc, ENCODINGS.map((e) => ({
      label: encodingLabel(e.encoding, e.bom),
      checked: tab.encoding === e.encoding && (e.encoding !== 'utf8' || !!tab.bom === e.bom),
      action: () => docs.setEncoding(tab, e.encoding, e.bom),
    })));
  });

  mode.addEventListener('click', () => {
    const tab = activeTab();
    if (!tab || tab.large) return;
    if (tab.kind === 'markdown') {
      const rich = tab.mode === 'rich';
      showMenuAt(mode, [
        { label: t('Affichage mis en forme'), checked: rich, action: () => { if (!rich) runCommand('markdownSource'); } },
        { label: t('Source Markdown'), checked: !rich, action: () => { if (rich) runCommand('markdownSource'); } },
      ]);
      return;
    }
    showMenuAt(mode, tab.mode === 'rich'
      ? [
        { label: t('Carnet (mise en forme activée)'), checked: true, action: () => {} },
        { label: t('Convertir en texte brut…'), icon: icon('convertToText', 16), action: () => runCommand('convertToPlain') },
      ]
      : [
        { label: t('Texte brut'), checked: true, action: () => {} },
        { label: t('Activer la mise en forme…'), icon: icon('textFormat', 16), action: () => runCommand('enableRich') },
      ]);
  });

  on('content', (tab) => { if (tab?.id === state.activeId) schedule(); });
  on('active', schedule);
  on('docinfo', schedule);
  on('tabs', schedule);
  onLanguageChange(update);
  update();

  return {
    update: schedule,
    setVisible(v) { container.hidden = !v; },
  };
}
