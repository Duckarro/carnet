// Builds Carnet's icon files from SVG artwork:
//   build/icon.ico        application (window, taskbar, shortcuts, installer)  16 20 24 32 40 48 64 96 128 256
//   build/icon.png        256 px PNG,  build/icon-512.png  512 px PNG
//   build/carnet-doc.ico  .carnet documents             (same sizes)
//   build/text-doc.ico    .txt / .md / .log documents   (same sizes)
// Artwork: build/icon-source.svg (512 master of the app icon, edit it in any SVG editor) is used from 64 px up
// and as the badge of the 96+ px document icons; scripts/icon-art.mjs holds the hand-tuned 16-48 px versions
// and the document pages. The SVGs are rasterized by Chromium in a hidden Electron window
// (scripts/rasterize-svg.cjs), then PNG/ICO files are encoded here (Node built-ins only).
//
// Usage:  node scripts/make-icons.mjs [--png <dir>]
//   --png <dir>  also writes every rendered size as <dir>/<app|carnet|text>-<size>.png (previews)

import { deflateSync } from 'node:zlib';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SIZES, appSvg, docSvg } from './icon-art.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'build');
const args = process.argv.slice(2);
const pngDir = args.includes('--png') ? resolve(args[args.indexOf('--png') + 1]) : null;

// ---------------------------------------------------------------------------------------------
// PNG / ICO encoding
// ---------------------------------------------------------------------------------------------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePng(size, rgba) {
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 32-bit BMP (DIB) icon image: BGRA bottom-up + AND mask (best compatibility for small sizes). */
function encodeDib(size, rgba) {
  const header = Buffer.alloc(40);
  const maskStride = Math.ceil(size / 32) * 4;
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(size * size * 4 + maskStride * size, 20);
  const pixels = Buffer.alloc(size * size * 4);
  const mask = Buffer.alloc(maskStride * size);
  for (let y = 0; y < size; y++) {
    const srcRow = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const s = (srcRow * size + x) * 4;
      const d = (y * size + x) * 4;
      pixels[d] = rgba[s + 2];
      pixels[d + 1] = rgba[s + 1];
      pixels[d + 2] = rgba[s];
      pixels[d + 3] = rgba[s + 3];
      if (rgba[s + 3] === 0) mask[y * maskStride + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([header, pixels, mask]);
}

function encodeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  const blobs = [];
  let offset = 6 + images.length * 16;
  for (const { size, rgba } of images) {
    const data = size >= 256 ? encodePng(size, rgba) : encodeDib(size, rgba);
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size;
    e[1] = size >= 256 ? 0 : size;
    e[2] = 0; // palette
    e[3] = 0;
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bpp
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(e);
    blobs.push(data);
  }
  return Buffer.concat([header, ...entries, ...blobs]);
}

// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// Rasterization (Electron)
// ---------------------------------------------------------------------------------------------

/** jobs: [{ id, size, svg }] -> Map(id -> RGBA Buffer). */
function rasterize(jobs) {
  const electron = createRequire(import.meta.url)('electron'); // path of the Electron binary
  const tmp = mkdtempSync(join(tmpdir(), 'carnet-make-icons-'));
  try {
    const jobsFile = join(tmp, 'jobs.json');
    const resultFile = join(tmp, 'result.json');
    writeFileSync(jobsFile, JSON.stringify(jobs));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const run = spawnSync(electron, [join(HERE, 'rasterize-svg.cjs'), jobsFile, resultFile], { stdio: 'inherit', env });
    if (run.status !== 0) throw new Error(`rasterize-svg.cjs failed (${run.error || `exit ${run.status}`})`);
    const result = JSON.parse(readFileSync(resultFile, 'utf8'));
    return new Map(jobs.map(({ id, size }) => {
      const buf = Buffer.from(result[id] || '', 'base64');
      if (buf.length !== size * size * 4) throw new Error(`${id}: got ${buf.length} bytes`);
      return [id, buf];
    }));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------

const source = readFileSync(join(OUT, 'icon-source.svg'), 'utf8');
const VARIANTS = [
  ['app', 'icon.ico', (size) => appSvg(size, source)],
  ['carnet', 'carnet-doc.ico', (size) => docSvg('carnet', size, source)],
  ['text', 'text-doc.ico', (size) => docSvg('text', size, source)],
];
const jobs = [{ id: 'app-512', size: 512, svg: appSvg(512, source) }];
for (const [name, , svg] of VARIANTS) for (const size of SIZES) jobs.push({ id: `${name}-${size}`, size, svg: svg(size) });
const pixels = rasterize(jobs);

mkdirSync(OUT, { recursive: true });
for (const [name, file] of VARIANTS) {
  writeFileSync(join(OUT, file), encodeIco(SIZES.map((size) => ({ size, rgba: pixels.get(`${name}-${size}`) }))));
  console.log(`build/${file} (${SIZES.join(', ')})`);
}
writeFileSync(join(OUT, 'icon.png'), encodePng(256, pixels.get('app-256')));
writeFileSync(join(OUT, 'icon-512.png'), encodePng(512, pixels.get('app-512')));
console.log('build/icon.png (256), build/icon-512.png (512)');

if (pngDir) {
  mkdirSync(pngDir, { recursive: true });
  for (const { id, size } of jobs) writeFileSync(join(pngDir, `${id}.png`), encodePng(size, pixels.get(id)));
  console.log(`previews: ${pngDir}`);
}
