// ═══════════════════════════════════════════════════════════════════════
// UI HARNESS SERVER — serves the real app (src/index.html) to a normal
// browser for visual QA, mirroring main.js startLocalServer's routing and
// headers, and injecting test/ui-harness/oai-stub.js (a fake window.oai)
// before the app's inline script so the UI renders without Electron.
//   node test/ui-harness/serve.js [port]   → http://localhost:5190/
// Dev-only. Not loaded by the app.
// ═══════════════════════════════════════════════════════════════════════
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const PORT = Number(process.argv[2]) || 5190;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff' };
const STUB_TAG = '<script src="/test/ui-harness/oai-stub.js"></script>';

http.createServer((req, res) => {
  try {
    let urlPath = decodeURIComponent(req.url.split('?')[0]);
    if (urlPath === '/' || urlPath === '/index.html') urlPath = '/src/index.html';
    const filePath = path.resolve(ROOT, '.' + urlPath);
    if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) { res.statusCode = 403; return res.end('Forbidden'); }
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) { res.statusCode = 404; return res.end('Not found'); }
    res.setHeader('Content-Type', MIME[path.extname(filePath)] || 'text/plain');
    res.setHeader('Cache-Control', 'no-store');
    // Same isolation headers the real app server sends, so anything COEP would break shows up here too.
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    if (filePath.endsWith(path.join('src', 'index.html'))) {
      const html = fs.readFileSync(filePath, 'utf8');
      return res.end(html.replace(/<head>/i, '<head>' + STUB_TAG));
    }
    res.end(fs.readFileSync(filePath));
  } catch (e) { res.statusCode = 500; res.end(String(e)); }
}).listen(PORT, 'localhost', () => console.log('O-AI UI harness: http://localhost:' + PORT + '/'));
