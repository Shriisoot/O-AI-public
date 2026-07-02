// ════════════════════════════════════════════════════════════════════
// O-AI Production — Production Readiness Service (IProductionService)
// Spec: Volume 20 (FINAL). The capstone orchestrator: runs system-integration
// verification + readiness checklist + SLO compliance + E2E validation + acceptance
// + the M19 QA validateRelease, then issues a signed certification and gates go-live
// on it. Ties together M1–M19. Every certification is audited. No new features.
// ════════════════════════════════════════════════════════════════════
'use strict';

class ProductionReadinessService {
  /** @param {{ integrator, readiness, slo, e2e, acceptance, certification, goLive, qa?, health?, audit?, version?, signals? }} cfg */
  constructor(cfg = {}) {
    this._integrator = cfg.integrator; this._readiness = cfg.readiness; this._slo = cfg.slo;
    this._e2e = cfg.e2e; this._acceptance = cfg.acceptance; this._cert = cfg.certification; this._goLive = cfg.goLive;
    this._qa = cfg.qa || null; this._health = cfg.health || null; this._audit = cfg.audit || null;
    this._version = cfg.version || '1.0.0'; this._signals = cfg.signals || {}; this._pendingSignOff = null;
    if (!this._integrator || !this._readiness || !this._cert) throw new Error('ProductionReadinessService requires integrator, readiness, certification');
  }

  /** Record a human sign-off (required for a certification to certify; Ch16). */
  signOff(who) { this._pendingSignOff = { who: who || 'user', at: Date.now() }; return this._pendingSignOff; }

  /** Run the full readiness pipeline and issue a certification verdict. */
  async certify(opts = {}) {
    const integration = await this._integrator.verify();
    const sig = this._signals;
    const bool = (v) => (typeof v === 'function' ? !!v() : !!v);
    const security = this._qa ? (() => { const s = this._qa.scanSecurity(opts.scan || {}); return { ok: !s.blocked, detail: 'scan blocked=' + !!s.blocked }; })() : { ok: true, detail: 'n/a' };
    const checklist = await this._readiness.evaluate({
      tests: opts.tests || { ok: integration.ok, detail: 'integration' },
      security, performance: opts.performance || { ok: true },
      docs: { ok: bool(sig.docs), detail: sig.docs ? 'api spec' : 'missing' },
      monitoring: { ok: bool(sig.monitoring), detail: sig.monitoring ? 'ops' : 'missing' },
      backups: { ok: bool(sig.backups), detail: sig.backups ? 'sync' : 'missing' },
    });
    const slo = this._slo ? this._slo.compliance() : { ok: true, slos: [] };
    const e2e = this._e2e ? await this._e2e.validate(opts.e2e || {}) : { ok: true, scenarios: [] };
    const acceptance = this._acceptance ? await this._acceptance.run(opts.acceptance || {}) : { ok: true, categories: {} };
    const qa = this._qa ? await this._qa.validateRelease({ tests: opts.qaTests, scan: opts.scan || {} }) : { ok: true };

    const certification = this._cert.certify({ integration, checklist, slo, e2e, acceptance, qa }, { signOff: opts.signOff || this._pendingSignOff, version: this._version });
    return { ok: certification.certified, certified: certification.certified, certification, integration, checklist, slo, e2e, acceptance, qa };
  }

  async status() {
    const last = this._cert.last();
    return { ok: true, version: this._version, subsystems: this._integrator.list().length, certified: last ? last.certified : false, lastCertification: last ? { id: last.id, at: last.at, certified: last.certified } : null, signOffPending: !!this._pendingSignOff };
  }

  /** Gate + drive the go-live process on the latest certification (Ch4). */
  async goLive(opts = {}) {
    const cert = this._cert.last();
    const health = this._health ? await this._health.check() : { status: 'healthy' };
    return this._goLive.run({ certified: !!(cert && cert.certified), signOff: cert && cert.signOff, health, rollout: opts.rollout, monitoring: opts.monitoring });
  }

  certificationHistory() { return this._cert.history(); }

  registerApi(api) {
    if (!api || typeof api.register !== 'function') return this;
    const OBJ = { type: 'object' };
    api.register({ name: 'prod.status', version: '1.0.0', scopes: ['prod:read'], response: OBJ, handler: async () => this.status() });
    api.register({ name: 'prod.certify', version: '1.0.0', scopes: ['prod:certify'], response: OBJ, handler: async (i) => this.certify(i || {}) });
    api.register({ name: 'prod.signoff', version: '1.0.0', scopes: ['prod:certify'], response: OBJ, handler: async (i) => this.signOff(i && i.who) });
    api.register({ name: 'prod.goLive', version: '1.0.0', scopes: ['prod:certify'], response: OBJ, handler: async (i) => this.goLive(i || {}) });
    return this;
  }
}

module.exports = { ProductionReadinessService };
