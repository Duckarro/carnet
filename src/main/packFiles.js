'use strict';
// Files of the optional downloads (packs.js), at fixed revisions. To change one: new address, size and checksum (sha256 in hexadecimal, or sha512 in base64), then try
// the feature for real. `unpack`: folder the archive is opened in, `strip`: leading folders dropped from its paths,
// `drop`: files removed afterwards.
const HF = 'https://huggingface.co';
const PARAKEET = `${HF}/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8/resolve/4b0343cafa24552cee726dedd0c36d7aaf97d87d`;
const LLAMA = 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin';

// sherpa-onnx 2.0.4 (Apache-2.0), the package of each system on npm, with the SHA-512 npm publishes.
const SHERPA = {
  'win32-x64': ['win-x64', 9321134, 'Lf1A2KpglbuiGpGDZYmZmsCmo52VzpKJD/3UU2ZGbva1vx2SdrOy6regSTJEJ5+qLS+eyJTYZ6O78gwWNFPR3g=='],
  'darwin-arm64': ['darwin-arm64', 10822267, 's4NckU2HXB+cdWVELMnSGcTEzPUXB4lHGipESIuCWnUdsLWE68YmGuxczykgaWqci5uHFp2Szd19YRcjsSAv4Q=='],
  'darwin-x64': ['darwin-x64', 12045255, '5xy7EAeHETMxumpvH9XVNCu6ObK9SuSdqgYUoU73Ov3POAh7VM0axUGjPrfenRrdfkoomcs2jaTg48NvHama1Q=='],
  'linux-x64': ['linux-x64', 11957555, 'jN2ZD8zg7WNLJtE9+qBytyQ6okyppEEfnjOZYE2dRQL1fLlfCwpA94y2W1RoF99dI6KxYHanvWILIqs0jsRSBQ=='],
};
// llama.cpp b12977 (MIT): the last build with an Intel Mac version.
const LLAMA_FILES = {
  'win32-x64': ['win-vulkan-x64.zip', 38599391, '7eb25d19b6279242eadcd6bca45a1ffb2660b7de7fe074014ae6e2dc739c511f', 0],
  'darwin-arm64': ['macos-arm64.tar.gz', 17066377, '3eca6041c3a4e1a42c56136c34b88c55f5dc52028b8947f3e688548de1d7b1c9', 1],
  'darwin-x64': ['macos-x64.tar.gz', 12780508, '3c8fd1a9910907f13bb47481499222bad2ad47d23772347cb1c16663ace83a0f', 1],
  'linux-x64': ['ubuntu-vulkan-x64.tar.gz', 36505403, '0c594d3959fc30b3bec61f7a6a488552bc78d97f3793ebd9e96400a4c168381a', 1],
};

// Other programs of the archive, never used by Carnet.
const UNUSED = /^llama(?!-server)[\w-]*\.exe$|connect|rpc/i;

const PACKS = {
  dictation: {
    files(platform, arch) {
      const s = SHERPA[`${platform}-${arch}`];
      return s ? [
        { name: 'engine.tgz', url: `https://registry.npmjs.org/sherpa-onnx-${s[0]}/-/sherpa-onnx-${s[0]}-2.0.4.tgz`, size: s[1], sha512: s[2], unpack: 'engine', strip: 1 },
        // Silero VAD (MIT)
        { name: 'silero_vad.onnx', url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx', size: 643854, sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6' },
        // Parakeet TDT 0.6B « Ultra » (CC BY 4.0)
        { name: 'tokens.txt', url: `${PARAKEET}/tokens.txt`, size: 93939, sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d' },
        { name: 'joiner.int8.onnx', url: `${PARAKEET}/joiner.int8.onnx`, size: 6355277, sha256: '8a71aaccfdba3d451775507a889afd2257d2e754463fd81095a8c8f290f924c2' },
        { name: 'decoder.int8.onnx', url: `${PARAKEET}/decoder.int8.onnx`, size: 11845274, sha256: '1fab98fe6c12aded87d2da66272cc9e148d0a0044ce3850a12fe56302ec4a922' },
        { name: 'encoder.int8.onnx', url: `${PARAKEET}/encoder.int8.onnx`, size: 653312951, sha256: '11c856ea0e80397aeff33bdb14ff80e7adf67d331da1797626a9c57b16aa1250' },
      ] : null;
    },
  },
  writing: {
    files(platform, arch) {
      const l = LLAMA_FILES[`${platform}-${arch}`];
      return l ? [
        { name: l[0].endsWith('.zip') ? 'engine.zip' : 'engine.tar.gz', url: `${LLAMA}-${l[0]}`, size: l[1], sha256: l[2], unpack: 'engine', strip: l[3], drop: UNUSED },
        // Gemma 4 E4B (Apache-2.0), 4-bit version by Unsloth
        { name: 'model.gguf', url: `${HF}/unsloth/gemma-4-E4B-it-qat-GGUF/resolve/8c5a9e4fd5482e2be20fe0bf013b4c262a8f4265/gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf`, size: 4215695776, sha256: 'df0fd4ee07072c607c29a0a1cb4f98918426cca12f45a2776bdd6ee6d09a4de3' },
      ] : null;
    },
  },
};

module.exports = { PACKS };
