// « Corriger », « Reformuler » and « Traduire » of the document's context menu: the selection, or the paragraph of the caret, goes
// through the language model on this computer (src/main/writing.js), then only the words that differ are replaced, in one
// step to undo. The changed words stay marked until the next edit.
import { closeHistory } from '@tiptap/pm/history';
import { TextSelection } from '@tiptap/pm/state';
import { bridge } from '../bridge.js';
import { showPill } from '../ui/pill.js';
import { toast } from '../ui/dialogs.js';
import { t, tp } from '../i18n.js';
import { activeTab, on } from './state.js';
import * as docs from './documents.js';
import { detectTextLanguage } from '../editor/spellRank.js';
import { formatNumber } from './util.js';
import { isDictating, stopDictation } from './dictation.js';
import { ensurePack } from './packs.js';
import { collectPieces, makeRequests, requestText, splitAnswer, acceptable, changesFor, applyChange, hiddenMoved, prepareTranslation, translated } from '../editor/rewrite.js';
import { setRewriteMarks, withRewriteMarks, clearRewriteMarks, rewriteRanges } from '../editor/ext/rewriteMarks.js';

let job = null; // { stopped, stop() } while the model works
let onChars = null;

/** What the commands work on: { ranges: [{ from, to }], selected: false when it is only the paragraph of the caret } or null. */
export function writingRange(ed) {
  if (!ed || ed.isDestroyed) return null;
  const { selection } = ed.state;
  // Several ranges: the cells selected in a table.
  if (!selection.empty) return { ranges: selection.ranges.map((r) => ({ from: r.$from.pos, to: r.$to.pos })).sort((a, b) => a.from - b.from), selected: true };
  const { $from } = selection;
  return $from.parent.isTextblock && !$from.parent.type.spec.code && $from.parent.content.size
    ? { ranges: [{ from: $from.start(), to: $from.end() }], selected: false } : null;
}

/** Languages of « Traduire », in the order of the menu. The names sent to the model: src/main/writing.js. */
export const TRANSLATE_TO = Object.freeze({
  en: 'Anglais', fr: 'Français', de: 'Allemand', zh: 'Chinois', ko: 'Coréen', es: 'Espagnol', it: 'Italien', ja: 'Japonais', nl: 'Néerlandais', pl: 'Polonais', pt: 'Portugais', ru: 'Russe', tr: 'Turc', uk: 'Ukrainien',
});

const running = (task, percent) => ({ correct: t('Correction…'), rephrase: t('Reformulation…'), translate: t('Traduction…') })[task] + (percent > 0 ? ` ${t('{n} %', { n: percent })}` : '');

// Frequent words of other languages that are neither French nor English.
const OTHERS = new Set('el los las una por con para pero como muy está del más gli che di è sono della nel anche não uma um os do da em mais der das und ist nicht ein eine mit für ich auf sie het een van en niet dat ik voor och att det som är jest się nie'.split(' '));
/**
 * Language named in the instructions: 'fr' | 'en' when the text itself shows it, 'fr?' when it doesn't but the document is
 * in French, '' otherwise (the model is then told to keep the language of the text).
 */
export function writingLanguage(text, documentLang) {
  const sure = detectTextLanguage(text);
  const words = text.toLowerCase().match(/\p{L}+/gu) || [];
  const others = words.filter((w) => OTHERS.has(w) && !(sure === 'fr' && (w === 'en' || w === 'es'))).length;
  const foreign = (text.match(/[ñ¿¡ãõßäöåøłşğışțżźąęěřůő]|[^\p{Script=Latin}\P{L}]/giu) || []).length;
  if (others > words.length * 0.12 || foreign > Math.max(2, text.length * 0.01)) return '';
  return sure || (documentLang === 'fr' ? 'fr?' : '');
}

/** The characters around a piece: when they change, someone is typing there. */
function around(doc, from, to) {
  const a = doc.resolve(from);
  const b = doc.resolve(to);
  return [a.parent.textBetween(Math.max(0, a.parentOffset - 1), a.parentOffset, '', '\ufffc'), b.parent.textBetween(b.parentOffset, Math.min(b.parent.content.size, b.parentOffset + 1), '', '\ufffc')].join('|');
}

/** One request, then piece by piece when the answer does not line up. → [text | null] */
async function askFor(me, task, pieces, again) {
  const res = await bridge.writingRun({ task, text: requestText(pieces), lang: me.lang, target: me.target, again });
  if (me.stopped || res?.error) throw Object.assign(new Error(res?.error || 'stopped'), { code: me.stopped ? 'stopped' : res.error });
  const texts = res.whole ? splitAnswer(res.text, pieces) : null;
  const good = pieces.map((p, i) => (texts && acceptable(p, texts[i], task) ? texts[i] : null));
  if (pieces.length > 1) {
    for (let i = 0; i < pieces.length; i += 1) if (good[i] === null) [good[i]] = await askFor(me, task, [pieces[i]], again);
  }
  if (task === 'translate' && pieces.length === 1 && good[0] === null) {
    // A link or a tag was lost: another try, then without the formatting.
    if (!again) return askFor(me, task, pieces, true);
    if (pieces[0].tags.length && prepareTranslation(pieces[0], { plain: true })) return askFor(me, task, pieces, true);
  }
  return good;
}

/** task: 'correct' | 'rephrase' | 'translate' (into `target`, an id of TRANSLATE_TO). again: another wording, of the same `range` of the same editor. */
export async function improve(task, { ed = activeTab()?.editor, range = null, again = false, target = '' } = {}) {
  if (!ed || ed.isDestroyed) return;
  if (job) { toast(t('Une modification est déjà en cours.'), { kind: 'info' }); return; }
  if (!(await ensurePack('writing')) || ed.isDestroyed || job) return;
  if (isDictating()) await stopDictation();
  if (ed.isDestroyed || job) return;
  const r = range || writingRange(ed);
  const pieces = r ? r.ranges.flatMap(({ from, to }) => collectPieces(ed.state.doc, from, to, { keepHidden: task === 'rephrase' })) : [];
  if (!pieces.length) { toast(t("Il n'y a pas de texte à modifier ici."), { kind: 'info' }); return; }
  const start = ed.state.doc;
  const tab = activeTab();
  if (tab?.editor === ed) ed.view.focus(); // the menu had the focus: what is typed now goes in the text
  if (task === 'translate') pieces.forEach((p) => prepareTranslation(p));
  const me = { stopped: false, target, lang: writingLanguage(pieces.map((p) => p.text).join('\n').slice(0, 8000), tab?.editor === ed ? docs.documentLanguage(tab)?.lang : '') };
  pieces.forEach((p) => { p.around = around(start, p.from, p.to); p.content = start.slice(p.from, p.to).content; });
  // The range follows what is typed meanwhile (« Autre version »).
  let ranges = r.ranges;
  const follow = ({ transaction }) => { if (transaction.docChanged) ranges = ranges.map(({ from, to }) => ({ from: transaction.mapping.map(from, 1), to: transaction.mapping.map(to, -1) })); };
  job = me;
  ed.view.dispatch(setRewriteMarks(ed.state.tr, pieces.map((p, id) => ({ from: p.from, to: p.to, cls: 'rw-busy', id }))));
  const stop = () => {
    if (me.stopped) return;
    me.stopped = true;
    leave();
    bridge.writingStop();
    clearRewriteMarks(ed);
    pill.close();
  };
  me.stop = stop;
  const pill = showPill({ busy: true, iconName: 'spellcheck', text: running(task, 0), buttons: [{ label: t('Arrêter'), run: stop }] });
  const onKey = (e) => {
    if (e.key !== 'Escape' || document.querySelector('.ctx-menu, .dlg')) return;
    e.preventDefault(); e.stopPropagation();
    stop();
  };
  window.addEventListener('keydown', onKey, true);
  ed.on('transaction', follow);
  ed.on('destroy', stop); // tab closed or read again from the disk
  function leave() {
    onChars = null;
    window.removeEventListener('keydown', onKey, true);
    ed.off('transaction', follow);
    ed.off('destroy', stop);
    if (job === me) job = null;
  }
  const total = pieces.reduce((n, p) => n + p.text.length, 0);
  let before = 0;
  onChars = (n) => { if (!me.stopped && total > 400) pill.update({ text: running(task, Math.min(99, Math.round((100 * (before + n)) / total))) }); };
  const answers = [];
  let failed = null;
  try {
    for (const request of makeRequests(pieces)) {
      const texts = await askFor(me, task, request, again);
      for (let i = 0; i < request.length; i += 1) {
        const p = request[i];
        if (task === 'translate' || texts[i] === null || !hiddenMoved(p, texts[i])) continue;
        // Hidden text could come out in clear: once more without showing it to the model.
        const [q] = collectPieces(start, p.from, p.to, { keepHidden: true });
        if (!q || q.from !== p.from || q.to !== p.to || hiddenMoved(q, q.text)) { texts[i] = null; continue; }
        pieces[pieces.indexOf(p)] = Object.assign(q, { around: p.around });
        [texts[i]] = await askFor(me, task, [q], again);
      }
      answers.push(...texts);
      before += request.reduce((n, p) => n + p.text.length, 0);
    }
  } catch (err) { failed = err; }
  if (me.stopped) return;
  leave();
  pill.close();
  if (failed || ed.isDestroyed) {
    clearRewriteMarks(ed);
    if (failed?.code === 'runtime') {
      toast(t('Il manque un composant de Windows : Microsoft Visual C++.'), { kind: 'error', timeout: 0, action: { label: t('Télécharger'), run: () => bridge.openExternal('https://aka.ms/vs/17/release/vc_redist.x64.exe') } });
    } else if (failed) toast(t("Le texte n'a pas pu être modifié. Réessayez."), { kind: 'error' });
    return;
  }
  apply(ed, task, pieces, answers, { ranges }, target);
}

function apply(ed, task, pieces, answers, range, target) {
  const now = rewriteRanges(ed.state);
  const { doc } = ed.state;
  const read = (d, from, to) => d.textBetween(from, to, '\n', '\ufffc');
  const changes = [];
  let skipped = 0;
  pieces.forEach((p, id) => {
    const at = now.get(id);
    // Something was typed in this part meanwhile: it is left alone.
    if (answers[id] === null || !at || at.to - at.from !== p.to - p.from || read(doc, at.from, at.to) !== p.source || around(doc, at.from, at.to) !== p.around) { skipped += 1; return; }
    const shift = at.from - p.from;
    if (task === 'translate') {
      if (answers[id] === p.sent) return;
      if (!doc.slice(at.from, at.to).content.eq(p.content)) { skipped += 1; return; } // bold, spoiler… added meanwhile
      const nodes = translated(p, answers[id]).flatMap((x) => (x.text ? [doc.type.schema.text(x.text, x.marks)] : [...doc.slice(x.from + shift, x.to + shift).content.content]));
      // A long paragraph without spaces was cut in two.
      if (pieces[id - 1]?.to === p.from && !['zh', 'ja'].includes(target)) nodes.unshift(doc.type.schema.text(' ', p.base));
      changes.push({ from: at.from, to: at.to, nodes, size: nodes.reduce((n, x) => n + x.nodeSize, 0) });
      return;
    }
    for (const c of changesFor(p, answers[id])) changes.push({ ...c, from: c.from + shift, to: c.to + shift });
  });
  if (!changes.length) {
    clearRewriteMarks(ed);
    if (skipped) toast(t("Le texte n'a pas pu être modifié. Réessayez."), { kind: 'error' });
    else toast({ correct: t('Aucune faute trouvée.'), rephrase: t('Rien à reformuler.'), translate: t('Rien à traduire.') }[task], { kind: 'success' });
    return;
  }
  const { tr } = ed.state;
  const marks = [];
  let shift = 0;
  for (const c of changes) {
    const from = c.from + shift;
    if (c.nodes) {
      tr.replaceWith(from, c.to + shift, c.nodes);
      shift += c.size - (c.to - c.from);
      continue;
    }
    applyChange(tr, { ...c, from, to: c.to + shift });
    if (c.text.trim()) marks.push({ from, to: from + c.text.length, cls: 'rw-changed' });
    shift += c.text.length - (c.to - c.from);
  }
  const { selection } = ed.state;
  if (task !== 'translate') {
    // A selection would hide the marks. Undoing brings it back.
    tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.map(selection.to)), -1));
  } else if (selection instanceof TextSelection && !selection.empty) {
    // The translation stays selected: ready to be copied.
    tr.setSelection(TextSelection.create(tr.doc, Math.min(tr.mapping.map(selection.from, -1), changes[0].from), Math.max(tr.mapping.map(selection.to, 1), changes.at(-1).to + shift)));
  }
  const original = ed.state.doc;
  // Without the focus, the page would keep showing the old selection.
  if (document.activeElement === document.body && activeTab()?.editor === ed) ed.view.focus();
  ed.view.dispatch(withRewriteMarks(closeHistory(tr), marks));
  ed.view.dispatch(closeHistory(ed.state.tr)); // what is typed next is another step
  const after = ed.state.doc;
  if (after.eq(original)) return; // refused (read only…)

  let pill = null;
  const end = () => pill.close();
  const onUpdate = () => { if (ed.isDestroyed || ed.state.doc !== after) end(); };
  const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.ctx-menu, .dlg')) { e.preventDefault(); e.stopPropagation(); end(); } };
  const offActive = on('active', (tab) => { if (tab?.editor !== ed) end(); }); // the buttons are about this document
  const undo = () => { end(); if (!ed.isDestroyed && ed.state.doc === after) ed.commands.undo(); };
  ed.on('update', onUpdate);
  window.addEventListener('keydown', onKey, true);
  const n = changes.length;
  pill = showPill({
    iconName: 'check',
    text: task === 'correct' ? tp(n, '{n} correction', '{n} corrections', { n: formatNumber(n) })
      : task === 'rephrase' ? t('Texte reformulé') : skipped ? t('Texte traduit en partie') : t('Texte traduit'),
    buttons: [
      { label: t('Annuler la modification'), run: () => { undo(); ed.commands.focus(); } },
      ...(task === 'rephrase' ? [{ label: t('Autre version'), run: () => { undo(); improve(task, { ed, range, again: true }); } }] : []),
      { label: t('Fermer'), iconName: 'close', run: () => { end(); ed.commands.focus(); } },
    ],
    onClose: () => { offActive(); ed.off('update', onUpdate); window.removeEventListener('keydown', onKey, true); clearRewriteMarks(ed); },
  });
}

/** A dictation starts: what is being corrected is left as it was. */
export const stopWriting = () => job?.stop?.();

export function initWriting() {
  bridge.onWritingProgress?.((n) => onChars?.(n));
}
