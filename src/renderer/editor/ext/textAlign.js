// TextAlign (owner align-accents): horizontal alignment of textblocks — Gauche / Centre / Droite / Justifié.
//
// Global attribute `textAlign` ('center' | 'right' | 'justify' | null; null = default, left) on the textblock
// types below. Rendered as style="text-align:…" + data-align (styles/textalign.css); parsed back from the
// inline style (paste from Word / web pages) or data-align. Kept when a block is split (Enter).
//
// Also hosts the ordered-list fallback shortcut: Ctrl+Maj+7 is now the "&" accent dead key
// (app/accents.js: Ctrl+& then o → œ), so lists get Ctrl+Maj+9.
import { Extension } from '@tiptap/core';
import { t } from '../../i18n.js';

export const TEXT_ALIGN_TYPES = Object.freeze(['paragraph', 'heading', 'subtext', 'groupTitle', 'divider']);
export const TEXT_ALIGNS = Object.freeze(['left', 'center', 'right', 'justify']);

/** Keyboard shortcuts (TipTap notation) — the toolbar formats them for its tooltips. */
export const TEXT_ALIGN_SHORTCUTS = Object.freeze({
  left: 'Mod-Shift-l',
  center: 'Mod-Shift-e',
  right: 'Mod-Shift-r',
  justify: 'Mod-Shift-j',
});
export const ORDERED_LIST_SHORTCUT = 'Mod-Shift-9';

/** Labels (toolbar / menus) in the current UI language: getters, read them when the label is shown. */
export const TEXT_ALIGN_LABELS = Object.freeze({
  get left() { return t('Aligner à gauche'); },
  get center() { return t('Centrer'); },
  get right() { return t('Aligner à droite'); },
  get justify() { return t('Justifier'); },
});

/** CSS / user value → stored attribute value (null for the default left alignment, undefined if unknown). */
export function normalizeTextAlign(value) {
  if (value == null) return null;
  const v = String(value).trim().toLowerCase().replace(/^-(webkit|moz)-/, '');
  if (!v || v === 'left' || v === 'start' || v === 'initial' || v === 'inherit' || v === 'auto') return null;
  if (v === 'center' || v === 'centre' || v === 'middle') return 'center';
  if (v === 'right' || v === 'end') return 'right';
  if (v === 'justify' || v === 'justify-all') return 'justify';
  return undefined;
}

const isAlignable = (node) => node.isTextblock && TEXT_ALIGN_TYPES.includes(node.type.name);

/**
 * Alignment of the selection ('left' | 'center' | 'right' | 'justify'), from the first alignable textblock
 * touched by the selection; null when the selection holds none (e.g. inside a code block).
 * @param {import('@tiptap/pm/state').EditorState} state
 */
export function getTextAlign(state) {
  const { from, to } = state.selection;
  let found = null;
  state.doc.nodesBetween(from, to, (node) => {
    if (found) return false;
    if (isAlignable(node)) { found = node.attrs.textAlign || 'left'; return false; }
    return true;
  });
  return found;
}

/** Sets textAlign on every alignable textblock of the selection. Returns false when there is none. */
function applyAlign(value) {
  return ({ tr, dispatch }) => {
    let applicable = false;
    for (const range of tr.selection.ranges) {
      const from = range.$from.pos;
      const to = range.$to.pos;
      tr.doc.nodesBetween(from, to, (node, pos) => {
        if (!isAlignable(node)) return !node.isTextblock; // no need to descend into textblocks
        applicable = true;
        if (dispatch && (node.attrs.textAlign ?? null) !== value) tr.setNodeAttribute(pos, 'textAlign', value);
        return false;
      });
    }
    return applicable;
  };
}

export const TextAlign = Extension.create({
  name: 'textAlign',

  addOptions() {
    return { types: TEXT_ALIGN_TYPES };
  },

  addGlobalAttributes() {
    return [{
      types: this.options.types,
      attributes: {
        textAlign: {
          default: null,
          keepOnSplit: true,
          parseHTML: (el) => {
            const fromStyle = normalizeTextAlign(el.style?.textAlign);
            if (fromStyle !== undefined && el.style?.textAlign) return fromStyle;
            const fromData = normalizeTextAlign(el.getAttribute('data-align'));
            return fromData === undefined ? null : fromData;
          },
          renderHTML: (attrs) => {
            const v = normalizeTextAlign(attrs.textAlign);
            if (!v) return {};
            return { style: `text-align: ${v}`, 'data-align': v };
          },
        },
      },
    }];
  },

  addCommands() {
    return {
      setTextAlign: (align) => (props) => {
        const value = normalizeTextAlign(align);
        if (value === undefined) return false;
        return applyAlign(value)(props);
      },
      unsetTextAlign: () => (props) => applyAlign(null)(props),
    };
  },

  addKeyboardShortcuts() {
    const shortcuts = {};
    for (const align of TEXT_ALIGNS) {
      shortcuts[TEXT_ALIGN_SHORTCUTS[align]] = () => this.editor.commands.setTextAlign(align);
    }
    // Ordered list: StarterKit's Mod-Shift-7 is taken by the "&" accent dead key (œ, æ, ß).
    shortcuts[ORDERED_LIST_SHORTCUT] = () => this.editor.commands.toggleOrderedList();
    return shortcuts;
  },
});

export default TextAlign;
