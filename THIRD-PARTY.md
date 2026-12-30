# Third-party components

| Component | License |
|---|---|
| [Electron](https://www.electronjs.org), electron-builder, electron-updater | MIT |
| [TipTap](https://tiptap.dev), [ProseMirror](https://prosemirror.net) | MIT |
| [highlight.js](https://highlightjs.org) | BSD-3-Clause |
| [lowlight](https://github.com/wooorm/lowlight), [markdown-it](https://github.com/markdown-it/markdown-it), esbuild | MIT |
| [hunspell-asm](https://github.com/kwonoj/hunspell-asm) (MIT) with [Hunspell](https://hunspell.github.io) | MPL-1.1 / GPL-2.0 / LGPL-2.1 |
| French dictionary ([dictionary-fr](https://github.com/wooorm/dictionaries), Dicollecte / Grammalecte) | MPL-2.0 |
| English dictionary ([dictionary-en](https://github.com/wooorm/dictionaries), SCOWL) | MIT and BSD |
| Icons: [Font Awesome Free](https://fontawesome.com) (some modified) | CC BY 4.0 |
| Icons: [Material Symbols](https://fonts.google.com/icons) (some modified or combined) | Apache-2.0 |

Downloaded from their authors only if the user asks for them (not included in the installer):

| Component | License |
|---|---|
| Dictation: [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) | Apache-2.0 |
| Dictation: [ONNX Runtime](https://onnxruntime.ai) (part of sherpa-onnx), [Silero VAD](https://github.com/snakers4/silero-vad) | MIT |
| Dictation: Parakeet TDT 0.6B Ultra by Moondream, based on Parakeet TDT 0.6B v3 by NVIDIA, converted to ONNX and quantized by the sherpa-onnx project | CC BY 4.0 |
| Correction and translation: [llama.cpp](https://github.com/ggml-org/llama.cpp) | MIT |
| Correction and translation: [Gemma 4 E4B](https://ai.google.dev/gemma) by Google DeepMind, quantized by Unsloth | Apache-2.0 |

Other npm packages bundled into the application are under the MIT, ISC, BSD or BlueOak-1.0.0 licenses.
The build writes the license text of every bundled package to `dist/THIRD-PARTY-LICENSES.txt`, which is shipped with
the application.
