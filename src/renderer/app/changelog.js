// « Changelog » dialog: what the available update changes (notes of the GitHub releases, read by
// src/main/updater.js), then the history of the installed version (CHANGELOG.md, bundled at build time).
// The notes are written in English only. Those coming from GitHub are never inserted as HTML: only their text is used.
import { bridge } from '../bridge.js';
import { t } from '../i18n.js';
import { contentDialog } from '../ui/dialogs.js';
import { APP_VERSION } from '../version.js';
import { updateAction, updateState, updateTexts } from './updates.js';
import CHANGELOG from '../../../CHANGELOG.md';

const RELEASES_URL = 'https://github.com/Duckarro/carnet/releases';

// A block is { type: 'h' | 'li' | 'p', text, depth? }; its text may hold **bold** and `code`.

/** CHANGELOG.md → [{ version, blocks }] */
export function parseMarkdown(text) {
  return text.replace(/\r\n?/g, '\n').split(/^## /m).slice(1).map((section) => {
    const [heading, ...lines] = section.split('\n');
    const blocks = [];
    let open = null; // block continued by the next line
    for (const line of lines) {
      const item = /^(\s*)[-*] +(.*)$/.exec(line);
      const title = /^#{3,6} +(.*)$/.exec(line);
      if (item) blocks.push(open = { type: 'li', depth: item[1].length >> 1, text: item[2] });
      else if (title) { blocks.push({ type: 'h', text: title[1] }); open = null; }
      else if (!line.trim()) open = null;
      else if (open) open.text += ` ${line.trim()}`;
      else blocks.push(open = { type: 'p', text: line.trim() });
    }
    return { version: heading.trim(), blocks };
  });
}

/** Release notes from GitHub (HTML) → blocks. */
export function parseHtml(html) {
  const blocks = [];
  const inline = (node) => [...node.childNodes].map((n) => {
    if (n.nodeType === 3) return n.data;
    if (n.nodeType !== 1 || /^(ul|ol|script|style)$/i.test(n.tagName)) return '';
    if (/^br$/i.test(n.tagName)) return ' ';
    const text = inline(n);
    if (/^(strong|b)$/i.test(n.tagName)) return `**${text}**`;
    return /^code$/i.test(n.tagName) ? `\`${text}\`` : text;
  }).join('');
  const add = (type, node, depth) => {
    const text = inline(node).replace(/\s+/g, ' ').trim();
    if (text && !/^\**Full Changelog/i.test(text)) blocks.push({ type, text, depth });
  };
  const walk = (parent, depth) => {
    for (const el of parent.children) {
      if (/^h[1-6]$/i.test(el.tagName)) add('h', el);
      else if (/^(ul|ol)$/i.test(el.tagName)) walk(el, depth);
      else if (/^li$/i.test(el.tagName)) {
        add('li', el, depth);
        for (const list of el.querySelectorAll(':scope > ul, :scope > ol')) walk(list, depth + 1);
      } else if (/^(div|section|article|blockquote)$/i.test(el.tagName)) walk(el, depth);
      else add('p', el);
    }
  };
  walk(new DOMParser().parseFromString(String(html || ''), 'text/html').body, 0); // inert: nothing runs or loads
  return blocks;
}

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function writeInline(target, text) {
  for (const part of text.split(/(\*\*[^*]+\*\*|`[^`]+`)/)) {
    if (/^\*\*.+\*\*$/.test(part)) target.appendChild(make('strong', '', part.slice(2, -2)));
    else if (/^`.+`$/.test(part)) target.appendChild(make('code', '', part.slice(1, -1)));
    else if (part) target.append(part);
  }
}

function section(title, tag, blocks) {
  const box = make('section', 'cl-version');
  const head = make('h3', 'cl-heading', title);
  if (tag) head.appendChild(make('span', 'cl-tag', tag));
  box.appendChild(head);
  let list = null;
  for (const b of blocks) {
    if (b.type === 'li') {
      if (!list) box.appendChild(list = make('ul', 'cl-list'));
      const li = make('li');
      li.style.setProperty('--depth', String(Math.min(b.depth || 0, 4)));
      writeInline(li, b.text);
      list.appendChild(li);
    } else {
      list = null;
      const node = make(b.type === 'h' ? 'h4' : 'p', b.type === 'h' ? 'cl-subheading' : 'cl-text');
      writeInline(node, b.text);
      box.appendChild(node);
    }
  }
  if (!blocks.length) box.appendChild(make('p', 'cl-text cl-empty', t('Aucune note pour cette version.')));
  return box;
}

export async function showChangelog() {
  const s = updateState();
  const pending = ['available', 'downloading', 'ready'].includes(s.status);
  const body = make('div', 'cl-body');
  body.tabIndex = 0;
  body.setAttribute('role', 'document');
  body.setAttribute('aria-label', 'Changelog');
  body.lang = 'en';
  if (pending) {
    let notes = [];
    try { notes = (await bridge.updateNotes?.()) || []; } catch { /* shown as « no notes » */ }
    if (!notes.length) notes = [{ version: s.version, html: '' }];
    for (const n of notes) body.appendChild(section(n.version, t('Nouveau'), parseHtml(n.html)));
  }
  for (const v of parseMarkdown(CHANGELOG)) {
    body.appendChild(section(v.version, v.version === APP_VERSION ? t('Version installée') : '', v.blocks));
  }

  const buttons = [{ id: 'cancel', text: t('Fermer') }, { id: 'secondary', text: t('Voir sur GitHub') }];
  if (s.status === 'available' || s.status === 'ready') {
    buttons.unshift({ id: 'confirm', text: s.status === 'ready' ? updateTexts(s).action : t('Mettre à jour'), primary: true });
  }
  const answer = await contentDialog({ title: 'Changelog', body, buttons, className: 'dlg-changelog' });
  // The state may have moved on meanwhile (download finished…): only run the step that was offered.
  if (answer === 'confirm' && updateState().status === s.status) updateAction();
  else if (answer === 'secondary') bridge.openExternal?.(RELEASES_URL);
}
