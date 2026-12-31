// The user's own icons: the setting `customIcons` links an icon name (ui/icons.js) to an SVG or PNG file. The file is
// read again whenever it is saved (src/main/icons.js watches it) and every icon on screen is redrawn in place.
//
// A PNG is first turned into an SVG with one square per pixel (pngIcon.js).
// An SVG is never inserted as it is: svgToIcon() rebuilds it from the few drawing elements below, with the
// colors each shape really has (attributes, style="", <style> classes). White, black and grey follow the text
// color, like the icons of Carnet; any other color becomes the accent color in menus and in the settings.
import { bridge } from '../bridge.js';
import { ICON_NAMES, drawingOfSlot, setCustomIcons, splitSubpaths, ID_SLOT, iconOfSlot, slotKey } from '../ui/icons.js';
import { getSettings, setSetting, onSettingsChange } from './settings.js';
import { basename } from './util.js';
import { pngToSvg } from './pngIcon.js';

const NS = 'http://www.w3.org/2000/svg';
const GEOMETRY = {
  path: ['d'], rect: ['x', 'y', 'width', 'height', 'rx', 'ry'], circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'], line: ['x1', 'y1', 'x2', 'y2'], polyline: ['points'], polygon: ['points'],
};
const GROUPS = new Set(['g', 'a', 'switch', 'symbol', 'svg', 'use']);
const CLIPS = {
  clipPath: ['clipPathUnits'],
  mask: ['maskUnits', 'maskContentUnits', 'x', 'y', 'width', 'height'],
};
const COPIED = ['class', 'transform', 'clip-path', 'mask', 'fill', 'fill-opacity', 'fill-rule', 'clip-rule',
  'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray',
  'stroke-dashoffset', 'opacity', 'display', 'visibility', 'shape-rendering', 'color', 'vector-effect'];
const MAX_ELEMENTS = 20000; // a 128 × 128 pixel drawing with one square per pixel
const MAX_DEPTH = 60;
const COLORFUL = 40; // gap between the strongest and the weakest channel from which a color is not a grey
const PX = { mm: 96 / 25.4, cm: 96 / 2.54, in: 96, pt: 4 / 3, pc: 16 };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
/** A value that can't load a file (an address in the drawing itself, url(#…), is fine). A drawing never needs an escape. */
const harmless = (v) => !/[\\@]|url\(\s*(?!["']?#)|(?:image|image-set|src|cross-fade|element|paint)\(/i.test(v);
const STYLED = [...COPIED.filter((n) => n !== 'class'), 'mask-image', 'mask-type', 'transform-origin', 'transform-box',
  'd', 'x', 'y', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height'];

/** The drawing properties of a style, as text. The browser has parsed it: nothing is hidden in comments or escapes. */
function safeDeclarations(style) {
  let out = '';
  for (const name of [...STYLED, ...[...style].filter((n) => /^--[\w-]+$/.test(n))]) {
    const value = style.getPropertyValue(name);
    if (value && harmless(value)) out += `${name}: ${value}${style.getPropertyPriority(name) ? ' !important' : ''}; `;
  }
  return out;
}
/** A <style> with its plain rules only. A sheet made this way loads nothing and ignores @import. */
function safeSheet(text) {
  const sheet = new CSSStyleSheet();
  try { sheet.replaceSync(text); } catch { return ''; }
  const write = (rules) => [...rules].map((r) => {
    if (r instanceof CSSMediaRule) return matchMedia(r.media.mediaText).matches ? write(r.cssRules) : '';
    return r instanceof CSSStyleRule ? `${r.selectorText} { ${safeDeclarations(r.style)}}\n` : '';
  }).join('');
  return write(sheet.cssRules);
}
function safeInline(text) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync('a {}');
  sheet.cssRules[0].style.cssText = text;
  return safeDeclarations(sheet.cssRules[0].style);
}
const refOf = (s) => /url\(\s*["']?#([^"')]+)["']?\s*\)/.exec(String(s || ''))?.[1] || null;
const tooBig = () => new Error('too many elements');

const length = (el, name) => {
  const m = /^\s*([-+.\deE]+?)\s*(mm|cm|in|pt|pc|px)?\s*$/.exec(el.getAttribute(name) || '');
  return m ? (Number(m[1]) || 0) * (PX[m[2]] || 1) : 0;
};
function readViewBox(el) {
  const box = (el.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  return box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0 ? box : null;
}
function viewBoxOf(root) {
  const w = length(root, 'width'); const h = length(root, 'height');
  return readViewBox(root) || (w > 0 && h > 0 ? [0, 0, w, h] : [0, 0, 24, 24]);
}

/**
 * Copy of an SVG tree holding only drawing elements and drawing attributes: safe to put in the page.
 * A <use> becomes a group holding a copy of its target (never a real <use>: the browser would expand them without
 * limit). Throws when the drawing has more than MAX_ELEMENTS elements.
 */
function safeCopy(original, viewBox) {
  let left = MAX_ELEMENTS;
  const ids = new Map();
  for (const el of original.querySelectorAll('[id]')) if (!ids.has(el.id)) ids.set(el.id, el);

  const make = (tag, source, names) => {
    if ((left -= 1) < 0) throw tooBig();
    const el = document.createElementNS(NS, tag);
    for (const name of names) {
      const value = source.getAttribute(name);
      if (value !== null && (name === 'class' || harmless(value))) el.setAttribute(name, value);
    }
    if (source.hasAttribute('style')) el.setAttribute('style', safeInline(source.getAttribute('style')));
    return el;
  };
  const moved = (parent, transform) => {
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('transform', transform);
    return parent.appendChild(g);
  };

  function copy(source, depth, parents) {
    const tag = source.localName;
    if (depth > MAX_DEPTH) return null;
    if (tag === 'style') {
      const style = document.createElementNS(NS, 'style');
      style.textContent = safeSheet(source.textContent);
      return style;
    }
    if (GEOMETRY[tag]) return make(tag, source, [...COPIED, ...GEOMETRY[tag]]);
    if (!GROUPS.has(tag) && !CLIPS[tag] && tag !== 'defs') return null;
    const el = make(GROUPS.has(tag) ? 'g' : tag, source, [...COPIED, ...(CLIPS[tag] || [])]);
    if (CLIPS[tag] && source.id) el.id = source.id;
    if (tag === 'symbol') el.setAttribute('data-symbol', '');
    let into = el;
    let children = source.children;
    const x = length(source, 'x'); const y = length(source, 'y');
    if (tag === 'use') {
      const target = ids.get((source.getAttribute('href') ?? source.getAttribute('xlink:href') ?? '').replace(/^#/, ''));
      if (!target || parents.includes(target)) return null;
      if (x || y) into = moved(el, `translate(${x} ${y})`);
      parents = [...parents, target];
      children = target.localName === 'symbol' ? target.children : [target];
    } else if (tag === 'svg' && source !== original) { // a drawing inside the drawing
      const box = readViewBox(source);
      const w = length(source, 'width') || viewBox[2]; const h = length(source, 'height') || viewBox[3];
      const k = box ? Math.min(w / box[2], h / box[3]) : 1;
      into = moved(el, box ? `translate(${x + (w - box[2] * k) / 2} ${y + (h - box[3] * k) / 2}) scale(${k}) translate(${-box[0]} ${-box[1]})`
        : `translate(${x} ${y})`);
    }
    for (const child of children) {
      const c = copy(child, depth + 1, parents);
      if (c) into.appendChild(c);
    }
    return el;
  }

  const root = document.createElementNS(NS, 'svg');
  root.appendChild(copy(original, 0, []));
  return root;
}

/** Computed paint → null (nothing drawn) | { colorful, css, alpha } */
function paint(value, opacity) {
  if (!value || value === 'none') return null;
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?/.exec(value);
  const alpha = Number(opacity) * (m?.[4] === undefined ? 1 : Number(m[4]));
  if (!(alpha > 0)) return null;
  if (!m) return { colorful: false, css: '#fff', alpha }; // gradient, pattern…
  const rgb = [m[1], m[2], m[3]].map(Number);
  return { colorful: Math.max(...rgb) - Math.min(...rgb) >= COLORFUL, css: `rgb(${rgb.join(',')})`, alpha };
}

function transformOf(el, st) {
  if (el.hasAttribute('transform')) return el.getAttribute('transform');
  const css = st.transform && st.transform !== 'none' ? st.transform : el.style.transform; // (not computed for a hidden element)
  if (!css || css === 'none') return '';
  try { const m = new DOMMatrix(css); return m.is2D ? `matrix(${[m.a, m.b, m.c, m.d, m.e, m.f].join(' ')})` : ''; } catch { return ''; }
}

/**
 * The highlighter drawn as one plain path: when its last part is a flat line at the bottom, that line is the one
 * showing the last highlight color in the toolbar (like the highlighter of Carnet). Otherwise returned as it is.
 */
function splitBar(inner, vb) {
  const m = /^<path d="([^"]+)"( fill-rule="evenodd")?\/>$/.exec(inner);
  const parts = m && splitSubpaths(m[1]);
  if (!parts || parts.length < 2) return inner;
  const svg = document.createElementNS(NS, 'svg');
  svg.style.cssText = 'position: absolute; width: 0; height: 0; visibility: hidden';
  document.body.appendChild(svg);
  try {
    const box = (d) => { const p = svg.appendChild(document.createElementNS(NS, 'path')); p.setAttribute('d', d); return p.getBBox(); };
    const all = box(m[1]); const bar = box(parts[parts.length - 1]);
    const flat = bar.height > 0 && bar.width >= bar.height * 3;
    if (!flat || bar.y + bar.height < all.y + all.height - vb[3] / 20 || bar.y < all.y + all.height / 2) return inner;
  } finally {
    svg.remove();
  }
  const rule = m[2] || '';
  return `<path d="${parts.slice(0, -1).join('')}"${rule}/>`
    + `<path d="${parts[parts.length - 1]}"${rule} class="ico-accent ico-bar" style="stroke-width: ${vb[2] / 40}"/>`;
}

/** SVG text → { viewBox, inner } for ui/icons.js, or null when there is nothing to draw in it. Throws when it is too big. */
export function svgToIcon(text, name = '') {
  let source = String(text ?? '').replace(/^\uFEFF/, '');
  if (!/<svg\s[^>]*?xmlns\s*=/i.test(source)) source = source.replace(/<svg(?=[\s/>])/i, `<svg xmlns="${NS}"`);
  if (!/\sxmlns:xlink\s*=/i.test(source)) source = source.replace(/<((?:\w+:)?svg)(?=[\s/>])/i, '<$1 xmlns:xlink="http://www.w3.org/1999/xlink"');
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
  const original = doc.documentElement;
  if (!original || original.localName !== 'svg' || doc.querySelector('parsererror')) return null;
  const vb = viewBoxOf(original);
  const root = safeCopy(original, vb);

  const host = document.createElement('div');
  host.style.cssText = 'all: initial; display: none';
  host.attachShadow({ mode: 'open' }).appendChild(root);
  document.body.appendChild(host);
  try {
    let left = MAX_ELEMENTS * 2;
    let neutral = 0;
    let colorful = 0;
    let shapes = 0;
    const clips = new Map(); // id → { id, markup } of a <clipPath> / <mask> in use
    const targets = new Map([...root.querySelectorAll('clipPath[id], mask[id]')].reverse().map((el) => [el.id, el]));

    /** clip-path="" and mask="" of an element, whose targets are written on the way. */
    const clip = (el, st) => {
      let out = '';
      for (const prop of ['clip-path', 'mask']) {
        const id = refOf(el.getAttribute(prop)) || refOf(st.getPropertyValue(prop === 'mask' ? 'mask-image' : prop));
        const target = id && targets.get(id);
        if (!target) continue;
        if (!clips.has(id)) {
          const made = { id: `${ID_SLOT}${clips.size}`, markup: '' };
          clips.set(id, made);
          const tag = target.localName;
          const tst = getComputedStyle(target);
          const attrs = CLIPS[tag].map((n) => (target.hasAttribute(n) ? ` ${n}="${esc(target.getAttribute(n))}"` : '')).join('');
          const moved = transformOf(target, tst);
          const type = tag === 'mask' && tst.maskType === 'alpha' ? ' style="mask-type: alpha"' : '';
          const inner = [...target.children].map((c) => write(c, tag, '')).join('');
          made.markup = `<${tag} id="${made.id}"${attrs}${moved ? ` transform="${esc(moved)}"` : ''}${type}${clip(target, tst)}>${inner}</${tag}>`;
        }
        out += ` ${prop}="url(#${clips.get(id).id})"`;
      }
      return out;
    };

    /** inClip: null | 'clipPath' | 'mask'. above: transforms of the parents, in a clipPath only (it can't hold groups). */
    function write(el, inClip, above) {
      const tag = el.localName;
      if ((left -= 1) < 0) throw tooBig();
      const st = getComputedStyle(el);
      if (st.display === 'none') return '';
      const flat = inClip === 'clipPath';
      const transform = [above, transformOf(el, st)].filter(Boolean).join(' ');
      if (tag === 'g') {
        if (el.hasAttribute('data-symbol')) return '';
        const inner = [...el.children].map((c) => write(c, inClip, flat ? transform : '')).join('');
        if (flat || !inner) return inner;
        const own = `${transform ? ` transform="${esc(transform)}"` : ''}${Number(st.opacity) < 1 ? ` opacity="${Number(st.opacity)}"` : ''}${clip(el, st)}`;
        return own ? `<g${own}>${inner}</g>` : inner;
      }
      if (!GEOMETRY[tag] || st.visibility !== 'visible') return '';
      let look = transform ? ` transform="${esc(transform)}"` : '';
      if (flat) {
        if (st.clipRule === 'evenodd') look += ' clip-rule="evenodd"';
      } else {
        const fill = tag === 'line' ? null : paint(st.fill, st.fillOpacity);
        const stroke = parseFloat(st.strokeWidth) > 0 ? paint(st.stroke, st.strokeOpacity) : null;
        if (!fill && !stroke) return '';
        const own = inClip === 'mask'; // a mask works with the brightness of its shapes: they keep their colors
        if (Number(st.opacity) < 1) look += ` opacity="${Number(st.opacity)}"`;
        if (!fill) look += ' fill="none"';
        else if (own) look += ` fill="${fill.css}"`;
        if (fill && fill.alpha < 1) look += ` fill-opacity="${fill.alpha}"`;
        if (fill && st.fillRule === 'evenodd') look += ' fill-rule="evenodd"';
        if (stroke) {
          look += ` stroke="${own ? stroke.css : 'currentColor'}" stroke-width="${parseFloat(st.strokeWidth)}"`;
          if (stroke.alpha < 1) look += ` stroke-opacity="${stroke.alpha}"`;
          if (st.strokeLinecap !== 'butt') look += ` stroke-linecap="${esc(st.strokeLinecap)}"`;
          if (st.strokeLinejoin !== 'miter') look += ` stroke-linejoin="${esc(st.strokeLinejoin)}"`;
          if (Number(st.strokeMiterlimit) !== 4) look += ` stroke-miterlimit="${Number(st.strokeMiterlimit) || 4}"`;
          if (st.strokeDasharray !== 'none') look += ` stroke-dasharray="${esc(st.strokeDasharray.replace(/px/g, ''))}"`;
          if (parseFloat(st.strokeDashoffset)) look += ` stroke-dashoffset="${parseFloat(st.strokeDashoffset)}"`;
          if (st.vectorEffect === 'non-scaling-stroke') look += ' vector-effect="non-scaling-stroke"';
        }
        if (st.shapeRendering !== 'auto') look += ` shape-rendering="${esc(st.shapeRendering)}"`;
        if (!own) {
          shapes += 1;
          const bar = name === 'highlight'; // its colored part shows the last highlight color in the toolbar
          const marks = [fill?.colorful && `ico-accent${bar ? ' ico-bar' : ''}`, stroke?.colorful && `ico-accent-stroke${bar ? ' ico-bar-stroke' : ''}`].filter(Boolean);
          if (marks.length) {
            colorful += 1;
            look += ` class="${marks.join(' ')}"`;
            if (bar) look += ` style="stroke-width: ${stroke ? parseFloat(st.strokeWidth) : vb[2] / 40}"`;
          } else neutral += 1;
        }
      }
      const geometry = GEOMETRY[tag].map((n) => (el.hasAttribute(n) ? ` ${n}="${esc(el.getAttribute(n))}"` : '')).join('');
      return `<${tag}${geometry}${look}${clip(el, st)}/>`;
    }

    // A plain rectangle behind the whole drawing is the background of the page it was drawn on, not a part of the icon.
    const drawn = [...root.querySelectorAll(Object.keys(GEOMETRY).join(','))].filter((e) => !e.closest('defs, clipPath, mask, [data-symbol]'));
    const first = drawn[0];
    if (drawn.length > 1 && first.localName === 'rect' && !first.closest('[transform], [clip-path], [mask]')) {
      const size = (n, full) => (/^\s*100%\s*$/.test(first.getAttribute(n) || '') ? full : length(first, n));
      const st = getComputedStyle(first);
      const covers = size('x') <= vb[0] && size('y') <= vb[1]
        && size('x') + size('width', vb[2]) >= vb[0] + vb[2] && size('y') + size('height', vb[3]) >= vb[1] + vb[3];
      if (covers && !length(first, 'rx') && !length(first, 'ry') && st.stroke === 'none' && transformOf(first, st) === '') first.remove();
    }

    let inner = [...root.children].map((c) => write(c, null, '')).join('');
    if (!shapes) return null;
    // Drawn in one color: nothing stands out.
    if (!neutral) inner = inner.replace(/ class="ico-accent[^"]*"(?: style="stroke-width: [^"]*")?/g, '');
    if (name === 'highlight' && !colorful) inner = splitBar(inner, vb);
    const defs = [...clips.values()].map((c) => c.markup).join('');
    return { viewBox: vb.join(' '), inner: (defs ? `<defs>${defs}</defs>` : '') + inner };
  } finally {
    host.remove();
  }
}

// ---- links between icons and files ------------------------------------------------------------------

// Each icon has two slots, one per drawing: "save" (24 px) and "save@16" (16 px). See slotKey() in ui/icons.js.
let states = new Map(); // slot → { path, status: 'ok' | 'missing' | 'invalid' }
let shown = new Map();  // slot → { path, icon }
let turn = 0;
const listeners = new Set();

/** The saved links, without anything that is not one. */
export function customIconLinks() {
  const saved = getSettings().customIcons;
  const out = {};
  if (saved && typeof saved === 'object') {
    for (const name of ICON_NAMES) {
      for (const slot of [slotKey(name, false), slotKey(name, true)]) if (typeof saved[slot] === 'string' && saved[slot]) out[slot] = saved[slot];
    }
  }
  return out;
}

export function customIconState(slot) { return states.get(slot) || null; }

/** cb() after the icons changed (link added or removed, file saved, deleted…). */
export function onCustomIcons(cb) { listeners.add(cb); return () => listeners.delete(cb); }

async function reload() {
  const mine = ++turn;
  const links = Object.entries(customIconLinks());
  const paths = [...new Set(links.map(([, p]) => p))];
  let files = [];
  // Also called without any link: the files are no longer followed.
  try { files = await bridge.loadIcons?.(paths) || []; } catch (err) { console.warn('icons not loaded', err); }
  if (mine !== turn) return;
  const read = new Map(paths.map((p, i) => [p, files[i] || { error: 'missing' }]));
  for (const [path, file] of read) {
    if (!file.png) continue;
    file.svg = await convertPng(path, file.png); // one at a time: a decoded picture takes memory
    if (mine !== turn) return;
  }
  for (const path of converted.keys()) if (!read.has(path)) converted.delete(path);
  const nextStates = new Map();
  const nextShown = new Map();
  for (const [name, path] of links) {
    const file = read.get(path);
    let icon = null;
    if (typeof file.svg === 'string') { try { icon = svgToIcon(file.svg, iconOfSlot(name)); } catch (err) { console.warn('icon', path, err); } }
    nextStates.set(name, { path, status: icon ? 'ok' : file.error === 'missing' ? 'missing' : 'invalid' });
    // A file caught while its editor is writing it: its last good version stays.
    if (!icon && file.error !== 'missing' && shown.get(name)?.path === path) icon = shown.get(name).icon;
    if (icon) nextShown.set(name, { path, icon });
  }
  states = nextStates;
  shown = nextShown;
  setCustomIcons(new Map([...shown].map(([name, s]) => [name, s.icon])));
  listeners.forEach((cb) => { try { cb(); } catch (err) { console.error(err); } });
}

export function initCustomIcons() {
  onSettingsChange((_s, changed) => { if ('customIcons' in changed) reload(); });
  bridge.onIconsChanged?.(reload);
  return Object.keys(customIconLinks()).length ? reload() : Promise.resolve();
}

/** links: { slot: path | null } (null: back to the icon of Carnet) */
export function linkIcons(links) {
  const next = { ...customIconLinks(), ...links };
  for (const [name, path] of Object.entries(next)) if (!path) delete next[name];
  setSetting('customIcons', next);
}

export function unlinkAllIcons() { setSetting('customIcons', {}); }

const converted = new Map(); // path of a PNG → { bytes, svg }: only the file that changed is converted again

async function convertPng(path, bytes) {
  const known = converted.get(path);
  if (known && known.bytes.length === bytes.length && known.bytes.every((v, i) => v === bytes[i])) return known.svg;
  let svg;
  try { svg = await pngToSvg(bytes); } catch (err) { console.warn('icon', path, err); }
  converted.set(path, { bytes, svg });
  return svg;
}

// ---- taking an icon out of Carnet ---------------------------------------------------------------------

/** The drawing of a slot as a file of its own: { svg, png }, white with the accent part in red, on a transparent background. */
export async function exportIcon(slot) {
  const size = slot.endsWith('@16') ? 16 : 24;
  const { viewBox, body } = drawingOfSlot(slot);
  const doc = new DOMParser().parseFromString(`<svg xmlns="${NS}" width="${size}" height="${size}" viewBox="${viewBox}" fill="#fff">${body}</svg>`, 'image/svg+xml');
  doc.querySelectorAll('.ico-mono').forEach((el) => el.remove()); // the version in one color
  for (const el of doc.querySelectorAll('*')) {
    if (el.getAttribute('stroke') === 'currentColor') el.setAttribute('stroke', el.classList.contains('ico-accent-stroke') ? '#f00' : '#fff');
    if (el.classList.contains('ico-accent')) el.setAttribute('fill', '#f00');
    if (el.classList.contains('ico-duo')) el.removeAttribute('display');
    if (el.classList.contains('ico-bar')) el.removeAttribute('style');
    el.removeAttribute('class');
  }
  const svg = `${new XMLSerializer().serializeToString(doc)}\n`;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  canvas.getContext('2d').drawImage(img, 0, 0, size, size);
  const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/png'); });
  return { svg, png: new Uint8Array(await blob.arrayBuffer()) };
}

// ---- finding an icon from a file name ---------------------------------------------------------------

/** "newTab" / "Tab New.svg" / "tab-new" → "new tab": the words, in alphabetical order. */
const words = (s) => String(s).replace(/\.(svg|png)$/i, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([a-z])(\d)/gi, '$1 $2').toLowerCase()
  .split(/[^a-z0-9]+/).filter(Boolean).sort().join(' ');

const ALIASES = {
  bars: 'lists', eyeSlash: 'spoiler', highlighterLine: 'highlight', highlighter: 'highlight', highlighterSlash: 'highlightOff',
  highlightSlash: 'highlightOff', strikethrough: 'strike', squareCode: 'codeBlock', textDecrease: 'subtext', header1: 'h1',
  header2: 'h2', header3: 'h3', quoteRight: 'quote', formatListBulleted: 'bulletList', formatListNumbered: 'orderedList',
  formatListCheck: 'checkList', dash: 'divider', formatClear: 'clearFormat', wrapText: 'wordWrap', plus: 'insert add',
  libraryAdd: 'dictionaryAdd', paperclip: 'attachFile', fileOpen: 'open', squareUpRight: 'openExternal', server: 'network',
  gear: 'settings', x: 'close dismiss', largeX: 'closeLarge', arrowLeft: 'back', findNext: 'arrowDown', findPrevious: 'arrowUp',
  magnifyingGlass: 'search zoom', findReplace: 'replace', copyAsMarkdown: 'copyMarkdown',
  pasteAsMarkdown: 'pasteMarkdown', textEdit: 'edit', rotateRight: 'refresh', windowRight: 'outline', windowBottom: 'statusBar',
  diamondExclamation: 'warning askRich', triangleExclamation: 'warning', circleExclamation: 'askRich', regularExpression: 'regex', matchCase: 'caseSensitive', matchWord: 'wholeWord',
  fileExport: 'exportFile', tab: 'newTab', tags: 'markdown', paintRoller: 'theme', brush: 'theme', squareUp: 'restoreSession',
};
let index = null;

/**
 * True when a file is the 16 px version of an icon: it is in a folder named "16", its name ends with 16 ("Save 16.svg"),
 * or it is drawn on a grid of about 16 px.
 */
export function isSmallDrawing(path, text) {
  const told = /[\\/](16|24)(?:x\1)?(?: ?px)?[\\/][^\\/]*$/i.exec(path) || SIZE_SUFFIX.exec(path);
  if (told) return told[1] === '16';
  const tag = /<(?:\w+:)?svg\b[^>]*>/i.exec(text)?.[0] || '';
  const box = /\sviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)/i.exec(tag);
  const size = /\swidth\s*=\s*["']\s*([\d.]+)\s*(mm|cm|in|pt|pc)?/i.exec(tag);
  // A drawing measured in mm, in, pt…: its real size, not the one of its viewBox.
  const width = size?.[2] ? size[1] * PX[size[2].toLowerCase()] : Number(box ? box[1] : size?.[1]);
  return width > 0 && width < 20;
}
const SIZE_SUFFIX = /[ _@(-]*(16|24)(?:x\1)?(?: ?px)?\)?\.(?:svg|png)$/i;

/** Icons a file is meant for, from its name: { names ([] when none is recognised), exact: it is the very name of the icon }. */
export function iconsForFile(path) {
  if (!index) {
    index = new Map(ICON_NAMES.map((n) => [words(n), { names: [n], exact: true }]));
    for (const [alias, names] of Object.entries(ALIASES)) index.set(words(alias), { names: names.split(' ').filter((n) => ICON_NAMES.includes(n)), exact: false });
  }
  const name = basename(path);
  return index.get(words(name)) || index.get(words(name.replace(SIZE_SUFFIX, ''))) || { names: [], exact: false };
}
