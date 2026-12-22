// Headless UI check (development only — not packaged).
// Loads dist/index.html in a hidden Electron window WITHOUT the preload, so the renderer uses its mock bridge,
// runs a JS file inside the page, prints what it returns (JSON) and saves a PNG of the window.
//
//   npx electron scripts/shot.cjs --script <file.js> --out <file.png> [--width 1100] [--height 720]
//                                 [--theme light|dark] [--wait 600] [--zoom 1] [--page <file.html>]
// The document editor of the active tab: document.querySelector('.carnet-doc').editor (TipTap sets dom.editor).
//
// The script file is the body of an async function: `return` a JSON-serializable value. Helpers available in it:
//   sleep(ms), $(sel), $$(sel)  — and whatever the app exposes. Run `npm run build` first.
// Each run uses a fresh temporary profile, so it never touches the real Carnet settings or session.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
const scriptFile = opt('script', null);
const out = opt('out', null);
const width = Number(opt('width', 1100));
const height = Number(opt('height', 720));
const theme = opt('theme', 'light');
const wait = Number(opt('wait', 600));
const zoom = Number(opt('zoom', 1));

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'carnet-shot-')));
app.commandLine.appendSwitch('force-device-scale-factor', String(zoom));

app.whenReady().then(async () => {
  const { nativeTheme } = require('electron');
  nativeTheme.themeSource = theme === 'dark' ? 'dark' : 'light';
  const win = new BrowserWindow({ width, height, show: false, webPreferences: { contextIsolation: true, sandbox: true } });
  const logs = [];
  win.webContents.on('console-message', (e) => {
    const { level, message } = e;
    if (level === 'error' || level === 'warning' || level === 3 || level === 2) logs.push(`[${level}] ${message}`);
  });
  win.webContents.on('preload-error', (_e, p, err) => logs.push(`[preload] ${err}`));
  let result = null;
  let error = null;
  try {
    // --page <file.html>: load another page instead (e.g. an icon gallery built into a scratch folder).
    await win.loadFile(opt('page', null) || path.join(__dirname, '..', 'dist', 'index.html'));
    await new Promise((r) => setTimeout(r, wait));
    if (scriptFile) {
      const body = fs.readFileSync(scriptFile, 'utf8');
      const code = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const $ = (s) => document.querySelector(s); const $$ = (s) => [...document.querySelectorAll(s)];
        ${body}
      })()`;
      result = await win.webContents.executeJavaScript(code, true);
      await new Promise((r) => setTimeout(r, 250));
    }
    if (out) {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(out, img.toPNG());
    }
  } catch (err) {
    error = String(err && err.stack || err);
  }
  process.stdout.write(`${JSON.stringify({ result, error, logs }, null, 2)}\n`);
  app.exit(error ? 1 : 0);
});
