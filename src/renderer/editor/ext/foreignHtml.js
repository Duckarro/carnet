// Text copied from word processors: markup that the schema would misread, rewritten as ordinary HTML before it is parsed
// (used by cleanPastedHTML in tableClipboard.js, on an inert document). Each function returns true when it changed something.

const BLOCK = /^(?:P|DIV|H[1-6]|UL|OL|TABLE|BLOCKQUOTE|PRE|HR)$/;

/** Word item: <p style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">1.   </span>text</p> */
function wordItem(el) {
  if (el?.tagName !== 'P') return null;
  const m = /mso-list:\s*l(\d+)\s+level(\d+)\s+lfo(\d+)/i.exec(el.getAttribute('style') || '');
  const mark = m && [...el.querySelectorAll('span[style]')].find((s) => /mso-list:\s*ignore/i.test(s.getAttribute('style')));
  if (!mark) return null;
  const text = mark.textContent.trim();
  const ordered = /\d|^\(?[a-z]+[.)]/i.test(text); // a lone letter (o, v, q, Ø) is a bullet of a symbol font
  return {
    id: `${m[1]}-${m[3]}-${ordered}`, level: Number(m[2]), mark, ordered,
    start: Number(/(\d+)\D*$/.exec(text)?.[1]) || 1, // « 2.3. » → 3
  };
}

/** Word writes its lists as paragraphs with a typed marker → nested ul / ol. */
export function wordLists(doc) {
  let changed = false;
  for (const first of [...doc.body.querySelectorAll('p[style*="mso-list" i]')]) {
    let p = first;
    let item = wordItem(p); // null once its paragraph is in a list: the marker is gone
    const stack = []; // open lists, outermost first
    while (item) {
      const next = p.nextElementSibling;
      while (stack.length && stack.at(-1).level > item.level) stack.pop();
      if (stack.length && stack.at(-1).level === item.level && stack.at(-1).id !== item.id) stack.pop();
      if (!stack.length || stack.at(-1).level < item.level) {
        const list = doc.createElement(item.ordered ? 'ol' : 'ul');
        if (item.ordered && item.start > 1) list.setAttribute('start', String(item.start));
        if (stack.length) stack.at(-1).list.lastElementChild.append(list);
        else p.before(list);
        stack.push({ level: item.level, id: item.id, list });
      }
      item.mark.remove();
      const li = doc.createElement('li');
      stack.at(-1).list.append(li);
      li.append(p);
      changed = true;
      p = next;
      item = wordItem(p);
    }
  }
  return changed;
}

/**
 * Blank lines written as a <br> alone in its block (LibreOffice) or between two blocks (Google Docs, Gmail) → one empty
 * paragraph: a line break in a paragraph is shown as two lines.
 */
export function blankLines(doc) {
  const neighbour = (node, side) => {
    let n = node[side];
    while (n && (n.nodeType === 8 || (n.nodeType === 3 && !n.data.trim()))) n = n[side];
    return n;
  };
  let changed = false;
  for (const br of [...doc.body.querySelectorAll('br')]) {
    const parent = br.parentElement;
    const prev = neighbour(br, 'previousSibling');
    const next = neighbour(br, 'nextSibling');
    if (!prev && !next && /^(?:P|H[1-6]|LI|TD|TH|DIV)$/.test(parent.tagName)) {
      if (parent.tagName === 'DIV') parent.replaceChildren(doc.createElement('p'));
      else parent.replaceChildren();
    } else if (prev && BLOCK.test(prev.tagName || '')) {
      if (next) br.replaceWith(doc.createElement('p'));
      else br.remove();
    } else continue; // a real line break
    changed = true;
  }
  return changed;
}

/** Google Docs check lists: <li role="checkbox" aria-checked="true"> → Carnet's check lists. */
export function checkLists(doc) {
  let changed = false;
  for (const ul of doc.body.querySelectorAll('ul')) {
    const items = [...ul.children].filter((el) => el.tagName === 'LI');
    if (!items.length || !items.every((li) => li.getAttribute('role') === 'checkbox')) continue;
    ul.setAttribute('data-type', 'taskList');
    for (const li of items) {
      li.setAttribute('data-type', 'taskItem');
      li.setAttribute('data-checked', String(li.getAttribute('aria-checked') === 'true'));
    }
    changed = true;
  }
  return changed;
}
