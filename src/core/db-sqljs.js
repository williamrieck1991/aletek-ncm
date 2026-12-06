// sql.js (SQLite in WebAssembly) behind the small DB interface used by store.js.
// export() frees every prepared statement and resets pragmas: statements are cached per "generation" and
// re-prepared after an export, and foreign keys are switched back on.
const bindable = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'bigint' ? Number(v) : v);

export function wrapSqlJs(raw) {
  raw.exec('PRAGMA foreign_keys = ON');
  let gen = 0;
  const cache = new Map();
  const stmt = (sql) => {
    const c = cache.get(sql);
    if (c && c.gen === gen) return c.st;
    const st = raw.prepare(sql);
    cache.set(sql, { gen, st });
    return st;
  };
  const prepare = (sql) => ({
    run(...args) { const st = stmt(sql); try { st.run(args.map(bindable)); } finally { st.reset(); } return { changes: raw.getRowsModified() }; },
    get(...args) { const st = stmt(sql); try { st.bind(args.map(bindable)); return st.step() ? st.getAsObject() : undefined; } finally { st.reset(); } },
    all(...args) { const st = stmt(sql); const out = []; try { st.bind(args.map(bindable)); while (st.step()) out.push(st.getAsObject()); } finally { st.reset(); } return out; },
  });
  return {
    prepare,
    exec: (sql) => { raw.exec(sql); },
    exportBytes() { const b = raw.export(); gen++; raw.exec('PRAGMA foreign_keys = ON'); return b; },
    close: () => raw.close(),
  };
}
