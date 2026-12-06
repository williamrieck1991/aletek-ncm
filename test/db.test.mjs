// The register's rules, run on both SQLite drivers: node:sqlite and sql.js (the one the phones use).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import initSqlJs from 'sql.js';
import { wrapSqlJs } from '../src/core/db-sqljs.js';
import * as S from '../src/core/store.js';

const bindable = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
const nodeDb = () => {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  return {
    prepare: (sql) => { const st = raw.prepare(sql); return { run: (...a) => st.run(...a.map(bindable)), get: (...a) => st.get(...a.map(bindable)), all: (...a) => st.all(...a.map(bindable)) }; },
    exec: (sql) => raw.exec(sql),
  };
};
const SQL = await initSqlJs();
const drivers = { 'node:sqlite': nodeDb, 'sql.js': () => wrapSqlJs(new SQL.Database()) };

const ncr = (id, extra = {}) => ({
  id, type: 'ncr', updated: Date.now(), meta: { ncr: 'NCR-BDG-2026-001', title: 'Panels joined A-to-A', status: 'Open' },
  nc: { effVerified: { by: '', date: '' }, rcaApproved: { by: '', date: '' } }, d0: { attach: [] }, d5: { actions: [] }, d6: { result: 'Pending' }, log: [], ...extra,
});

for (const [name, make] of Object.entries(drivers)) {
  const fresh = () => { const db = make(); S.initSchema(db); S.initSchema(db); return db; }; // twice: schema is idempotent

  test(`${name}: set-up, save and load records`, () => {
    const db = fresh();
    assert.equal(S.isSetUp(db), false);
    S.setup(db, 'William Rieck');
    assert.equal(S.ownerName(db), 'William Rieck');
    const a = ncr('a'), b = ncr('b', { meta: { ncr: 'NCR-MKY-2026-001', title: 'Weld porosity', status: 'Open' } });
    a.__chatLoaded = true; // in-memory helper keys are not stored
    assert.equal(S.saveCases(db, [a, b], ['a', 'b'], 'William'), 2);
    const got = S.loadCases(db);
    assert.equal(got.length, 2);
    assert.equal(got.find((x) => x.id === 'a').__chatLoaded, undefined);
    assert.equal(S.saveCases(db, [a, b], ['a', 'b'], 'William'), 0, 'unchanged records are not rewritten');
    assert.equal(S.recordCount(db), 2);
  });

  test(`${name}: every change is audited, and the audit log cannot be changed`, () => {
    const db = fresh();
    S.setup(db, 'W');
    const a = ncr('a');
    S.saveCases(db, [a], ['a'], 'W');
    a.meta.title = 'Panels joined A-to-A on SO 63975';
    a.updated++;
    S.saveCases(db, [a], ['a'], 'W');
    S.removeCase(db, 'a', 'W');
    const rows = S.auditRows(db).reverse();
    assert.deepEqual(rows.map((r) => r.action), ['setup', 'create', 'update', 'delete']);
    assert.deepEqual(JSON.parse(rows[2].detail).fields, ['meta.title']);
    assert.throws(() => db.exec('UPDATE audit_log SET action = \'x\''), /append-only/);
    assert.throws(() => db.exec('DELETE FROM audit_log'), /append-only/);
    assert.equal(S.auditRows(db).length, 4);
  });

  test(`${name}: verifying my own actions is allowed and logged as single-user mode`, () => {
    const db = fresh();
    S.setup(db, 'W');
    const a = ncr('a', { d5: { actions: [{ action: 'Keyed jig on joining table', status: 'Implemented', photos: [] }] } });
    S.saveCases(db, [a], ['a'], 'W');
    a.d5.actions[0].status = 'Verified effective';
    a.nc.effVerified = { by: 'W', date: '2026-12-07' };
    S.saveCases(db, [a], ['a'], 'W');
    const sv = S.auditRows(db).filter((r) => r.action === 'self_verified').map((r) => JSON.parse(r.detail));
    assert.equal(sv.length, 2);
    assert.ok(sv.every((d) => d.note === S.SELF_VERIFIED));
    assert.ok(sv.some((d) => /action 1 verified effective/.test(d.what)));
  });

  test(`${name}: photo keys are tracked for sync`, () => {
    const db = fresh();
    S.setup(db, 'W');
    const a = ncr('a', { d0: { attach: [{ key: 'ph-1.jpg', name: 'tag' }, { img: 'data:image/jpeg;base64,xx' }] }, d5: { actions: [{ action: 'x', photos: [{ key: 'ph-2.jpg' }] }] } });
    S.saveCases(db, [a], ['a'], 'W');
    assert.deepEqual(S.referencedPhotos(db).sort(), ['ph-1.jpg', 'ph-2.jpg']);
    S.removeCase(db, 'a', 'W');
    assert.deepEqual(S.referencedPhotos(db), []);
  });
}

test('sql.js: statements keep working after export (export frees them), foreign keys stay on', () => {
  const db = wrapSqlJs(new SQL.Database());
  S.initSchema(db);
  S.setup(db, 'W');
  S.saveCases(db, [ncr('a')], ['a'], 'W');
  const bytes = db.exportBytes();
  S.saveCases(db, [ncr('b')], ['b'], 'W');
  assert.equal(S.recordCount(db), 2);
  assert.equal(Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1);
  const copy = wrapSqlJs(new SQL.Database(bytes));
  assert.equal(S.recordCount(copy), 1);
  assert.throws(() => copy.exec('DELETE FROM audit_log'), /append-only/);
});
