// Builds dist/: the tool (src/app.html) + the offline host (src/host.js) + every library, font and icon it
// needs, so the app opens and works with no signal after the first visit. Ends by writing dist/sw.js from
// the real file list.   npm run build
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST = path.join(ROOT, 'dist');
const NM = path.join(ROOT, 'node_modules');
fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(path.join(DIST, 'vendor'), { recursive: true });
fs.mkdirSync(path.join(DIST, 'fonts'), { recursive: true });
const copy = (from, to) => fs.copyFileSync(from, path.join(DIST, to));

// 1. host bundle (content-hashed name)
const r = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src', 'host.js')], bundle: true, format: 'iife', target: ['safari14', 'chrome100', 'edge100'],
  minify: true, loader: { '.css': 'text' }, entryNames: '[name]-[hash]', outdir: DIST, metafile: true, logLevel: 'warning',
  define: { 'process.env.NODE_ENV': '"production"' },
});
const hostFile = path.basename(Object.keys(r.metafile.outputs).find((f) => f.endsWith('.js')));

// 2. libraries, fonts, icons
copy(path.join(NM, 'sql.js', 'dist', 'sql-wasm-browser.wasm'), 'sql-wasm.wasm');
const vendor = {
  'pdf.min.js': 'pdfjs-dist/build/pdf.min.js', 'pdf.worker.min.js': 'pdfjs-dist/build/pdf.worker.min.js',
  'mammoth.browser.min.js': 'mammoth/mammoth.browser.min.js', 'xlsx.full.min.js': 'xlsx/dist/xlsx.full.min.js',
  'jspdf.umd.min.js': 'jspdf/dist/jspdf.umd.min.js', 'jspdf.plugin.autotable.min.js': 'jspdf-autotable/dist/jspdf.plugin.autotable.min.js',
  'exceljs.min.js': 'exceljs/dist/exceljs.min.js',
};
for (const [name, rel] of Object.entries(vendor)) copy(path.join(NM, ...rel.split('/')), `vendor/${name}`);
for (const w of [400, 600, 700]) copy(path.join(NM, '@fontsource', 'montserrat', 'files', `montserrat-latin-${w}-normal.woff2`), `fonts/montserrat-latin-${w}-normal.woff2`);
for (const f of fs.readdirSync(path.join(ROOT, 'public'))) copy(path.join(ROOT, 'public', f), f);
fs.writeFileSync(path.join(DIST, '.nojekyll'), '');
fs.writeFileSync(path.join(DIST, 'manifest.webmanifest'), JSON.stringify({
  name: 'Aletek Non-Conformance Management', short_name: 'Aletek NCM', start_url: './', scope: './', display: 'standalone',
  background_color: '#1a1819', theme_color: '#1a1819',
  icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }],
}));

// 3. index.html from the tool source
let html = fs.readFileSync(path.join(ROOT, 'src', 'app.html'), 'utf8');
const swap = (a, b) => { if (!html.includes(a)) throw new Error('Not found in src/app.html: ' + a.slice(0, 80)); html = html.replace(a, b); };
html = html.replace(/<link rel="preconnect"[^>]*>\n?/g, '').replace(/<link href="https:\/\/fonts\.googleapis\.com[^>]*>\n?/g, ''); // fonts are bundled
swap('<meta name="viewport" content="width=device-width,initial-scale=1">', '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">');
swap('<title>Aletek Non-Conformance Management</title>', `<title>Aletek Non-Conformance Management</title>
<meta name="theme-color" content="#1a1819">
<link rel="manifest" href="./manifest.webmanifest">
<link rel="icon" href="./favicon.png">
<link rel="apple-touch-icon" href="./apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Aletek NCM">
<meta name="format-detection" content="telephone=no">
<script>
/* Until the offline host loads, the tool waits for it (it never falls back to plain browser storage). */
window.aletekLocal={load:function(){return new Promise(function(){})},save:function(){return new Promise(function(){})},remove:function(){return new Promise(function(){})}};
/* Safety net: if the app hasn't started after 12 s, offer to reload its files. Records (IndexedDB) are not touched. */
setTimeout(function(){if(window.__ncmReady)return;var d=document.createElement('div');d.id='ncmRepair';
d.setAttribute('style','position:fixed;inset:0;z-index:999;background:#f9f9f9;color:#1a1819;font-family:-apple-system,Arial,sans-serif;padding:24px');
d.innerHTML='<div style="max-width:520px"><h1 style="font-size:20px">The app didn\\'t start</h1><p>Your records are safe on this device. Tap below to reload the app files (needs signal).</p><button id="ncmRepairBtn" style="font-size:17px;padding:10px 18px;background:#e30414;color:#fff;border:0;border-radius:6px">Repair and reload</button></div>';
document.body.appendChild(d);document.getElementById('ncmRepairBtn').onclick=function(){var j=[];
if(navigator.serviceWorker)j.push(navigator.serviceWorker.getRegistrations().then(function(rs){return Promise.all(rs.map(function(x){return x.unregister()}))}));
if(window.caches)j.push(caches.keys().then(function(ks){return Promise.all(ks.map(function(k){return caches.delete(k)}))}));
Promise.all(j).then(function(){location.reload()},function(){location.reload()})}},12000);
</script>`);
const libsStart = html.indexOf('const LIBS={'), libsEnd = html.indexOf('};', libsStart) + 2;
if (libsStart < 0) throw new Error('LIBS block not found');
html = html.slice(0, libsStart) + `const LIBS={
 pdf:['vendor/pdf.min.js','vendor/pdf.worker.min.js'],
 mam:['vendor/mammoth.browser.min.js'],
 xlsx:['vendor/xlsx.full.min.js'],
 jspdf:['vendor/jspdf.umd.min.js','vendor/jspdf.plugin.autotable.min.js']};` + html.slice(libsEnd);
html = html.split('aletek-logo.webp').join('aletek-logo.png');
const marker = '<script>\n/* ================= constants';
swap(marker, `<script src="./${hostFile}"></script>\n${marker}`);
if (/https:\/\/(cdnjs|cdn\.jsdelivr|unpkg|fonts\.g)/.test(html.replace(/const LIBS=\{[\s\S]*?\};/, ''))) console.warn('warning: index.html still refers to an internet address');
fs.writeFileSync(path.join(DIST, 'index.html'), html);

// 4. offline worker, generated from the real file list
const files = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(path.relative(DIST, p).split(path.sep).join('/')); } };
walk(DIST);
const list = files.filter((f) => f !== 'sw.js' && f !== '.nojekyll').sort();
const SW_REV = 1; // bump when the worker logic below changes, so devices drop caches the old logic filled
const hash = crypto.createHash('sha256').update(`rev${SW_REV}`);
for (const f of list) hash.update(f).update(fs.readFileSync(path.join(DIST, f)));
const version = hash.digest('hex').slice(0, 12);
fs.writeFileSync(path.join(DIST, 'sw.js'), `// generated by scripts/build.mjs
// Start page: network first (4 s), so an update always brings its own matching start page; the saved copy is used offline.
// App files: saved copy first, else network, and any fetched file is saved.
// Install fetches with cache: 'reload' so the browser's 10-minute HTTP cache can't mix old and new files.
const CACHE = 'aletek-ncm-r${SW_REV}-${version}';
const FILES = ${JSON.stringify(['./', ...list.filter((f) => f !== 'index.html')])};
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('aletek-ncm-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms));
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const c = await caches.open(CACHE);
      try {
        const res = await Promise.race([fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }), timeout(4000)]);
        if (res.ok) { c.put('./', res.clone()); return res; }
      } catch {}
      return (await c.match('./')) || fetch(req);
    })());
    return;
  }
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(req, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok) c.put(req, res.clone());
    return res;
  })());
});
`);
const size = list.reduce((n, f) => n + fs.statSync(path.join(DIST, f)).size, 0);
console.log(`dist/: ${list.length} files, ${(size / 1048576).toFixed(1)} MB · host ${hostFile} · cache aletek-ncm-r${SW_REV}-${version}`);
