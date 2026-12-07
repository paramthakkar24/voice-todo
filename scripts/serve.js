// Minimal static file server for local development only (no dependencies). Not used on Vercel,
// which serves the files as a static site. Kept out of the root so Vercel doesn't run it as a server.
// http://localhost counts as a secure context, which browsers require for microphone access.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT) || 5173;
const HOST = process.env.HOST || 'localhost';
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8'
};
const PUBLIC = new Set(['index.html', 'styles.css']);

http.createServer((req, res) => {
  let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
  // the same /api routes as on Vercel (they need OPENROUTER_API_KEY in the environment)
  if (rel === 'api/ai' || rel === 'api/tts') return require(path.join(ROOT, rel + '.js'))(req, res);
  const file = path.normalize(path.join(ROOT, rel));
  const allowed = file.startsWith(ROOT + path.sep) && (PUBLIC.has(rel) || /^js[\\/][\w-]+\.js$/.test(rel));
  if (!allowed) { res.writeHead(404); return res.end('Not found'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}).listen(PORT, HOST, () => console.log(`Voice Todo running at http://localhost:${PORT}`));
