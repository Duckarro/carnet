// SVG artwork for Carnet's icons (used by scripts/make-icons.mjs).
//   - App icon: build/icon-source.svg (512 master) from 64 px up; hand-tuned, pixel-aligned clipboards for
//     16/20/24/32/40/48 px (fewer details, thicker clip, no fine shadows) so they stay crisp in the title bar,
//     taskbar and Explorer.
//   - Document icons: a Windows 11-style page with a folded corner and the clipboard as a badge in the
//     bottom-right corner ('carnet' = .carnet documents: big badge, brown heading line;
//     'text' = .txt/.md/.log: text lines, smaller badge). Hand-tuned up to 64 px, master badge above.
// Every function returns a complete SVG document whose viewBox is the target size in pixels.

export const SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];

// Colors of the small clipboards (the 512 master carries its own, see build/icon-source.svg).
const P = {
  boardTop: '#D3844B',
  boardBottom: '#A35D30',
  paperTop: '#FFFFFF',
  paperBottom: '#E8E8E8',
  strip: '#C6C6C6',
  line: '#4F4F4F',
  clipTop: '#AEB9C4',
  clipBottom: '#77838F',
  // document page
  pageTop: '#FFFFFF',
  pageBottom: '#EFEFEF',
  pageBorder: '#A9A9A9',
  flapTop: '#F4F4F4',
  flapBottom: '#D2D2D2',
  pageLine: '#A3A3A3',
  heading: '#C3733C',
};

const num = (v) => String(Math.round(v * 1000) / 1000);

function grad(id, y0, y1, stops) {
  const s = stops.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}"${a < 1 ? ` stop-opacity="${a}"` : ''}/>`).join('');
  return `<linearGradient id="${id}" x1="0" y1="${num(y0)}" x2="0" y2="${num(y1)}" gradientUnits="userSpaceOnUse">${s}</linearGradient>`;
}

function rect([x0, y0, x1, y1, r = 0], attrs) {
  return `<rect x="${num(x0)}" y="${num(y0)}" width="${num(x1 - x0)}" height="${num(y1 - y0)}"${r ? ` rx="${num(r)}"` : ''} ${attrs}/>`;
}

/** Outline of the clip: flat-topped body (bottom corners rounded) + the ring centred on its top edge. */
function clipOutline([x0, y0, x1, y1, r = 0], [cx, , cr]) {
  const bottom = r
    ? `V${num(y1 - r)}A${num(r)} ${num(r)} 0 0 1 ${num(x1 - r)} ${num(y1)}H${num(x0 + r)}A${num(r)} ${num(r)} 0 0 1 ${num(x0)} ${num(y1 - r)}`
    : `V${num(y1)}H${num(x0)}`;
  return `M${num(x0)} ${num(y0)}H${num(cx - cr)}A${num(cr)} ${num(cr)} 0 0 1 ${num(cx + cr)} ${num(y0)}H${num(x1)}${bottom}Z`;
}

/**
 * A pixel-aligned clipboard. Spec (pixels): board/paper/strip [x0,y0,x1,y1,r], ring [cx,cy,r] (cy = clip top),
 * hole (radius, 0 = none) or holeBox [x0,y0,x1,y1] (a pixel-aligned square hole: fully transparent pixels at
 * the smallest sizes, where a tiny circle only gets partly cut), clip [x0,y0,x1,y1,bottomRadius],
 * lines [[x0,y0,x1,y1], …], lineR. The hole is cut through every layer with a mask. A round hole centred on
 * a pixel corner needs a radius ≥ √2 (1.5) to clear its 2×2 pixels completely.
 */
function clipboard(s, id) {
  const [, by0, , by1] = s.board;
  const [cx, cy, cr] = s.ring;
  const defs = [
    grad(`${id}b`, by0, by1, [[0, P.boardTop], [1, P.boardBottom]]),
    grad(`${id}p`, s.paper[1], s.paper[3], [[0, P.paperTop], [1, P.paperBottom]]),
    grad(`${id}c`, cy - cr, s.clip[3], [[0, P.clipTop], [1, P.clipBottom]]),
  ];
  let open = '<g>';
  if (s.hole || s.holeBox) {
    const cut = s.holeBox
      ? rect(s.holeBox, 'fill="#000" shape-rendering="crispEdges"')
      : `<circle cx="${num(cx)}" cy="${num(cy)}" r="${num(s.hole)}" fill="#000"/>`;
    defs.push(`<mask id="${id}h" maskUnits="userSpaceOnUse" x="-1" y="-1" width="1000" height="1000"><rect x="-1" y="-1" width="1000" height="1000" fill="#fff"/>${cut}</mask>`);
    open = `<g mask="url(#${id}h)">`;
  }
  const lines = s.lines.map((l) => rect([...l, s.lineR || 0], `fill="${P.line}"`)).join('');
  const body = `${open}${rect(s.board, `fill="url(#${id}b)"`)}${rect(s.strip, `fill="${P.strip}"`)}`
    + `${rect(s.paper, `fill="url(#${id}p)"`)}${lines}<path d="${clipOutline(s.clip, s.ring)}" fill="url(#${id}c)"/></g>`;
  return { defs: defs.join(''), body };
}

/** Silhouette of a clipboard grown by `gap` (knock-out around document badges). */
function clipboardKnockout(board, ring, gap) {
  const [x0, y0, x1, y1, r = 0] = board;
  const [cx, cy, cr] = ring;
  return rect([x0 - gap, y0 - gap, x1 + gap, y1 + gap, r + gap], 'fill="#000"')
    + `<circle cx="${num(cx)}" cy="${num(cy)}" r="${num(cr + gap)}" fill="#000"/>`;
}

// ---------------------------------------------------------------------------------------------
// App icon, small sizes (pixel grid)
// ---------------------------------------------------------------------------------------------

const APP_SMALL = {
  // The clipboard fills the square (top of the clip ring at the top edge, 1 px or less at the bottom), like the
  // Windows 11 Notepad icon: smaller margins made it look tiny next to other taskbar icons.
  16: {
    board: [2, 2, 14, 16, 1.5], ring: [8, 2, 2], holeBox: [7, 1, 9, 3], clip: [5, 2, 11, 4, 0.5],
    paper: [3, 3, 13, 13, 1], strip: [3, 12, 13, 15, 1],
    lines: [[5, 6, 11, 7], [5, 8, 11, 9], [5, 10, 11, 11]],
  },
  20: {
    board: [3, 3, 17, 20, 1.5], ring: [10, 3, 3], holeBox: [9, 2, 11, 4], clip: [6.5, 3, 13.5, 6, 1],
    paper: [4, 4, 16, 17, 1], strip: [4, 16, 16, 19, 1],
    lines: [[6, 8, 14, 9], [6, 11, 14, 12], [6, 14, 14, 15]],
  },
  24: {
    board: [4, 3, 20, 24, 2], ring: [12, 3, 3], holeBox: [11, 2, 13, 4], clip: [8, 3, 16, 7, 1],
    paper: [5, 4, 19, 21, 1], strip: [5, 20, 19, 23, 1],
    lines: [[7, 9, 17, 11], [7, 13, 17, 15], [7, 17, 17, 19]], lineR: 0.5,
  },
  32: {
    board: [5, 4, 27, 32, 2.5], ring: [16, 4, 4], hole: 1.5, clip: [11, 4, 21, 9, 1.5],
    paper: [7, 6, 25, 28, 1.5], strip: [7, 27, 25, 31, 1.5],
    lines: [[10, 12, 22, 14], [10, 17, 22, 19], [10, 22, 22, 24]], lineR: 0.5,
  },
  40: {
    board: [6, 5, 34, 40, 3], ring: [20, 5, 4.5], hole: 2, clip: [14, 5, 26, 11, 1.5],
    paper: [8, 7, 32, 35, 2], strip: [8, 34, 32, 39, 2],
    lines: [[11, 15, 29, 18], [11, 21, 29, 24], [11, 27, 29, 30]], lineR: 1,
  },
  48: {
    board: [7, 5, 41, 48, 3.5], ring: [24, 5, 5], hole: 2.5, clip: [17, 5, 31, 11, 2],
    paper: [9, 8, 39, 42, 2], strip: [9, 41, 39, 47, 2],
    lines: [[13, 17, 35, 20], [13, 24, 35, 27], [13, 31, 35, 34]], lineR: 1,
  },
};

const svgDoc = (size, defs, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><defs>${defs}</defs>${body}</svg>`;

/** Sets the root width/height of an SVG document (so Chromium rasterizes it as a vector at that size). */
export function sized(svg, size) {
  return svg.replace(/<svg\b([^>]*)>/, (m, attrs) => `<svg${attrs.replace(/\s(width|height)="[^"]*"/g, '')} width="${size}" height="${size}">`);
}

/** App icon at `size` px; `source` = contents of build/icon-source.svg. */
export function appSvg(size, source) {
  const spec = APP_SMALL[size];
  if (!spec) return sized(source, size);
  const c = clipboard(spec, 'a');
  return svgDoc(size, c.defs, c.body);
}

// ---------------------------------------------------------------------------------------------
// Document icons
// ---------------------------------------------------------------------------------------------

/** Page outline with the top-right corner folded. */
function pagePath([x0, y0, x1, y1, r], f) {
  return `M${num(x0 + r)} ${num(y0)}H${num(x1 - f)}L${num(x1)} ${num(y0 + f)}V${num(y1 - r)}`
    + `A${num(r)} ${num(r)} 0 0 1 ${num(x1 - r)} ${num(y1)}H${num(x0 + r)}A${num(r)} ${num(r)} 0 0 1 ${num(x0)} ${num(y1 - r)}`
    + `V${num(y0 + r)}A${num(r)} ${num(r)} 0 0 1 ${num(x0 + r)} ${num(y0)}Z`;
}

/**
 * Page + lines (+ knock-out mask around the badge). d = { page, fold, sw, lines: [[x0,y0,x1,y1,color?], …],
 * lineR, knockout (svg of black shapes) , shadow }.
 */
function page(d, id) {
  const [, py0, , py1] = d.page;
  const [x0, y0, x1] = d.page;
  const pd = pagePath(d.page, d.fold);
  const flap = `M${num(x1 - d.fold)} ${num(y0)}V${num(y0 + d.fold - (d.flapR || 0))}`
    + (d.flapR ? `A${num(d.flapR)} ${num(d.flapR)} 0 0 0 ${num(x1 - d.fold + d.flapR)} ${num(y0 + d.fold)}` : '')
    + `H${num(x1)}Z`;
  const defs = [
    grad(`${id}g`, py0, py1, [[0, P.pageTop], [1, P.pageBottom]]),
    grad(`${id}f`, y0, y0 + d.fold, [[0, P.flapTop], [1, P.flapBottom]]),
    `<clipPath id="${id}c"><path d="${pd}"/></clipPath><clipPath id="${id}k"><path d="${flap}"/></clipPath>`,
  ];
  let open = '<g>';
  if (d.knockout) {
    defs.push(`<mask id="${id}m" maskUnits="userSpaceOnUse" x="-1" y="-1" width="1000" height="1000"><rect x="-1" y="-1" width="1000" height="1000" fill="#fff"/>${d.knockout}</mask>`);
    open = `<g mask="url(#${id}m)">`;
  }
  let shadow = '';
  if (d.shadow) {
    defs.push(`<filter id="${id}s" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB"><feDropShadow dx="0" dy="${num(d.shadow)}" stdDeviation="${num(d.shadow)}" flood-color="#000" flood-opacity="0.18"/></filter>`);
    shadow = `<path d="${pd}" fill="#fff" filter="url(#${id}s)"/>`;
  }
  const lines = d.lines.map(([lx0, ly0, lx1, ly1, color]) => rect([lx0, ly0, lx1, ly1, d.lineR || 0], `fill="${color || P.pageLine}"`)).join('');
  const body = `${open}${shadow}<path d="${pd}" fill="url(#${id}g)"/>${lines}`
    + `<path d="${pd}" fill="none" stroke="${P.pageBorder}" stroke-width="${num(d.sw * 2)}" clip-path="url(#${id}c)"/>`
    + `<path d="${flap}" fill="url(#${id}f)"/><path d="${flap}" fill="none" stroke="${P.pageBorder}" stroke-width="${num(d.sw * 2)}" clip-path="url(#${id}k)"/></g>`;
  return { defs: defs.join(''), body };
}

const DOC_SMALL = {
  carnet: {
    16: {
      page: [2, 1, 12, 15, 1], fold: 4, sw: 1,
      lines: [[4, 5, 7, 6, P.heading], [4, 7, 8, 8], [4, 9, 6, 10]],
      badge: {
        board: [8, 8, 15, 16, 1], ring: [11.5, 8, 1.5], hole: 0, clip: [10, 8, 13, 10, 0],
        paper: [9, 9, 14, 14, 0], strip: [9, 13, 14, 15, 0], lines: [[10, 11, 13, 12]],
      },
    },
    20: {
      page: [3, 1, 15, 19, 1], fold: 5, sw: 1,
      lines: [[5, 6, 9, 7, P.heading], [5, 8, 10, 9], [5, 10, 8, 11]],
      badge: {
        board: [10, 9, 19, 20, 1], ring: [14.5, 9, 1.5], hole: 0, clip: [12, 9, 17, 11, 0.5],
        paper: [11, 10, 18, 18, 0.5], strip: [11, 17, 18, 19, 0.5], lines: [[12, 13, 17, 14], [12, 15, 17, 16]],
      },
    },
    24: {
      page: [3, 1, 18, 23, 1.5], fold: 6, sw: 1,
      lines: [[6, 7, 11, 9, P.heading], [6, 11, 12, 12], [6, 14, 11, 15]],
      badge: {
        board: [12, 11, 23, 24, 1.5], ring: [17.5, 11, 2.5], hole: 0, clip: [14, 11, 21, 13, 0.5],
        paper: [13, 12, 22, 22, 0.5], strip: [13, 21, 22, 23, 0.5], lines: [[14, 15, 21, 16], [14, 18, 21, 19]],
      },
    },
    32: {
      page: [5, 2, 25, 30, 2], fold: 8, sw: 1,
      lines: [[8, 9, 15, 11, P.heading], [8, 14, 18, 15], [8, 17, 16, 18], [8, 20, 14, 21]],
      badge: {
        board: [16, 14, 30, 31, 2], ring: [23, 14, 3], hole: 1.5, clip: [19, 14, 27, 17, 1],
        paper: [17, 15, 29, 28, 1], strip: [17, 27, 29, 30, 1], lines: [[19, 19, 27, 20], [19, 22, 27, 23], [19, 25, 27, 26]],
      },
    },
  },
  text: {
    16: {
      page: [2, 1, 13, 15, 1], fold: 4, sw: 1,
      lines: [[4, 5, 8, 6], [4, 7, 10, 8], [4, 9, 9, 10], [4, 11, 7, 12]],
      badge: {
        board: [9, 10, 15, 16, 1], ring: [12, 10, 1], hole: 0, clip: [10, 10, 14, 11, 0],
        paper: [10, 11, 14, 15, 0], strip: [10, 14, 14, 15, 0], lines: [[11, 12, 13, 13]],
      },
    },
    20: {
      page: [3, 1, 16, 19, 1], fold: 5, sw: 1,
      lines: [[5, 6, 10, 7], [5, 8, 12, 9], [5, 10, 11, 11], [5, 12, 9, 13], [5, 14, 8, 15]],
      badge: {
        board: [12, 11, 19, 20, 1], ring: [15.5, 11, 1.5], hole: 0, clip: [13, 11, 18, 13, 0.5],
        paper: [13, 12, 18, 18, 0.5], strip: [13, 17, 18, 19, 0.5], lines: [[14, 14, 17, 15], [14, 16, 17, 17]],
      },
    },
    24: {
      page: [3, 1, 19, 23, 1.5], fold: 6, sw: 1,
      lines: [[6, 8, 12, 9], [6, 11, 15, 12], [6, 14, 13, 15], [6, 17, 11, 18]],
      badge: {
        board: [14, 13, 22, 24, 1.5], ring: [18, 13, 2], hole: 0, clip: [15, 13, 21, 15, 0.5],
        paper: [15, 14, 21, 22, 0.5], strip: [15, 21, 21, 23, 0.5], lines: [[16, 17, 20, 18], [16, 19, 20, 20]],
      },
    },
    32: {
      page: [4, 2, 26, 30, 2], fold: 8, sw: 1,
      lines: [[8, 10, 16, 11], [8, 13, 20, 14], [8, 16, 18, 17], [8, 19, 15, 20], [8, 22, 13, 23]],
      badge: {
        board: [19, 17, 30, 31, 2], ring: [24.5, 17, 2.5], hole: 0.5, clip: [21, 17, 28, 20, 1],
        paper: [20, 18, 29, 28, 1], strip: [20, 27, 29, 30, 1], lines: [[22, 21, 27, 22], [22, 24, 27, 25]],
      },
    },
  },
};

// Badges of the 40/48/64 px documents (the page itself comes from DOC_MASTER).
const DOC_BADGE = {
  carnet: {
    40: {
      board: [23, 19, 38, 38, 1.5], ring: [30.5, 19, 2.5], hole: 0.5, clip: [27, 19, 34, 22, 1],
      paper: [25, 21, 36, 35, 1], strip: [25, 34, 36, 36, 1], lines: [[27, 25, 34, 27], [27, 30, 34, 32]],
    },
    48: {
      board: [28, 23, 46, 46, 2], ring: [37, 23, 3], hole: 1.5, clip: [33, 23, 41, 26, 1],
      paper: [30, 25, 44, 42, 1], strip: [30, 41, 44, 44, 1], lines: [[32, 29, 42, 31], [32, 33, 42, 35], [32, 37, 42, 39]],
    },
    64: {
      board: [37, 31, 61, 62, 2.5], ring: [49, 31, 4], hole: 2, clip: [43, 31, 55, 35, 1.5],
      paper: [39, 34, 59, 58, 1.5], strip: [39, 56, 59, 60, 1.5],
      lines: [[42, 39, 56, 42], [42, 45, 56, 48], [42, 51, 56, 54]], lineR: 1,
    },
  },
  text: {
    40: {
      board: [27, 25, 38, 39, 1.5], ring: [32.5, 25, 1.5], hole: 0, clip: [30, 25, 35, 27, 0.5],
      paper: [28, 26, 37, 36, 0.5], strip: [28, 35, 37, 38, 0.5], lines: [[30, 28, 35, 30], [30, 32, 35, 34]],
    },
    48: {
      board: [33, 29, 46, 46, 1.5], ring: [39.5, 29, 2.5], hole: 0.5, clip: [36, 29, 43, 31, 1],
      paper: [35, 31, 44, 42, 1], strip: [35, 41, 44, 44, 1], lines: [[37, 33, 42, 35], [37, 37, 42, 39]],
    },
    64: {
      board: [43, 39, 61, 62, 2], ring: [52, 39, 3], hole: 1.5, clip: [48, 39, 56, 42, 1],
      paper: [45, 41, 59, 58, 1], strip: [45, 56, 59, 60, 1],
      lines: [[47, 45, 57, 47], [47, 49, 57, 51], [47, 53, 57, 55]], lineR: 0.5,
    },
  },
};

// Large documents: design space 512, snapped to the pixel grid at each size.
const DOC_MASTER = {
  carnet: {
    page: [96, 32, 384, 480, 28], fold: 104,
    heading: [152, 152, 272, 180], // brown title line (rich document)
    lines: { x: 152, y: 216, h: 20, step: 48, ends: [312, 296, 264, 232] },
    badge: { width: 0.6 * 320, right: 488, bottom: 492 }, // clipboard board width / position (512 units)
  },
  text: {
    page: [96, 32, 400, 480, 28], fold: 104,
    heading: null,
    lines: { x: 152, y: 152, h: 20, step: 48, ends: [280, 328, 304, 320, 256, 216] },
    badge: { width: 0.44 * 320, right: 488, bottom: 496 },
  },
};

/** Document icon at `size` px. kind: 'carnet' | 'text'; `source` = build/icon-source.svg. */
export function docSvg(kind, size, source) {
  const small = DOC_SMALL[kind][size];
  if (small) {
    const gap = 1;
    const knockout = clipboardKnockout(small.badge.board, small.badge.ring, gap);
    const pg = page({ ...small, knockout }, 'p');
    const c = clipboard(small.badge, 'a');
    return svgDoc(size, pg.defs + c.defs, pg.body + c.body);
  }

  const m = DOC_MASTER[kind];
  const f = size / 512;
  const px = (v) => Math.round(v * f);
  const box = (b) => [px(b[0]), px(b[1]), px(b[2]), px(b[3]), b[4] * f];
  const sw = Math.max(1, size / 96);
  // Lines: whole-pixel thickness and spacing, identical for every line whatever the rounding.
  const L = m.lines;
  const lh = Math.max(1, Math.round(L.h * f));
  const step = Math.max(lh + 1, Math.round(L.step * f));
  const lines = L.ends.map((end, i) => [px(L.x), px(L.y) + i * step, px(end), px(L.y) + i * step + lh]);
  if (m.heading) {
    const [x0, y0, x1, y1] = m.heading;
    lines.unshift([px(x0), px(y0), px(x1), px(y0) + Math.max(lh + 1, Math.round((y1 - y0) * f)), P.heading]);
  }

  // Badge: build/icon-source.svg scaled so its board (x 96..416, y 64..480 in the master) lands on whole pixels.
  const bw = Math.max(8, Math.round(m.badge.width * f)); // board width in px
  const k = bw / 320; // px per master unit
  const right = px(m.badge.right);
  const bottom = px(m.badge.bottom);
  const ix = right - 416 * k;
  const iy = bottom - 480 * k;
  const gap = Math.max(1, size / 40);
  const badgeSpec = DOC_BADGE[kind][size];
  const board = badgeSpec ? badgeSpec.board : [ix + 96 * k, iy + 64 * k, ix + 416 * k, iy + 480 * k, 32 * k];
  const ring = badgeSpec ? badgeSpec.ring : [ix + 256 * k, iy + 64 * k, 32 * k];
  const pg = page({
    page: box(m.page), fold: px(m.fold), flapR: m.fold * f * 0.12, sw, lines, lineR: lh / 2,
    knockout: clipboardKnockout(board, ring, badgeSpec ? 1 : gap), shadow: size >= 64 ? size / 128 : 0,
  }, 'p');
  if (badgeSpec) {
    const c = clipboard(badgeSpec, 'a');
    return svgDoc(size, pg.defs + c.defs, pg.body + c.body);
  }
  const href = `data:image/svg+xml;base64,${Buffer.from(sized(source, 512)).toString('base64')}`;
  const sh = size / 96;
  let defs = `${pg.defs}<filter id="bs" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB"><feDropShadow dx="0" dy="${num(sh)}" stdDeviation="${num(sh)}" flood-color="#2A1203" flood-opacity="0.3"/></filter>`;
  let badge = `<image href="${href}" x="${num(ix)}" y="${num(iy)}" width="${num(512 * k)}" height="${num(512 * k)}"${size >= 64 ? ' filter="url(#bs)"' : ''}/>`;
  if (size >= 64) {
    // The drop shadow of the clip ring falls into its hole: cut the hole again (same circle as the master's
    // mask "hole": centre 256,64, r 13) after the shadow, so it stays see-through.
    defs += `<mask id="bh" maskUnits="userSpaceOnUse" x="-1" y="-1" width="${size + 2}" height="${size + 2}"><rect x="-1" y="-1" width="${size + 2}" height="${size + 2}" fill="#fff"/><circle cx="${num(ix + 256 * k)}" cy="${num(iy + 64 * k)}" r="${num(13 * k)}" fill="#000"/></mask>`;
    badge = `<g mask="url(#bh)">${badge}</g>`;
  }
  return svgDoc(size, defs, pg.body + badge);
}
