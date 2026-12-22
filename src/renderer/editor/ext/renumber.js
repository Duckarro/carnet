// « Réorganiser la numérotation »: puts the numbers of the selected lines / lists back in order.
// - Real numbered lists: adjacent ones are joined; one interrupted by other blocks continues where the
//   previous one stopped (3. … then 4., not 5.).
// - Numbers typed by hand ("3. text", "3) text", plain documents included): each indentation level counts
//   from its first number.
// The first number is kept. A heading or a divider starts a new count.
import { icon } from '../../ui/icons.js';
import { t } from '../../i18n.js';

const TYPED = /^([ \t]*)(\d{1,9})([.)])(?=\s|$)/;
const BREAKS = new Set(['heading', 'divider', 'group']);
const width = (ws) => [...ws].reduce((n, c) => n + (c === '\t' ? 4 : 1), 0);

/**
 * Renumbers what lies between `from` and `to` (in `tr`).
 * @returns {{ count: number, changed: boolean }} count = numbered lines / items found
 */
function renumberTr(tr, from, to) {
  const { doc } = tr;
  let count = 0;
  const edits = [];                 // typed numbers: { from, to, text }
  const lists = [];                 // [{ pos, start }]
  const joins = [];                 // boundaries between adjacent lists

  const walk = (parent, base) => { // base = position of the parent's content
    let next = null;                // number the next ordered list of this parent continues with
    let levels = [];                // typed numbers: [{ indent, next }], outermost first
    let prevList = false;
    parent.forEach((node, offset) => {
      const pos = base + offset;
      const name = node.type.name;
      const inside = pos < to && pos + node.nodeSize > from;
      if (!inside) return;
      if (BREAKS.has(name)) { next = null; levels = []; }
      if (name === 'orderedList') {
        const start = Number(node.attrs.start) || 1;
        count += node.childCount;
        const want = next ?? start;
        if (prevList) joins.push(pos);
        else if (want !== start) lists.push({ pos, start: want });
        next = want + node.childCount;
        levels = [];
      } else if (name === 'paragraph') {
        const m = TYPED.exec(node.textBetween(0, node.content.size, '\n', '\ufffc'));
        if (m) {
          count++;
          const indent = width(m[1]);
          while (levels.length && levels[levels.length - 1].indent > indent) levels.pop();
          let level = levels[levels.length - 1];
          if (!level || level.indent < indent) { level = { indent, next: Number(m[2]) }; levels.push(level); }
          const text = String(level.next++);
          const at = pos + 1 + m[1].length;
          if (text !== m[2]) edits.push({ from: at, to: at + m[2].length, text });
        }
      }
      prevList = name === 'orderedList';
      if (!node.isTextblock && !node.isAtom) walk(node, pos + 1);
    });
  };
  walk(doc, 0);

  for (const { pos, start } of lists) tr.setNodeMarkup(pos, undefined, { ...doc.nodeAt(pos).attrs, start });
  const base = tr.steps.length; // attribute changes moved nothing
  for (const e of edits) {
    const map = tr.mapping.slice(base);
    tr.insertText(e.text, map.map(e.from, 1), map.map(e.to, -1));
  }
  const map = tr.mapping.slice(base);
  for (const pos of joins.map((p) => map.map(p)).reverse()) tr.join(pos);
  return { count, changed: tr.docChanged };
}

/** Context-menu item when the selection holds at least two numbered lines; [] otherwise. */
export function renumberContextItems(editor) {
  if (!editor || editor.isDestroyed || !editor.isEditable) return [];
  const { from, to, empty } = editor.state.selection;
  if (empty) return [];
  const probe = renumberTr(editor.state.tr, from, to);
  if (probe.count < 2) return [];
  return [{
    label: t('Réorganiser la numérotation'),
    icon: icon('orderedList', 16),
    disabled: !probe.changed,
    action: () => {
      const tr = editor.state.tr;
      const { selection } = editor.state;
      renumberTr(tr, selection.from, selection.to);
      if (tr.docChanged) editor.view.dispatch(tr.scrollIntoView());
      editor.view.focus();
    },
  }];
}
