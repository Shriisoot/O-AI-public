// Parses every inline <script> in src/index.html (no execution) so a syntax slip in the
// renderer is caught before the app is launched. Run: node test/ui-harness/check-inline.js
'use strict';
const fs = require('fs'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'index.html'), 'utf8');
const rx = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
let m, n = 0, bad = 0;
while ((m = rx.exec(html))) {
  n++;
  const line = html.slice(0, m.index).split('\n').length;
  try { new Function(m[1]); } catch (e) { bad++; console.error('inline script #' + n + ' (line ' + line + '): ' + e.message); }
}
console.log(n + ' inline script(s) parsed, ' + bad + ' error(s)');
process.exit(bad ? 1 : 0);
