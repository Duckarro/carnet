// SVG -> RGBA rasterizer used by scripts/make-icons.mjs (development only - not packaged).
// Runs in Electron: draws each SVG into a <canvas> of the requested size inside a hidden window (Chromium/Skia
// anti-aliasing, transparent background) and returns the straight-alpha RGBA pixels.
//
//   electron scripts/rasterize-svg.cjs <jobs.json> <result.json>
//   jobs.json:   [{ "id": "app-16", "size": 16, "svg": "<svg …>" }, …]
//   result.json: { "app-16": "<base64 RGBA, size*size*4 bytes>", … }
// A fresh temporary profile is used, so nothing touches the real Carnet profile.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const [jobsFile, resultFile] = process.argv.slice(2).filter((a) => !a.startsWith('--'));

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'carnet-icons-'));
app.setPath('userData', profile);
app.disableHardwareAcceleration(); // deterministic software rasterization

/** Runs inside the page: SVG markup -> base64 RGBA (straight alpha). */
const renderInPage = async (svg, size) => {
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true });
  g.clearRect(0, 0, size, size);
  g.drawImage(img, 0, 0, size, size);
  const data = g.getImageData(0, 0, size, size).data;
  let bin = '';
  for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode.apply(null, data.subarray(i, i + 0x8000));
  return btoa(bin);
};

app.whenReady().then(async () => {
  let code = 0;
  try {
    const jobs = JSON.parse(fs.readFileSync(jobsFile, 'utf8'));
    const win = new BrowserWindow({ show: false, width: 200, height: 200, webPreferences: { sandbox: true, contextIsolation: true } });
    await win.loadURL('data:text/html;charset=utf-8,<!doctype html><title>icons</title><body></body>');
    const results = {};
    for (const job of jobs) {
      results[job.id] = await win.webContents.executeJavaScript(`(${renderInPage})(${JSON.stringify(job.svg)}, ${job.size})`, true);
    }
    fs.writeFileSync(resultFile, JSON.stringify(results));
  } catch (err) {
    process.stderr.write(`${err && err.stack || err}\n`);
    code = 1;
  }
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* locked files: the OS temp cleanup will get them */ }
  app.exit(code);
});
