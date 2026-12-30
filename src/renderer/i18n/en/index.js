// English UI dictionary: French source text → English. One file per area (see src/renderer/i18n.js).
import menus from './menus.js';
import divider from './divider.js';
import color from './color.js';
import lists from './lists.js';
import app from './app.js';
import ui from './ui.js';
import editor from './editor.js';
import bridge from './bridge.js';
import table from './table.js';
import assist from './assist.js';

export default Object.freeze({ ...menus, ...divider, ...color, ...lists, ...app, ...ui, ...editor, ...bridge, ...table, ...assist });
