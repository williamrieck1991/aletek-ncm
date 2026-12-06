// Tiny IndexedDB wrapper: one database, two stores ("kv" for the SQLite file and settings, "files" for photos).
const NAME = 'aletek-ncm';
let dbp = null;

function open() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(NAME, 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('files'); };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbp;
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const done = (t) => new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });

export async function idbGet(store, key) { const db = await open(); return req(db.transaction(store).objectStore(store).get(key)); }
export async function idbPut(store, key, value) { const db = await open(); const t = db.transaction(store, 'readwrite'); t.objectStore(store).put(value, key); await done(t); }
export async function idbDel(store, key) { const db = await open(); const t = db.transaction(store, 'readwrite'); t.objectStore(store).delete(key); await done(t); }
export async function idbKeys(store) { const db = await open(); return req(db.transaction(store).objectStore(store).getAllKeys()); }

/** Replace everything in both stores in one transaction (restore from backup). */
export async function idbReplaceAll(kv, files) {
  const db = await open();
  const t = db.transaction(['kv', 'files'], 'readwrite');
  t.objectStore('kv').clear();
  t.objectStore('files').clear();
  for (const [k, v] of Object.entries(kv)) t.objectStore('kv').put(v, k);
  for (const [k, v] of Object.entries(files)) t.objectStore('files').put(v, k);
  await done(t);
}
