// Builds Carnet's icon files from SVG artwork:
//   build/icon.ico        application (window, taskbar, shortcuts, installer)  16 20 24 32 40 48 64 96 128 256
//   build/icon.png        256 px PNG,  build/icon-512.png  512 px PNG
//   build/icon-source.svg  the app icon as an SVG (512)
//   build/carnet-doc.ico  .carnet documents             (same sizes)
//   build/text-doc.ico    .txt / .md / .log documents   (same sizes)
// Artwork: scripts/icon-art.mjs. The SVGs are rasterized by Chromium in a hidden Electron window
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

/**
 * The 32 px frame, computed so that the Windows 11 taskbar shows `target` (the 24 px frame) exactly. At 100 % the
 * taskbar never uses the 24 px frame of a classic application: it takes the 32 px one and shrinks it, 4 pixels into 3,
 * with the weights below (measured on screen captures), which blurs any ordinary 32 px drawing. So: the image closest
 * to `natural` (the 32 px drawing) among those whose shrunk version is `target`.
 */
const SHRINK = [[3 / 4, 1 / 4, 0, 0], [0, 1 / 3, 2 / 3, 0], [0, 0, 1 / 12, 11 / 12]];
function taskbarFrame(target, natural) {
  const premultiplied = (rgba) => Float64Array.from(rgba, (v, i) => (i % 4 === 3 ? v / 255 : (v * rgba[i - (i % 4) + 3]) / 65025));
  const wanted = premultiplied(target);
  const start = premultiplied(natural);
  const image = Float64Array.from(start);
  const weight = (out, src) => (src >> 2 === Math.floor(out / 3) ? SHRINK[out % 3][src & 3] : 0);
  const taps = Array.from({ length: 24 }, (_, o) => Array.from({ length: 32 }, (__, i) => [i, weight(o, i)]).filter(([, w]) => w));
  const KEEP = 0.04; // pull towards the natural drawing: less gives a closer match but garish edges in the 32 px frame itself
  let worst = 0;
  for (let pass = 0; pass < 4000; pass++) {
    const step = new Float64Array(image.length);
    worst = 0;
    for (let y = 0; y < 24; y++) for (let x = 0; x < 24; x++) for (let c = 0; c < 4; c++) {
      let v = -wanted[(y * 24 + x) * 4 + c];
      for (const [j, wy] of taps[y]) for (const [i, wx] of taps[x]) v += wy * wx * image[(j * 32 + i) * 4 + c];
      worst = Math.max(worst, Math.abs(v));
      for (const [j, wy] of taps[y]) for (const [i, wx] of taps[x]) step[(j * 32 + i) * 4 + c] += wy * wx * v;
    }
    for (let p = 0; p < image.length; p += 4) {
      const next = (k) => image[p + k] - step[p + k] - KEEP * (image[p + k] - start[p + k]);
      const alpha = Math.min(1, Math.max(0, next(3)));
      for (let k = 0; k < 3; k++) image[p + k] = Math.min(alpha, Math.max(0, next(k)));
      image[p + 3] = alpha;
    }
  }
  console.log(`32 px frame: the taskbar shows the 24 px drawing within ${Math.round(worst * 255)}/255`);
  return Buffer.from(Array.from(image, (v, i) => {
    const a = image[i - (i % 4) + 3];
    return Math.round(i % 4 === 3 ? v * 255 : a ? (v / a) * 255 : 0);
  }));
}

const VARIANTS = [
  ['app', 'icon.ico', appSvg],
  ['carnet', 'carnet-doc.ico', (size) => docSvg('carnet', size)],
  ['text', 'text-doc.ico', (size) => docSvg('text', size)],
];
const jobs = [{ id: 'app-512', size: 512, svg: appSvg(512) }];
for (const [name, , svg] of VARIANTS) for (const size of SIZES) jobs.push({ id: `${name}-${size}`, size, svg: svg(size) });
const pixels = rasterize(jobs);
pixels.set('app-32', taskbarFrame(pixels.get('app-24'), pixels.get('app-32')));

mkdirSync(OUT, { recursive: true });
for (const [name, file] of VARIANTS) {
  writeFileSync(join(OUT, file), encodeIco(SIZES.map((size) => ({ size, rgba: pixels.get(`${name}-${size}`) }))));
  console.log(`build/${file} (${SIZES.join(', ')})`);
}
writeFileSync(join(OUT, 'icon.png'), encodePng(256, pixels.get('app-256')));
writeFileSync(join(OUT, 'icon-512.png'), encodePng(512, pixels.get('app-512')));
console.log('build/icon.png (256), build/icon-512.png (512)');
writeFileSync(join(OUT, 'icon-source.svg'), `${appSvg(512)}\n`);

if (pngDir) {
  mkdirSync(pngDir, { recursive: true });
  for (const { id, size } of jobs) writeFileSync(join(pngDir, `${id}.png`), encodePng(size, pixels.get(id)));
  console.log(`previews: ${pngDir}`);
}
