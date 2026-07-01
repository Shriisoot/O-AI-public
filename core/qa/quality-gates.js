// ════════════════════════════════════════════════════════════════════
// O-AI QA — Quality Gates (IQualityGate)
// Spec: Volume 19 Ch4 + M19 sign-off. Pluggable gates — Unit / Integration /
// Architecture / Security / Performance / Memory-Leak / Plugin / API-Contract /
// Build / Release-Readiness. evaluate(ctx) runs every gate; a release requires ALL
// gates to pass. Gates are independent of execution + reporting (DIP; GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IQualityGate, assertImplements } = require('./interfaces');

function gate(id, evaluate) { return { id, evaluate }; }
const suitesAtLevel = (tests, level) => ((tests && tests.suites) || []).filter(s => s.level === level);
const anyFailed = (list) => list.some(s => s.ok === false);

/** The standard release gate set (Ch4). Each returns {pass, detail}. */
function standardGates(opts = {}) {
  const perfMax = opts.performanceMaxMs || 1000, covMin = opts.coverageMin || 60, secBlock = opts.securityBlockAt || 'high';
  return [
    gate('unit-tests', (c) => { const u = suitesAtLevel(c.tests, 'unit'); return { pass: !anyFailed(u), detail: u.length + ' unit suites' }; }),
    gate('integration-tests', (c) => { const i = suitesAtLevel(c.tests, 'integration'); return { pass: !anyFailed(i), detail: i.length + ' integration suites' }; }),
    gate('architecture-validation', (c) => ({ pass: !c.architecture || c.architecture.ok !== false, detail: c.architecture ? (c.architecture.detail || '') : 'n/a' })),
    gate('security-checks', (c) => ({ pass: !c.security || c.security.ok !== false, detail: c.security ? ('blocked=' + !!c.security.blocked) : 'n/a', severity: 'high' })),
    gate('performance-thresholds', (c) => { const slow = (c.tests && c.tests.slow) || []; return { pass: slow.length === 0 && (!c.perf || (c.perf.maxMs || 0) <= perfMax), detail: slow.length + ' slow suites' }; }),
    gate('memory-leak', (c) => ({ pass: !c.memory || c.memory.leak !== true, detail: c.memory ? ('growthMB=' + (c.memory.growthMB || 0)) : 'n/a' })),
    gate('plugin-validation', (c) => ({ pass: !c.plugins || c.plugins.ok !== false, detail: c.plugins ? '' : 'n/a' })),
    gate('api-contract', (c) => ({ pass: !c.contracts || c.contracts.ok !== false, detail: c.contracts ? ((c.contracts.breaking || []).join(', ') || 'compatible') : 'n/a' })),
    gate('build-verification', (c) => ({ pass: !c.build || c.build.ok !== false, detail: c.build ? (c.build.detail || '') : 'n/a' })),
    gate('coverage-threshold', (c) => { const pct = c.coverage ? c.coverage.pct : 100; return { pass: pct >= covMin, detail: pct + '% (min ' + covMin + '%)' }; }),
  ];
}

class QualityGates {
  constructor(cfg = {}) { this._gates = []; this._audit = cfg.audit || null; if (cfg.standard !== false) for (const g of standardGates(cfg)) this.register(g); }
  register(g) { assertImplements(g, IQualityGate, 'quality gate'); this._gates.push(g); return this; }
  list() { return this._gates.map(g => g.id); }

  /** Evaluate all gates. @returns {{ passed, gates:[{id,pass,detail}], failed:[] }} */
  evaluate(ctx = {}) {
    const gates = this._gates.map(g => { let r; try { r = g.evaluate(ctx) || {}; } catch (e) { r = { pass: false, detail: e.message }; } return { id: g.id, pass: r.pass !== false, detail: r.detail || '', severity: r.severity || null }; });
    const failed = gates.filter(g => !g.pass).map(g => g.id);
    const passed = failed.length === 0;
    if (this._audit && this._audit.append) try { this._audit.append({ actor: 'qa', action: 'qa:gates', target: 'release', status: passed ? 'ok' : 'error', meta: { failed } }); } catch (_) {}
    return { passed, releaseReadiness: passed, gates, failed };
  }
}

module.exports = { QualityGates, standardGates, gate };
