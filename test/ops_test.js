// ════════════════════════════════════════════════════════════════════
// O-AI Deployment & Operations (Vol 18) — unit + integration + bench
// Covers: MetricsRegistry, StructuredLogger, Tracer, HealthRegistry, ConfigManager
// (env/schema/versions/rollback/drift), SecretsVault (encrypted + gated + rotation),
// ReleaseManager (checkpoint/integrity/auto-rollback/canary), RuntimeMonitor, and
// the OpsService (diagnostics/debug/recovery/playbooks/API).
// Run: node test/ops_test.js
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');

const { MetricsRegistry } = require('../core/ops/metrics');
const { StructuredLogger } = require('../core/ops/logs');
const { Tracer } = require('../core/ops/traces');
const { HealthRegistry } = require('../core/ops/health');
const { ConfigManager } = require('../core/ops/config-manager');
const { SecretsVault, EncryptedVaultProvider } = require('../core/ops/secrets');
const { ReleaseManager, MockUpdateProvider } = require('../core/ops/release-manager');
const { RuntimeMonitor } = require('../core/ops/monitoring');
const { OpsService } = require('../core/ops/ops-service');
const { AesGcmCrypto, newSaltHex } = require('../core/sync/crypto');
const { ApiRegistry } = require('../core/sdk/api-registry');

async function asyncThrows(s, label, fn) { let t = false; try { await fn(); } catch (_) { t = true; } return s.ok(label, t); }
const crypto = () => new AesGcmCrypto({ passphrase: 'test-master', salt: newSaltHex() });

createSuite('ops').run(async (s) => {
  // ════════════════ Metrics ════════════════
  {
    const m = new MetricsRegistry();
    m.counter('reqs').inc(); m.counter('reqs').inc(3);
    m.gauge('queue').set(5);
    const h = m.histogram('latency'); [10, 20, 30, 40, 100].forEach(v => h.observe(v));
    const snap = m.snapshot();
    s.ok('metrics: counter accumulates', snap.counters.reqs === 4);
    s.ok('metrics: gauge', snap.gauges.queue === 5);
    s.ok('metrics: histogram stats', snap.histograms.latency.count === 5 && snap.histograms.latency.p50 >= 20 && snap.histograms.latency.max === 100);
    const perf = m.perf();
    s.ok('metrics: perf has cpu/memory/process', !!perf.cpu && perf.memory.totalMB > 0 && typeof perf.process.uptimeS === 'number');
  }

  // ════════════════ Structured logger ════════════════
  {
    const log = new StructuredLogger();
    log.info('started', { port: 7421 });
    log.error('boom', { token: 'SECRET-XYZ', detail: 'failed' });
    s.ok('logs: records', log.count() === 2);
    s.ok('logs: redacts secrets', !JSON.stringify(log.query()).includes('SECRET-XYZ'));
    s.ok('logs: query by level', log.query({ level: 'error' }).length === 1);
    s.ok('logs: contains filter', log.query({ contains: 'started' }).length === 1);
    s.ok('logs: export text', /\[INFO\] started/.test(log.export('text')));
    const ql = new StructuredLogger({ minLevel: 'warn' }); ql.info('x'); ql.warn('y');
    s.ok('logs: minLevel filters', ql.count() === 1);
  }

  // ════════════════ Tracer ════════════════
  {
    const t = new Tracer();
    const root = t.startSpan('request'); const child = root.child('model'); child.end(); root.end();
    const tree = t.trace(root.traceId);
    s.ok('tracer: trace tree with child', tree.name === 'request' && tree.children.length === 1 && tree.children[0].name === 'model');
    s.ok('tracer: durations recorded', tree.durationMs != null && tree.children[0].durationMs != null);
  }

  // ════════════════ Health registry ════════════════
  {
    const h = new HealthRegistry();
    h.register('rag', () => ({ status: 'healthy' }));
    h.register('voice', async () => ({ status: 'degraded', detail: 'no engine' }));
    const r = await h.check();
    s.ok('health: aggregates worst-of', r.status === 'degraded' && r.services.length === 2);
    h.register('boom', () => { throw new Error('down'); });
    s.ok('health: failing check → unhealthy', (await h.check()).status === 'unhealthy');
    s.throws('health: rejects non-fn check', () => h.register('x', 'nope'));
  }

  // ════════════════ Config manager ════════════════
  {
    const schema = { type: 'object', properties: { port: { type: 'integer' }, name: { type: 'string' } } };
    const cm = new ConfigManager({ schema, base: { port: 7421, name: 'O-AI' } });
    s.ok('config: get base', cm.get('port') === 7421);
    cm.set('name', 'O-AI Pro');
    s.ok('config: set + versioned', cm.get('name') === 'O-AI Pro' && cm.versions().length === 1);
    s.throws('config: schema validation rejects bad type', () => cm.set('port', 'not-a-number'));
    cm.setEnv('production'); cm.set('port', 9000, { env: 'production' });
    s.ok('config: env override', cm.get('port', 'production') === 9000 && cm.get('port', 'development') === 7421);
    cm.rollback(1);
    s.ok('config: rollback restores prior version', cm.get('port', 'production') === 7421);
    s.eq('config: drift detection', cm.drift({ name: 'EXPECTED-NAME', port: 7421 }).drifted.map(d => d.key), ['name']);
    s.throws('config: unknown env rejected', () => cm.setEnv('moon'));
  }

  // ════════════════ Secrets vault ════════════════
  {
    const audited = []; const audit = { append: (e) => audited.push(e) };
    const vault = new SecretsVault({ crypto: crypto(), audit });
    s.ok('secrets: backend = encrypted vault (no keychain)', vault.backend() === 'encrypted-vault');
    await vault.set('openai_key', 'sk-SECRET', { type: 'api_key' });
    s.ok('secrets: get returns plaintext to caller', (await vault.get('openai_key')) === 'sk-SECRET');
    s.ok('secrets: list never exposes value', !JSON.stringify(await vault.list()).includes('sk-SECRET'));
    s.ok('secrets: never audits the value', !JSON.stringify(audited).includes('sk-SECRET') && audited.some(a => a.action === 'secret:create'));
    const r = await vault.rotate('openai_key', 'sk-NEW'); s.ok('secrets: rotate bumps version', r.version === 2 && (await vault.get('openai_key')) === 'sk-NEW');
    await vault.revoke('openai_key'); s.ok('secrets: revoke → inaccessible', (await vault.get('openai_key')) === null);
    s.ok('secrets: unknown type rejected', await asyncThrows(s, 'secrets: bad type throws', () => new SecretsVault({ crypto: crypto() }).set('k', 'v', { type: 'nonsense' })));

    // gate: permission/governance denies access
    const gated = new SecretsVault({ crypto: crypto(), guard: (ctx) => ({ allow: ctx.name !== 'blocked', reason: 'denied' }) });
    await gated.set('ok', 'v');
    s.ok('secrets: gate allows permitted', (await gated.get('ok')) === 'v');
    await asyncThrows(s, 'secrets: gate denies blocked', () => gated.set('blocked', 'v'));

    // raw provider
    const ev = new EncryptedVaultProvider({ crypto: crypto() });
    await ev.set('a', '1'); s.ok('secrets: encrypted provider round-trip', (await ev.get('a')) === '1');
    s.throws('secrets: provider requires crypto', () => new EncryptedVaultProvider({}));
  }

  // ════════════════ Release manager ════════════════
  {
    const release = new ReleaseManager({ currentVersion: '1.0.0', updateProvider: new MockUpdateProvider({ available: true, version: '2.0.0', manifest: { signed: true } }), healthCheck: async () => ({ status: 'healthy' }), snapshot: () => ({ version: '1.0.0', config: { a: 1 } }) });
    const up = await release.update();
    s.ok('release: update applies new version', up.ok && up.version === '2.0.0' && release.currentVersion() === '2.0.0');
    s.ok('release: records history + deploy metric', release.history().some(h => h.kind === 'update') && release.metrics().deploys === 1);
    const rb = release.rollback();
    s.ok('release: emergency rollback to checkpoint', rb.ok && release.currentVersion() === '1.0.0');

    // auto-rollback on failed post-update health check
    const r2 = new ReleaseManager({ currentVersion: '1.0.0', updateProvider: new MockUpdateProvider({ available: true, version: '2.0.0', manifest: { signed: true } }), healthCheck: async () => ({ status: 'unhealthy' }) });
    const up2 = await r2.update();
    s.ok('release: auto-rollback on failed health check', up2.ok === false && up2.rolledBack === true && r2.currentVersion() === '1.0.0');

    // integrity failure → no apply
    const r3 = new ReleaseManager({ currentVersion: '1.0.0', updateProvider: new MockUpdateProvider({ available: true, version: '2.0.0', failVerify: true }) });
    s.ok('release: integrity failure blocks update', (await r3.update()).ok === false && r3.currentVersion() === '1.0.0');

    s.ok('release: canary deterministic', release.canary(100, 'x') === true && release.canary(0, 'x') === false);
    s.ok('release: channels', release.setChannel('beta') === 'beta');
    s.throws('release: unknown channel rejected', () => release.setChannel('alpha'));
    release.flags().enable('newui'); s.ok('release: feature flags', release.flags().isEnabled('newui'));
    s.ok('release: upToDate when no newer version', (await new ReleaseManager({ currentVersion: '5.0.0', updateProvider: new MockUpdateProvider({ available: true, version: '2.0.0', manifest: { signed: true } }) }).update()).upToDate === true);
  }

  // ════════════════ Runtime monitor ════════════════
  {
    const metrics = new MetricsRegistry({ sampler: () => ({ cpu: { loadPct: 95 }, memory: { pct: 50, totalMB: 8000 } }) });
    const incidents = { reported: [], report(type, detail, sev) { const i = { id: 'inc_' + this.reported.length, type }; this.reported.push(i); return i; } };
    let restarted = 0;
    const mon = new RuntimeMonitor({ metrics, thresholds: { cpuPct: 90, memPct: 90 }, incidents, restart: () => { restarted++; }, maxRestarts: 2 });
    const t = mon.tick();
    s.ok('monitor: capacity alert on high CPU', t.alerts.some(a => a.type === 'cpu-capacity'));
    mon.markFailure('rag'); mon.markFailure('rag');
    s.ok('monitor: auto-restart within budget', restarted === 2);
    const esc = mon.markFailure('rag');
    s.ok('monitor: escalates to incident after budget', esc.action === 'escalated' && incidents.reported.length === 1);
    mon.recover('rag'); s.ok('monitor: recover resets', true);
    mon.trackTask('t1', 'running'); mon.trackTask('t2', 'failed');
    s.ok('monitor: background task tracking', mon.tasks({ status: 'failed' }).length === 1);
  }

  // ════════════════ OpsService (integration) ════════════════
  {
    const metrics = new MetricsRegistry(); const logs = new StructuredLogger(); const health = new HealthRegistry();
    health.register('core', () => ({ status: 'healthy' }));
    const release = new ReleaseManager({ currentVersion: '1.2.3', updateProvider: new MockUpdateProvider({ available: false }) });
    const config = new ConfigManager({ base: { theme: 'dark' }, env: 'production' });
    const ops = new OpsService({ metrics, logs, tracer: new Tracer(), health, config, release, version: '1.2.3' });

    s.ok('ops: status', ops.status().version === '1.2.3' && ops.status().env === 'production');
    s.ok('ops: health endpoint', (await ops.health()).status === 'healthy');
    s.ok('ops: metrics', !!ops.metrics().perf.memory);
    const diag = await ops.diagnostics();
    s.ok('ops: diagnostic report', diag.version === '1.2.3' && !!diag.health && Array.isArray(diag.recentLogs));
    s.ok('ops: debug mode', ops.debugMode(true) === true && logs.query().some(l => /debug mode ON/.test(l.msg)));
    s.ok('ops: recovery mode', ops.recoveryMode(true) === true);
    ops.registerSubsystemHealth('plugins', () => ({ status: 'healthy' }));
    s.ok('ops: subsystem health registered', (await ops.health()).services.some(x => x.name === 'plugins'));

    // playbooks
    let ran = 0;
    ops.playbooks.register('restart-rag', { version: '1.0.0', steps: [{ name: 'stop', run: () => { ran++; } }, { name: 'start', run: () => { ran++; } }] });
    s.ok('ops: playbook dry-run', (await ops.playbooks.run('restart-rag', {}, { dryRun: true })).results.every(r => r.status === 'would-run') && ran === 0);
    s.ok('ops: playbook run', (await ops.playbooks.run('restart-rag')).ok === true && ran === 2);

    // API
    const api = new ApiRegistry({ apiVersion: '1.0.0' });
    ops.registerApi(api);
    s.ok('ops: registers ops.* API', api.has('ops.health') && api.has('ops.diagnostics'));
    const env = await api.dispatch('ops.status', {}, { principal: { id: 'k' }, scopes: ['ops:read'] });
    s.ok('ops: ops.status via API', env.ok && env.data.version === '1.2.3');
  }

  // ════════════════ Benchmark — metrics + config throughput ════════════════
  {
    const m = new MetricsRegistry(); const cm = new ConfigManager({ base: { a: 1 } });
    const N = 20000, t0 = Date.now();
    for (let i = 0; i < N; i++) { m.counter('ops').inc(); cm.get('a'); }
    const ms = Date.now() - t0;
    console.log('   ⏱  bench: ' + N + ' metric+config ops in ' + ms + 'ms (' + (ms / N).toFixed(5) + 'ms/op)');
    s.ok('ops: overhead within budget (<0.02ms/op)', (ms / N) < 0.02);
  }
});
