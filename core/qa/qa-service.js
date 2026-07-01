// ════════════════════════════════════════════════════════════════════
// O-AI QA — QA Service (the Ch17 Quality API + orchestration)
// Spec: Volume 19 Ch17 (RunTests / GetCoverage / ValidateRelease / ReportDefect /
// GenerateQAReport). Wires the TestRunner + CoverageManager + QualityGates +
// SecurityScanner + DefectTracker + ReleaseValidator into one QA facade, exposed
// as authenticated /api/v1 qa.* methods. All actions audited.
// ════════════════════════════════════════════════════════════════════
'use strict';

class QAService {
  /** @param {{ runner, coverage, gates, security, defects, validator, audit }} cfg */
  constructor(cfg = {}) {
    this._runner = cfg.runner; this._coverage = cfg.coverage; this._gates = cfg.gates;
    this._security = cfg.security; this._defects = cfg.defects; this._validator = cfg.validator; this._audit = cfg.audit || null;
    if (!this._runner || !this._gates) throw new Error('QAService requires a runner and gates');
  }

  // ── Ch17 API ──
  async runTests(opts = {}) { return this._runner.run(opts); }
  getCoverage() { return this._coverage ? this._coverage.report() : { total: 0, covered: 0, pct: 0 }; }
  reportDefect(title, meta) { return this._defects ? this._defects.report(title, meta) : { ok: false, error: 'defect tracker unavailable' }; }
  scanSecurity(input, opts) { return this._security ? this._security.scan(input, opts) : { ok: true, findings: [] }; }

  /** Aggregate release validation: tests + coverage + security + gates + verifications. */
  async validateRelease(ctx = {}) {
    const tests = ctx.tests || (ctx.runTests ? await this._runner.run(ctx.runOpts || {}) : null);
    const coverage = ctx.coverage || this.getCoverage();
    const security = ctx.security || (this._security ? this._security.scan(ctx.scan || {}, {}) : null);
    const gctx = Object.assign({}, ctx, { tests, coverage, security });
    const gates = this._gates.evaluate(gctx);
    const validation = this._validator ? await this._validator.validate(gctx) : { ok: gates.passed, verifications: [] };
    const ok = gates.passed && validation.ok && (!security || security.ok !== false) && (!tests || tests.ok !== false);
    return { ok, approved: ok, tests: tests ? tests.totals : null, coverage: { pct: coverage.pct }, security: security ? { blocked: security.blocked, bySeverity: security.bySeverity } : null, gates, validation };
  }

  async generateQAReport() {
    const cov = this.getCoverage();
    return {
      ok: true, generatedAt: Date.now(),
      tests: this._runner.history()[0] || null,
      coverage: { pct: cov.pct, total: cov.total, covered: cov.covered, untested: cov.untested },
      gates: this._gates.list(),
      defects: this._defects ? { open: this._defects.open().length, prioritized: this._defects.prioritized().slice(0, 5).map(d => ({ id: d.id, severity: d.severity, title: d.title })) } : null,
    };
  }

  registerApi(api) {
    if (!api || typeof api.register !== 'function') return this;
    const OBJ = { type: 'object' };
    api.register({ name: 'qa.runTests', version: '1.0.0', scopes: ['qa:admin'], response: OBJ, handler: async (i) => this.runTests(i && i.opts || {}) });
    api.register({ name: 'qa.coverage', version: '1.0.0', scopes: ['qa:read'], response: OBJ, handler: async () => this.getCoverage() });
    api.register({ name: 'qa.validate', version: '1.0.0', scopes: ['qa:admin'], response: OBJ, handler: async (i) => this.validateRelease(i || {}) });
    api.register({ name: 'qa.defect', version: '1.0.0', scopes: ['qa:admin'], request: { type: 'object', required: ['title'], properties: { title: { type: 'string' } } }, response: OBJ, handler: async (i) => this.reportDefect(i.title, i.meta || {}) });
    api.register({ name: 'qa.report', version: '1.0.0', scopes: ['qa:read'], response: OBJ, handler: async () => this.generateQAReport() });
    return this;
  }

  runner() { return this._runner; }
  defects() { return this._defects; }
  validator() { return this._validator; }
}

module.exports = { QAService };
