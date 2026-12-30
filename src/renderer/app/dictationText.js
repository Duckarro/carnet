// How a dictated sentence joins the text around the caret.

/** `text` with the spaces it needs between the characters `before` and `after` ('' at the edge of a line). */
export function spaced(text, before, after) {
  const words = String(text).replace(/\s+/g, ' ').trim();
  const lead = before && !/[\s([{«"'’/\-–—]/u.test(before) ? ' ' : '';
  const tail = after && /[\p{L}\p{N}([{«\ufffc]/u.test(after) ? ' ' : '';
  return `${lead}${words}${tail}`;
}
