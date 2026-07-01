// ════════════════════════════════════════════════════════════════════
// O-AI Production — Readiness Checklist + SLO Monitor
// Spec: Volume 20 Ch3 (tests/security/performance/docs/monitoring/backups) + Ch8
// (availability/latency/recovery/error-budget/success-rate; monitored continuously).
// The checklist gates readiness; the SLO monitor tracks measurable objectives with
// error budgets. Pure + testable.
// ════════════════════════════════════════════════════════════════════
'use strict';

const CHECKLIST_ITEMS = ['tests-passing', 'security-verified', 'performance-validated', 'documentation-complete', 'monitoring-enabled', 'backups-configured'];

class ReadinessChecklist {
  constructor(cfg = {}) { this._checks = new Map(); if (cfg.standard !== false) for (const [id, fn] of Object.entries(standardChecks())) this.register(id, fn); }
  register(id, fn) { if (typeof fn !== 'function') throw new TypeError('check fn required'); this._checks.set(id, fn); return this; }
  async evaluate(ctx = {}) {
    const items = [];
    for (const [id, fn] of this._checks) { let r; try { r = await fn(ctx); } catch (e) { r = { ok: false, detail: e.message }; } items.push({ id, ok: r && r.ok !== false, detail: (r && r.detail) || '' }); }
    const failed = items.filter(i => !i.ok).map(i => i.id);
    return { ready: failed.length === 0, items, failed };
  }
  items() { return [...this._checks.keys()]; }
}

// Default checks read a signal off ctx; absent signal ⇒ pass (n/a) so a partial
// certification context doesn't spuriously fail.
function standardChecks() {
  const sig = (key) => (ctx) => { const v = ctx[key]; return { ok: v ? v.ok !== false : true, detail: v ? (v.detail || (v.ok !== false ? 'ok' : 'failed')) : 'n/a' }; };
  return {
    'tests-passing': sig('tests'), 'security-verified': sig('security'), 'performance-validated': sig('performance'),
    'documentation-complete': sig('docs'), 'monitoring-enabled': sig('monitoring'), 'backups-configured': sig('backups'),
  };
}

class SLOMonitor {
  constructor() { this._slos = new Map(); }
  /** @param spec { target:number, comparator:'gte'|'lte', unit? } */
  defineSLO(name, spec = {}) { this._slos.set(name, { name, target: spec.target, comparator: spec.comparator || 'gte', unit: spec.unit || '', obs: [] }); return this; }
  observe(name, value) { const s = this._slos.get(name); if (s) { s.obs.push(value); if (s.obs.length > 1000) s.obs.shift(); } return this; }
  current(name) { const s = this._slos.get(name); if (!s || !s.obs.length) return null; return +(s.obs.reduce((a, b) => a + b, 0) / s.obs.length).toFixed(3); }

  compliance() {
    const slos = [];
    for (const s of this._slos.values()) {
      const cur = this.current(s.name);
      const ok = cur == null ? true : (s.comparator === 'lte' ? cur <= s.target : cur >= s.target);
      let errorBudget = null;
      if (cur != null) errorBudget = s.comparator === 'gte' ? +(cur - s.target).toFixed(3) /* headroom above target */ : +(s.target - cur).toFixed(3) /* headroom below cap */;
      slos.push({ name: s.name, target: s.target, comparator: s.comparator, current: cur, ok, errorBudget, unit: s.unit });
    }
    return { ok: slos.every(s => s.ok), slos };
  }
}

module.exports = { ReadinessChecklist, SLOMonitor, CHECKLIST_ITEMS, standardChecks };
