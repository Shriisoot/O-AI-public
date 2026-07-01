// ════════════════════════════════════════════════════════════════════
// O-AI Testing & Quality Assurance (Vol 19) — unit + integration + bench
// Covers: SeededRandom/fixtures, TestRunner (concurrency/retries/deps/selective/
// regression/classification), CoverageManager, SecurityScanner, QualityGates,
// DefectTracker, ReleaseValidator, and the QAService (Ch17 API + validateRelease).
// Run: node test/qa_test.js
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');

const { SeededRandom, FixtureRegistry, synthesize } = require('../core/qa/test-data');
const { TestRunner } = require('../core/qa/test-runner');
const { CoverageManager } = require('../core/qa/coverage');
const { SecurityScanner } = require('../core/qa/security-scanner');
const { QualityGates } = require('../core/qa/quality-gates');
const { DefectTracker } = require('../core/qa/defect-tracker');
const { ReleaseValidator } = require('../core/qa/release-validator');
const { QAService } = require('../core/qa/qa-service');
const { ApiRegistry } = require('../core/sdk/api-registry');

const passSuite = () => async () => ({ passed: 3, failed: 0 });
const failSuite = () => async () => ({ passed: 1, failed: 2 });
async function asyncThrows(s, label, fn) { let t = false; try { await fn(); } catch (_) { t = true; } return s.ok(label, t); }

createSuite('qa').run(async (s) => {
  // ════════════════ Test data ════════════════
  {
    const a = new SeededRandom(42), b = new SeededRandom(42);
    s.ok('data: seeded RNG reproducible', a.next() === b.next() && a.int(1, 100) === b.int(1, 100));
    s.ok('data: pick/bool/shuffle deterministic', JSON.stringify(new SeededRandom(7).shuffle([1, 2, 3, 4])) === JSON.stringify(new SeededRandom(7).shuffle([1, 2, 3, 4])));
    const fx = new FixtureRegistry();
    fx.register('users', (rng) => ({ id: rng.int(1, 9), name: 'u' + rng.int(1, 9) }), { version: '2.0.0' });
    s.ok('data: fixture get + version', fx.get('users', 1).id === fx.get('users', 1).id && fx.version('users') === '2.0.0');
    s.ok('data: synthetic dataset deterministic', JSON.stringify(synthesize({ id: 'id', n: 'int' }, 5, 1)) === JSON.stringify(synthesize({ id: 'id', n: 'int' }, 5, 1)));
    let cleaned = 0; fx.onCleanup(() => cleaned++); fx.cleanup();
    s.ok('data: cleanup runs', cleaned === 1 && fx.synthetic === true);
  }

  // ════════════════ Test runner ════════════════
  {
    const r = new TestRunner();
    r.register('core', passSuite(), { level: 'unit' });
    r.register('rag', passSuite(), { level: 'integration' });
    const run = await r.run();
    s.ok('runner: all pass', run.ok && run.totals.passed === 6 && run.totals.failedSuites === 0);

    const r2 = new TestRunner();
    r2.register('good', passSuite()); r2.register('bad', failSuite());
    const run2 = await r2.run();
    s.ok('runner: failure recorded + classified', run2.ok === false && run2.failed.includes('bad') && run2.classifications.assertion >= 1);

    // retries: fails once then passes
    let attempts = 0; const r3 = new TestRunner();
    r3.register('flaky', async () => { if (++attempts < 2) throw new Error('timeout'); return { passed: 1, failed: 0 }; });
    const run3 = await r3.run({ retries: 1 });
    s.ok('runner: retry recovers', run3.ok && run3.suites[0].retried === true && run3.suites[0].attempts === 2);

    // dependency-aware: dependent skipped when dep fails
    const r4 = new TestRunner();
    r4.register('base', failSuite()); r4.register('dependent', passSuite(), { deps: ['base'] });
    const run4 = await r4.run();
    s.ok('runner: dependent skipped when dep fails', run4.skipped.includes('dependent'));

    // selective + tags + level
    const r5 = new TestRunner();
    r5.register('a', passSuite(), { tags: ['smoke'], level: 'unit' }); r5.register('b', passSuite(), { tags: ['slow'], level: 'e2e' });
    s.ok('runner: selective (only)', (await r5.run({ only: ['a'] })).suites.length === 1);
    s.ok('runner: tag filter', (await r5.run({ tags: ['smoke'] })).suites.length === 1);
    s.ok('runner: level filter', (await r5.run({ level: 'e2e' })).suites[0].name === 'b');

    // regression detection
    const r6 = new TestRunner(); r6.register('x', failSuite());
    s.ok('runner: regression vs baseline', (await r6.run({ baselineFailures: ['x'] })).regressions.length === 0 && (await r6.run()).regressions.includes('x'));
    s.ok('runner: history recorded', r6.history().length >= 1);
  }

  // ════════════════ Coverage manager ════════════════
  {
    const cov = new CoverageManager();
    cov.declareUnit('rag', { suites: ['rag_test'], layer: 'subsystem', subsystem: 'rag', provider: 'bge' });
    cov.declareUnit('voice', { suites: ['voice_test'], layer: 'subsystem', subsystem: 'voice' });
    cov.declareUnit('orphan', { suites: ['missing_test'], layer: 'core' });
    cov.cover('rag');
    const rep = cov.report();
    s.ok('coverage: declarative pct', rep.total === 3 && rep.covered === 1 && rep.pct === 33.3);
    s.ok('coverage: untested list', rep.untested.includes('voice') && rep.untested.includes('orphan'));
    s.ok('coverage: grouping by subsystem', rep.bySubsystem.rag.pct === 100);
    s.ok('coverage: threshold gate', cov.threshold(90).ok === false && cov.threshold(30).ok === true);
    const st = cov.structural(['rag', 'voice', 'newmod'], { rag: ['unit', 'integration'], voice: ['unit'] });
    s.ok('coverage: structural finds missing tests', st.missing.includes('newmod') && st.pct < 100);
    s.eq('coverage: orphaned mappings', cov.orphaned(['rag_test', 'voice_test']).map(o => o.suite), ['missing_test']);
    s.eq('coverage: stale mappings', cov.stale(['rag', 'voice']), ['orphan']);
  }

  // ════════════════ Security scanner ════════════════
  {
    const sc = new SecurityScanner();
    const found = sc.scan({ code: 'const k = "sk-abcdefghij1234567890"; eval(userInput); const t = Math.random() + "token";' });
    s.ok('security: detects secret + eval', found.findings.some(f => f.rule === 'openai-key') && found.findings.some(f => f.rule === 'eval-usage'));
    s.ok('security: private key = critical', sc.scan({ code: '-----BEGIN RSA PRIVATE KEY-----' }).findings[0].severity === 'critical');
    s.ok('security: electron misconfig', sc.scan({ code: 'nodeIntegration: true, contextIsolation: false' }).findings.some(f => /electron/.test(f.rule)));
    s.ok('security: dependency vuln', sc.scan({ deps: { lodash: '4.0.0' }, vulns: { lodash: { severity: 'high', id: 'CVE-x' } } }).findings.some(f => f.rule === 'dependency-vuln'));
    s.ok('security: missing auth/authz/validation on method', sc.scan({ methods: [{ name: 'wipe', sensitive: true, mutating: true, takesInput: true }] }).findings.length >= 3);
    s.ok('security: severity ranking + blocked', sc.scan({ code: ('AKIA' + 'ABCDEFGHIJKLMNOP') }).blocked === true && sc.scan({ code: ('AKIA' + 'ABCDEFGHIJKLMNOP') }).findings[0].severity === 'critical');
    s.ok('security: clean code → ok', sc.scan({ code: 'const x = 1 + 2;' }).ok === true);
    sc.register({ id: 'custom', scan: () => [{ scanner: 'custom', rule: 'r', severity: 'critical', message: 'm' }] });
    s.ok('security: pluggable provider', sc.scan({}).findings.some(f => f.scanner === 'custom'));
  }

  // ════════════════ Quality gates ════════════════
  {
    const qg = new QualityGates();
    s.ok('gates: standard set present', qg.list().includes('unit-tests') && qg.list().includes('security-checks') && qg.list().length >= 10);
    s.ok('gates: all pass on empty ctx', qg.evaluate({}).passed === true);
    s.ok('gates: unit-tests fails on failed unit suite', qg.evaluate({ tests: { suites: [{ level: 'unit', ok: false }], slow: [] } }).failed.includes('unit-tests'));
    s.ok('gates: security gate fails when blocked', qg.evaluate({ security: { ok: false, blocked: true } }).failed.includes('security-checks'));
    s.ok('gates: coverage gate fails below min', qg.evaluate({ coverage: { pct: 40 } }).failed.includes('coverage-threshold'));
    s.ok('gates: api-contract fails on breaking change', qg.evaluate({ contracts: { ok: false, breaking: ['removed field'] } }).failed.includes('api-contract'));
    s.throws('gates: rejects non-IQualityGate', () => qg.register({ id: 'x' }));
  }

  // ════════════════ Defect tracker ════════════════
  {
    const dt = new DefectTracker();
    const d = dt.report('crash on save', { severity: 'high', area: 'chat' });
    s.ok('defects: report → detected + id', d.stage === 'detected' && d.id.startsWith('def_'));
    dt.advance(d.id, 'reproduced'); dt.advance(d.id, 'prioritized');
    s.ok('defects: forward lifecycle', dt.get(d.id).stage === 'prioritized' && dt.get(d.id).history.length === 3);
    s.throws('defects: backward transition rejected', () => dt.advance(d.id, 'detected'));
    dt.report('minor typo', { severity: 'low' });
    s.ok('defects: prioritized by severity', dt.prioritized()[0].severity === 'high');
    s.ok('defects: list filter', dt.list({ area: 'chat' }).length === 1);
  }

  // ════════════════ Release validator ════════════════
  {
    const rv = new ReleaseValidator({ gates: new QualityGates() });
    rv.register('functional', 'core-flows', () => ({ ok: true }));
    rv.register('documentation', 'readme', () => ({ ok: true }));
    s.ok('validator: passes when all ok', (await rv.validate({})).ok === true);
    const rv2 = new ReleaseValidator();
    rv2.register('security', 'audit', () => ({ ok: false, detail: 'open finding' }));
    const res = await rv2.validate({});
    s.ok('validator: blocked on failed verification', res.ok === false && res.failed.includes('security:audit'));
    s.throws('validator: rejects invalid kind', () => rv2.register('nonsense', 'x', () => ({ ok: true })));
  }

  // ════════════════ QAService (Ch17 API integration) ════════════════
  {
    const runner = new TestRunner(); runner.register('core', passSuite(), { level: 'unit' });
    const coverage = new CoverageManager(); coverage.declareUnit('core', {}); coverage.cover('core');
    const gates = new QualityGates(); const security = new SecurityScanner(); const defects = new DefectTracker();
    const validator = new ReleaseValidator({ gates }); validator.register('functional', 'smoke', () => ({ ok: true }));
    const qa = new QAService({ runner, coverage, gates, security, defects, validator });

    s.ok('qa: runTests', (await qa.runTests()).ok === true);
    s.ok('qa: getCoverage', qa.getCoverage().pct === 100);
    s.ok('qa: reportDefect', qa.reportDefect('bug', { severity: 'medium' }).id.startsWith('def_'));
    s.ok('qa: scanSecurity clean', qa.scanSecurity({ code: 'let x=1;' }).ok === true);

    const val = await qa.validateRelease({ runTests: true, scan: { code: 'let x=1;' } });
    s.ok('qa: validateRelease approves clean build', val.ok === true && val.approved === true && val.gates.passed);
    const blocked = await qa.validateRelease({ tests: { suites: [{ level: 'unit', ok: false }], slow: [], ok: false, totals: {} }, scan: { code: ('AKIA' + 'ABCDEFGHIJKLMNOP') } });
    s.ok('qa: validateRelease blocks failing build', blocked.ok === false);
    s.ok('qa: generateQAReport', (await qa.generateQAReport()).coverage.pct === 100);

    const api = new ApiRegistry({ apiVersion: '1.0.0' });
    qa.registerApi(api);
    s.ok('qa: registers qa.* API', api.has('qa.coverage') && api.has('qa.validate'));
    const env = await api.dispatch('qa.coverage', {}, { principal: { id: 'k' }, scopes: ['qa:read'] });
    s.ok('qa: qa.coverage via API', env.ok && env.data.pct === 100);
  }

  // ════════════════ Benchmark — gate evaluation throughput ════════════════
  {
    const qg = new QualityGates();
    const ctx = { tests: { suites: [{ level: 'unit', ok: true }], slow: [] }, coverage: { pct: 95 }, security: { ok: true } };
    const N = 20000, t0 = Date.now();
    for (let i = 0; i < N; i++) qg.evaluate(ctx);
    const ms = Date.now() - t0;
    console.log('   ⏱  bench: ' + N + ' gate evaluations in ' + ms + 'ms (' + (ms / N).toFixed(5) + 'ms/eval)');
    s.ok('qa: gate overhead within budget (<0.02ms)', (ms / N) < 0.02);
  }
});
