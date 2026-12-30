'use strict';
// Speech recognition, in a process of its own (started by dictation.js): the engine works for a while at each
// sentence, and a damaged file would close the process it runs in.
// The microphone's sound comes in small pieces (Float32Array, 16 kHz, one channel). Silero VAD cuts it at the pauses,
// Parakeet writes each piece of speech. Nothing is written to the disk.
//
// In:  { init: { dir, threads } } | { audio: Float32Array } | { stop: n }
// Out: { ready: true } | { speech: bool, n } | { text, n } (n: number of the sentence) | { stopped: n } | { failed: message }
const path = require('node:path');

const RATE = 16000;
const PAD = RATE / 2;           // silence around each piece: very short ones are recognized better
let engine = null;
let recognizer = null;
let vad = null;
let speech = false;
let spoken = 0;
let queue = Promise.resolve();  // one piece after the other, in order
const early = [];               // sound received while the model loads

const send = (m) => process.parentPort.postMessage(m);

async function init({ dir, threads }) {
  engine = require(path.join(dir, 'engine', 'sherpa-onnx.node'));
  const at = (name) => path.join(dir, name);
  vad = engine.createVoiceActivityDetector({
    sileroVad: {
      model: at('silero_vad.onnx'), threshold: 0.5, minSpeechDuration: 0.2, minSilenceDuration: 0.6, maxSpeechDuration: 15, windowSize: 512,
    },
    sampleRate: RATE, numThreads: 1, provider: 'cpu', debug: false,
  }, 60);
  recognizer = await engine.createOfflineRecognizerAsync({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: at('encoder.int8.onnx'), decoder: at('decoder.int8.onnx'), joiner: at('joiner.int8.onnx') },
      tokens: at('tokens.txt'), modelType: 'nemo_transducer', provider: 'cpu', numThreads: threads, debug: 0,
    },
    decodingMethod: 'greedy_search',
  });
  send({ ready: true });
  early.splice(0).forEach(hear);
}

function recognize(samples) {
  const n = spoken;
  // A quiet voice is made louder: the model hears nothing below a certain level.
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  const gain = peak > 0 && peak < 0.3 ? Math.min(0.5 / peak, 20) : 1;
  const padded = new Float32Array(samples.length + 2 * PAD);
  for (let i = 0; i < samples.length; i += 1) padded[PAD + i] = samples[i] * gain;
  queue = queue.then(async () => {
    const stream = engine.createOfflineStream(recognizer);
    engine.acceptWaveformOffline(stream, { samples: padded, sampleRate: RATE });
    const text = String(JSON.parse(await engine.decodeOfflineStreamAsync(recognizer, stream)).text || '').trim();
    if (text) send({ text, n });
  }).catch((err) => send({ failed: String(err?.message || err) }));
}

function drain() {
  while (!engine.voiceActivityDetectorIsEmpty(vad)) {
    const { samples } = engine.voiceActivityDetectorFront(vad, false); // false: Electron forbids external buffers
    engine.voiceActivityDetectorPop(vad);
    recognize(samples);
  }
}

function hear(samples) {
  engine.voiceActivityDetectorAcceptWaveform(vad, samples);
  const now = engine.voiceActivityDetectorIsDetected(vad);
  if (now !== speech) { speech = now; if (now) spoken += 1; send({ speech, n: spoken }); }
  drain();
}

let loading = null;
process.parentPort.on('message', async ({ data }) => {
  try {
    if (data.init) loading = init(data.init);
    else if (data.audio) { if (recognizer) hear(data.audio); else early.push(data.audio); }
    if (data.init) await loading;
    // Nothing was said (no microphone…): what comes next, while the model loads, belongs to another dictation.
    if (data.stop && !recognizer && !early.length) send({ stopped: data.stop });
    else if (data.stop) {
      await loading;
      engine.voiceActivityDetectorFlush(vad);
      drain();
      await queue;
      engine.voiceActivityDetectorReset(vad);
      speech = false;
      send({ stopped: data.stop });
    }
  } catch (err) { send({ failed: String(err?.message || err) }); }
});
