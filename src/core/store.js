// Business rules for the on-device register, kept free of browser code so the same tests run on
// node:sqlite and on sql.js (see test/db.test.mjs). Each NCR / investigation is one row holding the tool's
// JSON record; every change also goes to an append-only audit log that triggers protect from UPDATE and DELETE.
//
// DB interface (both drivers): prepare(sql).run(...args) / .get(...args) / .all(...args), exec(sql).

export const SELF_VERIFIED = 'self_verified: single-user mode';

export function initSchema(db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS setting(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS record(id TEXT PRIMARY KEY, type TEXT NOT NULL, updated INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS photo(key TEXT PRIMARY KEY, record_id TEXT NOT NULL REFERENCES record(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS audit_log(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, actor TEXT, record_id TEXT, action TEXT NOT NULL, detail TEXT);
CREATE INDEX IF NOT EXISTS audit_log_record ON audit_log(record_id);
CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;`);
}

export function getSetting(db, key, def = null) {
  const r = db.prepare('SELECT value FROM setting WHERE key = ?').get(key);
  if (!r) return def;
  try { return JSON.parse(r.value); } catch { return def; }
}
export function setSetting(db, key, value) {
  db.prepare('INSERT INTO setting(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}

export function audit(db, actor, recordId, action, detail) {
  db.prepare('INSERT INTO audit_log(ts, actor, record_id, action, detail) VALUES (?, ?, ?, ?, ?)')
    .run(new Date().toISOString(), actor || null, recordId ?? null, action, detail === undefined ? null : JSON.stringify(detail));
}

export function tx(db, fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/** The owner's name, set on the first screen. A device "is set up" once it has one. */
export const ownerName = (db) => getSetting(db, 'owner', '');
export const isSetUp = (db) => !!ownerName(db);
export const recordCount = (db) => Number(db.prepare('SELECT COUNT(*) AS n FROM record').get().n);

export function setup(db, name) {
  tx(db, () => {
    setSetting(db, 'owner', String(name || '').trim() || 'HSEQ Manager');
    setSetting(db, 'single_user', true);
    setSetting(db, 'created', new Date().toISOString());
    audit(db, String(name || '').trim(), null, 'setup', { single_user: true });
  });
}

export function loadCases(db) {
  return db.prepare('SELECT json FROM record ORDER BY updated DESC').all().map((r) => JSON.parse(r.json));
}

/** What is stored: the tool's record without in-memory helpers (keys starting "__"). */
export function clean(c) {
  return JSON.parse(JSON.stringify(c, (k, v) => (k.startsWith('__') ? undefined : v)));
}

export function photoKeys(c) {
  const keys = [];
  for (const p of (c.d0 && c.d0.attach) || []) if (p && p.key) keys.push(p.key);
  for (const a of (c.d5 && c.d5.actions) || []) for (const p of a.photos || []) if (p && p.key) keys.push(p.key);
  return keys;
}

const IGNORE = new Set(['updated', 'updatedBy', 'log', 'chat']);
/** Dotted paths of the fields that differ (at most `limit`). */
export function diffPaths(a, b, prefix = '', out = [], limit = 40) {
  if (out.length >= limit) return out;
  if (a === b) return out;
  const oa = a && typeof a === 'object', ob = b && typeof b === 'object';
  if (!oa || !ob || Array.isArray(a) !== Array.isArray(b)) { out.push(prefix || '(record)'); return out; }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!prefix && IGNORE.has(k)) continue;
    diffPaths(a[k], b[k], prefix ? `${prefix}.${k}` : k, out, limit);
    if (out.length >= limit) break;
  }
  return out;
}

/** Sign-offs the single user makes on their own work. Allowed, but each one is logged. */
export function selfVerifications(old, cur) {
  const out = [];
  const g = (o, p) => p.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
  const was = (p) => String(g(old, p) || '').trim(), now = (p) => String(g(cur, p) || '').trim();
  if (now('nc.effVerified.by') && now('nc.effVerified.by') !== was('nc.effVerified.by')) out.push(`Effectiveness verified by ${now('nc.effVerified.by')}`);
  if (now('nc.rcaApproved.by') && now('nc.rcaApproved.by') !== was('nc.rcaApproved.by')) out.push(`RCA and CAPA approved by ${now('nc.rcaApproved.by')}`);
  if (/^Effective/.test(now('d6.result')) && now('d6.result') !== was('d6.result')) out.push(`Effectiveness result recorded: ${now('d6.result')}`);
  const oa = (old && old.d5 && old.d5.actions) || [], na = (cur && cur.d5 && cur.d5.actions) || [];
  na.forEach((a, i) => {
    if (a && a.status === 'Verified effective' && !(oa[i] && oa[i].status === 'Verified effective' && oa[i].action === a.action))
      out.push(`Corrective action ${i + 1} verified effective: ${String(a.action || '').slice(0, 120)}`);
  });
  return out;
}

const label = (c) => ({ ncr: (c.meta && c.meta.ncr) || '', title: (c.meta && c.meta.title) || '', type: c.type });

/** Write the given records (by id). Returns how many actually changed. */
export function saveCases(db, cases, ids, actor) {
  const byId = new Map(cases.map((c) => [c.id, c]));
  let n = 0;
  tx(db, () => {
    for (const id of new Set(ids)) {
      const c = byId.get(id);
      if (!c) continue;
      const cur = clean(c);
      const json = JSON.stringify(cur);
      const row = db.prepare('SELECT json FROM record WHERE id = ?').get(id);
      if (row && row.json === json) continue;
      const old = row ? JSON.parse(row.json) : null;
      db.prepare('INSERT INTO record(id, type, updated, json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET type = excluded.type, updated = excluded.updated, json = excluded.json')
        .run(id, String(cur.type || ''), Number(cur.updated) || Date.now(), json);
      db.prepare('DELETE FROM photo WHERE record_id = ?').run(id);
      for (const k of new Set(photoKeys(cur))) db.prepare('INSERT OR IGNORE INTO photo(key, record_id) VALUES (?, ?)').run(k, id);
      const fields = old ? diffPaths(old, cur) : [];
      if (old && !fields.length) { n++; continue; } // only bookkeeping fields changed
      audit(db, actor, id, old ? 'update' : 'create', { ...label(cur), fields: old ? fields : undefined });
      for (const what of selfVerifications(old || {}, cur)) audit(db, actor, id, 'self_verified', { ...label(cur), what, note: SELF_VERIFIED });
      n++;
    }
  });
  return n;
}

export function removeCase(db, id, actor) {
  return tx(db, () => {
    const row = db.prepare('SELECT json FROM record WHERE id = ?').get(id);
    if (!row) return false;
    db.prepare('DELETE FROM photo WHERE record_id = ?').run(id);
    db.prepare('DELETE FROM record WHERE id = ?').run(id);
    audit(db, actor, id, 'delete', label(JSON.parse(row.json)));
    return true;
  });
}

export const referencedPhotos = (db) => db.prepare('SELECT key FROM photo').all().map((r) => r.key);
export const auditRows = (db, limit = 200) => db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit);
