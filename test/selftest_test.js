// ════════════════════════════════════════════════════════════════════
// O-AI Self-Test Runner suite — verifies the admin diagnostics engine itself:
// sequencing, honest pass/fail/skip capture, per-test timeout, throw handling,
// cancellation, summary, and the markdown report format. (The engine that runs
// the app's real feature probes must never lie about a result.)
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');
const { SelfTestRunner, summarize, formatReport, _normalize } = require('../core/selftest');

createSuite('selftest').run(async (s) => {
  // ── normalize: honest mapping of probe return shapes ──
  s.ok('normalize true → pass', _normalize(true).ok === true);
  s.ok('normalize false → fail', _normalize(false).ok === false);
  s.ok('normalize {skipped} → ok:null + skipped', _normalize({ skipped: true }).ok === null && _normalize({ skipped: true }).skipped === true);
  s.ok('normalize {ok:true,detail} keeps detail', _normalize({ ok: true, detail: 'x' }).detail === 'x');
  s.ok('normalize garbage → fail (never a silent pass)', _normalize(null).ok === false);

  // ── sequencing + pass/fail/skip ──
  const order = [];
  const runner = new SelfTestRunner({ timeoutMs: 2000 });
  const rep = await runner.run([
    { id: 'a', name: 'passing', group: 'g1', run: async () => { order.push('a'); return { ok: true, detail: 'ok' }; } },
    { id: 'b', name: 'failing', group: 'g1', run: async () => { order.push('b'); return { ok: false, detail: 'nope' }; } },
    { id: 'c', name: 'skipped', group: 'g2', run: async () => { order.push('c'); return { skipped: true, detail: 'n/a' }; } },
    { id: 'd', name: 'throws', group: 'g2', run: async () => { order.push('d'); throw new Error('boom'); } },
  ]);
  s.eq('runs in order', order, ['a', 'b', 'c', 'd']);
  s.ok('4 results recorded', rep.results.length === 4);
  s.ok('summary counts pass/fail/skip', rep.summary.passed === 1 && rep.summary.failed === 2 && rep.summary.skipped === 1);
  s.ok('a thrown probe is a FAIL, not a crash', rep.results[3].ok === false && /boom/.test(rep.results[3].detail));
  s.ok('each result carries name+group+ms', rep.results[0].name === 'passing' && rep.results[0].group === 'g1' && typeof rep.results[0].ms === 'number');

  // ── per-test timeout is honest (a hung probe → fail, not hang forever) ──
  const tr = new SelfTestRunner({ timeoutMs: 60000 });
  const trep = await tr.run([
    { id: 'slow', name: 'hangs', group: 'g', timeoutMs: 120, run: () => new Promise(() => {}) },
  ]);
  s.ok('timeout turns a hang into a fail', trep.results[0].ok === false && /timed out/.test(trep.results[0].detail));

  // ── progress callback fires start+end for each ──
  let starts = 0, ends = 0;
  const pr = new SelfTestRunner({ timeoutMs: 1000, onProgress: (ev) => { if (ev.phase === 'start') starts++; if (ev.phase === 'end') ends++; } });
  await pr.run([{ id: 'x', name: 'x', group: 'g', run: async () => true }, { id: 'y', name: 'y', group: 'g', run: async () => false }]);
  s.ok('progress: 2 starts + 2 ends', starts === 2 && ends === 2);

  // ── cancellation stops early ──
  const cr = new SelfTestRunner({ timeoutMs: 1000, onProgress: (ev) => { if (ev.phase === 'end' && ev.index === 0) cr.cancel(); } });
  const crep = await cr.run([{ id: '1', name: '1', group: 'g', run: async () => true }, { id: '2', name: '2', group: 'g', run: async () => true }]);
  s.ok('cancel stops before the 2nd test', crep.results.length === 1 && crep.cancelled === true);

  // ── report format ──
  const md = formatReport(rep, { appVersion: '2.0.0', brain: 'local' });
  s.ok('report has a title', /# O-AI Self-Test Report/.test(md));
  s.ok('report shows the summary line', /1 passed, 2 failed, 1 skipped/.test(md));
  s.ok('report marks a PASS', /✓ PASS — passing/.test(md));
  s.ok('report marks a FAIL', /✗ FAIL — failing/.test(md));
  s.ok('report marks SKIP/UNVERIFIED', /SKIP\/UNVERIFIED — skipped/.test(md));
  s.ok('report has a "Needs attention" section listing failures', /Needs attention/.test(md) && /✗ failing/.test(md));

  s.ok('summarize handles empty', summarize([]).total === 0);
});
