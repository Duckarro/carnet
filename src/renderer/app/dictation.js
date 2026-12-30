// Dictation: a click on the microphone (or Ctrl+Maj+D) starts listening, another one stops. The text comes at each pause
// and is written at the caret of the active tab, like typing. The recognition itself: src/main/dictation.js.
import { bridge } from '../bridge.js';
import { showPill } from '../ui/pill.js';
import { toast } from '../ui/dialogs.js';
import { t } from '../i18n.js';
import { Selection } from '@tiptap/pm/state';
import { activeTab, getTab, on, state, services } from './state.js';
import * as docs from './documents.js';
import { insertIntoTextarea } from './largeFile.js';
import { ensurePack } from './packs.js';
import { spaced } from './dictationText.js';

const listeners = new Set();
let session = null;   // { stream, ctx, pill, stopping }
let starting = false;
let lost = false;     // the engine stopped, or another window took it, while the microphone was opening
const spokenIn = new Map(); // number of a sentence → tab active when it began

export const isDictating = () => !!session;
export function onDictating(cb) { listeners.add(cb); }
const notify = () => listeners.forEach((cb) => cb(!!session));

/** Writes a recognized sentence at the caret of the tab it was said in. */
function write(text, n) {
  const tab = spokenIn.has(n) ? getTab(spokenIn.get(n)) : activeTab();
  if (!tab) return;
  if (tab.large) {
    const ta = tab.large.textarea;
    insertIntoTextarea(ta, spaced(text, ta.value.slice(Math.max(0, ta.selectionStart - 1), ta.selectionStart), ta.value.slice(ta.selectionEnd, ta.selectionEnd + 1)));
    return;
  }
  const { editor: ed } = tab;
  if (!ed || ed.isDestroyed) return;
  const { tr } = ed.state;
  // A divider or cells are selected: the text goes after, it doesn't replace them.
  if (!tr.selection.$from.parent.isTextblock || !tr.selection.$from.sameParent(tr.selection.$to)) tr.setSelection(Selection.near(tr.selection.$to, 1));
  const { $from, $to } = tr.selection;
  if (!$from.parent.isTextblock) return;
  const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 1), $from.parentOffset, '\n', '\ufffc');
  const after = $to.parent.textBetween($to.parentOffset, Math.min($to.parent.content.size, $to.parentOffset + 1), '\n', '\ufffc');
  ed.view.dispatch(tr.insertText(spaced(text, before, after)).scrollIntoView());
}

function microphoneError(err) {
  if (err === 'denied' || err?.name === 'NotAllowedError') {
    toast(t("L'accès au microphone est bloqué."), { kind: 'error', timeout: 8000, action: { label: t('Autoriser…'), run: () => bridge.dictationSettings?.() } });
  } else if (err?.name === 'NotFoundError') toast(t('Aucun microphone trouvé.'), { kind: 'error' });
  else {
    console.warn(err);
    toast(t('Impossible de démarrer la dictée.'), { kind: 'error' });
  }
}

async function start() {
  if (session || starting) return;
  if (!activeTab()) return;
  if (state.settingsOpen) services.settingsView?.close();
  starting = true;
  lost = false;
  let stream = null;
  let ctx = null;
  try {
    if (!(await ensurePack('dictation'))) return;
    services.stopWriting?.();
    spokenIn.clear();
    const answer = await bridge.dictationStart();
    if (answer !== 'ok') { microphoneError(answer); return; }
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
    ctx = new AudioContext({ sampleRate: 16000 });
    await ctx.audioWorklet.addModule('recorder.js');
    const node = new AudioWorkletNode(ctx, 'carnet-recorder', { numberOfOutputs: 0 });
    let level = 0;
    node.port.onmessage = ({ data }) => {
      if (!session || session.stopping) return;
      bridge.dictationAudio(data);
      let sum = 0;
      for (const v of data) sum += v * v;
      level = Math.max(Math.min(1, Math.sqrt(sum / data.length) * 7), level * 0.7);
      session.pill.setLevel(level);
    };
    if (lost) throw new Error('the engine stopped');
    ctx.createMediaStreamSource(stream).connect(node);
    stream.getTracks()[0].addEventListener('ended', () => stop()); // microphone unplugged
    const pill = showPill({ iconName: 'mic', level: true, text: t('Je vous écoute…'), buttons: [{ label: t('Terminer'), run: () => stop(), primary: true }] });
    session = { stream, ctx, pill, stopping: false };
    notify();
    docs.focusTab(activeTab());
  } catch (err) {
    stream?.getTracks().forEach((x) => x.stop());
    ctx?.close();
    if (!lost) { bridge.dictationStop?.(); microphoneError(err); }
  } finally { starting = false; }
}

/** Stops listening; what has just been said is still written. */
async function stop({ now = false } = {}) {
  const s = session;
  if (!s || s.stopping) return;
  s.stopping = true;
  s.stream.getTracks().forEach((x) => x.stop());
  s.ctx.close();
  if (!now) {
    s.pill.update({ busy: true, level: false, text: t('Dernière phrase…'), buttons: [] });
    try { await bridge.dictationStop(); } catch (err) { console.warn(err); }
  }
  s.pill.close();
  session = null;
  notify();
}

export const stopDictation = () => stop();
export const toggleDictation = () => (session ? stop() : start());

export function initDictation() {
  bridge.onDictation?.((m) => {
    if (m.speech) spokenIn.set(m.n, state.activeId);
    if (m.text) write(m.text, m.n);
    if (m.ended) {
      if (starting && !session) lost = true;
      stop({ now: true });
      if (m.ended === 'failed') toast(t("La dictée s'est arrêtée à cause d'une erreur."), { kind: 'error' });
    }
  });
  on('view', () => { if (state.settingsOpen) stop(); });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !session || e.defaultPrevented || document.querySelector('.ctx-menu, .dlg')) return;
    e.preventDefault();
    stop();
  }, true);
}
