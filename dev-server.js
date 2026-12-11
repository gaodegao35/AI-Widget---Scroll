// Local server for Intelligent Scrolling. No dependencies: needs Node 18 or newer.
//
//   ANTHROPIC_API_KEY=sk-ant-... node dev-server.js
//
// Serves the static pages and runs api/claude.js at POST /api/claude, the same way Vercel does in
// production. Without a key the pages still load, but the AI features (labels, previews, Related
// search) fall back as described in the README.

const http = require('http');
const fs = require('fs');
const path = require('path');
const handler = require('./api/claude.js');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 3000;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

// Give Node's response the small part of Vercel's API that api/claude.js uses.
function vercelRes(res) {
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (obj) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(obj));
    return res;
  };
  return res;
}

async function api(req, res) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  try { req.body = raw ? JSON.parse(raw) : null; } catch { req.body = raw; }
  await handler(req, vercelRes(res));
}

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  let file = path.normalize(path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath));
  if (!file.startsWith(ROOT) || file.includes(`${path.sep}.git`)) {
    res.statusCode = 403;
    return res.end('Forbidden');
  }
  if (!path.extname(file) && fs.existsSync(`${file}.html`)) file += '.html';
  fs.readFile(file, (err, data) => {
    if (err) { res.statusCode = 404; return res.end('Not found'); }
    res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.end(data);
  });
}

http.createServer((req, res) => {
  if (req.url.split('?')[0] === '/api/claude') {
    return api(req, res).catch(() => { res.statusCode = 500; res.end(); });
  }
  serveStatic(req, res);
}).listen(PORT, () => {
  const key = process.env.ANTHROPIC_API_KEY ? 'found' : 'NOT set, so the AI features will not work';
  console.log(`Intelligent Scrolling running at http://localhost:${PORT}`);
  console.log(`ANTHROPIC_API_KEY: ${key}`);
});
