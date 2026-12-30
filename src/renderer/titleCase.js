// "Save as…" → "Save As…": the labels of the English interface with a capital on every word (setting `titleCase`,
// on by default). The dictionaries (i18n/en/*.js) keep ordinary sentence case, so turning the setting off gives it back.
// Labels only: sentences (descriptions, questions, messages, hints) keep their case. Works on the text of the dictionary,
// before its {placeholders} are filled: file names and what the user typed are never changed.

/** Hints and sentences that end without a full stop. */
const SENTENCES = new Set([
  'Original color (click to restore it)',
  'Hexadecimal code: #rrggbb or #rgb',
  'Downloading version {version}: {percent}%',
  'See what version {version} changes',
  'Line ending (used for text exports; Carnet documents are always UTF-8)',
  'Encoding (used for text exports; Carnet documents are always UTF-8)',
  'Markdown cannot keep:',
  'Replace all occurrences of "{term}" with:',
  'Select which app theme to display',
  'Icon saved: {name}',
  'Accent color and detailed colors: window, text, links, code, highlights…',
  'Markdown shortcut: {hint} followed by a space',
  'Text hidden until clicked (like a Discord spoiler)',
  'Hidden content — right-click to hide',
  'Horizontal line with an optional title; it can collapse everything after it up to the next divider',
  'Groups the selected lines under a collapsible title',
  'Hides or shows everything after this divider, up to the next divider',
  'Choose one or more files on disk',
  'Type or paste the path of a file or folder',
  'Enter a full web address, for example https://www.example.com',
  'Drag to resize (double-click: default size)',
  'Not possible here: put the cursor in a line of text, outside a group title or a code block',
  'Row: click for the menu, drag to move',
  'Column: click for the menu, drag to move',
]);
const SENTENCE = /[.?!]$|\{(?:error|path|href)\}|\. |\+ click\b|^(?:The|This|On a|For example|Could|Couldn|Cannot)\b|https?:/;

export const isLabel = (text) => /^\p{Lu}/u.test(text) && !SENTENCE.test(text) && !SENTENCES.has(text);

const cache = new Map();

/** `text`: English text of a dictionary. */
export function titleCase(text) {
  let out = cache.get(text);
  if (out === undefined) {
    out = !isLabel(text) ? text : text.replace(/(?<=[\s(“"])\p{Ll}[^\s)]*/gu, (word, at) => {
      if (word === 'px' || word === 'pt') return word;
      if (word === 'to' && /[( ][A-Z\d] $/.test(text.slice(0, at)) && /^ [A-Z\d]\b/.test(text.slice(at + 2))) return word; // "A to Z"
      return word[0].toUpperCase() + word.slice(1);
    });
    cache.set(text, out);
  }
  return out;
}
