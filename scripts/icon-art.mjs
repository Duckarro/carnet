// SVG artwork for Carnet's icons (used by scripts/make-icons.mjs).
//   - App icon: a simple clipboard drawn on a 24 x 24 pixel grid (the size of the taskbar icons); the other sizes
//     use the same proportions, rounded to whole pixels, so that every straight edge stays sharp.
//   - Document icons: a Windows 11-style page with a folded corner and the clipboard as a badge in the
//     bottom-right corner ('carnet' = .carnet documents: big badge, brown heading line;
//     'text' = .txt/.md/.log: text lines, smaller badge). Hand-tuned up to 64 px.
// Every function returns a complete SVG document whose viewBox is the target size in pixels.

export const SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];

const P = {
  boardTop: '#C38255',
  boardBottom: '#AA693C',
  paper: '#FAFAFA',
  stripTop: '#C8C8C8', // edge of the stack of pages, at the bottom of the sheet
  stripBottom: '#DCDCDC',
  line: '#3C3C3C',
  clip: '#91A0AA',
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

/** Rectangle with "pixel art" corners: whole pixels everywhere, the four corner pixels at `alpha`. */
function pixelRect([x0, y0, x1, y1], fill, alpha) {
  const corner = (x, y) => rect([x, y, x + 1, y + 1], `fill="${fill}" fill-opacity="${alpha}"`);
  return `<path d="M${x0 + 1} ${y0}H${x1 - 1}V${y0 + 1}H${x1}V${y1 - 1}H${x1 - 1}V${y1}H${x0 + 1}V${y1 - 1}H${x0}V${y0 + 1}H${x0 + 1}Z" fill="${fill}"/>`
    + corner(x0, y0) + corner(x1 - 1, y0) + corner(x0, y1 - 1) + corner(x1 - 1, y1 - 1);
}

/**
 * A pixel-aligned clipboard. Spec (pixels): board/paper/clip [x0,y0,x1,y1,r], strip [x0,y0,x1,y1] (page edge),
 * lines [[x0,y0,x1,y1], …], lineR; pixel = pixel-art corners instead of the radii of board, clip and lines.
 */
function clipboard(s, id) {
  const [, by0, , by1] = s.board;
  const defs = grad(`${id}b`, by0 + 0.5, by1 - 0.5, [[0, P.boardTop], [1, P.boardBottom]]);
  const round = (box, fill, alpha) => (s.pixel ? pixelRect(box, fill, alpha) : rect(box, `fill="${fill}"`));
  const [sx0, sy0, sx1, sy1] = s.strip;
  const middle = sy0 + Math.ceil((sy1 - sy0) / 2);
  const line = ([x0, y0, x1, y1]) => {
    if (!s.pixel) return rect([x0, y0, x1, y1, s.lineR || 0], `fill="${P.line}"`);
    // Darker first row, softer ends.
    let out = '';
    for (let y = y0; y < y1; y++) {
      const [mid, end] = y === y0 ? [1, 0.9] : [0.9, 0.843];
      out += rect([x0 + 1, y, x1 - 1, y + 1], `fill="${P.line}" fill-opacity="${mid}"`);
      for (const x of [x0, x1 - 1]) out += rect([x, y, x + 1, y + 1], `fill="${P.line}" fill-opacity="${end}"`);
    }
    return out;
  };
  const body = round(s.board, `url(#${id}b)`, 0.7)
    + rect(s.paper, `fill="${P.paper}"`)
    + rect([sx0, sy0, sx1, middle], `fill="${P.stripTop}"`)
    + (s.pixel ? [sx0, sx1 - 1].map((x) => rect([x, sy0, x + 1, sy0 + 1], `fill="${P.paper}" fill-opacity="0.3"`)).join('') : '')
    + (sy1 > middle ? rect([sx0, middle, sx1, sy1], `fill="${P.stripBottom}"`) : '')
    + s.lines.map(line).join('')
    + round(s.clip, P.clip, 0.765);
  return { defs, body };
}

/** Silhouette of a clipboard grown by `gap` (knock-out around document badges). */
function clipboardKnockout({ board, clip }, gap) {
  const grow = ([x0, y0, x1, y1, r = 0]) => rect([x0 - gap, y0 - gap, x1 + gap, y1 + gap, r + gap], 'fill="#000"');
  return grow(board) + grow(clip);
}

// ---------------------------------------------------------------------------------------------
// App icon
// ---------------------------------------------------------------------------------------------

/**
 * The clipboard on its 24 x 24 grid, enlarged `f` times and rounded to whole pixels. `cx` = its vertical axis,
 * `top` = top of the clip. f = 1 is the original pixel art.
 */
function clipboardSpec(f, cx, top = 0) {
  const x = (half) => [cx - Math.round(half * f), cx + Math.round(half * f)];
  const y = (v) => top + Math.round(v * f);
  const box = ([x0, x1], y0, y1, r = 0) => [x0, y0, x1, y1, r];
  const thick = Math.max(1, Math.round(2 * f));
  const step = Math.round(4 * f);
  return {
    pixel: f <= 1,
    board: box(x(9), y(1), y(24), 1.2 * f),
    paper: box(x(7), y(3), y(22)),
    strip: box(x(7), y(20), y(22)),
    lines: [0, 1, 2].map((i) => box(x(5), y(7) + i * step, y(7) + i * step + thick)),
    lineR: 0.4 * f,
    clip: box(x(5), 0 + top, y(4), 1.1 * f),
  };
}

// Sizes where plain rounding is not good enough.
const APP_SPECIAL = {
  // 2 px lines would leave 1 px gaps
  20: {
    pixel: true, board: [3, 1, 17, 20], paper: [4, 2, 16, 18], strip: [4, 17, 16, 18],
    lines: [[6, 6, 14, 7], [6, 9, 14, 10], [6, 12, 14, 13]], clip: [6, 0, 14, 3],
  },
  // Edges placed where the taskbar needs them (see taskbarFrame in make-icons.mjs)
  32: {
    pixel: true, board: [4, 2, 28, 32], paper: [7, 4, 25, 29], strip: [7, 27, 25, 29],
    lines: [[9, 10, 23, 12], [9, 15, 23, 17], [9, 20, 23, 22]], clip: [9, 0, 23, 5],
  },
};

const svgDoc = (size, defs, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><defs>${defs}</defs>${body}</svg>`;

/** App icon at `size` px. */
export function appSvg(size) {
  const c = clipboard(APP_SPECIAL[size] || clipboardSpec(size / 24, size / 2), 'a');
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
        board: [8, 8, 15, 16, 1], clip: [10, 7, 13, 10, 0],
        paper: [9, 9, 14, 14, 0], strip: [9, 13, 14, 15, 0], lines: [[10, 11, 13, 12]],
      },
    },
    20: {
      page: [3, 1, 15, 19, 1], fold: 5, sw: 1,
      lines: [[5, 6, 9, 7, P.heading], [5, 8, 10, 9], [5, 10, 8, 11]],
      badge: {
        board: [10, 9, 19, 20, 1], clip: [12, 8, 17, 11, 0.5],
        paper: [11, 10, 18, 18, 0.5], strip: [11, 17, 18, 19, 0.5], lines: [[12, 13, 17, 14], [12, 15, 17, 16]],
      },
    },
    24: {
      page: [3, 1, 18, 23, 1.5], fold: 6, sw: 1,
      lines: [[6, 7, 11, 9, P.heading], [6, 11, 12, 12], [6, 14, 11, 15]],
      badge: {
        board: [12, 11, 23, 24, 1.5], clip: [14, 10, 21, 13, 0.5],
        paper: [13, 12, 22, 22, 0.5], strip: [13, 21, 22, 23, 0.5], lines: [[14, 15, 21, 16], [14, 18, 21, 19]],
      },
    },
    32: {
      page: [5, 2, 25, 30, 2], fold: 8, sw: 1,
      lines: [[8, 9, 15, 11, P.heading], [8, 14, 18, 15], [8, 17, 16, 18], [8, 20, 14, 21]],
      badge: {
        board: [16, 14, 30, 31, 2], clip: [19, 12, 27, 17, 1],
        paper: [17, 15, 29, 28, 1], strip: [17, 27, 29, 30, 1], lines: [[19, 19, 27, 20], [19, 22, 27, 23], [19, 25, 27, 26]],
      },
    },
  },
  text: {
    16: {
      page: [2, 1, 13, 15, 1], fold: 4, sw: 1,
      lines: [[4, 5, 8, 6], [4, 7, 10, 8], [4, 9, 9, 10], [4, 11, 7, 12]],
      badge: {
        board: [9, 10, 15, 16, 1], clip: [10, 9, 14, 11, 0],
        paper: [10, 11, 14, 15, 0], strip: [10, 14, 14, 15, 0], lines: [[11, 12, 13, 13]],
      },
    },
    20: {
      page: [3, 1, 16, 19, 1], fold: 5, sw: 1,
      lines: [[5, 6, 10, 7], [5, 8, 12, 9], [5, 10, 11, 11], [5, 12, 9, 13], [5, 14, 8, 15]],
      badge: {
        board: [12, 11, 19, 20, 1], clip: [13, 10, 18, 13, 0.5],
        paper: [13, 12, 18, 18, 0.5], strip: [13, 17, 18, 19, 0.5], lines: [[14, 14, 17, 15], [14, 16, 17, 17]],
      },
    },
    24: {
      page: [3, 1, 19, 23, 1.5], fold: 6, sw: 1,
      lines: [[6, 8, 12, 9], [6, 11, 15, 12], [6, 14, 13, 15], [6, 17, 11, 18]],
      badge: {
        board: [14, 13, 22, 24, 1.5], clip: [15, 12, 21, 15, 0.5],
        paper: [15, 14, 21, 22, 0.5], strip: [15, 21, 21, 23, 0.5], lines: [[16, 17, 20, 18], [16, 19, 20, 20]],
      },
    },
    32: {
      page: [4, 2, 26, 30, 2], fold: 8, sw: 1,
      lines: [[8, 10, 16, 11], [8, 13, 20, 14], [8, 16, 18, 17], [8, 19, 15, 20], [8, 22, 13, 23]],
      badge: {
        board: [19, 17, 30, 31, 2], clip: [21, 16, 28, 20, 1],
        paper: [20, 18, 29, 28, 1], strip: [20, 27, 29, 30, 1], lines: [[22, 21, 27, 22], [22, 24, 27, 25]],
      },
    },
  },
};

// Badges of the 40/48/64 px documents (the page itself comes from DOC_MASTER; larger badges: clipboardSpec).
const DOC_BADGE = {
  carnet: {
    40: {
      board: [23, 19, 38, 38, 1.5], clip: [27, 17, 34, 22, 1],
      paper: [25, 21, 36, 35, 1], strip: [25, 34, 36, 36, 1], lines: [[27, 25, 34, 27], [27, 30, 34, 32]],
    },
    48: {
      board: [28, 23, 46, 46, 2], clip: [33, 21, 41, 26, 1],
      paper: [30, 25, 44, 42, 1], strip: [30, 41, 44, 44, 1], lines: [[32, 29, 42, 31], [32, 33, 42, 35], [32, 37, 42, 39]],
    },
    64: {
      board: [37, 31, 61, 62, 2.5], clip: [43, 29, 55, 35, 1.5],
      paper: [39, 34, 59, 58, 1.5], strip: [39, 56, 59, 60, 1.5],
      lines: [[42, 39, 56, 42], [42, 45, 56, 48], [42, 51, 56, 54]], lineR: 1,
    },
  },
  text: {
    40: {
      board: [27, 25, 38, 39, 1.5], clip: [30, 24, 35, 27, 0.5],
      paper: [28, 26, 37, 36, 0.5], strip: [28, 35, 37, 38, 0.5], lines: [[30, 28, 35, 30], [30, 32, 35, 34]],
    },
    48: {
      board: [33, 29, 46, 46, 1.5], clip: [36, 28, 43, 31, 1],
      paper: [35, 31, 44, 42, 1], strip: [35, 41, 44, 44, 1], lines: [[37, 33, 42, 35], [37, 37, 42, 39]],
    },
    64: {
      board: [43, 39, 61, 62, 2], clip: [48, 37, 56, 42, 1],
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

/** Document icon at `size` px. kind: 'carnet' | 'text'. */
export function docSvg(kind, size) {
  const small = DOC_SMALL[kind][size];
  if (small) {
    const gap = 1;
    const knockout = clipboardKnockout(small.badge, gap);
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

  // Badge: hand-tuned, or the app icon with its board (18 units wide, from y = 1 to 24) at the wanted place.
  let badge = DOC_BADGE[kind][size];
  if (!badge) {
    const width = Math.round((m.badge.width * f) / 2) * 2;
    const unit = width / 18;
    badge = clipboardSpec(unit, px(m.badge.right) - width / 2, px(m.badge.bottom) - Math.round(24 * unit));
  }
  const pg = page({
    page: box(m.page), fold: px(m.fold), flapR: m.fold * f * 0.12, sw, lines, lineR: lh / 2,
    knockout: clipboardKnockout(badge, Math.max(1, size / 40)), shadow: size >= 64 ? size / 128 : 0,
  }, 'p');
  const c = clipboard(badge, 'a');
  return svgDoc(size, pg.defs + c.defs, pg.body + c.body);
}
