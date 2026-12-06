// Static server for testing, sending GitHub Pages' caching header (Cache-Control: max-age=600).
//   node scripts/serve.mjs [dir=dist] [port=5180]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

export function serve(dirArg, port) {
  const state = { dir: path.resolve(dirArg) };
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const f = path.join(state.dir, p);
    if (!f.startsWith(state.dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'max-age=600' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((ok) => server.listen(port, () => ok({ server, setDir: (d) => { state.dir = path.resolve(d); } })));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const port = Number(process.argv[3] || 5180);
  await serve(process.argv[2] || path.resolve(import.meta.dirname, '..', 'dist'), port);
  console.log(`http://localhost:${port}/`);
}
