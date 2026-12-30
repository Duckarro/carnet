// Is a copied text written in Markdown? Decides what an ordinary paste does (ext/clipboard.js): formatting, or the text
// as it is. Lists, headings and comments look the same in Markdown and in code (« # », « - »), so a text that reads like
// source code, a configuration file or a diff is never taken for Markdown, unless it has fenced code blocks.
// Pure (no DOM): tested from Node.

const MAX_LENGTH = 1_000_000;
// Bounds of the search for inline Markdown: these patterns must stay cheap on any text.
const MAX_LINE = 1000;
const MAX_INLINE = 100_000;

const RE_FENCE = /^ {0,3}(`{3,}|~{3,})/;
const RE_TABLE_RULE = /^ {0,3}\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const RE_BULLET = /^\s*[-*+•] +\S/;
const RE_ORDERED = /^\s*(\d{1,4})[.)] +\S/;

// One match is enough.
const SURE_LINE = /^ {0,3}(?:#{2,6} +\S|>(?: ?>)* +[^\s>]|-# +\S|[-*+] +\[[ xX]\] )/;
// « # » alone is also a comment (shell, configuration files): it needs an empty line, a list or a sentence after it.
const RE_TITLE = /^ {0,3}# +\S/;
const RE_SENTENCE = /^\p{Lu}.*(?:[.!?:…]$|(?:\s+\S+){4})/u;
const SURE_INLINE = [
  /\[[^[\]]{1,200}\]\((?:https?:|mailto:|www\.|\.{0,2}\/|#)[^)\s]{0,500}(?: "[^"]{0,200}")?\)/, // [text](address)
  /(?<![\w*\\])\*\*(?=[^\s*]).{0,300}?[^\s*\\]\*\*(?![\w*])/,                       // **bold**
  /(?:^|[\s("'«“])\*(?=[\p{L}\p{N}"'«“(])[^*]{0,300}[^\s*\\]\*(?![\w*/\\.])/u,           // *italic*, not build/*.o
  /(?<![\w_\\])__(?=[^\s_]).{0,300}?[^\s_\\]__(?![\w_(.])/,                         // __bold__
  /(?<![\w~\\])~~(?=[^\s~]).{0,300}?[^\s~\\]~~(?![\w~])/,                           // ~~struck~~
  /(?<![\w|\\])\|\|(?=[^\s|])[^|]{0,300}[^\s|\\]\|\|(?![\w|])/,                       // ||spoiler||
  /(?<![\w`\\])`(?=[^\s`])[^`]{0,300}`(?![\w`])/,                                     // `code`
];

// Commands and lines of configuration files that no sentence starts with.
const COMMANDS = 'apt|apt-get|yum|dnf|brew|systemctl|docker|kubectl|ls|mkdir|cp|mv|rm|chmod|chown|ssh|scp|wget|tar|cmake|python3?|node|npx|yarn|pnpm|cargo|grep|sed|awk|sudo|npm|git|cd|pip3?|curl|echo';
const RE_CODE = [
  new RegExp(`^\\s*(?:[$#>] +)?(?:${COMMANDS})\\s+\\S`),
  /^(?:FROM|RUN|COPY|WORKDIR|CMD|ENTRYPOINT|EXPOSE|ENV|ADD|ARG|LABEL|USER|VOLUME)\s+\S/,   // Dockerfile
  /^\s*[!/]?(?:[\w.*@-]+\/)+\S*$|^\s*\*?\.[\w*-]+$/,                                     // path, .gitignore
  /^(?:[\d*/,-]+\s+){5}\S/,                                                               // crontab
  /^\s*>{3} |^> \S+@\d/,                                                                  // Python session, npm
  /[;{}]\s*$|^\s*[)\]}]+[,;]?\s*$|=>|\)\s*:\s*$/,
  /^\s*(?:import|export|from|const|let|var|def|class|function|fn|func|return|elif|using|public|private|protected|static|local|package|namespace|async|await)\s+\S/,
  /^\s*(?:if|for|while|switch|catch)\s*\(|^\s*(?:else|try|finally|fi|esac|pass)\b:?\s*$/,
  /^\s*(?:#!|#\s*(?:include|define|ifdef|ifndef|endif|pragma)\b|\/\/|\/\*|\*\/|<!--|<\/?[a-z][\w-]*(?:\s[^>]*)?>)/i,
  /^\s*(?:export\s+)?[\w.$[\]"'-]+\s*[-+*/|&:]?=\s*\S/,           // name = value
  /^\s*(?:- +)?["']?[a-z_$][\w.$-]*["']?:(?:\s+\S.*)?$/,          // key: value (YAML, JSON): keys start in lower case
  /^\s*\[[\w.\s"-]+\]\s*$/,                                       // [section]
  /^\s*[\w.$]+\([^)]*\)\s*;?\s*$/,                                // call(…)
];
// Also written in ordinary lists: « - theme: dark », « 1. Open the settings; ».
const RE_MAYBE = /^\s*(?:[-*+•] +[\w.$-]+:\s+\S[^;{}]*|(?:[-*+•]|\d{1,4}[.)]) +[^;{}=()]*;)\s*$/;
const RE_STRONG = /^ {0,3}#{2,6} +\S|(?<![\w*\\])\*\*(?=[^\s*]).{0,300}?[^\s*\\]\*\*(?![\w*])|^\s*[-*+] +\[[ xX]\] |\]\(https?:/;
const RE_DIFF = /^(?:diff --git |@@ -\d|--- [^\s-]|\+\+\+ )/m;

/** @param {string} source  text of the clipboard */
export function looksLikeMarkdown(source) {
  const text = String(source ?? '').replace(/\r\n?/g, '\n');
  if (!text.trim() || text.length > MAX_LENGTH || text.startsWith('#!') || RE_DIFF.test(text)) return false;

  let sure = false;
  let fences = 0;
  let inFence = null;
  let lines = 0;
  let code = 0;
  let maybe = 0;     // lines that are code or an ordinary list
  let strong = false;
  let title = false; // the line before is a « # » title
  let bullets = 0;
  let ordered = 0;
  let next = null; // number expected on the next line of a numbered list
  let previous = '';
  let inline = 0;
  for (const whole of text.split('\n')) {
    const line = whole.length > MAX_LINE ? whole.slice(0, MAX_LINE) : whole;
    const fence = RE_FENCE.exec(line);
    if (inFence) {
      if (fence && fence[1][0] === inFence[0] && fence[1].length >= inFence.length && !line.trim().slice(fence[1].length).trim()) { inFence = null; fences += 1; }
      continue;
    }
    if (fence) { inFence = fence[1]; continue; }
    if (!line.trim()) { if (title) sure = true; title = false; previous = ''; continue; }
    lines += 1;
    if (RE_CODE.some((re) => re.test(line))) { code += 1; if (RE_MAYBE.test(line)) maybe += 1; }
    if (!strong) strong = RE_STRONG.test(line);
    if (title && (RE_SENTENCE.test(line) || RE_BULLET.test(line) || RE_ORDERED.test(line))) sure = true;
    title = RE_TITLE.test(line);
    if (RE_BULLET.test(line)) bullets += 1;
    const number = RE_ORDERED.exec(line);
    if (number) {
      if (next === null || Number(number[1]) === next || Number(number[1]) === 1) ordered += 1;
      next = Number(number[1]) + 1;
    }
    if (!sure) {
      inline += line.length;
      sure = SURE_LINE.test(line) || (inline <= MAX_INLINE && SURE_INLINE.some((re) => re.test(line)))
        || (line.includes('|') && previous.includes('|') && RE_TABLE_RULE.test(line));
    }
    previous = line;
  }
  if (fences) return true;
  if (title) sure = true;
  if ((strong ? code - maybe : code) / lines >= 0.25) return false;
  return sure || bullets >= 2 || ordered >= 2;
}

/** Does copied HTML carry formatting of its own? styles: also look at the styles (not for VS Code, which colors the source). */
export const htmlHasFormatting = (html, styles = true) => /<(?:h[1-6]|ul|ol|table|strong|em|b|i|u|s|del|blockquote|pre|code)\b/i.test(html)
  || (styles && /font-weight:\s*(?:bold|[6-9]00)|font-style:\s*italic/i.test(html));
