// A PNG icon → the SVG text it stands for, one square per pixel. White, black and grey pixels become white and the other
// ones red, so that app/customIcons.js colors them like any other drawing; soft pixels keep their transparency.
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_SIDE = 2048;  // larger pictures are refused
const MAX_GRID = 96;    // larger drawings are reduced to this many pixels: four times the size they are shown at
const FAINT = 0.25;     // under this opacity, the color of a pixel mixed with the background cannot be told
const COLORFUL = 40;    // gap between the strongest and the weakest channel from which a color is not a grey

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

function canvasOf(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }) };
}

/** Side of the squares of a drawing exported larger than it was drawn (one pixel saved as 2 × 2, 10 × 10…); 1 when there are none. */
function enlargement(px, w, h) {
  let g = gcd(w, h);
  for (let y = 0; y < h && g > 1; y += 1) {
    for (let x = 0; x < w && g > 1; x += 1) {
      const c = px[y * w + x];
      if (x % g && c !== px[y * w + x - 1]) g = gcd(g, x);
      if (y % g && c !== px[(y - 1) * w + x]) g = gcd(g, y);
    }
  }
  const side = Math.max(w, h);
  const fits = (n) => side % n === 0 && g % (side / n) === 0;
  for (const usual of [24, 16]) if (fits(usual)) return side / usual;
  for (let k = g; k > 1; k -= 1) if (g % k === 0 && side / k >= 16) return k;
  return 1;
}

/** Pixels → for each one { red, alpha 0…1 }, without the plain background of a picture that has no transparency. */
function readPixels(data, w, h) {
  const n = w * h;
  const red = new Uint8Array(n);
  const alpha = new Float32Array(n);
  const channels = [0, 1, 2];
  const colorful = (c) => (Math.max(...c) - Math.min(...c) >= COLORFUL ? 1 : 0);
  const at = (i) => channels.map((k) => data[i * 4 + k]);
  let opaque = true;
  for (let i = 0; i < n; i += 1) {
    red[i] = colorful(at(i));
    alpha[i] = data[i * 4 + 3] / 255;
    if (data[i * 4 + 3] < 255) opaque = false;
  }
  if (!opaque) return { red, alpha };

  // The background is the color of at least three corners.
  const gap = (a, b) => Math.max(...channels.map((k) => Math.abs(a[k] - b[k])));
  const corners = [0, w - 1, n - w, n - 1].map(at);
  const back = corners.find((c) => corners.filter((o) => gap(c, o) <= 8).length >= 3);
  if (!back) return { red, alpha };
  let most = 1;
  for (let i = 0; i < n; i += 1) { alpha[i] = gap(at(i), back); most = Math.max(most, alpha[i]); }
  // A soft pixel is a mix of the drawing and the background: its color is judged without the background.
  const max = [0, 0];
  const count = [0, 0];
  for (let i = 0; i < n; i += 1) {
    alpha[i] /= most;
    if (alpha[i] < FAINT) continue;
    red[i] = colorful(at(i).map((v, k) => Math.min(255, Math.max(0, back[k] + (v - back[k]) / alpha[i]))));
    max[red[i]] = Math.max(max[red[i]], alpha[i]);
    count[red[i]] += 1;
  }
  // Too faint to tell: the same color as the strongest pixel around it.
  const usual = count[1] > count[0] ? 1 : 0;
  const faint = [];
  for (let i = 0; i < n; i += 1) {
    if (!alpha[i] || alpha[i] >= FAINT) continue;
    const x = i % w; const y = (i - x) / w;
    let best = -1;
    for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v += 1) {
      for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u += 1) {
        const k = v * w + u;
        if (alpha[k] >= FAINT && (best < 0 || alpha[k] > alpha[best])) best = k;
      }
    }
    faint.push([i, best < 0 ? usual : red[best]]);
  }
  for (const [i, c] of faint) red[i] = c;
  for (let i = 0; i < n; i += 1) alpha[i] = Math.min(1, alpha[i] / (max[red[i]] || 1));
  return { red, alpha };
}

/** bytes (Uint8Array) → SVG text. Throws when it is not a PNG that can be read, or when nothing is drawn in it. */
export async function pngToSvg(bytes) {
  if (bytes.length < 33 || SIGNATURE.some((v, i) => bytes[i] !== v)) throw new Error('not a PNG file');
  const head = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let w = head.getUint32(16); let h = head.getUint32(20);
  if (!w || !h || w > MAX_SIDE || h > MAX_SIDE) throw new Error('picture too large');
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), { colorSpaceConversion: 'none' });
  const full = canvasOf(w, h);
  full.ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  let { data } = full.ctx.getImageData(0, 0, w, h);

  let step = enlargement(new Uint32Array(data.buffer), w, h);
  if (Math.max(w, h) / step > MAX_GRID) step = 1; // a large smooth drawing, enlarged or not
  const scale = step > 1 ? 1 / step : Math.min(1, MAX_GRID / Math.max(w, h));
  if (scale < 1) {
    const small = canvasOf(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
    small.ctx.imageSmoothingEnabled = step === 1;
    small.ctx.imageSmoothingQuality = 'high';
    small.ctx.drawImage(full.canvas, 0, 0, small.canvas.width, small.canvas.height);
    w = small.canvas.width; h = small.canvas.height;
    ({ data } = small.ctx.getImageData(0, 0, w, h));
  }

  // One path per color and transparency, made of rectangles as large as possible.
  const { red, alpha } = readPixels(data, w, h);
  const look = (x, y) => { const i = y * w + x; const a = Math.round(alpha[i] * 64); return a ? a + (red[i] ? 100 : 0) : 0; };
  const shapes = new Map();
  let open = new Map(); // "x,width,look" → rectangle still growing downwards
  for (let y = 0; y <= h; y += 1) {
    const row = new Map();
    for (let x = 0; y < h && x < w;) {
      const c = look(x, y);
      let end = x + 1;
      while (end < w && look(end, y) === c) end += 1;
      if (c) {
        const key = `${x},${end - x},${c}`;
        const rect = open.get(key) || { x, y, w: end - x, h: 0, c };
        rect.h += 1;
        row.set(key, rect);
        open.delete(key);
      }
      x = end;
    }
    for (const r of open.values()) shapes.set(r.c, `${shapes.get(r.c) || ''}M${r.x} ${r.y}h${r.w}v${r.h}h${-r.w}z`);
    open = row;
  }
  if (!shapes.size) throw new Error('empty picture');
  const paths = [...shapes].map(([c, d]) => {
    const a = (c > 100 ? c - 100 : c) / 64;
    return `<path fill="${c > 100 ? '#f00' : '#fff'}"${a < 1 ? ` fill-opacity="${Math.round(a * 100) / 100}"` : ''} d="${d}"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">${paths.join('')}</svg>`;
}
