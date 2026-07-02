// ════════════════════════════════════════════════════════════════════
// O-AI Production — E2E Validator + Acceptance Suite
// Spec: Volume 20 Ch6 (validate the complete platform — every subsystem must pass
// integration tests) + Ch14 (functional/security/performance/UX/compatibility
// acceptance). E2E scenarios run through the M19 TestRunner (or directly);
// acceptance groups checks by category. Pure orchestration over the seams.
// ════════════════════════════════════════════════════════════════════
'use strict';

class E2EValidator {
  /** @param {{ runner }} cfg  runner = M19 TestRunner (optional) */
  constructor(cfg = {}) { this._runner = cfg.runner || null; this._scenarios = []; }
  /** Register a cross-subsystem scenario. fn()→{passed,failed} (or throws). */
  registerScenario(name, fn, opts = {}) {
    this._scenarios.push({ name, subsystems: opts.subsystems || [] });
    if (this._runner) this._runner.register('e2e:' + name, fn, { level: 'e2e', tags: ['e2e'], deps: opts.deps });
    else this._scenarios[this._scenarios.length - 1].fn = fn;
    return this;
  }
  async validate(opts = {}) {
    if (this._runner) { const r = await this._runner.run({ level: 'e2e', concurrency: opts.concurrency || 4, retries: opts.retries || 0 }); return { ok: r.ok, scenarios: r.suites, failed: r.failed }; }
    const scenarios = [];
    for (const sc of this._scenarios) { let r, err = null; try { r = await sc.fn(); if (r && r.failed > 0) err = 'assertions failed'; } catch (e) { err = e.message; } scenarios.push({ name: sc.name, ok: !err, subsystems: sc.subsystems, error: err }); }
    return { ok: scenarios.every(s => s.ok), scenarios, failed: scenarios.filter(s => !s.ok).map(s => s.name) };
  }
  coverage() { const covered = new Set(); for (const sc of this._scenarios) sc.subsystems.forEach(s => covered.add(s)); return [...covered]; }
}

const ACCEPTANCE_CATEGORIES = ['functional', 'security', 'performance', 'ux', 'compatibility'];

class AcceptanceSuite {
  constructor() { this._checks = []; }
  register(category, name, fn) { if (!ACCEPTANCE_CATEGORIES.includes(category)) throw new Error('invalid acceptance category: ' + category); if (typeof fn !== 'function') throw new TypeError('fn required'); this._checks.push({ category, name, fn }); return this; }
  async run(ctx = {}) {
    const categories = {}; for (const c of ACCEPTANCE_CATEGORIES) categories[c] = { ok: true, tests: [] };
    for (const c of this._checks) { let r, ok; try { r = await c.fn(ctx); ok = r && r.ok !== false; } catch (e) { ok = false; r = { detail: e.message }; } categories[c.category].tests.push({ name: c.name, ok, detail: (r && r.detail) || '' }); if (!ok) categories[c.category].ok = false; }
    const failed = ACCEPTANCE_CATEGORIES.filter(c => !categories[c].ok);
    return { ok: failed.length === 0, categories, failed };
  }
}

module.exports = { E2EValidator, AcceptanceSuite, ACCEPTANCE_CATEGORIES };
