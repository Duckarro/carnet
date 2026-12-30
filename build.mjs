import * as esbuild from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const watch = process.argv.includes('--watch');
mkdirSync('dist', { recursive: true });
copyFileSync('src/renderer/index.html', 'dist/index.html');

const bundled = []; // esbuild metafiles, for the license texts below

// Spell checker (src/main/spell.js): Hunspell bundled for the main process + the dictionaries.
mkdirSync('dist/spell', { recursive: true });
for (const lang of ['fr', 'en']) {
  for (const ext of ['aff', 'dic']) copyFileSync(`node_modules/dictionary-${lang}/index.${ext}`, `dist/spell/${lang}.${ext}`);
  copyFileSync(`node_modules/dictionary-${lang}/license`, `dist/spell/${lang}.license.txt`);
}
bundled.push(await esbuild.build({
  stdin: { contents: "export { loadModule } from 'hunspell-asm';", resolveDir: process.cwd() },
  outfile: 'dist/spell/hunspell.cjs', bundle: true, format: 'cjs', platform: 'node', target: 'node22', minify: true, legalComments: 'none', logLevel: 'error', metafile: true,
}));

// Updater (src/main/updater.js), bundled so the packaged app needs no node_modules.
bundled.push(await esbuild.build({
  stdin: { contents: "export { autoUpdater } from 'electron-updater';", resolveDir: process.cwd() },
  outfile: 'dist/updater.cjs', bundle: true, format: 'cjs', platform: 'node', target: 'node22', external: ['electron'], minify: true, legalComments: 'none', logLevel: 'error', metafile: true,
}));

const options = {
  entryPoints: { renderer: 'src/renderer/main.js', recorder: 'src/renderer/audio/recorder.js' },
  outdir: 'dist',
  bundle: true,
  format: 'esm',
  target: 'chrome140',
  sourcemap: true,
  minify: !watch,
  legalComments: 'none',
  loader: { '.svg': 'text', '.woff2': 'dataurl', '.png': 'dataurl', '.md': 'text' },
  entryNames: '[name]',
  logLevel: 'info',
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
} else {
  bundled.push(await esbuild.build({ ...options, metafile: true }));
  writeLicenses();
}

/** dist/THIRD-PARTY-LICENSES.txt: the license text of every npm package bundled into the app. */
function writeLicenses() {
  const dirs = new Set(['node_modules/dictionary-fr', 'node_modules/dictionary-en']);
  for (const { metafile } of bundled) {
    for (const file of Object.keys(metafile.inputs)) {
      const m = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file);
      if (m) dirs.add(m[1]);
    }
  }
  const text = [...dirs].sort().map((dir) => {
    const pkg = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8'));
    const files = readdirSync(dir).filter((f) => /^(licen[cs]e|notice|copying)/i.test(f));
    const body = files.map((f) => readFileSync(`${dir}/${f}`, 'utf8').trim()).join('\n\n');
    return `${pkg.name} ${pkg.version} (${pkg.license})\n\n${body || 'No license file in the package; see its license identifier above.'}`;
  });
  writeFileSync('dist/THIRD-PARTY-LICENSES.txt', `${text.join(`\n\n${'='.repeat(80)}\n\n`)}\n`);
}
