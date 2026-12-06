// A small local stand-in for the Supabase endpoints the app uses (auth, PostgREST row, Storage), with CORS,
// so two-device sync can be tested without touching the real project.   node scripts/standin.mjs [port=54321]
import http from 'node:http';
import path from 'node:path';

export function standin(port, users = { 'me@example.com': 'secret-pass' }) {
  const ids = Object.fromEntries(Object.keys(users).map((e, i) => [e, `00000000-0000-0000-0000-00000000000${i + 1}`]));
  const rows = new Map(); // user_id -> row
  const objects = new Map(); // path -> { data, type }
  const log = [];
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS' };
  const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { ...cors, 'Content-Type': type }); res.end(typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body)); };
  const read = (req) => new Promise((ok) => { const b = []; req.on('data', (c) => b.push(c)); req.on('end', () => ok(Buffer.concat(b))); });
  const userOf = (req) => { const m = /Bearer tok-(.+)$/.exec(req.headers.authorization || ''); return m ? m[1] : null; };
  const token = (uid) => ({ access_token: `tok-${uid}`, refresh_token: `ref-${uid}`, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: uid } });

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const body = await read(req);
    log.push(`${req.method} ${u.pathname}`);
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (!req.headers.apikey) return send(res, 401, { message: 'No API key found in request' });
    if (u.pathname === '/auth/v1/token') {
      const j = JSON.parse(body.toString() || '{}');
      if (u.searchParams.get('grant_type') === 'password') return users[j.email] === j.password ? send(res, 200, token(ids[j.email])) : send(res, 400, { error_description: 'Invalid login credentials' });
      const uid = String(j.refresh_token || '').replace(/^ref-/, '');
      return Object.values(ids).includes(uid) ? send(res, 200, token(uid)) : send(res, 400, { error_description: 'Invalid Refresh Token' });
    }
    const uid = userOf(req);
    if (!uid) return send(res, 401, { message: 'JWT required' });
    if (u.pathname === '/rest/v1/ncr_sync_state') {
      if (req.method === 'GET') return send(res, 200, rows.has(uid) ? [rows.get(uid)] : []);
      if (req.method === 'POST') { const j = JSON.parse(body.toString()); if (j.user_id !== uid) return send(res, 403, { message: 'row-level security' }); if (rows.has(uid)) return send(res, 409, { message: 'duplicate key' }); rows.set(uid, j); return send(res, 201, [j]); }
      if (req.method === 'PATCH') {
        const v = Number((u.searchParams.get('version') || '').replace('eq.', '')), who = (u.searchParams.get('user_id') || '').replace('eq.', '');
        const row = rows.get(uid);
        if (who !== uid || !row || row.version !== v) return send(res, 200, []);
        const next = { ...row, ...JSON.parse(body.toString()) }; rows.set(uid, next); return send(res, 200, [next]);
      }
    }
    const own = (p) => p.split('/')[0] === uid;
    let m;
    if ((m = /^\/storage\/v1\/object\/list\/ncr-sync$/.exec(u.pathname))) {
      const { prefix } = JSON.parse(body.toString());
      if (!own(prefix)) return send(res, 200, []);
      return send(res, 200, [...objects.keys()].filter((k) => k.startsWith(prefix)).map((k) => ({ name: k.slice(prefix.length) })));
    }
    if ((m = /^\/storage\/v1\/object\/authenticated\/ncr-sync\/(.+)$/.exec(u.pathname))) {
      const p = decodeURIComponent(m[1]);
      if (!own(p) || !objects.has(p)) return send(res, 400, { message: 'Object not found' });
      return send(res, 200, objects.get(p).data, objects.get(p).type);
    }
    if ((m = /^\/storage\/v1\/object\/ncr-sync\/(.+)$/.exec(u.pathname)) && req.method === 'POST') {
      const p = decodeURIComponent(m[1]);
      if (!own(p)) return send(res, 403, { message: 'row-level security' });
      objects.set(p, { data: new Uint8Array(body), type: req.headers['content-type'] }); return send(res, 200, { Key: p });
    }
    if (u.pathname === '/storage/v1/object/ncr-sync' && req.method === 'DELETE') {
      for (const p of JSON.parse(body.toString()).prefixes || []) if (own(p)) objects.delete(p);
      return send(res, 200, []);
    }
    send(res, 404, { message: 'not found ' + u.pathname });
  });
  return new Promise((ok) => server.listen(port, () => ok({ server, rows, objects, log, url: `http://localhost:${port}` })));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const s = await standin(Number(process.argv[2] || 54321));
  console.log(`Supabase stand-in on ${s.url} (me@example.com / secret-pass)`);
}
