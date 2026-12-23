// Prints the notes of one version from CHANGELOG.md (body of the GitHub release, see .github/workflows/release.yml).
// Usage: node scripts/release-notes.mjs 1.4.0     Fails when that version has no notes.
import { readFileSync } from 'node:fs';

const version = process.argv[2] || '';
const text = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const section = text.split(/^## /m).slice(1).find((s) => s.slice(0, s.indexOf('\n')).trim() === version);
const notes = section ? section.slice(section.indexOf('\n')).trim()
  .replace(/\n +(?![-*] | )/g, ' ') : ''; // GitHub shows every line break of a release: one line per item
if (!notes) {
  console.error(`CHANGELOG.md has no notes for version "${version}".`);
  process.exit(1);
}
console.log(notes);
