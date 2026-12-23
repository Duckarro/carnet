// "Big code" block: Code card with header (language picker, line count, copy button),
// line-number gutter, syntax highlighting (lowlight / highlight.js) and automatic language detection.
// Node name stays `codeBlock`, attr `language` (string|null, null = auto-detect).
import { mergeAttributes, textblockTypeInputRule } from '@tiptap/core';
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight';
import { Plugin, PluginKey, Selection, TextSelection, NodeSelection } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import { CellSelection } from '@tiptap/pm/tables';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { createLowlight, common } from 'lowlight';
import hljsCore from 'highlight.js/lib/core';

import powershell from 'highlight.js/lib/languages/powershell';
import dos from 'highlight.js/lib/languages/dos';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import cmake from 'highlight.js/lib/languages/cmake';
import nginx from 'highlight.js/lib/languages/nginx';
import apache from 'highlight.js/lib/languages/apache';
import autohotkey from 'highlight.js/lib/languages/autohotkey';
import autoit from 'highlight.js/lib/languages/autoit';
import latex from 'highlight.js/lib/languages/latex';
import matlab from 'highlight.js/lib/languages/matlab';
import haskell from 'highlight.js/lib/languages/haskell';
import elixir from 'highlight.js/lib/languages/elixir';
import erlang from 'highlight.js/lib/languages/erlang';
import dart from 'highlight.js/lib/languages/dart';
import scala from 'highlight.js/lib/languages/scala';
import groovy from 'highlight.js/lib/languages/groovy';
import gradle from 'highlight.js/lib/languages/gradle';
import protobuf from 'highlight.js/lib/languages/protobuf';
import x86asm from 'highlight.js/lib/languages/x86asm';
import armasm from 'highlight.js/lib/languages/armasm';
import glsl from 'highlight.js/lib/languages/glsl';
import fsharp from 'highlight.js/lib/languages/fsharp';
import julia from 'highlight.js/lib/languages/julia';
import clojure from 'highlight.js/lib/languages/clojure';
import ocaml from 'highlight.js/lib/languages/ocaml';
import elm from 'highlight.js/lib/languages/elm';
import nim from 'highlight.js/lib/languages/nim';
import verilog from 'highlight.js/lib/languages/verilog';
import vhdl from 'highlight.js/lib/languages/vhdl';
import fortran from 'highlight.js/lib/languages/fortran';
import delphi from 'highlight.js/lib/languages/delphi';
import prolog from 'highlight.js/lib/languages/prolog';
import scheme from 'highlight.js/lib/languages/scheme';
import lisp from 'highlight.js/lib/languages/lisp';
import vim from 'highlight.js/lib/languages/vim';
import awk from 'highlight.js/lib/languages/awk';
import tcl from 'highlight.js/lib/languages/tcl';
import http from 'highlight.js/lib/languages/http';
import properties from 'highlight.js/lib/languages/properties';
import crystal from 'highlight.js/lib/languages/crystal';
import coffeescript from 'highlight.js/lib/languages/coffeescript';
import handlebars from 'highlight.js/lib/languages/handlebars';
import twig from 'highlight.js/lib/languages/twig';
import nix from 'highlight.js/lib/languages/nix';
import vbscript from 'highlight.js/lib/languages/vbscript';
import applescript from 'highlight.js/lib/languages/applescript';
import gml from 'highlight.js/lib/languages/gml';
import pgsql from 'highlight.js/lib/languages/pgsql';
import nsis from 'highlight.js/lib/languages/nsis';
import llvm from 'highlight.js/lib/languages/llvm';
import mipsasm from 'highlight.js/lib/languages/mipsasm';
import processing from 'highlight.js/lib/languages/processing';
import gcode from 'highlight.js/lib/languages/gcode';
import qml from 'highlight.js/lib/languages/qml';
import d from 'highlight.js/lib/languages/d';
import zephir from 'highlight.js/lib/languages/zephir';
import odin from 'highlight.js/lib/languages/odin';

import { showContextMenu } from '../../ui/contextMenu.js';
import * as iconsModule from '../../ui/icons.js';
import { blockClipboardItems, copyBlockAt } from './clipboard.js';
import { changeCells, everyCell } from './table.js'; // used at run time only (import cycle)
import { t, tp, getLocale, onLanguageChange } from '../../i18n.js';

/* ------------------------------------------------------------------------------------------------
 * Language registry
 * ---------------------------------------------------------------------------------------------- */

const EXTRA_GRAMMARS = {
  powershell, dos, dockerfile, cmake, nginx, apache, autohotkey, autoit, latex, matlab, haskell, elixir,
  erlang, dart, scala, groovy, gradle, protobuf, x86asm, armasm, glsl, fsharp, julia, clojure, ocaml, elm,
  nim, verilog, vhdl, fortran, delphi, prolog, scheme, lisp, vim, awk, tcl, http, properties, crystal,
  coffeescript, handlebars, twig, nix, vbscript, applescript, gml, pgsql, nsis, llvm, mipsasm, processing,
  gcode, qml, d, zephir, odin,
};
const ALL_GRAMMARS = { ...common, ...EXTRA_GRAMMARS };

/** lowlight instance used for highlighting (hast output → decorations). */
export const lowlight = createLowlight(ALL_GRAMMARS);

// A second, private highlight.js instance gives us language metadata (display name, aliases) and the
// real `highlightAuto` (which honours `illegal` patterns, unlike lowlight's version).
const hl = hljsCore.newInstance();
hl.configure({ ignoreUnescapedHTML: true, throwUnescapedHTML: false });
for (const [id, grammar] of Object.entries(ALL_GRAMMARS)) {
  try { hl.registerLanguage(id, grammar); } catch (err) { console.warn('[codeblock] grammar', id, err); }
}
if (typeof hl.safeMode === 'function') hl.safeMode();

const REGISTERED_IDS = Object.keys(ALL_GRAMMARS);

// Aliases kept as typed (not canonicalised) because they carry a different meaning for the user.
const KEEP_ALIASES = new Set(['html', 'svg']);

// Extra aliases people commonly type after ``` that highlight.js does not know.
const EXTRA_ALIASES = {
  'c#': 'csharp', 'c++': 'cpp', 'f#': 'fsharp', 'objective-c': 'objectivec', 'objc': 'objectivec',
  'batch': 'dos', 'cmd': 'dos', 'bat': 'dos', 'shellscript': 'bash', 'ps': 'powershell',
  'pwsh': 'powershell', 'ps1': 'powershell', 'psm1': 'powershell', 'javascriptreact': 'javascript',
  'typescriptreact': 'typescript', 'jsonc': 'json', 'json5': 'json', 'text': 'plaintext', 'txt': 'plaintext',
  'plain': 'plaintext', 'texte': 'plaintext', 'docker': 'dockerfile', 'yml': 'yaml', 'toml': 'ini',
  'vb': 'vbnet', 'vb.net': 'vbnet', 'asm': 'x86asm', 'nasm': 'x86asm', 'tex': 'latex', 'golang': 'go',
  'postgres': 'pgsql', 'postgresql': 'pgsql', 'ahk': 'autohotkey', 'proto': 'protobuf',
};

const ALIAS_TO_ID = new Map();
for (const id of REGISTERED_IDS) {
  ALIAS_TO_ID.set(id, id);
  const def = hl.getLanguage(id);
  for (const alias of def?.aliases || []) {
    const a = String(alias).toLowerCase();
    if (!ALIAS_TO_ID.has(a)) ALIAS_TO_ID.set(a, id);
  }
}
for (const [alias, id] of Object.entries(EXTRA_ALIASES)) if (!ALIAS_TO_ID.has(alias)) ALIAS_TO_ID.set(alias, id);

const LABELS = {
  javascript: 'JavaScript', typescript: 'TypeScript', python: 'Python',
  'python-repl': 'Python (console)', csharp: 'C#', cpp: 'C++', c: 'C', java: 'Java', go: 'Go', rust: 'Rust',
  php: 'PHP', ruby: 'Ruby', kotlin: 'Kotlin', swift: 'Swift', sql: 'SQL',
  pgsql: 'PostgreSQL', bash: 'Bash', shell: 'Console (shell)', powershell: 'PowerShell', dos: 'Batch (CMD)',
  json: 'JSON', xml: 'XML', html: 'HTML', svg: 'SVG', css: 'CSS', scss: 'SCSS', less: 'Less', yaml: 'YAML',
  ini: 'INI / TOML', markdown: 'Markdown', lua: 'Lua', dockerfile: 'Dockerfile', makefile: 'Makefile',
  diff: 'Diff', vbnet: 'VB.NET', vbscript: 'VBScript', perl: 'Perl', r: 'R', objectivec: 'Objective-C',
  graphql: 'GraphQL', wasm: 'WebAssembly', arduino: 'Arduino', dart: 'Dart', haskell: 'Haskell',
  elixir: 'Elixir', erlang: 'Erlang', scala: 'Scala', groovy: 'Groovy', gradle: 'Gradle',
  protobuf: 'Protocol Buffers',
  glsl: 'GLSL', fsharp: 'F#', julia: 'Julia', clojure: 'Clojure', ocaml: 'OCaml', elm: 'Elm', nim: 'Nim',
  verilog: 'Verilog', vhdl: 'VHDL', fortran: 'Fortran', delphi: 'Delphi / Pascal', prolog: 'Prolog',
  scheme: 'Scheme', lisp: 'Lisp', vim: 'Vim script', awk: 'Awk', tcl: 'Tcl', http: 'HTTP',
  properties: 'Properties', crystal: 'Crystal', coffeescript: 'CoffeeScript', handlebars: 'Handlebars',
  twig: 'Twig', nix: 'Nix', applescript: 'AppleScript', gml: 'GameMaker (GML)', nsis: 'NSIS',
  llvm: 'LLVM IR', processing: 'Processing', gcode: 'G-code', qml: 'QML', d: 'D', zephir: 'Zephir',
  odin: 'Odin', latex: 'LaTeX', matlab: 'MATLAB', cmake: 'CMake', nginx: 'Nginx', apache: 'Apache',
  autohotkey: 'AutoHotkey', autoit: 'AutoIt',
};

/** Labels that are UI words, not proper names: translated when read (never cached at import time). */
const LOCALIZED_LABELS = {
  plaintext: () => t('Texte brut'),
  'php-template': () => t('PHP (modèle)'),
  x86asm: () => t('Assembleur x86'),
  armasm: () => t('Assembleur ARM'),
  mipsasm: () => t('Assembleur MIPS'),
};

function labelOf(id) {
  const own = (obj) => Object.prototype.hasOwnProperty.call(obj, id);
  if (own(LOCALIZED_LABELS)) return LOCALIZED_LABELS[id]();
  return own(LABELS) ? LABELS[id] : undefined;
}

/** Languages shown first in the picker. */
const COMMON_LANGUAGES = [
  'plaintext', 'javascript', 'typescript', 'python', 'csharp', 'cpp', 'c', 'java', 'html', 'css', 'json',
  'sql', 'powershell', 'bash', 'dos', 'php', 'go', 'rust', 'lua', 'yaml', 'xml', 'markdown',
];

/** Languages considered by automatic detection (keep it small: speed + fewer false positives). */
const DETECT_SUBSET = [
  'javascript', 'typescript', 'python', 'java', 'csharp', 'cpp', 'c', 'go', 'rust', 'php', 'ruby',
  'kotlin', 'swift', 'sql', 'bash', 'powershell', 'dos', 'json', 'xml', 'css', 'scss', 'yaml', 'ini',
  'markdown', 'lua', 'dockerfile', 'makefile', 'diff', 'vbnet',
].filter((id) => hl.getLanguage(id));

const DETECT_MIN_CHARS = 20;
const DETECT_MIN_LINES = 2;
const DETECT_MIN_RELEVANCE = 5;
const DETECT_SAMPLE_CHARS = 4000;
const DETECT_CACHE_MAX = 400;
const REDETECT_DEBOUNCE_MS = 350;
const SYNC_BUDGET_MS = 40;
const LARGE_BLOCK_CHARS = 20000;   // above this, typing re-highlights only after a pause
const MAX_HIGHLIGHT_CHARS = 400000; // above this, no highlighting at all

function sanitizeLanguage(raw) {
  return String(raw).trim().toLowerCase().replace(/[^\w#+.-]/g, '').slice(0, 32);
}

/** Canonical language id for a name/alias ('py' → 'python', 'html' stays 'html'); unknown names are kept. */
export function canonicalLanguage(raw) {
  if (raw == null) return null;
  const s = sanitizeLanguage(raw);
  if (!s || s === 'auto') return null;
  if (KEEP_ALIASES.has(s)) return s;
  return ALIAS_TO_ID.get(s) || s;
}

/** True when the language (or alias) can be highlighted. */
export function isLanguageSupported(lang) {
  if (!lang) return false;
  const s = sanitizeLanguage(lang);
  return ALIAS_TO_ID.has(s) || lowlight.registered(s);
}

/** Display label (current UI language) for a language id / alias ("Python", "C#", "Texte brut"…). */
export function getLanguageLabel(lang) {
  if (!lang) return labelOf('plaintext');
  const s = sanitizeLanguage(lang);
  if (labelOf(s)) return labelOf(s);
  const id = ALIAS_TO_ID.get(s);
  if (id && labelOf(id)) return labelOf(id);
  const name = hl.getLanguage(s)?.name;
  if (name) return name;
  return String(lang).trim() || labelOf('plaintext');
}

/** All selectable languages for pickers: [{ id, label, aliases }] sorted by label (UI language collation). */
export function listLanguages() {
  const seen = new Set();
  const out = [];
  const push = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    const canon = ALIAS_TO_ID.get(id) || id;
    const aliases = (hl.getLanguage(canon)?.aliases || []).map((a) => String(a).toLowerCase());
    out.push({ id, label: getLanguageLabel(id), aliases });
  };
  REGISTERED_IDS.filter((id) => id !== 'python-repl' && id !== 'php-template').forEach(push);
  push('html');
  const locale = getLocale();
  return out.sort((a, b) => a.label.localeCompare(b.label, locale, { sensitivity: 'base' }));
}

/* ------------------------------------------------------------------------------------------------
 * Automatic language detection
 * ---------------------------------------------------------------------------------------------- */

const detectCache = new Map(); // hash → language id

function hashString(s) {
  // FNV-1a 32 bit, plus length to make collisions even less likely
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${s.length}:${(h >>> 0).toString(36)}`;
}

function makeSample(text) {
  if (text.length <= DETECT_SAMPLE_CHARS) return text;
  const cut = text.lastIndexOf('\n', DETECT_SAMPLE_CHARS);
  return text.slice(0, cut > DETECT_SAMPLE_CHARS / 2 ? cut : DETECT_SAMPLE_CHARS);
}

const HTML_TAGS = /<\/?(html|head|body|div|span|p|a|ul|ol|li|table|tr|td|th|img|br|h[1-6]|section|article|nav|header|footer|main|form|input|button|label|select|option|textarea|script|style|link|meta|title|iframe|template|svg)\b/i;

function heuristicLanguage(t, firstLine) {
  // Shebang / declarations
  if (firstLine.startsWith('#!')) {
    if (/\b(ba|z|k|da)?sh\b/.test(firstLine)) return 'bash';
    if (/python/.test(firstLine)) return 'python';
    if (/\bnode\b|\bdeno\b|\bbun\b/.test(firstLine)) return 'javascript';
    if (/\bperl\b/.test(firstLine)) return 'perl';
    if (/\bruby\b/.test(firstLine)) return 'ruby';
    if (/\bpwsh\b|powershell/i.test(firstLine)) return 'powershell';
    if (/\blua\b/.test(firstLine)) return 'lua';
  }
  if (/^<\?php\b/.test(t)) return 'php';
  if (/^<\?xml\b/.test(t)) return 'xml';
  if (/^<!doctype html/i.test(t)) return 'html';
  if (/^@echo\s+off\b/i.test(t)) return 'dos';
  // JSON: must parse
  if (/^[[{]/.test(t) && /[\]}]$/.test(t)) {
    try { JSON.parse(t); return 'json'; } catch { /* not JSON */ }
  }
  // Markup starting with a tag
  if (/^<[a-z!]/i.test(t) && /<\/[a-z][\w:-]*\s*>|\/>/i.test(t)) return HTML_TAGS.test(t) ? 'html' : 'xml';
  if (/^(diff --git |--- \S.*\n\+\+\+ \S|@@ -\d)/.test(t)) return 'diff';
  return null;
}

// Signals highlight.js tends to under-weight in short snippets. Each entry: [language, regex, bonus].
const BOOSTS = [
  ['powershell', /\$\w+\s*=|\b(Get|Set|New|Remove|Write|Import|Export|Invoke|Start|Stop|Test|Add|Out|Select|Where|ForEach)-[A-Z]\w+/g, 3],
  ['powershell', /\s-(eq|ne|gt|lt|ge|le|like|match|and|or|not)\s/g, 2],
  ['dos', /^\s*(@?echo|set\s+\w+=|goto\s+:?\w+|if\s+(not\s+)?(exist|errorlevel)|rem\s|::)/gim, 3],
  ['dos', /%\w+%|%~?\d/g, 2],
  ['lua', /\blocal\s+(function\s+)?\w+|\bfunction\s+[\w.:]+\s*\(|\bthen\b|\belseif\b|\bend\b|~=|\.\./g, 1],
  ['bash', /^\s*(sudo|apt(-get)?|npm|yarn|pnpm|pip|git|cd|ls|mkdir|rm|cp|mv|chmod|chown|curl|wget|export|source|echo)\b/gm, 2],
  ['bash', /\$\{?\w+\}?|\bfi\b|\bdone\b|\besac\b|&&|\|\|/g, 1],
  ['sql', /\b(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE|FROM|WHERE|JOIN|GROUP\s+BY|ORDER\s+BY|VALUES)\b/gi, 2],
  ['python', /^\s*(def|class)\s+\w+.*:\s*$|^\s*(import|from)\s+[\w.]+|^\s*(elif|except|with)\b.*:\s*$|^\s*(for|while|if)\b[^{}]*:\s*$|\bself\b|\bNone\b|\bTrue\b|\bFalse\b|\b(print|range|len)\(/gm, 2],
  ['csharp', /\busing\s+System\b|\bnamespace\s+[\w.]+|\bConsole\.(Write|Read)|\bvar\s+\w+\s*=\s*new\b|\{\s*get;\s*(set;|init;)?\s*\}|\bstring\[\]|\basync\s+Task\b|\bforeach\s*\(var\b|\.(Where|Select|OrderBy|ToList|FirstOrDefault|Any)\(/gm, 3],
  ['java', /\bSystem\.(out|err)\.print|\bimport\s+java\.|\bString\[\]|@Override\b|\bpackage\s+[\w.]+;|\b(extends|implements)\s+[A-Z]\w*|\bfinal\s+[A-Z]\w*\s+\w+\s*=/g, 3],
  ['cpp', /\bstd::|\b(cout|cin|cerr)\b|\btemplate\s*<|\bnullptr\b|#include\s*<(iostream|vector|string|map|memory|algorithm)>|\bclass\s+\w+\s*(:\s*public\s+\w+\s*)?\{|\w+::\w+/g, 3],
  ['css', /^\s*[.#]?[\w-]+(\s*[,>+~]\s*[.#]?[\w-]+)*\s*\{|^\s*[\w-]+\s*:\s*[^;{]+;\s*$/gm, 1],
];

function boostedScores(t) {
  const scores = {};
  for (const [lang, re, bonus] of BOOSTS) {
    re.lastIndex = 0;
    const m = t.match(re);
    if (m) scores[lang] = (scores[lang] || 0) + Math.min(m.length, 6) * bonus;
  }
  return scores;
}

function computeDetection(sample) {
  const t = sample.trim();
  const lines = t.split('\n').filter((l) => l.trim()).length;
  if (t.length < DETECT_MIN_CHARS || lines < DETECT_MIN_LINES) return 'plaintext';
  const firstLine = t.slice(0, t.indexOf('\n') === -1 ? t.length : t.indexOf('\n'));
  const h = heuristicLanguage(t, firstLine);
  if (h) return h;

  // Score every candidate with highlight.js (illegal patterns disqualify), then add our boosts.
  const boosts = boostedScores(t);
  let best = null;
  let bestScore = 0;
  let bestRel = 0;
  for (const id of DETECT_SUBSET) {
    let rel = 0;
    try {
      const r = hl.highlight(t, { language: id, ignoreIllegals: false });
      if (r.illegal) continue;
      rel = r.relevance || 0;
    } catch { continue; }
    const score = rel + (boosts[id] || 0);
    if (score > bestScore) { best = id; bestScore = score; bestRel = rel; }
  }
  if (!best || bestScore < DETECT_MIN_RELEVANCE || bestRel < 2) return 'plaintext';
  // C / C++ / Objective-C confusion: prefer C++ only when it shows C++ features
  if (best === 'cpp' && !/\b(std::|class\s|template\s*<|namespace\s|cout|cin|new\s|delete\s|::|nullptr|auto\s)/.test(t)) best = 'c';
  // JavaScript vs TypeScript: only TS when it actually has type syntax
  if (best === 'typescript' && !/:\s*(string|number|boolean|any|void|unknown|never|[A-Z]\w*(<[^>]*>)?(\[\])?)\s*[,)=;{]|\binterface\s+\w+|\btype\s+\w+\s*=|\bas\s+\w+|\b(private|public|readonly)\s+\w+|<\w+>\(|\benum\s+\w+/.test(t)) best = 'javascript';
  if (best === 'xml' && HTML_TAGS.test(t)) best = 'html';
  return best;
}

/**
 * Detects the language of a snippet. Returns a language id, 'plaintext' when unsure.
 * Results are cached per text hash (only the first ~4000 chars are considered).
 */
export function detectLanguage(text) {
  const sample = makeSample(String(text ?? ''));
  const key = hashString(sample);
  const hit = detectCache.get(key);
  if (hit !== undefined) {
    detectCache.delete(key); // LRU refresh
    detectCache.set(key, hit);
    return hit;
  }
  const result = computeDetection(sample);
  detectCache.set(key, result);
  if (detectCache.size > DETECT_CACHE_MAX) detectCache.delete(detectCache.keys().next().value);
  return result;
}

function cachedDetection(text) {
  const key = hashString(makeSample(text));
  return detectCache.get(key);
}

/** Effective language of a code block: its explicit language, else the detected one. */
export function getEffectiveLanguage(node) {
  const explicit = node?.attrs?.language;
  if (explicit) return explicit;
  return detectLanguage(node?.textContent ?? '');
}

/* ------------------------------------------------------------------------------------------------
 * Highlighting (tokens → inline decorations)
 * ---------------------------------------------------------------------------------------------- */

const tokenCache = new WeakMap(); // PM node → { lang, tokens: number[] (from,to,classIdx)*, classes }

function flattenHast(children, classes, state) {
  for (const child of children) {
    if (child.type === 'text') {
      const len = child.value.length;
      if (len && classes) state.out.push(state.offset, state.offset + len, classes);
      state.offset += len;
    } else if (child.children) {
      const own = child.properties?.className;
      const cls = own && own.length ? (classes ? `${classes} ${own.join(' ')}` : own.join(' ')) : classes;
      flattenHast(child.children, cls, state);
    }
  }
}

function getTokens(node, lang) {
  const cached = tokenCache.get(node);
  if (cached && cached.lang === lang) return cached.tokens;
  let tokens = [];
  const text = node.textContent;
  if (lang && lang !== 'plaintext' && text && text.length <= MAX_HIGHLIGHT_CHARS && lowlight.registered(lang)) {
    try {
      const tree = lowlight.highlight(lang, text);
      const state = { offset: 0, out: [] };
      flattenHast(tree.children, '', state);
      tokens = state.out;
    } catch (err) {
      console.warn('[codeblock] highlight failed', err);
      tokens = [];
    }
  }
  tokenCache.set(node, { lang, tokens });
  return tokens;
}

function highlightLanguage(node, detected) {
  const explicit = node.attrs.language;
  const lang = explicit || detected;
  if (!lang || lang === 'plaintext') return null;
  const s = sanitizeLanguage(lang);
  return lowlight.registered(s) ? s : null;
}

function blockDecorations(entry) {
  const { node, pos } = entry;
  const decos = [
    Decoration.node(pos, pos + node.nodeSize, {}, { carnetCode: true, detected: entry.detected ?? null }),
  ];
  const tokens = getTokens(node, highlightLanguage(node, entry.detected));
  const base = pos + 1;
  for (let i = 0; i < tokens.length; i += 3) {
    decos.push(Decoration.inline(base + tokens[i], base + tokens[i + 1], { class: tokens[i + 2] }));
  }
  return decos;
}

function forEachCodeBlock(doc, typeName, cb) {
  doc.descendants((node, pos) => {
    if (node.type.name === typeName) { cb(node, pos); return false; }
    return !node.isTextblock && !node.isLeaf;
  });
}

const now = () => (globalThis.performance?.now ? globalThis.performance.now() : Date.now());

function makeEntry(node, pos, prev, deadline) {
  if (node.attrs.language) return { node, pos, detected: null, stale: false };
  const text = node.textContent;
  const cached = cachedDetection(text);
  if (cached !== undefined) return { node, pos, detected: cached, stale: false };
  if (prev && !prev.node.attrs.language && prev.detected !== undefined && prev.detected !== null) {
    // The user is editing this block: keep the previous guess, re-detect after a pause.
    return { node, pos, detected: prev.detected, stale: true };
  }
  if (now() < deadline) return { node, pos, detected: detectLanguage(text), stale: false };
  return { node, pos, detected: prev?.detected ?? undefined, stale: true };
}

export const codeHighlightKey = new PluginKey('carnetCodeHighlight');

function rangeDecos(set, from, to) {
  return set.find(from, to).filter((d) => d.from >= from && d.to <= to);
}

/** Highlight + detection plugin (exported for tests / reuse). */
export function createHighlightPlugin(typeName = 'codeBlock') {
  return new Plugin({
    key: codeHighlightKey,
    state: {
      init(_, { doc }) {
        const deadline = now() + SYNC_BUDGET_MS * 2;
        const blocks = [];
        const decos = [];
        forEachCodeBlock(doc, typeName, (node, pos) => {
          const entry = makeEntry(node, pos, null, deadline);
          blocks.push(entry);
          decos.push(...blockDecorations(entry));
        });
        return { deco: DecorationSet.create(doc, decos), blocks };
      },
      apply(tr, value) {
        const meta = tr.getMeta(codeHighlightKey);
        if (!tr.docChanged) {
          if (!meta?.refresh || !value.blocks.some((b) => b.stale)) return value;
          // Idle refresh: (re)detect and re-highlight stale blocks, within a time budget.
          const deadline = now() + SYNC_BUDGET_MS;
          let set = value.deco;
          let changed = false;
          const blocks = value.blocks.map((e) => {
            if (!e.stale || now() > deadline) return e;
            const detected = e.node.attrs.language ? null : detectLanguage(e.node.textContent);
            const next = { node: e.node, pos: e.pos, detected, stale: false };
            set = set.remove(rangeDecos(set, e.pos, e.pos + e.node.nodeSize));
            set = set.add(tr.doc, blockDecorations(next));
            changed = true;
            return next;
          });
          return changed ? { deco: set, blocks } : value;
        }

        const { mapping } = tr;
        const oldByNewPos = new Map();
        for (const e of value.blocks) {
          const r = mapping.mapResult(e.pos, 1);
          if (!r.deleted) oldByNewPos.set(r.pos, e);
        }
        let set = value.deco.map(mapping, tr.doc);
        const deadline = now() + SYNC_BUDGET_MS;
        const used = new Set();
        const removals = [];
        const additions = [];
        const blocks = [];
        forEachCodeBlock(tr.doc, typeName, (node, pos) => {
          const prev = oldByNewPos.get(pos);
          if (prev) used.add(prev);
          if (prev && prev.node === node) {
            blocks.push(prev.pos === pos ? prev : { ...prev, pos });
            return;
          }
          if (prev && prev.node.attrs.language === node.attrs.language
              && node.content.size > LARGE_BLOCK_CHARS && prev.node.content.size > LARGE_BLOCK_CHARS) {
            // Huge block being edited: keep mapped decorations, re-highlight when the user pauses.
            blocks.push({ node, pos, detected: prev.detected, stale: true });
            return;
          }
          const entry = makeEntry(node, pos, prev, deadline);
          removals.push([pos, pos + node.nodeSize]);
          additions.push(...blockDecorations(entry));
          blocks.push(entry);
        });
        for (const e of value.blocks) {
          if (used.has(e)) continue;
          const from = mapping.map(e.pos, 1);
          const to = mapping.map(e.pos + e.node.nodeSize, -1);
          if (to > from) removals.push([from, to]);
        }
        for (const [from, to] of removals) {
          const found = rangeDecos(set, from, to);
          if (found.length) set = set.remove(found);
        }
        if (additions.length) set = set.add(tr.doc, additions);
        return { deco: set, blocks };
      },
    },
    props: {
      decorations(state) {
        return codeHighlightKey.getState(state)?.deco ?? DecorationSet.empty;
      },
    },
    view(editorView) {
      let timer = null;
      const run = () => {
        timer = null;
        if (editorView.isDestroyed) return;
        const st = codeHighlightKey.getState(editorView.state);
        if (!st?.blocks.some((b) => b.stale)) return;
        const tr = editorView.state.tr
          .setMeta(codeHighlightKey, { refresh: true })
          .setMeta('carnetSilent', true)
          .setMeta('addToHistory', false);
        editorView.dispatch(tr);
      };
      const schedule = (delay) => {
        clearTimeout(timer);
        timer = setTimeout(run, delay);
      };
      if (codeHighlightKey.getState(editorView.state)?.blocks.some((b) => b.stale)) schedule(30);
      return {
        update(view, prevState) {
          const st = codeHighlightKey.getState(view.state);
          if (!st?.blocks.some((b) => b.stale)) {
            clearTimeout(timer);
            timer = null;
            return;
          }
          if (view.state.doc !== prevState.doc) schedule(REDETECT_DEBOUNCE_MS);
          else if (!timer) schedule(30);
        },
        destroy() { clearTimeout(timer); },
      };
    },
  });
}

/* ------------------------------------------------------------------------------------------------
 * Small helpers (DOM)
 * ---------------------------------------------------------------------------------------------- */

const FALLBACK_ICONS = {
  copy: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.1"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5A1.5 1.5 0 0 0 9 1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5"/></svg>',
  check: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3 3 7-7"/></svg>',
  chevronDown: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>',
  search: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.1"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5l3.5 3.5" stroke-linecap="round"/></svg>',
  text: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"><path d="M3 4h10M3 8h10M3 12h6"/></svg>',
  trash: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/></svg>',
  code: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5"/></svg>',
};

function getIcon(name, size = 16) {
  let svg = '';
  try {
    if (typeof iconsModule.icon === 'function') svg = iconsModule.icon(name, size) || '';
  } catch { svg = ''; }
  return svg || FALLBACK_ICONS[name] || '';
}

function el(tag, className, attrs) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v != null) node.setAttribute(k, v);
  return node;
}

function formatLineCount(n) {
  return tp(n, '{n} ligne', '{n} lignes', { n: n.toLocaleString(getLocale()) });
}

function countLines(text) {
  let n = 1;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall back below */ }
  try {
    const ta = el('textarea', null, { 'aria-hidden': 'true' });
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function normalizeForSearch(s) {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/* ------------------------------------------------------------------------------------------------
 * Language picker flyout (Fluent style, with search)
 * ---------------------------------------------------------------------------------------------- */

let activePicker = null;
let pickerSeq = 0;

export function closeLanguagePicker() {
  activePicker?.close();
}

/**
 * Opens the language picker under `anchor`.
 * @param {{ anchor: HTMLElement, current: string|null, detected: string|null, onSelect: (lang: string|null) => void, onClose?: () => void }} opts
 */
export function openLanguagePicker({ anchor, current, detected, onSelect, onClose }) {
  closeLanguagePicker();
  const uid = `cb-picker-${++pickerSeq}`;
  const root = el('div', 'code-lang-flyout', { role: 'dialog', 'aria-label': t('Choisir le langage') });
  const searchWrap = el('div', 'code-lang-search');
  searchWrap.innerHTML = `<span class="code-lang-search-icon" aria-hidden="true">${getIcon('search', 16)}</span>`;
  const input = el('input', 'code-lang-input', {
    type: 'text', placeholder: t('Rechercher un langage…'), spellcheck: 'false', autocomplete: 'off',
    role: 'combobox', 'aria-expanded': 'true', 'aria-controls': `${uid}-list`, 'aria-autocomplete': 'list',
    'aria-label': t('Rechercher un langage'),
  });
  searchWrap.appendChild(input);
  const list = el('div', 'code-lang-list', { role: 'listbox', id: `${uid}-list`, 'aria-label': t('Langages') });
  root.append(searchWrap, list);

  const all = listLanguages();
  const byId = new Map(all.map((l) => [l.id, l]));
  const currentCanon = current ? canonicalLanguage(current) : null;
  let options = [];
  let active = 0;

  const autoHint = detected && detected !== 'plaintext' ? getLanguageLabel(detected) : null;

  function render() {
    const q = normalizeForSearch(input.value.trim());
    list.textContent = '';
    options = [];
    const addHeader = (text) => {
      const h = el('div', 'code-lang-header', { role: 'presentation' });
      h.textContent = text;
      list.appendChild(h);
    };
    const addOption = (value, label, hint) => {
      const idx = options.length;
      const selected = value === null ? current == null : value === currentCanon || value === current;
      const opt = el('div', `code-lang-option${selected ? ' is-selected' : ''}`, {
        role: 'option', id: `${uid}-opt-${idx}`, 'aria-selected': String(selected),
      });
      const check = el('span', 'code-lang-check', { 'aria-hidden': 'true' });
      if (selected) check.innerHTML = getIcon('check', 16);
      const lbl = el('span', 'code-lang-label');
      lbl.textContent = label;
      opt.append(check, lbl);
      if (hint) {
        const h = el('span', 'code-lang-hint');
        h.textContent = hint;
        opt.appendChild(h);
      }
      opt.addEventListener('mousedown', (e) => e.preventDefault());
      opt.addEventListener('mousemove', () => { if (active !== idx) setActive(idx, false); });
      opt.addEventListener('click', () => choose(idx));
      list.appendChild(opt);
      options.push({ value, el: opt });
    };

    if (!q) {
      addOption(null, t('Détection automatique'), autoHint);
      addHeader(t('Langages courants'));
      COMMON_LANGUAGES.forEach((id) => addOption(id, getLanguageLabel(id)));
      addHeader(t('Tous les langages'));
      all.forEach((l) => addOption(l.id, l.label));
    } else {
      if (normalizeForSearch(t('Détection automatique')).includes(q) || 'auto'.startsWith(q)) {
        addOption(null, t('Détection automatique'), autoHint);
      }
      const scored = [];
      const aliasHit = ALIAS_TO_ID.get(q); // e.g. 'texte' → plaintext, whatever the UI language
      for (const l of all) {
        const label = normalizeForSearch(l.label);
        let score = -1;
        if (label === q || l.id === q || l.aliases.includes(q) || l.id === aliasHit) score = 0;
        else if (label.startsWith(q) || l.id.startsWith(q)) score = 1;
        else if (l.aliases.some((a) => a.startsWith(q))) score = 2;
        else if (label.includes(q) || l.id.includes(q)) score = 3;
        if (score >= 0) scored.push([score, l]);
      }
      scored.sort((a, b) => a[0] - b[0] || a[1].label.localeCompare(b[1].label, getLocale()));
      scored.forEach(([, l]) => addOption(l.id, l.label));
      const raw = sanitizeLanguage(input.value);
      if (raw && !byId.has(canonicalLanguage(raw)) && !isLanguageSupported(raw)) {
        addOption(raw, t('Utiliser « {name} »', { name: raw }), t('sans coloration'));
      }
      if (!options.length) {
        const empty = el('div', 'code-lang-empty', { role: 'presentation' });
        empty.textContent = t('Aucun langage trouvé');
        list.appendChild(empty);
      }
    }
    // initial active item: the current language when not searching
    let initial = 0;
    if (!q) {
      const i = options.findIndex((o) => o.el.classList.contains('is-selected'));
      if (i >= 0) initial = i;
    }
    setActive(initial, true);
  }

  function setActive(idx, scroll) {
    if (!options.length) { input.removeAttribute('aria-activedescendant'); return; }
    active = Math.max(0, Math.min(options.length - 1, idx));
    options.forEach((o, i) => o.el.classList.toggle('is-active', i === active));
    const cur = options[active].el;
    input.setAttribute('aria-activedescendant', cur.id);
    if (scroll) cur.scrollIntoView({ block: 'nearest' });
  }

  function choose(idx) {
    const opt = options[idx];
    if (!opt) return;
    close(false);
    onSelect(opt.value);
  }

  function onKeyDown(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1, true); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1, true); }
    else if (e.key === 'PageDown') { e.preventDefault(); setActive(active + 8, true); }
    else if (e.key === 'PageUp') { e.preventDefault(); setActive(active - 8, true); }
    else if (e.key === 'Home' && e.ctrlKey) { e.preventDefault(); setActive(0, true); }
    else if (e.key === 'End' && e.ctrlKey) { e.preventDefault(); setActive(options.length - 1, true); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'Tab') { e.preventDefault(); close(true); }
  }

  function onOutside(e) {
    if (!root.contains(e.target) && !anchor.contains(e.target)) close(false);
  }
  function onScroll(e) {
    if (e.target instanceof Node && root.contains(e.target)) return;
    close(false);
  }
  const onWindowChange = () => close(false);

  let closed = false;
  function close(refocus) {
    if (closed) return;
    closed = true;
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onWindowChange);
    window.removeEventListener('blur', onWindowChange);
    root.remove();
    anchor.setAttribute('aria-expanded', 'false');
    if (activePicker?.root === root) activePicker = null;
    onClose?.(refocus);
  }

  input.addEventListener('input', () => render());
  input.addEventListener('keydown', onKeyDown);
  root.addEventListener('contextmenu', (e) => e.stopPropagation());

  const host = document.getElementById('overlay-root') || document.body;
  host.appendChild(root);
  render();

  // Position under the anchor (flip above when there is not enough room).
  const r = anchor.getBoundingClientRect();
  const fr = root.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = Math.min(Math.max(4, r.left), Math.max(4, vw - fr.width - 4));
  let top = r.bottom + 4;
  if (top + fr.height > vh - 4) {
    const above = r.top - fr.height - 4;
    top = above >= 4 ? above : Math.max(4, vh - fr.height - 4);
  }
  root.style.left = `${Math.round(left)}px`;
  root.style.top = `${Math.round(top)}px`;
  anchor.setAttribute('aria-expanded', 'true');
  input.focus({ preventScroll: true });
  options[active]?.el.scrollIntoView({ block: 'nearest' });

  setTimeout(() => {
    if (closed) return;
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onWindowChange);
    window.addEventListener('blur', onWindowChange);
  }, 0);

  activePicker = { root, close: () => close(false) };
  return activePicker.close;
}

/* ------------------------------------------------------------------------------------------------
 * NodeView
 * ---------------------------------------------------------------------------------------------- */

function detectedFromDecorations(decorations) {
  for (const d of decorations || []) {
    const spec = d.spec || d.type?.spec;
    if (spec?.carnetCode) return spec.detected ?? undefined;
  }
  return undefined;
}

// Live node views, so a UI language switch can relabel their headers in place (no DOM rebuild, the
// code, selection and scroll stay untouched). The open language picker is closed: it is rebuilt on demand.
const LIVE_CODE_VIEWS = new Set();
onLanguageChange(() => {
  closeLanguagePicker();
  LIVE_CODE_VIEWS.forEach((v) => { try { v.relabel(); } catch { /* destroyed */ } });
});

class CodeBlockView {
  constructor({ node, editor, getPos, decorations, HTMLAttributes, extension }) {
    this.node = node;
    this.editor = editor;
    this.getPos = getPos;
    this.detected = detectedFromDecorations(decorations);
    this.copyTimer = null;
    this.closePicker = null;

    const attrs = mergeAttributes(extension?.options?.HTMLAttributes || {}, HTMLAttributes || {});
    this.dom = el('div', 'code-block');
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || k === 'language') continue;
      if (k === 'class') this.dom.classList.add(...String(v).split(/\s+/).filter(Boolean));
      else this.dom.setAttribute(k, v);
    }

    // Header
    this.header = el('div', 'code-block-header', { contenteditable: 'false' });
    this.foldBtn = el('button', 'code-block-fold', { type: 'button', tabindex: '-1' });
    this.foldBtn.innerHTML = getIcon('chevronRight', 14);
    this.langBtn = el('button', 'code-block-lang', { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' });
    this.langName = el('span', 'code-block-lang-name');
    this.langAuto = el('span', 'code-block-lang-auto');
    const chevron = el('span', 'code-block-lang-chevron', { 'aria-hidden': 'true' });
    chevron.innerHTML = getIcon('chevronDown', 12);
    this.langBtn.append(this.langName, this.langAuto, chevron);
    this.lineInfo = el('span', 'code-block-lines');
    const spacer = el('span', 'code-block-spacer');
    this.copyBtn = el('button', 'code-block-copy', { type: 'button' });
    this.copyIcon = el('span', 'code-block-copy-icon', { 'aria-hidden': 'true' });
    this.copyLabel = el('span', 'code-block-copy-label', { 'aria-live': 'polite' });
    this.copyBtn.append(this.copyIcon, this.copyLabel);
    this.header.append(this.foldBtn, this.langBtn, this.lineInfo, spacer, this.copyBtn);

    // Body: gutter + pre/code
    this.body = el('div', 'code-block-body');
    this.gutter = el('div', 'code-block-gutter', { contenteditable: 'false', 'aria-hidden': 'true' });
    this.pre = el('pre', 'code-block-pre', { spellcheck: 'false', translate: 'no' });
    this.contentDOM = el('code', 'code-block-code');
    this.pre.appendChild(this.contentDOM);
    this.body.append(this.gutter, this.pre);
    this.dom.append(this.header, this.body);

    this.copied = false;
    this.relabel();
    LIVE_CODE_VIEWS.add(this);

    // Events
    this.foldBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.foldBtn.addEventListener('click', (e) => { e.preventDefault(); this.toggleCollapsed(); });
    // Like a group: double-clicking the header's empty space folds the block too.
    this.header.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) { e.preventDefault(); this.toggleCollapsed(); } });
    this.langBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.langBtn.addEventListener('click', (e) => { e.preventDefault(); this.togglePicker(); });
    this.copyBtn.addEventListener('mousedown', (e) => e.preventDefault());
    this.copyBtn.addEventListener('click', (e) => { e.preventDefault(); this.copy(); });
    this.header.addEventListener('contextmenu', (e) => this.onHeaderContextMenu(e));
    this.gutter.addEventListener('mousedown', (e) => this.onGutterMouseDown(e));
    this.gutter.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });
  }

  pos() {
    const p = typeof this.getPos === 'function' ? this.getPos() : undefined;
    return typeof p === 'number' ? p : null;
  }

  render() {
    const explicit = this.node.attrs.language || null;
    const lang = explicit || this.detected || 'plaintext';
    const label = getLanguageLabel(explicit || this.detected || 'plaintext');
    if (this.langName.textContent !== label) this.langName.textContent = label;
    this.langAuto.hidden = !!explicit;
    this.dom.dataset.language = sanitizeLanguage(lang) || 'plaintext';
    if (explicit) delete this.dom.dataset.auto;
    else this.dom.dataset.auto = 'true';
    const title = explicit
      ? t('Langage : {label}. Cliquer pour changer', { label })
      : t('Langage : {label} (détection automatique). Cliquer pour changer', { label });
    if (this.langBtn.title !== title) {
      this.langBtn.title = title;
      this.langBtn.setAttribute('aria-label', title);
    }
    const editable = this.editor.isEditable;
    this.langBtn.disabled = !editable;
    const collapsed = !!this.node.attrs.collapsed;
    this.dom.classList.toggle('is-collapsed', collapsed);
    this.foldBtn.setAttribute('aria-expanded', String(!collapsed));
    this.foldBtn.title = collapsed ? t('Développer') : t('Réduire');
    this.foldBtn.setAttribute('aria-label', collapsed ? t('Développer le bloc de code') : t('Réduire le bloc de code'));

    const n = countLines(this.node.textContent);
    if (n !== this.lineCount) {
      this.lineCount = n;
      this.lineInfo.textContent = formatLineCount(n);
      this.dom.classList.toggle('is-long', n > 40); // may be split across printed pages
      let s = '1';
      for (let i = 2; i <= n; i++) s += `\n${i}`;
      this.gutter.textContent = s;
      this.dom.style.setProperty('--code-gutter-digits', String(String(n).length));
    }
  }

  update(node, decorations) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    const det = detectedFromDecorations(decorations);
    if (det !== undefined || node.attrs.language) this.detected = det;
    this.render();
    return true;
  }

  /** (Re)writes every UI text of the header: at construction and after a UI language switch. */
  relabel() {
    this.langAuto.textContent = t('auto');
    const copyTitle = t('Copier le code');
    this.copyBtn.title = copyTitle;
    this.copyBtn.setAttribute('aria-label', copyTitle);
    this.setCopyState(!!this.copied);
    this.lineCount = -1; // forces the line count text to be rebuilt
    this.render();
  }

  setCopyState(copied) {
    this.copied = copied;
    this.copyIcon.innerHTML = getIcon(copied ? 'check' : 'copy', 14);
    this.copyLabel.textContent = copied ? t('Copié') : t('Copier');
    this.copyBtn.classList.toggle('is-copied', copied);
  }

  async copy() {
    const ok = await copyText(this.node.textContent);
    if (!ok) return;
    this.setCopyState(true);
    clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => { this.copyTimer = null; this.setCopyState(false); }, 2000);
  }

  toggleCollapsed() {
    const pos = this.pos();
    if (pos == null || !this.editor.isEditable) return;
    this.editor.commands.setCodeBlockCollapsed(pos, !this.node.attrs.collapsed);
  }

  setLanguage(lang) {
    const pos = this.pos();
    if (pos == null) return;
    this.editor.chain().focus().setCodeBlockLanguage(lang, pos).run();
  }

  togglePicker() {
    if (this.closePicker) { this.closePicker(); return; }
    if (!this.editor.isEditable) return;
    this.closePicker = openLanguagePicker({
      anchor: this.langBtn,
      current: this.node.attrs.language || null,
      detected: this.detected ?? null,
      onSelect: (lang) => this.setLanguage(lang),
      onClose: (refocus) => {
        this.closePicker = null;
        if (refocus && !this.editor.isDestroyed) this.editor.commands.focus();
      },
    });
  }

  selectContent() {
    const pos = this.pos();
    if (pos == null) return;
    const { state, view } = this.editor;
    const from = pos + 1;
    const to = pos + 1 + this.node.content.size;
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
    view.focus();
  }

  onHeaderContextMenu(e) {
    e.preventDefault();
    e.stopPropagation();
    const editable = this.editor.isEditable;
    const pos = this.pos();
    const items = [
      {
        label: this.node.attrs.collapsed ? t('Développer le bloc de code') : t('Réduire le bloc de code'),
        icon: getIcon(this.node.attrs.collapsed ? 'expand' : 'collapse'), disabled: !editable || pos == null,
        action: () => this.toggleCollapsed(),
      },
      'separator',
      { label: t('Copier le code'), icon: getIcon('copy'), action: () => this.copy() },
      // The whole block (language included) as a ProseMirror slice: Ctrl+V recreates the code block.
      { label: t('Copier le bloc'), icon: getIcon('copy'), disabled: pos == null, action: () => { const p = this.pos(); if (p != null) copyBlockAt(this.editor, p); } },
      { label: t('Couper le bloc'), icon: getIcon('cut'), disabled: !editable || pos == null, action: () => { const p = this.pos(); if (p != null) copyBlockAt(this.editor, p, { cut: true }); } },
      { label: t('Sélectionner tout le code'), icon: getIcon('selectAll'), action: () => this.selectContent() },
      'separator',
      { label: t('Changer le langage…'), icon: getIcon('code'), disabled: !editable, action: () => this.togglePicker() },
      {
        label: t('Détection automatique'), checked: !this.node.attrs.language, disabled: !editable,
        action: () => this.setLanguage(this.node.attrs.language ? null : (this.detected || 'plaintext')),
      },
      'separator',
      {
        label: t('Convertir en texte'), icon: getIcon('convertToText') || getIcon('text'), disabled: !editable || pos == null,
        action: () => {
          const p = this.pos();
          if (p == null) return;
          this.editor.chain().focus().setTextSelection(p + 1).toggleCodeBlock().run();
        },
      },
      {
        label: t('Supprimer le bloc de code'), icon: getIcon('trash'), danger: true, disabled: !editable || pos == null,
        action: () => {
          const p = this.pos();
          if (p == null) return;
          this.editor.chain().focus().deleteRange({ from: p, to: p + this.node.nodeSize }).run();
        },
      },
    ];
    showContextMenu(e.clientX, e.clientY, items);
  }

  onGutterMouseDown(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    const pos = this.pos();
    if (pos == null) return;
    const { view } = this.editor;
    const preRect = this.pre.getBoundingClientRect();
    const hit = view.posAtCoords({ left: preRect.left + 1, top: e.clientY });
    const start = pos + 1;
    const end = start + this.node.content.size;
    const text = this.node.textContent;
    let offset = hit ? Math.min(Math.max(hit.pos - start, 0), text.length) : 0;
    if (!hit || hit.pos < start || hit.pos > end) {
      // Fallback: derive the line from the vertical position.
      const lh = parseFloat(getComputedStyle(this.gutter).lineHeight) || 20;
      const padTop = parseFloat(getComputedStyle(this.pre).paddingTop) || 0;
      const line = Math.max(0, Math.floor((e.clientY - preRect.top - padTop) / lh));
      let idx = 0;
      for (let i = 0; i < line && idx !== -1; i++) idx = text.indexOf('\n', idx) + 1 || -1;
      offset = idx === -1 ? text.length : idx;
    }
    const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
    let lineEnd = text.indexOf('\n', offset);
    lineEnd = lineEnd === -1 ? text.length : lineEnd + 1; // include the newline like editors do
    const sel = TextSelection.create(view.state.doc, start + lineStart, start + lineEnd);
    view.dispatch(view.state.tr.setSelection(sel));
    view.focus();
  }

  selectNode() { this.dom.classList.add('is-node-selected'); }

  deselectNode() { this.dom.classList.remove('is-node-selected'); }

  stopEvent(event) {
    const t = event.target;
    if (!(t instanceof Node)) return false;
    return this.header.contains(t) || this.gutter.contains(t);
  }

  ignoreMutation(mutation) {
    if (mutation.type === 'selection') return false;
    if (!this.contentDOM.contains(mutation.target)) return true;
    return mutation.type === 'attributes' && mutation.target === this.contentDOM;
  }

  destroy() {
    LIVE_CODE_VIEWS.delete(this);
    clearTimeout(this.copyTimer);
    this.closePicker?.();
    this.closePicker = null;
  }
}

/* ------------------------------------------------------------------------------------------------
 * Text helpers for commands / keyboard
 * ---------------------------------------------------------------------------------------------- */

function leafToText(leaf) {
  if (leaf.type.name === 'hardBreak') return '\n';
  if (typeof leaf.type.spec.leafText === 'function') return leaf.type.spec.leafText(leaf);
  return leaf.attrs?.href ?? '';
}

function textblockText(node) {
  return node.textBetween(0, node.content.size, '\n', leafToText);
}

/** Indentation unit used in a block: '\t', '  ' or '    '. */
/**
 * Document context-menu items for the code block under the pointer (its code area; the header has its own
 * menu) or, from the keyboard (`targetEl` null), the one holding the selection: « Copier le bloc » /
 * « Couper le bloc » (the whole block, language included, as a ProseMirror slice). [] elsewhere.
 */
export function codeBlockContextItems(editor, targetEl) {
  if (!editor || editor.isDestroyed) return [];
  const { view, state } = editor;
  let pos = null;
  if (targetEl) {
    const node = targetEl.nodeType === 1 ? targetEl : targetEl.parentElement;
    const block = node?.closest?.('.code-block');
    const code = block?.querySelector(':scope > .code-block-body .code-block-code');
    if (!code || !view.dom.contains(block)) return [];
    let p;
    try { p = view.posAtDOM(code, 0); } catch { return []; }
    if (typeof p !== 'number' || p < 1 || p > state.doc.content.size) return [];
    const $p = state.doc.resolve(p);
    if (!$p.parent.type.spec.code || $p.depth < 1) return [];
    pos = $p.before();
  } else {
    const { $from, $to } = state.selection;
    if (!$from.parent.type.spec.code || !$from.sameParent($to) || $from.depth < 1) return [];
    pos = $from.before();
  }
  return blockClipboardItems(editor, pos, { copyLabel: t('Copier le bloc'), cutLabel: t('Couper le bloc') });
}

export function indentUnitFor(text) {
  let tabs = 0;
  let two = 0;
  let four = 0;
  for (const line of text.split('\n')) {
    const m = /^([ \t]+)\S/.exec(line);
    if (!m) continue;
    const ws = m[1];
    if (ws[0] === '\t') { tabs++; continue; }
    if (/^\s*\*/.test(line)) continue; // block comment continuation lines (" * ")
    const n = ws.length;
    if (n % 4 === 0) four++;
    else if (n % 2 === 0) two++;
  }
  if (tabs > two + four) return '\t';
  if (two > 0 && two >= 0.25 * (two + four)) return '  ';
  return '    ';
}

function findCodeBlock(state, typeName) {
  const { selection } = state;
  if (selection instanceof NodeSelection && selection.node.type.name === typeName) {
    return { node: selection.node, pos: selection.from };
  }
  const { $from, $to } = selection;
  if ($from.parent.type.name !== typeName || !$from.sameParent($to)) return null;
  return { node: $from.parent, pos: $from.before() };
}

/* ------------------------------------------------------------------------------------------------
 * Extension
 * ---------------------------------------------------------------------------------------------- */

/** Folds / unfolds the given [pos, node] code blocks; a caret inside a folded one moves just after it. */
const PAIRS = { '"': '"', "'": "'", '`': '`', '(': ')', '[': ']', '{': '}' };

/** Typing a quote or an opening bracket over selected code puts the pair around it (like VS Code). */
function surroundSelection(view, text, typeName) {
  const { state } = view;
  const { selection } = state;
  if (!view.editable || !Object.hasOwn(PAIRS, text) || !(selection instanceof TextSelection) || selection.empty) return false;
  const { $from, $to, anchor, head, from, to } = selection;
  if ($from.parent.type.name !== typeName || !$from.sameParent($to)) return false;
  const tr = state.tr.insertText(PAIRS[text], to).insertText(text, from);
  tr.setSelection(TextSelection.create(tr.doc, anchor + 1, head + 1)); // still selected: another pair can follow
  view.dispatch(closeHistory(tr).scrollIntoView()); // its own undo step
  return true;
}

function foldCodeBlocks(tr, blocks, collapsed) {
  const pristine = tr.steps.length === 0;
  for (const [pos, node] of blocks) {
    if (!!node.attrs.collapsed === collapsed) continue;
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, collapsed });
    const { $head, $anchor } = tr.selection;
    if (collapsed && [$head, $anchor].some(($p) => $p.pos > pos && $p.pos < pos + node.nodeSize)) {
      tr.setSelection(Selection.near(tr.doc.resolve(pos + node.nodeSize), 1));
    }
  }
  if (pristine && tr.docChanged) tr.setMeta('addToHistory', false);
}

const VSCODE_MODE_MAP = {
  javascriptreact: 'javascript', typescriptreact: 'typescript', shellscript: 'bash', bat: 'dos',
  jsonc: 'json', 'objective-c': 'objectivec', 'objective-cpp': 'cpp', dockercompose: 'yaml', vb: 'vbnet',
};

export const SmartCodeBlock = CodeBlockLowlight.extend({
  name: 'codeBlock',

  addOptions() {
    return {
      ...this.parent?.(),
      lowlight,
      languageClassPrefix: 'language-',
      // Enter never leaves the block (Maj+Entrée / Ctrl+Entrée do, see ext/enterKeys.js).
      exitOnTripleEnter: false,
      exitOnArrowDown: true,
      exitOnArrowUp: true,
      defaultLanguage: null,
      enableTabIndentation: true,
      tabSize: 4,
      HTMLAttributes: {},
    };
  },

  addStorage() {
    return {
      detectLanguage,
      getLanguageLabel,
      getEffectiveLanguage,
      listLanguages,
      canonicalLanguage,
    };
  },

  addAttributes() {
    return {
      language: {
        default: null,
        parseHTML: (element) => {
          const fromClass = (node) => {
            for (const c of node?.classList || []) {
              const m = /^(?:language|lang|highlight-source)-(.+)$/.exec(c);
              if (m) return m[1];
            }
            return null;
          };
          const raw = element.getAttribute('data-language') || element.getAttribute('data-lang')
            || fromClass(element.querySelector('code')) || fromClass(element.firstElementChild)
            || fromClass(element) || fromClass(element.parentElement);
          return canonicalLanguage(raw);
        },
        rendered: false,
      },
      // Folded to its header (saved with the document; toggling it stays out of the undo history).
      collapsed: {
        default: false,
        parseHTML: (element) => element.getAttribute('data-collapsed') === 'true',
        renderHTML: (attrs) => (attrs.collapsed ? { 'data-collapsed': 'true' } : {}),
      },
      // Part of a `.md` file Carnet cannot show as formatting (HTML, front matter…): written back as it is.
      verbatim: {
        default: false,
        parseHTML: (element) => element.getAttribute('data-verbatim') === 'true',
        renderHTML: (attrs) => (attrs.verbatim ? { 'data-verbatim': 'true' } : {}),
      },
    };
  },

  renderHTML({ node, HTMLAttributes }) {
    const lang = node.attrs.language;
    return [
      'pre',
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, lang ? { 'data-language': lang } : {}),
      ['code', { class: lang ? `${this.options.languageClassPrefix}${lang}` : null }, 0],
    ];
  },

  addCommands() {
    const typeName = this.name;
    const toCodeBlock = (attributes) => ({ state, tr, dispatch, commands }) => {
      const type = state.schema.nodes[typeName];
      const language = canonicalLanguage(attributes?.language);
      if (tr.selection instanceof CellSelection) {
        // Selected cells: each one becomes one block of code, a line per line of text.
        if (dispatch) {
          changeCells(tr, (cell) => {
            const lines = [];
            cell.descendants((node) => { if (node.isTextblock) lines.push(textblockText(node)); return !node.isTextblock; });
            const text = lines.join('\n');
            return type.create({ language }, text ? state.schema.text(text) : null);
          });
        }
        return true;
      }
      const { $from, $to } = state.selection;
      const range = $from.blockRange($to);
      if (range && range.endIndex - range.startIndex > 1) {
        const children = [];
        for (let i = range.startIndex; i < range.endIndex; i++) children.push(range.parent.child(i));
        if (children.every((c) => c.isTextblock && !c.type.spec.code)
            && range.parent.canReplaceWith(range.startIndex, range.endIndex, type)) {
          if (dispatch) {
            const text = children.map(textblockText).join('\n');
            const node = type.create({ language }, text ? state.schema.text(text) : null);
            tr.replaceWith(range.start, range.end, node);
            tr.setSelection(TextSelection.create(tr.doc, range.start + 1 + text.length));
            tr.scrollIntoView();
          }
          return true;
        }
      }
      return commands.setNode(typeName, { language });
    };

    return {
      setCodeBlockCollapsed: (pos, collapsed) => ({ tr, dispatch }) => {
        const node = typeof pos === 'number' ? tr.doc.nodeAt(pos) : null;
        if (node?.type.name !== typeName) return false;
        if (dispatch) foldCodeBlocks(tr, [[pos, node]], !!collapsed);
        return true;
      },

      setAllCodeBlocksCollapsed: (collapsed) => ({ tr, dispatch }) => {
        const found = [];
        tr.doc.descendants((node, pos) => { if (node.type.name === typeName) found.push([pos, node]); return !node.isTextblock; });
        if (dispatch) foldCodeBlocks(tr, found, !!collapsed);
        return true;
      },

      setCodeBlock: (attributes) => (props) => toCodeBlock(attributes)(props),

      toggleCodeBlock: (attributes) => (props) => {
        const { state, tr, dispatch, commands } = props;
        if (tr.selection instanceof CellSelection && everyCell(tr, (node) => node.type.name === typeName)) {
          const toLines = (node) => node.textContent.split('\n')
            .map((l) => state.schema.nodes.paragraph.create(null, l ? state.schema.text(l) : null));
          return !dispatch || changeCells(tr, (cell) => cell.content.content.flatMap(toLines));
        }
        const found = findCodeBlock(state, typeName);
        if (!found) {
          const { $from } = state.selection;
          for (let dpt = $from.depth; dpt > 0; dpt--) {
            if ($from.node(dpt).type.name === typeName) return commands.toggleNode(typeName, 'paragraph', attributes);
          }
          return toCodeBlock(attributes)(props);
        }
        // Code block → one paragraph per line, keeping the caret on the same line/column.
        const { node, pos } = found;
        const paragraph = state.schema.nodes.paragraph;
        const $pos = state.doc.resolve(pos);
        const index = $pos.index();
        if (!paragraph || !$pos.parent.canReplaceWith(index, index + 1, paragraph)) {
          return commands.toggleNode(typeName, 'paragraph', attributes);
        }
        if (dispatch) {
          const text = node.textContent;
          const lines = text.split('\n');
          const paras = lines.map((l) => paragraph.create(null, l ? state.schema.text(l) : null));
          const start = pos + 1;
          const mapOffset = (abs) => {
            const off = Math.min(Math.max(abs - start, 0), text.length);
            const before = text.slice(0, off);
            const lineIdx = countLines(before) - 1;
            const col = off - (before.lastIndexOf('\n') + 1);
            let p = pos;
            for (let i = 0; i < lineIdx; i++) p += lines[i].length + 2;
            return p + 1 + col;
          };
          const { anchor, head } = state.selection;
          const inside = state.selection instanceof TextSelection;
          tr.replaceWith(pos, pos + node.nodeSize, paras);
          const sel = inside
            ? TextSelection.create(tr.doc, mapOffset(anchor), mapOffset(head))
            : TextSelection.create(tr.doc, pos + 1);
          tr.setSelection(sel).scrollIntoView();
        }
        return true;
      },

      setCodeBlockLanguage: (lang, pos) => ({ state, tr, dispatch }) => {
        let target = null;
        if (typeof pos === 'number') {
          const n = state.doc.nodeAt(pos);
          if (n?.type.name === typeName) target = { node: n, pos };
        } else {
          const { $from } = state.selection;
          if (state.selection instanceof NodeSelection && state.selection.node.type.name === typeName) {
            target = { node: state.selection.node, pos: state.selection.from };
          } else {
            for (let dpt = $from.depth; dpt > 0; dpt--) {
              if ($from.node(dpt).type.name === typeName) { target = { node: $from.node(dpt), pos: $from.before(dpt) }; break; }
            }
          }
        }
        if (!target) return false;
        const language = canonicalLanguage(lang);
        if ((target.node.attrs.language || null) === language) return true;
        if (dispatch) tr.setNodeMarkup(target.pos, undefined, { ...target.node.attrs, language });
        return true;
      },
    };
  },

  addKeyboardShortcuts() {
    const typeName = this.name;
    const parent = this.parent?.() || {};
    const inCode = (state) => {
      const { $from, $to } = state.selection;
      return $from.parent.type.name === typeName && $from.sameParent($to) ? $from.parent : null;
    };

    return {
      ...parent,

      Enter: ({ editor }) => {
        const { state } = editor;
        const node = inCode(state);
        if (!node) return false;
        const { $from, $to, empty } = state.selection;
        const start = $from.start();
        const text = node.textContent;
        const fromOff = $from.parentOffset;
        const toOff = $to.parentOffset;

        // Exit on triple Enter (two trailing blank lines, caret at the very end) — off by default.
        if (this.options.exitOnTripleEnter && empty && fromOff === text.length) {
          const m = /\n[ \t]*\n[ \t]*$/.exec(text);
          if (m) {
            return editor.chain()
              .command(({ tr }) => { tr.delete(start + m.index, start + text.length); return true; })
              .exitCode()
              .run();
          }
        }

        const lineStart = text.lastIndexOf('\n', fromOff - 1) + 1;
        const indent = /^[ \t]*/.exec(text.slice(lineStart, fromOff))[0];
        const before = text[fromOff - 1];
        const after = text[toOff];
        const pairs = { '{': '}', '[': ']', '(': ')' };
        let insert = `\n${indent}`;
        let caret = insert.length;
        if (before && pairs[before]) {
          const unit = indentUnitFor(text);
          if (after === pairs[before]) {
            insert = `\n${indent}${unit}\n${indent}`;
            caret = 1 + indent.length + unit.length;
          } else {
            insert += unit;
            caret = insert.length;
          }
        }
        return editor.commands.command(({ tr }) => {
          tr.insertText(insert, $from.pos, $to.pos);
          tr.setSelection(TextSelection.create(tr.doc, $from.pos + caret));
          tr.scrollIntoView();
          return true;
        });
      },

      // Fallback only: ext/enterKeys.js (higher priority) makes Ctrl+Entrée an alias of Maj+Entrée in rich docs.
      'Mod-Enter': ({ editor }) => {
        if (!inCode(editor.state)) return false;
        return editor.commands.exitCode();
      },

      Tab: ({ editor }) => {
        const { state } = editor;
        const node = inCode(state);
        if (!node) return false;
        const { $from, $to, empty } = state.selection;
        const start = $from.start();
        const text = node.textContent;
        const unit = indentUnitFor(text);
        const fromOff = $from.parentOffset;
        const toOff = $to.parentOffset;
        const selected = text.slice(fromOff, toOff);
        if (empty || !selected.includes('\n')) {
          let insert = unit;
          if (unit !== '\t') {
            const col = fromOff - (text.lastIndexOf('\n', fromOff - 1) + 1);
            insert = ' '.repeat(unit.length - (col % unit.length));
          }
          return editor.commands.command(({ tr }) => {
            tr.insertText(insert, $from.pos, $to.pos);
            tr.scrollIntoView();
            return true;
          });
        }
        // Indent every line touched by the selection.
        const lineStarts = [];
        let ls = text.lastIndexOf('\n', fromOff - 1) + 1;
        const lastLineEnd = toOff > fromOff && text[toOff - 1] === '\n' ? toOff - 1 : toOff;
        while (ls <= lastLineEnd) {
          lineStarts.push(ls);
          const nl = text.indexOf('\n', ls);
          if (nl === -1 || nl >= lastLineEnd) break;
          ls = nl + 1;
        }
        return editor.commands.command(({ tr }) => {
          for (let i = lineStarts.length - 1; i >= 0; i--) {
            const lineText = text.slice(lineStarts[i], text.indexOf('\n', lineStarts[i]) === -1 ? text.length : text.indexOf('\n', lineStarts[i]));
            if (!lineText.trim() && lineStarts.length > 1) continue; // don't indent blank lines
            tr.insertText(unit, start + lineStarts[i]);
          }
          const fromAtLineStart = fromOff === text.lastIndexOf('\n', fromOff - 1) + 1;
          const a = tr.mapping.map($from.pos, fromAtLineStart ? -1 : 1);
          const b = tr.mapping.map($to.pos, 1);
          tr.setSelection(TextSelection.create(tr.doc, a, b));
          return true;
        });
      },

      'Shift-Tab': ({ editor }) => {
        const { state } = editor;
        const node = inCode(state);
        if (!node) return false;
        const { $from, $to } = state.selection;
        const start = $from.start();
        const text = node.textContent;
        const unit = indentUnitFor(text);
        const width = unit === '\t' ? 4 : unit.length;
        const fromOff = $from.parentOffset;
        const toOff = $to.parentOffset;
        const lastLineEnd = toOff > fromOff && text[toOff - 1] === '\n' ? toOff - 1 : toOff;
        const lineStarts = [];
        let ls = text.lastIndexOf('\n', fromOff - 1) + 1;
        while (ls <= lastLineEnd) {
          lineStarts.push(ls);
          const nl = text.indexOf('\n', ls);
          if (nl === -1 || nl >= lastLineEnd) break;
          ls = nl + 1;
        }
        return editor.commands.command(({ tr }) => {
          const anchor = state.selection.anchor;
          const head = state.selection.head;
          for (let i = lineStarts.length - 1; i >= 0; i--) {
            const s = lineStarts[i];
            let n = 0;
            if (text[s] === '\t') n = 1;
            else while (n < width && text[s + n] === ' ') n++;
            if (n) tr.delete(start + s, start + s + n);
          }
          if (tr.docChanged) {
            tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(anchor, -1), tr.mapping.map(head, -1)));
          }
          return true; // always swallow Shift-Tab inside code (keeps focus in the editor)
        });
      },

      Backspace: ({ editor }) => {
        const { state } = editor;
        const { empty, $anchor } = state.selection;
        if (!empty || $anchor.parent.type.name !== typeName) return false;
        // Empty block, or caret at the very start of the document → back to normal text.
        if ($anchor.parent.content.size === 0 || $anchor.pos === 1) return editor.commands.toggleCodeBlock();
        return false;
      },

      'Mod-a': ({ editor }) => {
        const { state } = editor;
        const node = inCode(state);
        if (!node || node.content.size === 0) return false;
        const { $from } = state.selection;
        const from = $from.start();
        const to = $from.end();
        const sel = state.selection;
        if (sel.from === from && sel.to === to) return false; // second press: whole document
        return editor.commands.command(({ tr }) => {
          tr.setSelection(TextSelection.create(tr.doc, from, to));
          return true;
        });
      },
    };
  },

  addInputRules() {
    const type = this.type;
    const getAttributes = (match) => ({ language: canonicalLanguage(match[1]) });
    return [
      textblockTypeInputRule({ find: /^```([\w#+.-]+)?[\s\n]$/, type, getAttributes }),
      textblockTypeInputRule({ find: /^~~~([\w#+.-]+)?[\s\n]$/, type, getAttributes }),
    ];
  },

  addProseMirrorPlugins() {
    const typeName = this.name;
    const editor = this.editor;
    const pastePlugin = new Plugin({
      key: new PluginKey('carnetCodePaste'),
      props: {
        handlePaste: (view, event, slice) => {
          const { state } = view;
          const { $from, $to } = state.selection;
          const inside = $from.parent.type.name === typeName && $from.sameParent($to);
          const plainText = event.clipboardData?.getData('text/plain') ?? '';

          if (inside) {
            let text = plainText;
            if (!text && slice?.content?.size) text = slice.content.textBetween(0, slice.content.size, '\n', leafToText);
            text = text.replace(/\r\n?/g, '\n');
            if (!text) return false;
            view.dispatch(state.tr.insertText(text).scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'));
            return true;
          }

          // Code copied from VS Code (multi-line) becomes a code block with its language (rich docs only).
          if (editor?.storage?.plainGuard?.mode === 'plain') return false;
          const vscode = event.clipboardData?.getData('vscode-editor-data');
          if (!vscode || !plainText || !plainText.includes('\n')) return false;
          let mode = null;
          try { mode = JSON.parse(vscode)?.mode ?? null; } catch { mode = null; }
          if (!mode || mode === 'plaintext' || mode === 'markdown') return false;
          const language = canonicalLanguage(VSCODE_MODE_MAP[mode] || mode);
          const text = plainText.replace(/\r\n?/g, '\n').replace(/\n$/, '');
          const type = state.schema.nodes[typeName];
          const tr = state.tr.replaceSelectionWith(type.create({ language }, text ? state.schema.text(text) : null));
          if (tr.selection.$from.parent.type !== type) {
            tr.setSelection(TextSelection.near(tr.doc.resolve(Math.max(0, tr.selection.from - 2))));
          }
          tr.setMeta('paste', true).setMeta('uiEvent', 'paste').scrollIntoView();
          view.dispatch(tr);
          return true;
        },
      },
    });
    const surroundPlugin = new Plugin({
      key: new PluginKey('carnetCodeSurround'),
      props: {
        // (not while composing: the provisional text of an input method comes here several times)
        handleTextInput: (view, _from, _to, text) => !view.composing && surroundSelection(view, text, typeName),
        handleDOMEvents: {
          // Before the browser replaces the selection: when the typed character is also the first or last selected
          // one, the change it makes looks like a mere deletion and handleTextInput is not called.
          beforeinput(view, event) {
            if (view.composing || event.inputType !== 'insertText' || !event.data) return false;
            if (!surroundSelection(view, event.data, typeName)) return false;
            event.preventDefault();
            return true;
          },
        },
      },
    });
    // The caret can't stay in a folded block: search, undo, arrow keys… unfold it.
    const unfoldPlugin = new Plugin({
      key: new PluginKey('carnetCodeFold'),
      appendTransaction(trs, _old, state) {
        if (!trs.some((tr) => tr.selectionSet || tr.docChanged)) return null;
        const { $head, $anchor } = state.selection;
        const hits = [$head, $anchor].filter(($p) => $p.parent.type.name === typeName && $p.parent.attrs.collapsed);
        if (!hits.length) return null;
        const tr = state.tr;
        for (const $p of hits) tr.setNodeMarkup($p.before(), undefined, { ...$p.parent.attrs, collapsed: false });
        return tr.setMeta('addToHistory', false);
      },
    });
    return [pastePlugin, surroundPlugin, createHighlightPlugin(typeName), unfoldPlugin];
  },

  addNodeView() {
    return (props) => new CodeBlockView(props);
  },
});

export default SmartCodeBlock;
