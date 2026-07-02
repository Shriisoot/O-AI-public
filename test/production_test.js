// ════════════════════════════════════════════════════════════════════
// O-AI Production Readiness & Final System Integration (Vol 20 — FINAL)
// Covers: SystemIntegrator, ReadinessChecklist, SLOMonitor, E2EValidator,
// AcceptanceSuite, CertificationManager (+ sign-off), GoLiveManager (gated stages),
// and the ProductionReadinessService — including a FULL certify() capstone run.
// Run: node test/production_test.js
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');

const { SystemIntegrator } = require('../core/production/system-integrator');
const { ReadinessChecklist, SLOMonitor } = require('../core/production/readiness');
const { E2EValidator, AcceptanceSuite } = require('../core/production/validation');
const { CertificationManager, GoLiveManager } = require('../core/production/certification');
const { ProductionReadinessService } = require('../core/production/production-service');
const { TestRunner } = require('../core/qa/test-runner');
const { ApiRegistry } = require('../core/sdk/api-registry');

// a fully-healthy production stack (mock subsystems)
function healthyStack(over = {}) {
  const integrator = new SystemIntegrator();
  integrator.register('planner', { interface: ['run'], instance: { run() {} }, health: () => ({ status: 'healthy' }) });
  integrator.register('memory', { instance: {}, health: () => ({ status: 'healthy' }) });
  integrator.register('agents', { instance: {}, health: () => ({ status: 'healthy' }) });
  const slo = new SLOMonitor(); slo.defineSLO('availability', { target: 99, comparator: 'gte' }); slo.observe('availability', 100);
  slo.defineSLO('latency', { target: 500, comparator: 'lte', unit: 'ms' }); slo.observe('latency', 120);
  const e2e = new E2EValidator(); e2e.registerScenario('chat-flow', async () => ({ passed: 2, failed: 0 }), { subsystems: ['chat', 'planner'] });
  const acceptance = new AcceptanceSuite(); acceptance.register('functional', 'smoke', () => ({ ok: true })); acceptance.register('security', 'authz', () => ({ ok: true }));
  const qa = { scanSecurity: () => ({ blocked: false, findings: [] }), validateRelease: async () => ({ ok: true, gates: { passed: true } }) };
  return Object.assign({ integrator, readiness: new ReadinessChecklist(), slo, e2e, acceptance, certification: new CertificationManager(), goLive: new GoLiveManager(), qa, health: { check: async () => ({ status: 'healthy' }) }, version: '1.0.0', signals: { docs: true, monitoring: true, backups: true } }, over);
}
async function asyncThrows(s, label, fn) { let t = false; try { await fn(); } catch (_) { t = true; } return s.ok(label, t); }

createSuite('production').run(async (s) => {
  // ════════════════ System integrator ════════════════
  {
    const si = new SystemIntegrator();
    si.register('planner', { interface: ['run'], instance: { run() {} }, health: () => ({ status: 'healthy' }) });
    si.register('broken', { interface: ['start', 'stop'], instance: { start() {} } });          // missing stop()
    si.register('absent', { critical: true });                                                   // not present
    const r = await si.verify();
    s.ok('integrator: verifies present + compatible + healthy', r.subsystems.find(x => x.name === 'planner').compatible === true);
    s.ok('integrator: detects interface incompatibility', r.incompatible.includes('broken'));
    s.ok('integrator: detects missing critical subsystem', r.missing.includes('absent') && r.ok === false);
    const healthy = new SystemIntegrator(); healthy.register('a', { instance: {}, health: () => ({ status: 'healthy' }) });
    s.ok('integrator: ok when all present + healthy', (await healthy.verify()).ok === true);
  }

  // ════════════════ Readiness checklist ════════════════
  {
    const rc = new ReadinessChecklist();
    s.ok('checklist: standard 6 items', rc.items().length === 6 && rc.items().includes('backups-configured'));
    s.ok('checklist: ready when signals ok', (await rc.evaluate({ tests: { ok: true }, security: { ok: true }, monitoring: { ok: true }, backups: { ok: true }, docs: { ok: true }, performance: { ok: true } })).ready === true);
    const bad = await rc.evaluate({ backups: { ok: false } });
    s.ok('checklist: fails on a failing signal', bad.ready === false && bad.failed.includes('backups-configured'));
  }

  // ════════════════ SLO monitor ════════════════
  {
    const slo = new SLOMonitor();
    slo.defineSLO('availability', { target: 99.9, comparator: 'gte' }); slo.observe('availability', 99.95);
    slo.defineSLO('latency', { target: 300, comparator: 'lte', unit: 'ms' }); slo.observe('latency', 250);
    const c = slo.compliance();
    s.ok('slo: compliant when within targets', c.ok === true && c.slos.find(x => x.name === 'availability').ok === true);
    s.ok('slo: error budget computed', c.slos.find(x => x.name === 'availability').errorBudget >= 0);
    slo.observe('latency', 900);
    s.ok('slo: breach detected', slo.compliance().slos.find(x => x.name === 'latency').ok === false);
  }

  // ════════════════ E2E validator + acceptance suite ════════════════
  {
    const e2e = new E2EValidator();
    e2e.registerScenario('rag-query', async () => ({ passed: 1, failed: 0 }), { subsystems: ['rag'] });
    e2e.registerScenario('agent-run', async () => { throw new Error('boom'); }, { subsystems: ['agents'] });
    const r = await e2e.validate();
    s.ok('e2e: runs scenarios + reports failures', r.ok === false && r.failed.includes('agent-run'));
    s.eq('e2e: subsystem coverage', e2e.coverage().sort(), ['agents', 'rag']);
    // via the M19 TestRunner
    const runner = new TestRunner(); const e2b = new E2EValidator({ runner });
    e2b.registerScenario('flow', async () => ({ passed: 1, failed: 0 }));
    s.ok('e2e: runs through M19 TestRunner', (await e2b.validate()).ok === true);

    const acc = new AcceptanceSuite();
    acc.register('functional', 'core', () => ({ ok: true })); acc.register('security', 'scan', () => ({ ok: false, detail: 'finding' }));
    const ar = await acc.run();
    s.ok('acceptance: aggregates by category', ar.ok === false && ar.failed.includes('security') && ar.categories.functional.ok === true);
    s.throws('acceptance: rejects invalid category', () => acc.register('bogus', 'x', () => ({ ok: true })));
  }

  // ════════════════ Certification manager (+ sign-off) ════════════════
  {
    const cm = new CertificationManager();
    const okCtx = { integration: { ok: true }, checklist: { failed: [] }, slo: { ok: true }, e2e: { ok: true }, acceptance: { categories: {} }, qa: { security: { blocked: false } } };
    const c0 = cm.certify(okCtx, { version: '1.0.0' });
    s.ok('cert: NOT certified without sign-off', c0.certified === false);
    const rec = cm.certify(okCtx, { version: '1.0.0', signOff: { who: 'lead' } });
    s.ok('cert: certified when all areas ok + signed', rec.certified === true && rec.areasOk === true);
    s.ok('cert: five readiness areas', Object.keys(rec.areas).length === 5 && rec.areas.functional.ok === true);
    const bad = cm.certify({ integration: { ok: false }, checklist: { failed: [] } }, { version: '1.0.1', signOff: { who: 'lead' } });
    s.ok('cert: blocked when an area fails (even signed)', bad.certified === false && bad.areas.functional.ok === false);
    s.ok('cert: hash-chained records', c0.prevHash === '0' && rec.prevHash === c0.hash && bad.prevHash === rec.hash && cm.history().length === 3);
  }

  // ════════════════ Go-live manager (gated stages) ════════════════
  {
    const gl = new GoLiveManager();
    s.ok('go-live: blocked when not certified', (await gl.run({ certified: false })).ok === false);
    s.ok('go-live: blocked without sign-off', (await gl.run({ certified: true, signOff: null })).reached === 'final-validation');
    s.ok('go-live: blocked on unhealthy system', (await gl.run({ certified: true, signOff: { who: 'x' }, health: { status: 'unhealthy' } })).reached === 'production-rollout');
    const full = await gl.run({ certified: true, signOff: { who: 'x' }, health: { status: 'healthy' } });
    s.ok('go-live: full pass through all stages', full.ok === true && full.reached === 'post-deployment-monitoring' && full.stages.length === 5);
  }

  // ════════════════ ProductionReadinessService — FULL CAPSTONE CERTIFY ════════════════
  {
    const prod = new ProductionReadinessService(healthyStack());
    s.ok('service: not certified before sign-off', (await prod.certify()).certified === false);
    prod.signOff('release-manager');
    const cert = await prod.certify();
    s.ok('service: FULL certify() certifies a healthy platform', cert.ok === true && cert.certified === true);
    s.ok('service: certification covers all areas', cert.certification.areasOk === true && Object.keys(cert.certification.areas).length === 5);
    s.ok('service: integration + e2e + acceptance all passed', cert.integration.ok && cert.e2e.ok && cert.acceptance.ok && cert.slo.ok);
    const st = await prod.status();
    s.ok('service: status reflects certification', st.certified === true && st.subsystems === 3);
    const gl = await prod.goLive({ monitoring: true });
    s.ok('service: go-live succeeds after certification', gl.ok === true && gl.reached === 'post-deployment-monitoring');

    // a missing critical subsystem blocks certification even when signed
    const brokenStack = healthyStack();
    brokenStack.integrator.register('unavailable', { critical: true });
    const prod2 = new ProductionReadinessService(brokenStack); prod2.signOff('lead');
    const c2 = await prod2.certify();
    s.ok('service: blocked when a subsystem is missing', c2.certified === false && c2.integration.missing.includes('unavailable'));

    const api = new ApiRegistry({ apiVersion: '1.0.0' });
    prod.registerApi(api);
    s.ok('service: registers prod.* API', api.has('prod.certify') && api.has('prod.status') && api.has('prod.goLive'));
    const env = await api.dispatch('prod.status', {}, { principal: { id: 'k' }, scopes: ['prod:read'] });
    s.ok('service: prod.status via API', env.ok && env.data.version === '1.0.0');
  }

  // ════════════════ Benchmark — certify throughput ════════════════
  {
    const prod = new ProductionReadinessService(healthyStack()); prod.signOff('bench');
    const N = 500, t0 = Date.now();
    for (let i = 0; i < N; i++) await prod.certify();
    const ms = Date.now() - t0;
    console.log('   ⏱  bench: ' + N + ' full certifications in ' + ms + 'ms (' + (ms / N).toFixed(3) + 'ms/certify)');
    s.ok('production: certify overhead within budget (<5ms)', (ms / N) < 5);
  }
});
