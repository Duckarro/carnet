// Subtext node — Discord "-# " mini text. A textblock rendered as <p class="subtext">.
import { Node, mergeAttributes, textblockTypeInputRule } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';

export const SUBTEXT_SHORTCUT = 'Mod-Alt-m';

/** Inserts an empty paragraph after the textblock holding the cursor and moves the caret into it. */
function exitToParagraph(tr, $from) {
  const paragraph = tr.doc.type.schema.nodes.paragraph;
  const depth = $from.depth;
  const parent = $from.node(depth - 1);
  const index = $from.index(depth - 1) + 1;
  if (!parent.canReplaceWith(index, index, paragraph)) return false;
  const pos = $from.after(depth);
  tr.insert(pos, paragraph.create());
  tr.setSelection(TextSelection.create(tr.doc, pos + 1));
  tr.scrollIntoView();
  return true;
}

export const Subtext = Node.create({
  name: 'subtext',
  group: 'block',
  content: 'inline*',
  defining: true,

  addOptions() {
    return { HTMLAttributes: {} };
  },

  parseHTML() {
    return [
      { tag: 'p.subtext', priority: 60 },
      { tag: 'p[data-subtext]', priority: 60 },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ['p', mergeAttributes({ class: 'subtext' }, this.options.HTMLAttributes, HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setSubtext: () => ({ commands }) => commands.setNode(this.name),
      toggleSubtext: () => ({ commands }) => commands.toggleNode(this.name, 'paragraph'),
    };
  },

  addKeyboardShortcuts() {
    const isHere = () => {
      const { selection } = this.editor.state;
      return selection.$from.parent.type === this.type && selection.$to.parent === selection.$from.parent;
    };
    const enter = () => {
      if (!isHere()) return false;
      const { selection } = this.editor.state;
      const { $from, empty } = selection;
      // Empty mini text + Enter → back to normal text (like leaving a list).
      if (empty && $from.parent.content.size === 0) return this.editor.commands.setNode('paragraph');
      // At the end → the next line is normal text, never another mini text.
      if (empty && $from.parentOffset === $from.parent.content.size) {
        return this.editor.commands.command(({ tr, dispatch }) => {
          if (!dispatch) return true;
          return exitToParagraph(tr, tr.selection.$from);
        });
      }
      return false; // split in the middle keeps both halves as mini text
    };
    return {
      [SUBTEXT_SHORTCUT]: () => this.editor.commands.toggleSubtext(),
      Enter: enter,
      Backspace: () => {
        if (!isHere()) return false;
        const { $from, empty } = this.editor.state.selection;
        if (!empty || $from.parentOffset !== 0) return false;
        // Right after typing "-# ": restore the typed characters instead.
        if (this.editor.commands.undoInputRule()) return true;
        return this.editor.commands.setNode('paragraph');
      },
    };
  },

  addInputRules() {
    return [
      textblockTypeInputRule({
        find: /^-#\s$/,
        type: this.type,
      }),
    ];
  },
});

export default Subtext;
