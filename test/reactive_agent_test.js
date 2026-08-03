// Unit tests for the reactive agent's pure decision helpers, extracted verbatim from
// src/index.html (so we test the REAL code, not a copy). Verifies parsing + loop-guard
// logic without needing Electron/a model. Run: node test/reactive_agent_test.js
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
// Brace-matching is unreliable here (these functions contain { } inside regex literals),
// so slice from the signature to a known unique end marker instead.
function extract(sig, endMarker) {
  const start = html.indexOf(sig);
  if (start < 0) throw new Error('signature not found in index.html: ' + sig);
  const end = html.indexOf(endMarker, start);
  if (end < 0) throw new Error('end marker not found for: ' + sig);
  return html.slice(start, end + endMarker.length);
}
// eslint-disable-next-line no-eval
eval(
  extract('function reactiveParseNext(content){', '\n  return obj;\n}') + '\n' +
  extract('function reactiveShouldStop(sigs){', '\n  return {stop:false};\n}')
);

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) pass++; else { fail++; console.log('  FAIL:', msg); } }

// ── reactiveParseNext ─────────────────────────────────────────────
(function () {
  const a = reactiveParseNext('{"type":"open","app":"notepad","description":"open it"}');
  ok(a && a.type === 'open' && a.app === 'notepad', 'plain action object parses');

  const b = reactiveParseNext('Sure! Here you go:\n```json\n{"done":true,"summary":"all set"}\n```');
  ok(b && b.done === true && b.summary === 'all set', 'done signal parses through prose + code fence');

  const c = reactiveParseNext('{"give_up":true,"reason":"no recipient"}');
  ok(c && c.give_up === true && c.reason === 'no recipient', 'give_up signal parses');

  ok(reactiveParseNext('{"foo":1,"bar":2}') === null, 'object with no type is rejected');
  ok(reactiveParseNext('I could not do that, sorry.') === null, 'pure prose returns null');
  ok(reactiveParseNext('') === null, 'empty returns null');

  const d = reactiveParseNext('{"type":"mail","to":"a@b.com","body":"hi",}'); // trailing comma
  ok(d && d.type === 'mail', 'trailing comma is repaired');

  const e = reactiveParseNext('{\u201Ctype\u201D:\u201Copen\u201D,\u201Capp\u201D:\u201Cchrome\u201D}'); // curly quotes
  ok(e && e.type === 'open' && e.app === 'chrome', 'curly quotes are repaired');

  const g = reactiveParseNext('[{"type":"open","app":"chrome"}]');
  ok(g && g.type === 'open', 'single-element array is leniently unwrapped to its one action');
  ok(reactiveParseNext('[{"type":"open"},{"type":"close"}]') === null, 'multi-action array is rejected (needs exactly one next action)');

  const f = reactiveParseNext('{"status":"complete","summary":"done"}');
  ok(f && f.done === true, 'status:"complete" is treated as done');
})();

// ── reactiveShouldStop ────────────────────────────────────────────
(function () {
  ok(reactiveShouldStop(['a']).stop === false, 'single action does not stop');
  ok(reactiveShouldStop(['a', 'b', 'c']).stop === false, 'three distinct actions do not stop');
  ok(reactiveShouldStop(['a', 'a']).stop === false, 'same action twice does not stop yet');
  ok(reactiveShouldStop(['a', 'a', 'a']).stop === true, 'same action three times stops');
  ok(reactiveShouldStop(['x', 'a', 'b', 'a', 'b']).stop === true, 'A,B,A,B oscillation stops');
  ok(reactiveShouldStop(['a', 'b', 'c', 'd']).stop === false, 'four distinct actions do not stop');
})();

console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
