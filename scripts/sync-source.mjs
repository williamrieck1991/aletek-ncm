// Copies the tool's single source (../aletek-rca.html, shared by the Claude, Teams, desktop and web editions)
// into src/app.html so this repo builds on its own (GitHub Actions only sees this folder).
//   npm run sync-source   (run after changing ../aletek-rca.html, then commit src/app.html)
import fs from 'node:fs';
import path from 'node:path';

const here = path.resolve(import.meta.dirname, '..');
const src = path.resolve(here, '..', 'aletek-rca.html');
if (!fs.existsSync(src)) throw new Error('Tool source not found: ' + src);
const html = fs.readFileSync(src, 'utf8');
if (!html.includes('window.aletekLocal')) throw new Error('The tool source has no offline-edition hooks (window.aletekLocal).');
fs.writeFileSync(path.join(here, 'src', 'app.html'), html);
console.log(`src/app.html updated (${Math.round(html.length / 1024)} KB)`);
