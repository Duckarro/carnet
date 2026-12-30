// Editor factory: assembles the TipTap extension list for a Carnet document.
import { SpellCheck } from './ext/spellcheck.js';
import { RewriteMarks } from './ext/rewriteMarks.js';
import { Editor, Extension, getSchema } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import Highlight from '@tiptap/extension-highlight';
import Code from '@tiptap/extension-code';
import Strike from '@tiptap/extension-strike';
import HardBreak from '@tiptap/extension-hard-break';

import { Spoiler } from './ext/spoiler.js';
import { Subtext } from './ext/subtext.js';
import { Divider } from './ext/divider.js';
import { Group } from './ext/group.js';
import { SmartCodeBlock } from './ext/codeblock.js';
import { SmartLink } from './ext/smartlink.js';
import { PlainGuard } from './ext/plainGuard.js';
import { Search } from './ext/search.js';
import { TextAlign } from './ext/textAlign.js';
import { CarnetTaskItem, CarnetTaskList } from './ext/checklist.js';
import { TableKit, repairTables } from './ext/table.js';
import { TableHandles } from './ext/tableHandles.js';
import { EnterKeys } from './ext/enterKeys.js';
import { clipboardTextParser, clipboardTextSerializer } from './ext/clipboard.js';
import { t } from '../i18n.js';
import { IS_MAC } from '../platform.js';

/** Check list shortcut (Ctrl+Maj+4) — `toggleTaskList()`; TipTap's Mod-Shift-9 is our ordered list. */
export { CHECK_LIST_SHORTCUT, TOGGLE_CHECK_SHORTCUT } from './ext/checklist.js';

/**
 * Named highlight colors understood by the `highlight` mark. The toolbar offers the first five plus a custom
 * color ('#rrggbb'); 'orange' is no longer offered but stays valid so older documents keep their highlights.
 */
export const HIGHLIGHT_COLORS = ['yellow', 'green', 'blue', 'pink', 'purple', 'orange'];

/**
 * Strikethrough shortcut. TipTap's default (Mod-Shift-s) can never fire: Ctrl+Maj+S is "Enregistrer sous"
 * (Notepad standard) and Mod-Shift-x is the spoiler. Ctrl+Maj+5 is free and layout independent
 * (prosemirror-keymap falls back to the key code when Shift changes the character).
 */
export const STRIKE_SHORTCUT = IS_MAC ? 'Mod-Alt-5' : 'Mod-Shift-5'; // ⇧⌘3 to ⇧⌘5 are taken by macOS

/**
 * Block style shortcuts matched on the physical key (event.code): TipTap's Ctrl+Alt+<digit> cannot work on
 * layouts where Ctrl+Alt is AltGr (French AZERTY: ~ # { [ … on the digit row).
 */
// Labels in French notation (« Maj »): shown through shortcutLabel() (ui/toolbar.js) in the UI language.
export const STYLE_SHORTCUTS = Object.freeze(IS_MAC
  ? { h1: 'Ctrl+Alt+1', h2: 'Ctrl+Alt+2', h3: 'Ctrl+Alt+3', paragraph: 'Ctrl+Alt+0' }
  : { h1: 'Ctrl+Maj+1', h2: 'Ctrl+Maj+2', h3: 'Ctrl+Maj+3', paragraph: 'Ctrl+Maj+0' });
const STYLE_CODES = { Digit1: 1, Digit2: 2, Digit3: 3, Digit0: 0 };

/**
 * Highlight color value → a named color of HIGHLIGHT_COLORS or a custom '#rrggbb' (lower case); null when unusable.
 * Accepts '#rgb', and the 'rgb(r, g, b)' form browsers give for inline background colors (pasted HTML).
 */
export function normalizeHighlightColor(value) {
  const s = String(value ?? '').trim().toLowerCase();
  if (HIGHLIGHT_COLORS.includes(s)) return s;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s);
  if (hex) return hex[1].length === 3 ? `#${hex[1].replace(/./g, (c) => c + c)}` : s;
  const rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/.exec(s);
  if (rgb) {
    if (rgb[4] !== undefined && parseFloat(rgb[4]) === 0) return null; // fully transparent
    return `#${rgb.slice(1, 4).map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('')}`;
  }
  return null;
}

/** True for a custom (hex) highlight color, false for a named one. */
export const isCustomHighlightColor = (color) => /^#[0-9a-f]{6}$/.test(String(color ?? ''));

// Last highlight color used in this window (toolbar split button, Ctrl+Maj+H, context menu « Surligner »).
let lastHighlightColor = 'yellow';
/** The color Ctrl+Maj+H and the toolbar's main highlight button apply: named color or '#rrggbb'. */
export function getLastHighlightColor() { return lastHighlightColor; }
/** Remembers `color` (named or hex) as the last highlight color; unusable values are ignored. */
export function setLastHighlightColor(color) {
  const c = normalizeHighlightColor(color);
  if (c) lastHighlightColor = c;
}

/** Toggles the last highlight color: removes it when the selection already has it, else applies it. */
function toggleLastHighlight(editor) {
  const color = lastHighlightColor;
  return editor.isActive('highlight', { color })
    ? editor.commands.unsetHighlight()
    : editor.commands.setHighlight({ color });
}

// Custom colors render as data-color="custom" + the `--hl-color` CSS variable; styles/highlight.css turns it
// into a background that stays readable in both themes (the raw color is never used as is).
const CarnetHighlight = Highlight.extend({
  addAttributes() {
    return {
      color: {
        default: 'yellow',
        parseHTML: (el) => {
          const named = normalizeHighlightColor(el.getAttribute('data-color'));
          if (named) return named;
          return normalizeHighlightColor(el.style?.getPropertyValue('--hl-color'))
            || normalizeHighlightColor(el.style?.backgroundColor)
            || 'yellow';
        },
        renderHTML: (attrs) => {
          const c = normalizeHighlightColor(attrs.color) || 'yellow';
          return isCustomHighlightColor(c) ? { 'data-color': 'custom', style: `--hl-color: ${c}` } : { 'data-color': c };
        },
      },
    };
  },
  // TipTap's Mod-Shift-h always toggles the default (yellow); Carnet's uses the last color picked.
  addKeyboardShortcuts() {
    return { 'Mod-Shift-h': () => toggleLastHighlight(this.editor) };
  },
}).configure({ multicolor: true });

const CarnetStrike = Strike.extend({
  addKeyboardShortcuts() {
    return { [STRIKE_SHORTCUT]: () => this.editor.commands.toggleStrike() };
  },
});

// Hard breaks stay in the schema (older documents, pasted HTML) but the keyboard never inserts them:
// Maj+Entrée leaves the current element and Ctrl+Entrée toggles check items (ext/enterKeys.js).
const CarnetHardBreak = HardBreak.extend({
  addKeyboardShortcuts() {
    return {};
  },
});

const StyleKeys = Extension.create({
  name: 'carnetStyleKeys',
  addProseMirrorPlugins() {
    const { editor } = this;
    return [new Plugin({
      props: {
        handleKeyDown(_view, e) {
          if (e.isComposing || (IS_MAC ? !e.metaKey || !e.altKey || e.shiftKey : !(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey)) return false;
          const level = STYLE_CODES[e.code];
          if (level === undefined) return false;
          if (level === 0) editor.commands.setParagraph();
          else editor.commands.toggleHeading({ level });
          return true;
        },
      },
    })];
  },
});

/** The extension list used by every Carnet editor (also the source of the document schema). */
function buildExtensions({ mode = 'plain', onNeedsRich } = {}) {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3, 4, 5, 6] }, // 4 to 6: only from `.md` files and "#### " typed
      codeBlock: false,
      horizontalRule: false,
      link: false,
      code: false,
      strike: false,
      hardBreak: false,
      trailingNode: { node: 'paragraph' },
    }),
    CarnetHardBreak,
    CarnetStrike,
    // Discord allows ||`code`|| and **`code`**: inline code only excludes itself.
    Code.extend({ excludes: 'code' }),
    CarnetHighlight,
    Spoiler,
    Subtext,
    Divider,
    Group,
    SmartCodeBlock,
    SmartLink,
    TextAlign,
    CarnetTaskList,
    CarnetTaskItem,
    ...TableKit,
    TableHandles,
    PlainGuard.configure({ mode, onNeedsRich: (retry) => onNeedsRich?.(retry) }),
    Search,
    StyleKeys,
    EnterKeys,
    SpellCheck,
    RewriteMarks,
  ];
}

let carnetSchema = null;

/** ProseMirror schema of a Carnet document (same extension list as createEditor), built once. */
export function getCarnetSchema() {
  if (!carnetSchema) carnetSchema = getSchema(buildExtensions());
  return carnetSchema;
}

/** User-facing message, translated when thrown (UI language at that moment). */
const errInvalidContent = () => t('Le document est endommagé ou contient des éléments que cette version de Carnet ne reconnaît pas.');

/**
 * @param {object} opts
 * @param {HTMLElement} opts.element           mount point
 * @param {object|string|null} opts.content    PM JSON (preferred) or HTML
 * @param {'plain'|'rich'} opts.mode
 * @param {(editor) => void} [opts.onUpdate]
 * @param {(editor) => void} [opts.onSelectionUpdate]
 * @param {(retry: () => void) => void} [opts.onNeedsRich]
 * @param {boolean} [opts.markdownShortcuts=true]  typing `**x**`, `# ` … converts (input rules)
 *
 * Throws an Error (message in the UI language) when `content` (PM JSON) does not fit the schema: TipTap would otherwise
 * silently replace it with an empty document, which a later save would write over the file.
 * Malformed tables (overlapping merged cells, missing cells, invalid attributes) are repaired first.
 * The returned editor is already normalized (trailing paragraph…), so its first state can serve
 * as the clean baseline.
 */
export function createEditor({
  element, content = null, mode = 'plain', onUpdate, onSelectionUpdate, onNeedsRich,
  markdownShortcuts = true,
}) {
  let initial = content ?? { type: 'doc', content: [{ type: 'paragraph' }] };
  if (initial && typeof initial === 'object') {
    try {
      const doc = getCarnetSchema().nodeFromJSON(initial);
      const repaired = repairTables(doc);
      repaired.check();
      if (repaired !== doc) initial = repaired.toJSON();
    } catch (err) {
      console.warn('[carnet] invalid document content', err);
      throw new Error(errInvalidContent());
    }
  }
  const editor = new Editor({
    element,
    content: initial,
    enableInputRules: markdownShortcuts,
    enablePasteRules: markdownShortcuts,
    autofocus: false,
    editorProps: {
      attributes: {
        class: 'carnet-doc',
        spellcheck: 'false', // Carnet draws its own marks: ext/spellcheck.js, setSpellOptions()
      },
      // One "\n" between lines in the text/plain clipboard flavour, and one paragraph per pasted line
      // (ext/clipboard.js) — direct props win over TipTap's core serializer, which writes "\n\n".
      clipboardTextSerializer,
      clipboardTextParser,
    },
    extensions: buildExtensions({ mode, onNeedsRich }),
    onUpdate: ({ editor: ed }) => onUpdate?.(ed),
    onSelectionUpdate: ({ editor: ed }) => onSelectionUpdate?.(ed),
  });
  // Let normalizing plugins (TrailingNode appends an empty paragraph after a final heading, list,
  // group…) run now, before the app takes its clean baseline: otherwise the first click or focus
  // would change the document and mark the freshly opened tab as modified.
  editor.view.dispatch(editor.state.tr.setMeta('carnetSilent', true).setMeta('addToHistory', false));
  return editor;
}
