// The register on the device: SQLite (sql.js) in memory, saved to IndexedDB; photos in IndexedDB;
// optional cloud sync (sync.js). No server and no login to use it.
import initSqlJs from 'sql.js/dist/sql-wasm-browser.js';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { idbGet, idbPut, idbKeys, idbReplaceAll } from './idb.js';
import { wrapSqlJs } from './core/db-sqljs.js';
import * as S from './core/store.js';
import * as sync from './sync.js';

const APP = 'aletek-ncm';
const FORMAT = 1;
let SQL = null;
let db = null;
let booted = false;

async function open(bytes) {
  if (!SQL) SQL = await initSqlJs({ locateFile: () => './sql-wasm.wasm' });
  const d = wrapSqlJs(bytes ? new SQL.Database(bytes) : new SQL.Database());
  S.initSchema(d); // CREATE IF NOT EXISTS: also adds tables a newer version needs
  return d;
}

// ---------- saving ----------
let timer = null;
let saving = Promise.resolve();
export function saveNow() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!db) return saving;
  const bytes = db.exportBytes();
  saving = saving.then(() => idbPut('kv', 'db', bytes));
  return saving;
}
const saveSoon = () => { if (timer) clearTimeout(timer); timer = setTimeout(saveNow, 300); };

// ---------- sync hooks ----------
const hooks = {
  async exportDb() { await saveNow(); return db.exportBytes(); },
  async replaceDb(bytes) {
    const next = await open(bytes);
    if (!S.isSetUp(next)) { next.close(); throw new Error('The cloud copy has no data in it'); }
    if (timer) { clearTimeout(timer); timer = null; }
    await saving;
    const old = db;
    db = next;
    if (old) old.close();
    await idbPut('kv', 'db', bytes);
    if (booted) window.dispatchEvent(new Event('data-replaced')); // the screens hold the old copy: reload them
  },
  referencedFiles: () => (db ? S.referencedPhotos(db) : []),
  hasData: () => !!db && S.recordCount(db) > 0,
};

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

/** Start: open the saved database. Returns 'ready', or 'setup' for a new device. */
export async function boot() {
  try { await navigator.storage?.persist?.(); } catch { /* not offered */ }
  db = await open(await idbGet('kv', 'db'));
  await sync.init(hooks);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { saveNow(); if (sync.getStatus().pending) sync.syncNow().catch(() => {}); }
    else if (sync.enabled()) withTimeout(sync.syncNow(), 8000).catch(() => {});
  });
  window.addEventListener('pagehide', () => { saveNow(); });
  window.addEventListener('online', () => { sync.syncNow().catch(() => {}); });
  setInterval(() => { if (sync.enabled() && (sync.getStatus().pending || sync.getStatus().state === 'offline')) sync.syncNow().catch(() => {}); }, 60000);
  if (!S.isSetUp(db)) return 'setup';
  if (sync.enabled()) await withTimeout(sync.syncNow(), 6000).catch(() => {}); // wait at most ~6 s, then carry on offline
  return 'ready';
}
export const markBooted = () => { booted = true; };
export const owner = () => (db ? S.ownerName(db) : '');

/** First run, start fresh. */
export async function setup(name) {
  S.setup(db, name);
  await saveNow();
  sync.noteChange();
}

/** New device: sign in to the cloud and take its copy. */
export async function setupFromCloud(cfg, password) {
  const remote = await sync.connect(cfg, password);
  if (!remote) { await sync.disconnect(); throw new Error('Nothing in the cloud yet. Start fresh on your main device and turn on sync there first.'); }
  await sync.resolveUseCloud();
}

// ---------- the tool's storage interface (window.aletekLocal) ----------
export const loadCases = () => S.loadCases(db);
export function saveCases(cases, ids) {
  const n = S.saveCases(db, cases, ids, owner());
  if (n) { saveSoon(); sync.noteChange(); }
  return n;
}
export function removeCase(id) {
  if (S.removeCase(db, id, owner())) { saveSoon(); sync.noteChange(); }
}
export const auditRows = (n) => S.auditRows(db, n);

// ---------- photos ----------
export async function putPhoto(key, blob) {
  await idbPut('files', key, { data: new Uint8Array(await blob.arrayBuffer()), mime: blob.type || 'image/jpeg' });
}
export async function photoBytes(key) {
  const f = await idbGet('files', key);
  if (f) return { data: f.data, mime: f.mime };
  if (sync.enabled()) return { data: await sync.fetchFile(key), mime: 'image/jpeg' }; // synced from another device, not downloaded yet
  throw new Error('This photo is not on this device yet');
}

// ---------- backup and restore ----------
export async function backupInfo() {
  return { last: (await idbGet('kv', 'last_backup')) || null, files: (await idbKeys('files')).length, records: S.recordCount(db) };
}

/** One .zip: the database, every photo and a manifest. */
export async function makeBackup() {
  await saveNow();
  const entries = {}, index = {};
  for (const key of await idbKeys('files')) {
    const f = await idbGet('files', key);
    if (!f) continue;
    entries[`files/${key}`] = [f.data, { level: 0 }]; // photos are already compressed
    index[key] = f.mime;
  }
  const created = new Date().toISOString();
  entries['ncm.db'] = [db.exportBytes(), { level: 6 }];
  entries['manifest.json'] = [strToU8(JSON.stringify({ app: APP, format: FORMAT, created, owner: owner(), files: index }, null, 1)), { level: 6 }];
  const zip = zipSync(entries);
  await idbPut('kv', 'last_backup', created);
  const stamp = created.slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  return new File([zip], `aletek-ncm-backup-${stamp}.zip`, { type: 'application/zip' });
}

/** Replace everything on this device with the backup. The caller reloads the page afterwards. */
export async function restoreBackup(file) {
  let z;
  try { z = unzipSync(new Uint8Array(await file.arrayBuffer())); } catch { throw new Error('This is not an Aletek NCM backup file'); }
  const m = z['manifest.json'] && JSON.parse(strFromU8(z['manifest.json']));
  if (!m || m.app !== APP || !z['ncm.db']) throw new Error('This is not an Aletek NCM backup file');
  if (m.format > FORMAT) throw new Error('This backup comes from a newer version of the app. Update the app first.');
  const test = await open(z['ncm.db']); // check it opens before anything is replaced
  const ok = S.isSetUp(test);
  test.close();
  if (!ok) throw new Error('The backup has no data in it');
  const files = {};
  for (const [k, mime] of Object.entries(m.files || {})) if (z[`files/${k}`]) files[k] = { data: z[`files/${k}`], mime };
  if (timer) clearTimeout(timer);
  db = null; // stop further saves of the old data
  const keep = sync.enabled() ? await sync.carryOver() : {}; // keeps the sync sign-in; counts as an edit to push
  await idbReplaceAll({ ...keep, db: z['ncm.db'], last_backup: m.created, restored_from: m.created }, files);
  return { created: m.created, files: Object.keys(files).length };
}

export const lastSyncOrBackup = async () => {
  const b = await idbGet('kv', 'last_backup');
  const s = sync.getStatus().last_sync;
  return [b, s].filter(Boolean).sort().pop() || null;
};

export { sync };
