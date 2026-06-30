// ════════════════════════════════════════════════════════════════════
// O-AI Operations — Health Registry
// Spec: Volume 18 Ch10/Ch11 + M18 sign-off (every subsystem exposes health via a
// common interface; plugin/model/agent/background-task health). Subsystems register
// a check fn; check() aggregates to an overall status for the /health endpoint.
// ════════════════════════════════════════════════════════════════════
'use strict';

const RANK = { healthy: 0, degraded: 1, unhealthy: 2, unknown: 1 };

class HealthRegistry {
  constructor() { this._checks = new Map(); }
  /** @param check ()→{status:'healthy'|'degraded'|'unhealthy', detail?} (sync or async) */
  register(name, check) { if (typeof check !== 'function') throw new TypeError('health check must be a function'); this._checks.set(name, check); return this; }
  unregister(name) { this._checks.delete(name); return this; }
  names() { return [...this._checks.keys()]; }

  /** Run all checks → aggregate (worst-of) overall status. */
  async check() {
    const services = [];
    for (const [name, fn] of this._checks) {
      let r; try { r = await fn(); } catch (e) { r = { status: 'unhealthy', detail: String(e && e.message || e) }; }
      const status = r && RANK[r.status] != null ? r.status : 'unknown';
      services.push({ name, status, detail: (r && r.detail) || null });
    }
    let worst = 'healthy';
    for (const s of services) if (RANK[s.status] > RANK[worst]) worst = s.status;
    return { status: services.length ? worst : 'unknown', services, at: Date.now() };
  }
}

module.exports = { HealthRegistry, RANK };
