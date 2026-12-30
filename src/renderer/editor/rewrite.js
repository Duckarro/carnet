// « Corriger » / « Reformuler »: the text of a document as the language model reads it, and its answer turned into the
// smallest changes of the document, so formatting, links and files stay in place. No DOM here (tested in Node).
//
// A piece is a run of text inside one paragraph: { from, to, text, parts }. Whatever must not change (links, files,
// inline code, web addresses) is shown to the model as ⟦1⟧, ⟦2⟧… `parts`: [{ text, from, to, fixed, hidden, marks }] (hidden: spoiler),
// `source`: the text as textBetween() reads it, to see later whether it has been edited.

const MAX_PIECE = 1800;   // characters of one piece
const MAX_REQUEST = 2200; // characters sent at once: enough context, and the progress keeps moving
const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"]+[^\s<>".,;:!?)\]'’»]/gi;
const LETTER = /\p{L}/u;

/** Pieces of [from, to]; half selected words are taken whole. keepHidden: a spoiler inside a sentence stays as it is
 * (rephrasing moves words around, hidden ones could end up in clear). */
export function collectPieces(doc, from, to, { keepHidden = false } = {}) {
  const out = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return !node.isAtom;
    if (node.type.spec.code) return false;
    const start = pos + 1;
    const units = [];
    const isHidden = (n) => n.marks.some((m) => m.type.name === 'spoiler');
    let clear = false;
    node.forEach((n) => { if (n.isText && !isHidden(n) && LETTER.test(n.text)) clear = true; });
    node.forEach((child, offset) => {
      const at = start + offset;
      if (!child.isText || child.marks.some((m) => m.type.name === 'code') || (keepHidden && clear && isHidden(child))) { units.push({ from: at, to: at + child.nodeSize, fixed: true, label: isHidden(child) ? '' : child.text ?? child.attrs.href ?? '' }); return; }
      const hidden = isHidden(child);
      let last = 0;
      for (const m of child.text.matchAll(URL_RE)) {
        if (m.index > last) units.push({ text: child.text.slice(last, m.index), from: at + last, to: at + m.index, hidden, marks: child.marks });
        units.push({ from: at + m.index, to: at + m.index + m[0].length, fixed: true, label: isHidden(child) ? '' : m[0] });
        last = m.index + m[0].length;
      }
      if (last < child.text.length) units.push({ text: child.text.slice(last), from: at + last, to: at + child.text.length, hidden, marks: child.marks });
    });
    const flat = node.textBetween(0, node.content.size, ' ', '\ufffc');
    let a = Math.max(0, from - start);
    let b = Math.min(node.content.size, to - start);
    // Chinese, Japanese and Thai don't separate words: the selection is taken as it is.
    const word = (i) => i >= 0 && i < flat.length && /[\p{L}\p{N}'’-]/u.test(flat[i]) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}ー]/u.test(flat[i]);
    // A link or a piece of code is taken whole or left out.
    const inside = (i) => units.find((u) => u.fixed && u.from - start < i && i < u.to - start);
    if (a < b) {
      while (word(a - 1) && word(a)) a -= 1;
      while (word(b - 1) && word(b)) b += 1;
    }
    while (a < b && /\s/.test(flat[a])) a += 1;
    while (b > a && /\s/.test(flat[b - 1])) b -= 1;
    if (a < b) {
      a = (inside(a)?.from ?? start + a) - start;
      b = (inside(b)?.to ?? start + b) - start;
    }
    const whole = (i, low) => { const u = inside(i); return !u ? i : (u.from - start > low ? u.from : u.to) - start; };
    for (const [x, y] of cuts(flat, a, b, whole)) {
      const piece = makePiece(units, start + x, start + y, flat.slice(x, y));
      if (LETTER.test(piece.parts.map((p) => (p.fixed ? '' : p.text)).join(''))) out.push(piece);
    }
    return false;
  });
  return out;
}

/** [a, b] cut at ends of sentences when it is long. whole(i, low): `i`, moved out of a link or of code. */
function cuts(text, a, b, whole) {
  const out = [];
  let x = a;
  while (b - x > MAX_PIECE) {
    const slice = text.slice(x, x + MAX_PIECE);
    let at = -1;
    for (const m of slice.matchAll(/[.!?…]["»”')]*\s+|[。！？][」』”）]*/g)) at = m.index + m[0].length;
    if (at < MAX_PIECE / 3) at = slice.lastIndexOf(' ') + 1;
    if (at < MAX_PIECE / 3) at = MAX_PIECE;
    at = Math.min(b, whole(x + at, x)) - x;
    let end = x + at;
    while (end > x && /\s/.test(text[end - 1])) end -= 1;
    out.push([x, end]);
    x += at;
  }
  if (b > x) out.push([x, b]);
  return out;
}

function makePiece(units, from, to, source) {
  const parts = [];
  let n = 0;
  for (const u of units) {
    const a = Math.max(from, u.from);
    const b = Math.min(to, u.to);
    if (a >= b) continue;
    if (u.fixed) { n += 1; parts.push({ text: `⟦${n}⟧`, from: u.from, to: u.to, fixed: true, label: u.label }); } else {
      parts.push({ text: u.text.slice(a - u.from, b - u.from), from: a, to: b, hidden: u.hidden, marks: u.marks });
    }
  }
  return { from, to, parts, text: parts.map((p) => p.text).join(''), source };
}

/** Pieces grouped in requests: [[piece, …], …], in order. */
export function makeRequests(pieces) {
  const out = [];
  let size = Infinity;
  for (const p of pieces) {
    if (size + p.text.length > MAX_REQUEST) { out.push([]); size = 0; }
    out.at(-1).push(p);
    size += p.text.length + 1;
  }
  return out;
}

/** True when a hidden word may have moved out of its spoiler: what would be hidden now no longer looks like it. */
export function hiddenMoved(piece, answer) {
  const hidden = piece.parts.filter((p) => p.hidden);
  if (!hidden.length) return false;
  const changes = changesFor(piece, answer);
  return hidden.some((p) => {
    let now = p.text;
    for (const c of changes.filter((x) => x.marks && x.from >= p.from && x.to <= p.to).reverse()) now = now.slice(0, c.from - p.from) + c.text + now.slice(c.to - p.from);
    return align(p.text.split(''), now.split(''), () => 1).length < 0.6 * Math.max(p.text.length, now.length);
  });
}

/** Applies one change: the new text has the formatting of the text it replaces. */
export function applyChange(tr, { from, to, text, marks }) {
  if (!text) tr.delete(from, to);
  else if (marks) tr.replaceWith(from, to, tr.doc.type.schema.text(text, marks));
  else tr.insertText(text, from, to);
}

export const requestText = (pieces) => pieces.map((p) => p.sent ?? p.text).join('\n');

/** The answer of a request cut back into one text per piece, or null when its lines are not the ones sent. */
export function splitAnswer(answer, pieces) {
  const text = String(answer).replace(/\r/g, '').trim();
  if (pieces.length === 1) return [text.replace(/\s*\n\s*/g, ' ')];
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.length === pieces.length ? lines : null;
}

/** False for an answer that lost a link, says something else than the text, or is far too short or long. */
export function acceptable(piece, answer, task) {
  if (!answer || /<\|?(?:channel|think|turn)|<unused/i.test(answer)) return false;
  if (task === 'translate') return answer.length <= piece.text.length * 7 + 60 && translated(piece, answer) !== null;
  const marks = (s) => (s.match(/⟦\d+⟧/g) || []).join();
  if (marks(piece.text) !== marks(answer)) return false;
  const n = piece.text.length;
  const [low, high] = task === 'correct' ? [0.6, 1.6] : [0.3, 2.5];
  return answer.length >= n * low - 15 && answer.length <= n * high + 25;
}

const TOKEN = /⟦\d+⟧|\p{L}[\p{L}\p{M}\p{N}]*(?:['’-](?=[\p{L}\p{N}])[\p{L}\p{M}\p{N}]+)*['’]?|\p{N}+|\s+|[^]/gu;
const FIXED = /^⟦\d+⟧$/;
/** Same key = same text for the reader: the model's curly quotes and special spaces are not corrections. */
const key = (s) => s.replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ');
const weight = (s) => (/^\s+$/.test(s) ? 1 : LETTER.test(s) || /\p{N}/u.test(s) ? 8 : 3);

/** Longest common subsequence of two lists of strings, the heavy ones first: [[i, j], …]. */
function align(a, b, heavy) {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const n = a.length - head - tail;
  const m = b.length - head - tail;
  const w = m + 1;
  const table = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      const skip = Math.max(table[(i + 1) * w + j], table[i * w + j + 1]);
      table[i * w + j] = a[head + i] === b[head + j] ? Math.max(skip, table[(i + 1) * w + j + 1] + heavy(b[head + j])) : skip;
    }
  }
  const pairs = [];
  for (let k = 0; k < head; k += 1) pairs.push([k, k]);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[head + i] === b[head + j] && table[i * w + j] === table[(i + 1) * w + j + 1] + heavy(b[head + j])) { pairs.push([head + i, head + j]); i += 1; j += 1; } else if (table[(i + 1) * w + j] >= table[i * w + j + 1]) i += 1; else j += 1;
  }
  for (let k = tail; k > 0; k -= 1) pairs.push([a.length - k, b.length - k]);
  return pairs;
}

/** Changes that turn `piece` into `answer`: [{ from, to, text, marks }], in document order (marks: none for an insertion). Each one stays inside one part, so
 * formatting never spreads to its neighbours, and hidden text stays hidden. */
export function changesFor(piece, answer) {
  const tokens = (s) => [...s.matchAll(TOKEN)].map((m) => ({ text: m[0], from: m.index, to: m.index + m[0].length }));
  const old = tokens(piece.text);
  const next = tokens(String(answer));
  const starts = [];
  let length = 0;
  for (const p of piece.parts) { starts.push(length); length += p.text.length; }
  const partAt = (i) => { let k = starts.length - 1; while (k > 0 && starts[k] > i) k -= 1; return k; };
  // Positions in the document: of the character `i`, and of the end of the character before `i`.
  const before = (i) => { const k = partAt(i); return piece.parts[k].from + (i - starts[k]); };
  const after = (i) => { if (!i) return piece.from; const k = partAt(i - 1); return piece.parts[k].fixed ? piece.parts[k].to : piece.parts[k].from + (i - starts[k]); };

  // Links, files and code are fixed points: the text between two of them is compared apart.
  const cutAt = (list) => { const out = [[]]; for (const o of list) if (FIXED.test(o.text)) out.push([]); else out.at(-1).push(o); return out; };
  const oldParts = cutAt(old);
  const newParts = cutAt(next);
  if (oldParts.length !== newParts.length) return [];
  const edges = [0, ...old.filter((o) => FIXED.test(o.text)).map((o) => o.to)];
  const raw = []; // { a, b, text }: characters a…b of piece.text
  oldParts.forEach((os, k) => {
    const ns = newParts[k];
    const pairs = align(os.map((o) => key(o.text)), ns.map((o) => key(o.text)), weight);
    let i = 0;
    let j = 0;
    let at = edges[k];
    for (const [x, y] of [...pairs, [os.length, ns.length]]) {
      if (x > i || y > j) raw.push({ a: at, b: x > i ? os[x - 1].to : at, text: ns.slice(j, y).map((o) => o.text).join('') });
      if (x < os.length) at = os[x].to;
      i = x + 1; j = y + 1;
    }
  });

  // Changes separated by a single space become one: « les chat » → « le chat noir » reads better whole.
  const joined = [];
  for (const c of raw) {
    const last = joined.at(-1);
    const gap = last ? piece.text.slice(last.b, c.a) : '';
    if (gap && /^\s+$/.test(gap) && last.text && c.text && last.b > last.a && c.b > c.a && partAt(last.a) === partAt(c.b - 1)) {
      last.text += gap + c.text;
      last.b = c.b;
    } else joined.push({ ...c });
  }

  const curly = /[’]/.test(piece.text); // same quotes as the text around
  const out = [];
  for (const c of joined) {
    const text = curly ? c.text.replace(/'/g, '’') : c.text.replace(/[‘’]/g, "'");
    if (c.a === c.b || partAt(c.a) === partAt(c.b - 1)) { out.push({ from: c.a === c.b ? after(c.a) : before(c.a), to: after(c.b), text, marks: c.a === c.b ? null : piece.parts[partAt(c.a)].marks }); continue; }
    out.push(...spread(c, text));
  }
  return out;

  /** A change over several parts: the new text is shared between them, letter by letter. */
  function spread(c, text) {
    const source = piece.text.slice(c.a, c.b);
    const pairs = align(source.split('').map(key), text.split('').map(key), () => 1);
    const inWord = (s, i) => i > 0 && i < s.length && /[\p{L}\p{N}'’-]/u.test(s[i - 1]) && /[\p{L}\p{N}'’-]/u.test(s[i]);
    const list = [];
    let a = c.a;
    let x = 0;
    for (let k = partAt(c.a); k <= partAt(c.b - 1); k += 1) {
      const b = Math.min(c.b, starts[k] + piece.parts[k].text.length);
      let y = text.length;
      if (b < c.b) {
        const at = b - c.a;
        let low = x;
        let high = text.length;
        for (const [i, j] of pairs) { if (i < at) low = Math.max(low, j + 1); else { high = Math.max(low, j); break; } }
        const hidden = piece.parts[k].hidden; // when in doubt, more text is hidden rather than less
        y = hidden ? high : low;
        if (!inWord(source, at)) {
          // Between two words: the new text is not cut inside one either.
          const step = hidden ? 1 : -1;
          let z = y;
          while (inWord(text, z)) z += step;
          y = Math.max(x, z);
        }
        if (/[\uDC00-\uDFFF]/.test(text[y] || '')) y += 1; // never through an emoji
      }
      const part = text.slice(x, y);
      if (part !== piece.text.slice(a, b)) list.push({ from: before(a), to: after(b), text: part, marks: piece.parts[k].marks });
      a = b; x = y;
    }
    return list;
  }
}

// ---- « Traduire »: the whole piece is replaced. Words move and none is left to compare, so the model is shown where the
// formatting is, as numbered tags: « le <1>chat</1> noir » → « the black <1>cat</1> ».

const sameMarks = (a, b) => a.length === b.length && a.every((m, i) => m.eq(b[i]));
const clearText = (p) => !p.fixed;
/** « ⟦1 npm start⟧ »: knowing what a mark stands for helps to choose the words around it. */
const named = (p) => {
  const label = p.label.replace(/^[a-z]+:\/\/+(?:www\.)?/i, '').replace(/[?#].*$/, '').split(/[\\/]/).filter(Boolean);
  const name = (/^[a-z]+:\/\//i.test(p.label) ? label[0] : label.at(-1) || '')?.replace(/[⟦⟧<>\s]+/g, ' ').trim().slice(0, 40) || '';
  return name ? p.text.replace('⟧', ` ${name}⟧`) : p.text;
};

/** Text to translate, with its tags, in piece.sent. plain: without them (they were lost). False when it can't be sent. */
export function prepareTranslation(piece, { plain = false } = {}) {
  const parts = piece.parts.filter(clearText);
  // The formatting of most of the text needs no tag.
  const groups = [];
  for (const p of parts) {
    const g = groups.find((x) => sameMarks(x.marks, p.marks));
    if (g) g.size += p.text.length; else groups.push({ marks: p.marks, size: p.text.length });
  }
  piece.base = groups.reduce((a, b) => (b.size > a.size ? b : a)).marks;
  piece.tags = [];
  // Tags written in the text itself: ours have the next numbers.
  piece.first = Math.max(0, ...[...piece.text.matchAll(/<\/?(\d{1,4})>/g)].map((m) => Number(m[1])));
  if (plain) {
    // Never at the price of a spoiler: hidden words would come out in clear.
    if (parts.some((p) => p.hidden) && parts.some((p) => !p.hidden)) return false;
    piece.sent = piece.parts.map((p) => (p.fixed ? named(p) : p.text)).join('');
    return true;
  }
  piece.sent = piece.parts.map((p) => {
    if (p.fixed) return named(p);
    if (sameMarks(p.marks, piece.base) || !p.text.trim()) return p.text;
    piece.tags.push(p.marks);
    const [, lead, words, tail] = /^(\s*)([^]*?)(\s*)$/.exec(p.text);
    const n = piece.first + piece.tags.length;
    return `${lead}<${n}>${words}</${n}>${tail}`;
  }).join('');
  return true;
}

/** The answer as [{ text, marks } | { from, to } (link, file or code of the document)], or null when a mark or a tag was
 * lost, repeated or crossed. */
export function translated(piece, answer) {
  const fixed = piece.parts.filter((p) => p.fixed);
  const out = [];
  const seen = new Set();
  let open = 0;
  let last = 0;
  let filled = 0; // out.length when the tag was opened
  const text = (s) => { if (s) out.push({ text: s, marks: open ? piece.tags[open - 1] : piece.base }); };
  const mark = piece.tags.length ? /⟦(\d+)(?: [^⟧]*)?⟧|<(\/?)(\d{1,5})>/g : /⟦(\d+)(?: [^⟧]*)?⟧/g;
  for (const m of answer.matchAll(mark)) {
    const tag = Number(m[3]) - piece.first;
    if (m[3] && !piece.tags[tag - 1]) {
      if (tag > 0) return null;
      continue; // written in the text
    }
    text(answer.slice(last, m.index));
    last = m.index + m[0].length;
    const id = m[1] ? `⟦${m[1]}` : m[0];
    if (seen.has(id)) return null;
    seen.add(id);
    if (m[1]) {
      const p = fixed[m[1] - 1];
      if (!p) return null;
      out.push({ from: p.from, to: p.to });
    } else if (m[2]) {
      if (open !== tag || out.length === filled) return null;
      open = 0;
    } else {
      if (open) return null;
      open = tag;
      filled = out.length;
    }
  }
  text(answer.slice(last));
  return open || seen.size !== fixed.length + 2 * piece.tags.length ? null : out;
}
