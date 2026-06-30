// ════════════════════════════════════════════════════════════════════
// O-AI Operations — Operations Service (IOperationsManager)
// Spec: Volume 18 + M18 sign-off. The desktop operations facade: aggregates
// metrics + logs + traces + health, exposes a /health endpoint + diagnostic report,
// debug mode + safe-recovery mode, version-controlled playbooks, and the config/
// secrets/release/monitor subsystems. Independent of business logic; all audited.
// ════════════════════════════════════════════════════════════════════
'use strict';

// Version-controlled operational procedures (Ch14).
class PlaybookRegistry {
  constructor(cfg = {}) { this._p = new Map(); this._audit = cfg.audit || null; }
  register(id, def = {}) { if (!Array.isArray(def.steps)) throw new Error('playbook requires steps[]'); this._p.set(id, { id, version: def.version || '1.0.0', description: def.description || '', steps: def.steps }); return this; }
  list() { return [...this._p.values()].map(p => ({ id: p.id, version: p.version, description: p.description, steps: p.steps.length })); }
  async run(id, ctx = {}, opts = {}) {
    const pb = this._p.get(id); if (!pb) throw new Error('unknown playbook: ' + id);
    const results = [];
    for (const step of pb.steps) {
      if (opts.dryRun) { results.push({ step: step.name, status: 'would-run' }); continue; }
      try { const r = await step.run(ctx); results.push({ step: step.name, status: 'ok', result: r }); }
      catch (e) { results.push({ step: step.name, status: 'error', error: e.message }); if (this._audit && this._audit.append) try { this._audit.append({ actor: 'ops', action: 'playbook:' + id, target: step.name, status: 'error' }); } catch (_) {} return { ok: false, playbook: id, version: pb.version, results }; }
    }
    if (this._audit && this._audit.append) try { this._audit.append({ actor: 'ops', action: 'playbook:' + id, target: id, status: opts.dryRun ? 'dry-run' : 'ok' }); } catch (_) {}
    return { ok: true, playbook: id, version: pb.version, dryRun: !!opts.dryRun, results };
  }
}

class OpsService {
  /** @param {{ metrics, logs, tracer?, health, config?, secrets?, release?, monitor?, audit?, bus?, version? }} cfg */
  constructor(cfg = {}) {
    this._metrics = cfg.metrics; this._logs = cfg.logs; this._tracer = cfg.tracer || null; this._health = cfg.health;
    this._config = cfg.config || null; this._secrets = cfg.secrets || null; this._release = cfg.release || null; this._monitor = cfg.monitor || null;
    this._audit = cfg.audit || null; this._bus = cfg.bus || null; this._version = cfg.version || (this._release && this._release.currentVersion()) || '0.0.0';
    this._debug = false; this._recovery = false; this._startedAt = Date.now();
    this.playbooks = new PlaybookRegistry({ audit: this._audit });
    if (!this._metrics || !this._logs || !this._health) throw new Error('OpsService requires metrics, logs, health');
  }

  // ── IOperationsManager ──
  async health() { return this._health.check(); }
  metrics() { return { snapshot: this._metrics.snapshot(), perf: this._metrics.perf(), release: this._release ? this._release.metrics() : null }; }
  status() { return { ok: true, version: this._version, env: this._config ? this._config.env() : null, debug: this._debug, recovery: this._recovery, uptimeS: Math.round((Date.now() - this._startedAt) / 1000), secretsBackend: this._secrets ? this._secrets.backend() : null }; }
  /** Full diagnostic report (Ch dev features). */
  async diagnostics() {
    return {
      ok: true, version: this._version, env: this._config ? this._config.env() : null, generatedAt: Date.now(),
      status: this.status(), health: await this._health.check(), metrics: this.metrics(),
      recentLogs: this._logs.query({ limit: 50 }), alerts: this._monitor ? this._monitor.alerts(20) : [],
      flags: this._release ? this._release.flags().all() : {}, config: this._config ? this._config.export() : null,
    };
  }

  // dev features
  debugMode(on) { this._debug = !!on; this._logs.setMinLevel(on ? 'debug' : 'info'); this._logs.info('debug mode ' + (on ? 'ON' : 'OFF')); return this._debug; }
  recoveryMode(on) { this._recovery = !!on; this._logs.warn('safe-recovery mode ' + (on ? 'ON' : 'OFF')); return this._recovery; }
  exportLogs(format) { return this._logs.export(format); }
  /** Common-interface registration: any subsystem exposes its health here (Ch10). */
  registerSubsystemHealth(name, statusFn) { this._health.register(name, statusFn); return this; }

  registerApi(api) {
    if (!api || typeof api.register !== 'function') return this;
    const OBJ = { type: 'object' };
    api.register({ name: 'ops.health', version: '1.0.0', scopes: ['ops:read'], response: OBJ, handler: async () => this.health() });
    api.register({ name: 'ops.metrics', version: '1.0.0', scopes: ['ops:read'], response: OBJ, handler: async () => this.metrics() });
    api.register({ name: 'ops.diagnostics', version: '1.0.0', scopes: ['ops:admin'], response: OBJ, handler: async () => this.diagnostics() });
    api.register({ name: 'ops.status', version: '1.0.0', scopes: ['ops:read'], response: OBJ, handler: async () => this.status() });
    if (this._release) api.register({ name: 'ops.release', version: '1.0.0', scopes: ['ops:admin'], response: OBJ, handler: async (i) => i && i.op === 'update' ? this._release.update(i.opts || {}) : i && i.op === 'rollback' ? this._release.rollback() : { ok: true, metrics: this._release.metrics(), history: this._release.history() } });
    return this;
  }

  config() { return this._config; }
  secrets() { return this._secrets; }
  release() { return this._release; }
}

module.exports = { OpsService, PlaybookRegistry };
