// Drives the real application with a temporary profile, on Windows, macOS or Linux, and checks what depends on the
// system: window, shortcuts, menus, paths, saving. Used by .github/workflows/check.yml.
//   npx electron scripts/check-app.cjs <folder for the screenshots> [path of the packaged app.asar]
const { app, BrowserWindow, dialog, Menu } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const args = process.argv.slice(process.argv.findIndex((a) => a.endsWith('check-app.cjs')) + 1);
const out = path.resolve(args[0] || 'check');
const root = path.resolve(args[1] || path.join(__dirname, '..'));
const MAC = process.platform === 'darwin';
const mod = MAC ? 'meta' : 'control';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'carnet-check-'));
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', path.join(work, 'profile'));

const file = path.join(work, 'notes.md');
const linked = path.join(work, 'linked file.txt');
fs.writeFileSync(file, '# Title\n\nSome **bold** text.\n\n- [ ] task\n');
fs.writeFileSync(linked, 'x');
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
const saved = path.join(work, 'saved.txt');
dialog.showSaveDialog = async () => ({ canceled: false, filePath: saved });

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const failures = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(detail)}`}`);
  if (!ok) failures.push(name);
  if (!ok && process.env.GITHUB_ACTIONS) console.log(`::error title=${name}::${JSON.stringify(detail)}`);
};

// Out of sight, except on the build machines (GitHub sets CI).
if (!process.env.CI) for (const k of ['show', 'showInactive', 'focus', 'restore', 'maximize']) BrowserWindow.prototype[k] = function noop() {};

const dictionaries = [];
app.on('session-created', (ses) => {
  for (const name of ['initialized', 'download-begin', 'download-failure']) ses.on(`spellcheck-dictionary-${name}`, (_e, lang) => dictionaries.push(`${name} ${lang}`));
});

process.argv = [process.argv[0], root];
app.on('browser-window-created', (_e, w) => {
  if (app.checking) return;
  app.checking = true;
  const wc = w.webContents;
  wc.on('console-message', (e) => { if (e.level === 'error') check('no error in the page', false, e.message.slice(0, 300)); });
  wc.once('did-finish-load', () => run(w, wc).catch((err) => check('run', false, String(err && err.stack))).finally(() => {
    console.log(failures.length ? `${failures.length} failure(s)` : 'all good');
    app.exit(failures.length ? 1 : 0);
  }));
});
setTimeout(() => { check('timeout', false, 90); app.exit(1); }, 90000).unref();
require(path.join(root, 'src/main/main.js'));

async function run(w, wc) {
  const js = (code) => wc.executeJavaScript(`(async () => { const E = document.querySelector('.editor-host:not([hidden]) .carnet-doc')?.editor; ${code} })()`, true);
  const key = async (keyCode, modifiers = [mod]) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await sleep(700);
  };
  const type = async (text) => { for (const c of text) { wc.sendInputEvent({ type: 'char', keyCode: c }); await sleep(15); } await sleep(400); };
  const shot = async (name) => { await sleep(300); fs.writeFileSync(path.join(out, `${process.platform}-${name}.png`), (await wc.capturePage()).toPNG()); };
  await sleep(3000);
  w.focus();
  wc.focus();

  const layout = await js("const r = document.querySelector('.tab').getBoundingClientRect(); return { left: r.left, right: innerWidth - document.querySelector('.tab-add, #tabstrip button:last-of-type').getBoundingClientRect().right }");
  check('the tabs leave room for the window buttons', MAC ? layout.left > 70 : layout.right > 100, layout);
  await shot('start');

  wc.setBackgroundThrottling(false);
  await js("window.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 8); window.cancelAnimationFrame = clearTimeout; E.commands.focus('end'); await new Promise((r) => setTimeout(r, 300))");
  const enter = async () => { // paths become links when the line is finished
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    await sleep(300);
  };
  for (const line of [`See ${linked}`, '~/Documents/a.txt', 'and/or /x']) { await type(line); await enter(); }
  const links = await js("const o = []; E.state.doc.descendants((n) => { if (n.type.name === 'smartLink') o.push(n.attrs.href); }); return o");
  check('paths become links', links.includes(linked) && links.length === (process.platform === 'win32' ? 1 : 2), [links, await js('return E.state.doc.textContent')]);
  check('the linked file is found', await js("return !document.querySelector('.smart-link')?.classList.contains('smart-link--missing')"));
  await key('S');
  check('save shortcut', fs.existsSync(saved) && fs.readFileSync(saved, 'utf8').includes(linked), fs.existsSync(saved) && fs.readFileSync(saved, 'utf8'));
  check('end of line of the system', await js("return document.querySelector('.sb-eol').textContent") === (process.platform === 'win32' ? 'Windows (CRLF)' : 'Unix (LF)'));

  await key('O');
  await sleep(600);
  check('a .md file opens with its formatting', await js("return E.state.doc.firstChild.type.name") === 'heading');
  await js("E.commands.focus('end'); await new Promise((r) => setTimeout(r, 300))");
  await type('More');
  await key('A');
  await key('B');
  check('formatting shortcut', await js("return E.isActive('bold')"));
  await key('Z');
  check('undo shortcut', !(await js("return E.isActive('bold')")));
  await key('S');
  check('the .md file is saved', fs.readFileSync(file, 'utf8').startsWith('# Title\n\nSome **bold** text.\n\n- [ ] task\n') && fs.readFileSync(file, 'utf8').includes('More'), fs.readFileSync(file, 'utf8'));
  await shot('markdown');

  const point = await js("const r = [...document.querySelectorAll('#menubar button, .menubar button, [role=menuitem]')].find((b) => /^(File|Fichier)$/.test(b.textContent.trim())).getBoundingClientRect(); return { x: Math.round(r.x + 8), y: Math.round(r.y + 8) }");
  for (const t of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type: t, ...point, button: 'left', clickCount: 1 });
  await sleep(500);
  const shortcut = await js("return document.querySelector('.ctx-shortcut')?.textContent");
  check('shortcut names of the system', shortcut === (MAC ? '⌘T' : 'Ctrl+T'), shortcut);
  await shot('menu');
  await key('Escape', []);
  await key('T');
  check('new tab shortcut', await js("return document.querySelectorAll('.tab').length") === 3);
  if (MAC) check('menu bar', Menu.getApplicationMenu()?.items.length === 3);
  await key(',', MAC ? ['meta'] : ['control', 'shift']);
  await shot('settings');
  check('no dictionary downloaded by Chromium', !dictionaries.length, dictionaries);
}
