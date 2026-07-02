// ════════════════════════════════════════════════════════════════════
// O-AI Production — Certification Manager + Go-Live Manager
// Spec: Volume 20 Ch16 (five readiness areas; certification requires SIGN-OFF per
// release) + Ch4 (Go-Live stages, each gated). A certification is issued only when
// every area passes AND a human sign-off is recorded; go-live is gated on it. Each
// certification is a hash-chained, audited record.
// ════════════════════════════════════════════════════════════════════
'use strict';

const AREAS = ['functional', 'security', 'performance', 'operational', 'documentation'];
function djb2(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(16).padStart(8, '0'); }
const okOf = (x) => x ? x.ok !== false : true;
const catOk = (acc, cat) => !(acc && acc.categories && acc.categories[cat]) || acc.categories[cat].ok !== false;

class CertificationManager {
  constructor(cfg = {}) { this._audit = cfg.audit || null; this._history = []; this._last = null; }

  /** Compute the five readiness areas from an aggregated context. */
  areas(ctx = {}) {
    return {
      functional: { ok: okOf(ctx.e2e) && catOk(ctx.acceptance, 'functional') && okOf(ctx.integration), detail: 'e2e + integration + functional acceptance' },
      security: { ok: (!ctx.qa || !ctx.qa.security || ctx.qa.security.blocked !== true) && catOk(ctx.acceptance, 'security'), detail: 'security scan + acceptance' },
      performance: { ok: okOf(ctx.slo) && catOk(ctx.acceptance, 'performance'), detail: 'SLOs + performance acceptance' },
      operational: { ok: okOf(ctx.integration) && (!ctx.checklist || (!ctx.checklist.failed.includes('monitoring-enabled') && !ctx.checklist.failed.includes('backups-configured'))), detail: 'integration health + monitoring + backups' },
      documentation: { ok: !ctx.checklist || !ctx.checklist.failed.includes('documentation-complete'), detail: 'documentation checklist' },
    };
  }

  /** Issue a certification (certified only if all areas pass AND signed). */
  certify(ctx = {}, opts = {}) {
    const areas = this.areas(ctx);
    const areasOk = AREAS.every(a => areas[a].ok);
    const signOff = opts.signOff || null;
    const certified = areasOk && !!signOff;
    const prevHash = this._last ? this._last.hash : '0';
    const rec = { id: 'cert_' + Date.now().toString(36), version: opts.version || '0.0.0', areas, areasOk, certified, signOff, at: Date.now(), prevHash };
    rec.hash = djb2(prevHash + '|' + rec.id + '|' + rec.version + '|' + certified + '|' + JSON.stringify(areas) + '|' + (signOff ? signOff.who : ''));
    this._history.unshift(rec); if (this._history.length > 50) this._history.pop(); this._last = rec;
    if (this._audit && this._audit.append) try { this._audit.append({ actor: 'production', action: 'production:certify', target: rec.version, status: certified ? 'ok' : 'error', meta: { areasOk, signed: !!signOff, failed: AREAS.filter(a => !areas[a].ok) } }); } catch (_) {}
    return rec;
  }
  last() { return this._last; }
  history() { return this._history.slice(); }
}

const STAGES = ['final-validation', 'deployment-approval', 'production-rollout', 'health-verification', 'post-deployment-monitoring'];

class GoLiveManager {
  constructor(cfg = {}) { this._audit = cfg.audit || null; }
  /** Drive the gated go-live stages (Ch4). Stops at the first failed gate. */
  async run(ctx = {}) {
    const stages = []; let reached = null;
    const gate = (stage, pass, detail) => { stages.push({ stage, ok: pass, detail }); if (pass) reached = stage; return pass; };
    if (!gate('final-validation', ctx.certified === true, ctx.certified ? 'certified' : 'not certified')) return this._done(stages, reached, false);
    if (!gate('deployment-approval', !!ctx.signOff, ctx.signOff ? 'signed by ' + ctx.signOff.who : 'no sign-off')) return this._done(stages, reached, false);
    let rolled = true; if (typeof ctx.rollout === 'function') { try { await ctx.rollout(); } catch (_) { rolled = false; } }
    if (!gate('production-rollout', rolled, rolled ? 'rolled out' : 'rollout failed')) return this._done(stages, reached, false);
    if (!gate('health-verification', ctx.health && ctx.health.status !== 'unhealthy', ctx.health ? ctx.health.status : 'no health')) return this._done(stages, reached, false);
    gate('post-deployment-monitoring', ctx.monitoring !== false, 'monitoring active');
    return this._done(stages, reached, true);
  }
  _done(stages, reached, ok) { if (this._audit && this._audit.append) try { this._audit.append({ actor: 'production', action: 'production:go-live', target: reached || 'blocked', status: ok ? 'ok' : 'error' }); } catch (_) {} return { ok, reached, stages }; }
}

module.exports = { CertificationManager, GoLiveManager, AREAS, STAGES };
