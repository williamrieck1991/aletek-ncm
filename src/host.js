// Offline edition host. Loaded before the tool's own script (src/app.html, the same source as every other
// edition). It gives the tool its storage (window.aletekLocal), photos, file saving, the in-app viewer, the
// printable report and Excel export, and adds the first-run screen, the sync chip, Backup and sync, and the
// conflict prompt. The tool's own globals (render, sections, NCRS, ask, toast…) are used only after it has started.
import * as rt from './runtime.js';
import { preparePhoto } from './photo.js';
import { CLOUD } from './cloud-config.js';
import { buildReport } from './report.js';
import { exportExcel } from './excel.js';
import CSS from './host.css';
import './ai-client.js'; // defines window.aletekAiClient (shared with the other editions)

const sync = rt.sync;
const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' }) : 'never');
const touch = () => matchMedia('(pointer:coarse)').matches || navigator.maxTouchPoints > 1;
const note = (msg, bad) => { try { toast(msg, bad ? 'bad' : ''); } catch { alert(msg); } };
const confirmAsk = async (msg, yes) => { try { return await ask(msg, yes, 'Cancel'); } catch { return confirm(msg); } };

// AI through the Supabase function ncm-ai. Switched off for now (Dec 2026); set to true to bring it back,
// after the key and function are set up in Supabase (README: AI set-up).
const AI_ENABLED = false;

window.ALETEK_PWA = true;
window.ALETEK_AI = AI_ENABLED;
window.ALETEK_NCRNO = true;
window.ALETEK_SAVE_MS = 250; // local saves are cheap; a short delay means a quickly closed app keeps the last edit
window.ALETEK_SITES = ['BDG Bundaberg (Head Office)', 'MKY Mackay', 'RUT Rutherford', 'PER Perth', 'ELP El Paso', 'DEN Denver', 'LAX Los Angeles', 'SFO San Francisco'];

const style = document.createElement('style');
style.textContent = CSS;
document.head.appendChild(style);

// ---------- start-up ----------
const ready = (async () => {
  const state = await rt.boot();
  if (state === 'setup') await setupScreen();
  rt.markBooted();
  try { localStorage.setItem('aletek-me', rt.owner()); } catch { /* private mode */ }
  return true;
})();
ready.catch((e) => { console.error(e); fatal(e); });

window.aletekLocal = {
  async load() { await ready; setTimeout(afterStart, 0); return { cases: rt.loadCases() }; },
  async save(cases, ids) {
    await ready;
    rt.saveCases(cases, ids);
    await rt.saveNow(); // the tool already batches edits, so write the database to storage now
    return 'Saved on this device';
  },
  async remove(id) { await ready; rt.removeCase(id); },
};

// ---------- AI: through the Supabase function "ncm-ai", which holds the Anthropic key ----------
async function aiSend(body, signal) {
  if (!navigator.onLine) throw { code: 'upstream_error', message: 'The AI needs signal. Everything else works offline.' };
  let r;
  try { r = await sync.callFunction('ncm-ai', body, signal); }
  catch (e) {
    if (e && e.name === 'AbortError') throw { code: 'cancelled', message: 'cancelled' };
    if (e && (e.status === 401 || e.status === 400)) throw { code: 'not_granted', message: 'Sign in again in Backup and sync to use the AI.' };
    throw { code: 'upstream_error', message: 'The AI couldn’t be reached. Check your signal.' };
  }
  const j = await r.json().catch(() => ({}));
  if (r.ok) return j;
  if (r.status === 404) throw { code: 'not_granted', message: 'The AI isn’t set up in Supabase yet (function ncm-ai).' };
  throw { code: j.code || 'upstream_error', message: j.error || `AI error ${r.status}` };
}
const aiSample = window.aletekAiClient(aiSend);
/** Turn the AI on or off in the running tool (after connecting or disconnecting sync). */
function refreshAI() {
  try { CAP.sample = AI_ENABLED && sync.config() ? aiSample : null; setAI(); } catch { /* tool not started yet */ }
}
window.aletekHost = {
  label: 'This device',
  async use(name) {
    if (name !== 'sample' || !AI_ENABLED) return null; // storage, photos and files come through the hooks above
    await ready.catch(() => {});
    return sync.config() ? aiSample : null;
  },
};

function fatal(e) {
  document.body.innerHTML = `<main class="ncm-fatal"><h1>The app couldn’t open its data</h1><p>${h(e && e.message)}</p><p>Your records have not been deleted. Close the app and open it again. If this keeps happening, use “Repair and reload”.</p><button onclick="location.reload()">Try again</button></main>`;
  window.__ncmReady = true;
}

let started = false;
function afterStart() {
  if (started) return;
  started = true;
  window.__ncmReady = true;
  addChip();
  window.addEventListener('sync-status', (e) => { paintChip(e.detail); if (e.detail.state === 'conflict') conflict(e.detail); });
  window.addEventListener('data-replaced', () => location.reload());
  paintChip(sync.getStatus());
  if (sync.getStatus().state === 'conflict') conflict(sync.getStatus());
  reminder();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('offline cache', e));
}

// ---------- photos, files, viewer ----------
const full = new Map();
const toDataUrl = (data, mime) => new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(new Blob([data], { type: mime })); });
window.aletekPhotos = {
  async add(file) {
    const p = await preparePhoto(file);
    await rt.putPhoto(p.key, p.blob);
    const { blob, ...rest } = p;
    return rest;
  },
  async full(key) {
    if (!full.has(key)) { const f = await rt.photoBytes(key); full.set(key, await toDataUrl(f.data, f.mime)); }
    return full.get(key);
  },
};

async function shareFile(file) {
  if (touch() && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: file.name }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
  }
  const u = URL.createObjectURL(file), a = document.createElement('a');
  a.href = u; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 4000);
}

/** Full-screen viewer inside the app (window.open of blobs is unreliable in Home Screen apps). */
function viewer({ title, html, img, file, print }) {
  closeViewer();
  const v = document.createElement('div');
  v.className = 'ncm-viewer'; v.id = 'ncmViewer'; v.setAttribute('role', 'dialog'); v.setAttribute('aria-modal', 'true');
  const isPdf = file && /pdf$/i.test(file.type || file.name);
  const url = file && (isPdf || img) ? URL.createObjectURL(file) : null;
  v.innerHTML = `<div class="ncm-vbar"><b>${h(title)}</b><span style="flex:1"></span>${print || isPdf ? '<button data-v="print">Print / PDF</button>' : ''}${file ? '<button data-v="share">Share / save</button>' : ''}<button data-v="close" class="pri">Close</button></div>
<div class="ncm-vbody">${html != null ? '<iframe title="Report"></iframe>' : img ? `<img src="${h(img)}" alt="${h(title)}">` : isPdf ? `<iframe title="${h(title)}" src="${url}"></iframe>` : `<div class="ncm-file"><b>${h(file.name)}</b><span>${Math.max(1, Math.round(file.size / 1024))} KB</span><p>Tap <b>Share / save</b> to save it to Files, AirDrop or email it.</p></div>`}</div>`;
  document.body.appendChild(v);
  const fr = v.querySelector('iframe');
  if (html != null) fr.srcdoc = html;
  v.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    if (b.dataset.v === 'close') closeViewer();
    if (b.dataset.v === 'share') shareFile(file);
    if (b.dataset.v === 'print') { try { fr.contentWindow.focus(); fr.contentWindow.print(); } catch { note('Printing is blocked here: use Share / save, then print from Files.', true); } }
  });
  v._url = url;
}
function closeViewer() { const v = document.getElementById('ncmViewer'); if (v) { if (v._url) URL.revokeObjectURL(v._url); v.remove(); } }

window.aletekView = async ({ img, name }) => {
  const blob = await (await fetch(img)).blob();
  viewer({ title: name || 'Photo', img, file: new File([blob], `${(name || 'photo').replace(/[^\w-]+/g, '_')}.jpg`, { type: 'image/jpeg' }) });
};
window.aletekSave = async (name, blob) => {
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
  if (touch()) { viewer({ title: name, file }); return; }
  await shareFile(file);
  note('Saved: ' + name);
};
window.aletekReport = async (c) => {
  note('Building the report…');
  try {
    const html = await buildReport(c);
    viewer({ title: (c.meta.ncr || c.meta.title) + ' report', html, print: true, file: new File([html], `${fname(c)}.html`, { type: 'text/html' }) });
  } catch (e) { console.error(e); note('Report failed: ' + e.message, true); }
};
window.aletekExcel = async () => {
  note('Building the Excel register…');
  try { const { name, blob } = await exportExcel(rt.owner()); await window.aletekSave(name, blob); } catch (e) { console.error(e); note('Excel export failed: ' + e.message, true); }
};

// ---------- first screen on a new device ----------
function setupScreen() {
  return new Promise((done) => {
    window.__ncmReady = true;
    const o = document.createElement('div');
    o.className = 'ncm-setup';
    o.innerHTML = `<div class="ncm-card">
<img src="aletek-logo.png" alt="Aletek" class="ncm-logo"><h1>Non-Conformance Management</h1>
<p class="ncm-mut">Your NCRs live on this device and work with no signal. Turn on cloud sync to keep your iPad, iPhone and PC on the same records.</p>
<section><h2>Start fresh</h2><label for="suName">Your name</label><input id="suName" autocomplete="name" placeholder="e.g. William Rieck"><button class="pri" id="suFresh">Start</button></section>
<section><h2>Using cloud sync on another device?</h2><p class="ncm-mut">Sign in to load your records here.</p>${connectFields('su')}<button class="pri" id="suCloud">Load my data</button></section>
<section><h2>Restore from a backup file</h2><label class="btnlike ncm-file-btn"><input type="file" id="suFile" accept=".zip,application/zip" hidden>Choose backup (.zip)</label></section>
<p class="ncm-err" id="suErr" role="alert"></p>
<p class="ncm-mut small">On iPhone and iPad, add this page to the Home Screen (Share → Add to Home Screen) and open it from there. The Home Screen app and Safari keep separate copies.</p></div>`;
    document.body.appendChild(o);
    wireConnect(o, 'su');
    const err = (e) => { o.querySelector('#suErr').textContent = e ? e.message || String(e) : ''; };
    const busy = (b, on, txt) => { b.disabled = on; if (txt) b.textContent = txt; };
    o.querySelector('#suFresh').onclick = async (e) => {
      const n = o.querySelector('#suName').value.trim();
      if (!n) { err(new Error('Enter your name: it goes on sign-offs and the audit log.')); return; }
      busy(e.target, true);
      try { await rt.setup(n); o.remove(); done(); } catch (x) { err(x); busy(e.target, false); }
    };
    o.querySelector('#suCloud').onclick = async (e) => {
      err(); busy(e.target, true, 'Loading…');
      try { await rt.setupFromCloud(readConnect(o, 'su'), o.querySelector('#suPw').value); o.remove(); done(); } catch (x) { err(x); busy(e.target, false, 'Load my data'); }
    };
    o.querySelector('#suFile').onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      err();
      try { await rt.restoreBackup(f); location.reload(); } catch (x) { err(x); }
    };
  });
}

function connectFields(p, emailOnly) {
  const cfg = sync.config();
  return `${emailOnly ? '' : `<div id="${p}Proj" class="ncm-mut small">Project: ${h(CLOUD.url.replace('https://', ''))} · <a href="#" data-custom="${p}">use a different project</a></div>
<div id="${p}Custom" hidden><label for="${p}Url">Supabase project URL</label><input id="${p}Url" value="${h(CLOUD.url)}" autocapitalize="off" autocorrect="off"><label for="${p}Key">Supabase publishable (anon) key</label><input id="${p}Key" value="${h(CLOUD.anonKey)}" autocapitalize="off" autocorrect="off"></div>`}
<label for="${p}Email">Email</label><input id="${p}Email" type="email" autocomplete="username" autocapitalize="off" value="${h((cfg && cfg.email) || '')}">
<label for="${p}Pw">Password</label><input id="${p}Pw" type="password" autocomplete="current-password">`;
}
function wireConnect(root, p) {
  const a = root.querySelector(`[data-custom="${p}"]`);
  if (a) a.onclick = (e) => { e.preventDefault(); root.querySelector(`#${p}Custom`).hidden = false; root.querySelector(`#${p}Proj`).hidden = true; };
}
const readConnect = (root, p) => ({
  url: (root.querySelector(`#${p}Url`) || {}).value || (sync.config() || CLOUD).url,
  anonKey: (root.querySelector(`#${p}Key`) || {}).value || (sync.config() || CLOUD).anonKey,
  email: root.querySelector(`#${p}Email`).value,
});

// ---------- header chip ----------
function addChip() {
  if (document.getElementById('ncmChip')) return;
  const b = document.createElement('button');
  b.id = 'ncmChip'; b.type = 'button';
  b.onclick = () => panel();
  const ss = document.getElementById('saveState');
  if (ss) ss.before(b); else document.querySelector('header')?.appendChild(b);
}
function paintChip(s) {
  const b = document.getElementById('ncmChip');
  if (!b || !s) return;
  const text = { off: '⤓ Backup', idle: s.pending ? '☁ Changes waiting' : '☁ Synced', syncing: '☁ Syncing…', offline: '☁ Offline – will sync', conflict: '⚠ Sync: choose a copy', 'signed-out': '⚠ Sync: sign in', error: '⚠ Sync problem' };
  b.textContent = text[s.state] || '☁ Sync';
  b.classList.toggle('bad', ['conflict', 'signed-out', 'error'].includes(s.state));
  b.title = s.message || (s.state === 'off' ? 'Backup and cloud sync' : `Last sync ${when(s.last_sync)}`);
}

// ---------- conflict ----------
let conflictOpen = false;
function conflict(s) {
  if (conflictOpen) return;
  conflictOpen = true;
  const r = s.remote || {};
  const o = overlay(`<h2>Two copies have changed</h2>
<p>This device has changes that aren’t in the cloud, and the cloud has newer changes${r.device ? ` from ${h(r.device)}` : ''}${r.updated_at ? ` (${h(when(r.updated_at))})` : ''}. Pick which copy to keep. The two are never merged.</p>
<div class="ncm-row"><button class="pri" data-c="keep">Keep this device’s copy</button><button data-c="cloud">Use the cloud copy</button></div>
<p class="ncm-mut small">Keeping this device’s copy makes it the newest cloud version; the cloud’s copy stays as a recovery point (Backup and sync → Recovery points). Using the cloud copy saves a backup file of this device first.</p><p class="ncm-err" role="alert"></p>`, true);
  o.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-c]');
    if (!b) return;
    o.querySelectorAll('button').forEach((x) => (x.disabled = true));
    try {
      if (b.dataset.c === 'keep') { await sync.resolveKeepDevice(); o.remove(); conflictOpen = false; note('This device’s copy is now the newest version.'); }
      else {
        const safety = await rt.makeBackup();
        o.querySelector('.ncm-card').innerHTML = `<h2>Backup made</h2><p>Save the backup of this device (<b>${h(safety.name)}</b>), then switch to the cloud copy.</p><div class="ncm-row"><button data-s="save">Share / save backup</button><button class="pri" data-s="go">Use the cloud copy</button></div><p class="ncm-err" role="alert"></p>`;
        o.onclick = async (ev) => {
          const x = ev.target.closest('[data-s]');
          if (!x) return;
          if (x.dataset.s === 'save') { shareFile(safety); return; }
          x.disabled = true;
          try { await sync.resolveUseCloud(); location.reload(); } catch (err) { o.querySelector('.ncm-err').textContent = err.message; x.disabled = false; }
        };
      }
    } catch (err) { o.querySelector('.ncm-err').textContent = err.message; o.querySelectorAll('button').forEach((x) => (x.disabled = false)); }
  });
}

function overlay(inner, modal) {
  const o = document.createElement('div');
  o.className = 'ncm-ov'; o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true');
  o.innerHTML = `<div class="ncm-card">${inner}</div>`;
  if (!modal) o.addEventListener('click', (e) => { if (e.target === o || e.target.closest('[data-close]')) o.remove(); });
  document.body.appendChild(o);
  return o;
}

// ---------- Backup and sync ----------
async function panel() {
  document.getElementById('ncmPanel')?.remove();
  const s = sync.getStatus(), cfg = sync.config(), info = await rt.backupInfo();
  let persisted = null;
  try { persisted = await navigator.storage?.persisted?.(); } catch { /* not offered */ }
  const cloud = s.state === 'off' || !cfg
    ? `<p class="ncm-mut">Keeps this device, your other iPhone/iPad and your PC on the same records. Works offline and catches up when there’s signal.</p>${connectFields('cp')}<div class="ncm-row"><button class="pri" data-p="connect">Turn on sync</button></div>`
    : `<p>Signed in as <b>${h(cfg.email)}</b> · this device: ${h(sync.deviceLabel())}<br>Status: <b>${s.state === 'idle' ? (s.pending ? 'changes waiting' : 'up to date') : h(s.state)}</b>${s.message ? ` – ${h(s.message)}` : ''} · last sync ${h(when(s.last_sync))}</p>
${s.state === 'signed-out' ? connectFields('cp', true) + '<div class="ncm-row"><button class="pri" data-p="signin">Sign in again</button></div>' : ''}
<div class="ncm-row"><button class="pri" data-p="sync">Sync now</button><button data-p="versions">Recovery points…</button><button data-p="disconnect">Disconnect this device</button></div><div id="cpVersions"></div>`;
  const o = overlay(`<div class="ncm-row" style="align-items:center"><h2 style="margin:0;flex:1">Backup and sync</h2><button data-close>Close</button></div>
<h3>This device</h3><p>${info.records} record(s) and ${info.files} photo(s) stored here${persisted === false ? ' · <span class="ncm-warn">the browser may clear them if storage runs low: keep backups</span>' : ''}.</p>
<h3>Backup</h3><p>Last backup: <b>${h(when(info.last))}</b>. One .zip with every record and photo.</p>
<div class="ncm-row"><button class="pri" data-p="backup">Back up now</button><label class="btnlike ncm-file-btn"><input type="file" data-p="restore" accept=".zip,application/zip" hidden>Restore from backup…</label></div>
<h3>Cloud sync (Supabase)</h3>${cloud}
<h3>Audit trail</h3><p class="ncm-mut">Every change is logged and can’t be edited or deleted.</p><div class="ncm-row"><button data-p="audit">View audit log</button></div>
<p class="ncm-err" role="alert"></p><p class="ncm-ok" role="status"></p>
<p class="ncm-mut small">iPhone and iPad: deleting the Home Screen icon or clearing website data can wipe records on that device. Keep sync on or take backups.</p>`);
  o.id = 'ncmPanel';
  wireConnect(o, 'cp');
  const msg = (t, bad) => { o.querySelector(bad ? '.ncm-err' : '.ncm-ok').textContent = t; o.querySelector(bad ? '.ncm-ok' : '.ncm-err').textContent = ''; };
  const run = async (b, fn, ok) => { b.disabled = true; try { await fn(); if (ok) msg(ok); } catch (e) { msg(e.message, true); } b.disabled = false; };
  o.addEventListener('change', async (e) => {
    if (e.target.dataset.p !== 'restore') return;
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    if (!(await confirmAsk(`Replace everything on this device with the backup “${f.name}”? Records and photos added since that backup will be lost from this device.`, 'Replace'))) return;
    try { await rt.restoreBackup(f); location.reload(); } catch (x) { msg(x.message, true); }
  });
  o.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-p]');
    if (!b) return;
    const p = b.dataset.p;
    if (p === 'backup') run(b, async () => { const f = await rt.makeBackup(); if (touch()) viewer({ title: f.name, file: f }); else await shareFile(f); }, 'Backup made.');
    if (p === 'connect') run(b, async () => {
      const remote = await sync.connect(readConnect(o, 'cp'), o.querySelector('#cpPw').value);
      await sync.syncNow().catch(() => {});
      refreshAI();
      o.remove(); panel();
      note(remote ? 'Sync is on. The cloud already had records: if a prompt appears, choose which copy to keep.' : 'Sync is on. This device’s records are now in the cloud.');
    });
    if (p === 'signin') run(b, async () => { await sync.connect(sync.config(), o.querySelector('#cpPw').value); await sync.syncNow().catch(() => {}); refreshAI(); o.remove(); panel(); });
    if (p === 'sync') run(b, async () => { const r = await sync.syncNow(); msg(r === 'conflict' ? 'Both copies changed: choose one.' : 'Sync finished.'); });
    if (p === 'disconnect') { if (await confirmAsk('Stop syncing this device? Its records stay on the device and in the cloud.', 'Disconnect')) run(b, async () => { await sync.disconnect(); refreshAI(); o.remove(); panel(); }); }
    if (p === 'versions') run(b, async () => {
      const vs = await sync.listVersions();
      o.querySelector('#cpVersions').innerHTML = `<p class="ncm-mut small">The cloud keeps the last 10 versions. Loading one replaces this device’s records and becomes the newest version on every device.</p><table class="ncm-t">${vs.map((v, i) => `<tr><td>Version ${v.version}${i === 0 ? ' (current)' : ''}</td><td>${i ? `<button data-p="load" data-v="${v.version}">Load this version</button>` : ''}</td></tr>`).join('') || '<tr><td>No versions yet.</td></tr>'}</table>`;
    });
    if (p === 'load') { const v = +b.dataset.v; if (await confirmAsk(`Replace all records on this device with cloud version ${v}?`, 'Load')) run(b, () => sync.restoreVersion(v)); }
    if (p === 'audit') {
      const rows = rt.auditRows(500);
      const tr = rows.map((r) => { let d = {}; try { d = JSON.parse(r.detail || '{}') || {}; } catch { /* text */ } return `<tr><td>${h(when(r.ts))}</td><td>${h(r.actor)}</td><td>${h(r.action)}</td><td>${h([d.ncr, d.title].filter(Boolean).join(' · '))}</td><td>${h(d.what || (d.fields || []).join(', ') || d.note || '')}${d.note && d.what ? `<br><i>${h(d.note)}</i>` : ''}</td></tr>`; }).join('');
      const html = `<!doctype html><meta charset="utf-8"><title>Audit log</title><style>body{font:13px Montserrat,Arial,sans-serif;margin:16px;color:#1a1819}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:5px;text-align:left;vertical-align:top}th{background:#1a1819;color:#fff}</style><h1 style="font-size:18px">Audit log (latest ${rows.length})</h1><table><tr><th>When</th><th>Who</th><th>Action</th><th>Record</th><th>Detail</th></tr>${tr}</table>`;
      viewer({ title: 'Audit log', html, print: true, file: new File([html], 'aletek-ncm-audit-log.html', { type: 'text/html' }) });
    }
  });
}

// ---------- reminder ----------
async function reminder() {
  const last = await rt.lastSyncOrBackup();
  const info = await rt.backupInfo();
  if (!info.records) return;
  if (last && Date.now() - Date.parse(last) < 7 * 864e5) return;
  const d = document.createElement('div');
  d.className = 'ncm-banner'; d.setAttribute('role', 'status');
  d.innerHTML = `<span>${last ? `No backup or sync since ${h(when(last))}.` : 'These records have never been backed up or synced.'} If this device is lost or its storage is cleared, they’re gone.</span><button class="pri" data-b="go">Back up or sync</button><button data-b="x" aria-label="Dismiss">✕</button>`;
  d.onclick = (e) => { const b = e.target.closest('[data-b]'); if (!b) return; d.remove(); if (b.dataset.b === 'go') panel(); };
  document.body.appendChild(d);
}

// test hook
window.__ncm = { rt, sync, panel };
