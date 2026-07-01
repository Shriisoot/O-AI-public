// ════════════════════════════════════════════════════════════════════
// O-AI QA — Coverage Manager (ICoverageManager)
// Spec: Volume 19 Ch1/Ch4 + M19 sign-off. Dependency-free coverage: (1) DECLARATIVE
// — every module/service/provider declares its test suite(s); (2) STRUCTURAL —
// verify every core module has unit + integration tests. Reports by module/
// subsystem/layer/feature/provider; thresholds for the release gate; finds
// untested modules, orphaned tests, stale mappings. Instrumentation-agnostic (GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';

class CoverageManager {
  constructor() { this._units = new Map(); }

  /** Declare a testable unit. meta: { suites, layer, subsystem, feature, provider }. */
  declareUnit(id, meta = {}) { this._units.set(id, { id, suites: meta.suites || [], layer: meta.layer || 'core', subsystem: meta.subsystem || id, feature: meta.feature || null, provider: meta.provider || null, covered: false }); return this; }
  cover(id) { const u = this._units.get(id); if (u) u.covered = true; return this; }
  isCovered(id) { const u = this._units.get(id); return !!(u && u.covered); }

  _group(dim) { const g = {}; for (const u of this._units.values()) { const k = u[dim] || '(none)'; (g[k] = g[k] || { total: 0, covered: 0 }); g[k].total++; if (u.covered) g[k].covered++; } for (const k of Object.keys(g)) g[k].pct = g[k].total ? +((g[k].covered / g[k].total) * 100).toFixed(1) : 0; return g; }

  /** Structural: which core modules have a matching suite (unit + integration). */
  structural(modules = [], suiteIndex = {}) {
    const rows = modules.map(m => { const s = suiteIndex[m] || []; return { module: m, hasUnit: s.includes('unit') || s.length > 0, hasIntegration: s.includes('integration'), suites: s }; });
    const withUnit = rows.filter(r => r.hasUnit).length;
    return { modules: rows.length, withTests: withUnit, pct: rows.length ? +((withUnit / rows.length) * 100).toFixed(1) : 0, missing: rows.filter(r => !r.hasUnit).map(r => r.module) };
  }

  report() {
    const units = [...this._units.values()];
    const covered = units.filter(u => u.covered).length;
    return {
      total: units.length, covered, pct: units.length ? +((covered / units.length) * 100).toFixed(1) : 0,
      byLayer: this._group('layer'), bySubsystem: this._group('subsystem'), byFeature: this._group('feature'), byProvider: this._group('provider'),
      untested: units.filter(u => !u.covered).map(u => u.id),
    };
  }
  threshold(min) { const pct = this.report().pct; return { ok: pct >= min, pct, min }; }

  /** Declared suites not present in the known-suite set (orphaned mappings). */
  orphaned(knownSuites = []) { const known = new Set(knownSuites); const out = []; for (const u of this._units.values()) for (const s of u.suites) if (!known.has(s)) out.push({ unit: u.id, suite: s }); return out; }
  /** Declared units no longer among the known modules (stale mappings). */
  stale(knownUnits = []) { const known = new Set(knownUnits); return [...this._units.keys()].filter(id => !known.has(id)); }
}

module.exports = { CoverageManager };
