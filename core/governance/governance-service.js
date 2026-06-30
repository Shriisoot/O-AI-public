// ════════════════════════════════════════════════════════════════════
// O-AI Governance — Governance Service (the Ch17 API + orchestration)
// Spec: Volume 16 Ch3/Ch17. Wires risk + policy + consent + approvals + incidents
// + compliance + monitor OVER the M5 PermissionEngine/AuditLog. Two entry points:
//   evaluate(action) — the rich decision (risk + approval recommendation)
//   gate(ctx)        — the NARROW tool-gate (policy + consent only → behavior-
//                      preserving when attached to the ToolRegistry; default allow)
// ════════════════════════════════════════════════════════════════════
'use strict';

class GovernanceService {
  /** @param {{perms?, audit?, bus?, policyEngine, risk, approvals, consent, incidents, compliance, monitor}} cfg */
  constructor(cfg = {}) {
    this._perms = cfg.perms || null; this._audit = cfg.audit || null; this._bus = cfg.bus || null;
    this._policy = cfg.policyEngine; this._risk = cfg.risk; this._approvals = cfg.approvals;
    this._consent = cfg.consent; this._incidents = cfg.incidents; this._compliance = cfg.compliance; this._monitor = cfg.monitor;
    if (!this._policy || !this._risk) throw new Error('GovernanceService requires policyEngine and risk');
  }

  /** Rich evaluation (Ch17 EvaluatePolicy + risk + approval recommendation). */
  evaluate(action = {}) {
    const risk = this._risk.classify(action);
    const pol = this._policy.evaluate(action);
    const consent = (action.purpose && this._consent) ? this._consent.check(action.purpose) : { allowed: true };
    const perm = (action.permission && this._perms) ? this._perms.check(action.permission, action.ctx || {}) : { decision: 'allow' };
    const reasons = [];
    let decision = 'allow';
    if (pol.effect === 'deny') { decision = 'deny'; reasons.push('policy: ' + pol.reason); }
    if (!consent.allowed) { decision = 'deny'; reasons.push(consent.reason); }
    if (perm.decision === 'deny') { decision = 'deny'; reasons.push('permission denied: ' + (perm.reason || action.permission)); }
    if (decision !== 'deny') {
      if (pol.effect === 'approve') { decision = 'approve'; reasons.push('policy approval: ' + pol.reason); }
      else if (perm.decision === 'approve') { decision = 'approve'; reasons.push('permission needs approval'); }
      else if (risk.requiresApproval) { decision = 'approve'; reasons.push('risk ' + risk.level + ' requires approval'); }
    }
    const alerts = (pol.alerts || []).slice();
    if (this._monitor) for (const a of this._monitor.inspect(Object.assign({ type: 'evaluate' }, action))) alerts.push(a.alert);
    this._log('evaluate', action.tool || action.permission || 'action', decision, { risk: risk.level, reasons });
    return { decision, risk: risk.level, baseRisk: risk.baseRisk, signals: risk.signals, requiresApproval: risk.requiresApproval, reasons, alerts };
  }

  /** Narrow tool-gate: policy + consent only (deny/approve/allow). Default allow. */
  gate(ctx = {}) {
    const pol = this._policy.evaluate(ctx);
    const consent = (ctx.purpose && this._consent) ? this._consent.check(ctx.purpose) : { allowed: true };
    let decision = 'allow', reason = pol.reason;
    if (pol.effect === 'deny') { decision = 'deny'; reason = pol.reason; }
    else if (!consent.allowed) { decision = 'deny'; reason = consent.reason; }
    else if (pol.effect === 'approve') { decision = 'approve'; reason = pol.reason; }
    if (this._monitor && (pol.alerts || []).length) this._monitor.inspect(Object.assign({ type: 'tool', status: decision === 'deny' ? 'denied' : 'ok' }, ctx));
    return { decision, reason, effect: pol.effect };
  }

  // ── Ch17 API ──
  evaluatePolicy(action) { return this._policy.evaluate(action); }
  requestApproval(ctx) { return this._approvals ? this._approvals.request(ctx) : { ok: false, error: 'approvals unavailable' }; }
  resolveApproval(id, decision, who) { return this._approvals ? this._approvals.resolve(id, decision, who) : null; }
  validatePermission(permission, ctx) { return this._perms ? this._perms.check(permission, ctx || {}) : { decision: 'allow', reason: 'no permission engine' }; }
  reportIncident(type, detail, severity) { return this._incidents ? this._incidents.report(type, detail, severity) : { ok: false, error: 'incidents unavailable' }; }
  exportAudit(format) { return this._compliance ? this._compliance.exportAudit(format) : { ok: false, error: 'compliance unavailable' }; }
  complianceReport(opts) { return this._compliance ? this._compliance.report(opts) : { ok: false, error: 'compliance unavailable' }; }

  /** Register the Ch17 governance methods on the M11 ApiRegistry. */
  registerApi(api) {
    if (!api || typeof api.register !== 'function') return this;
    const OBJ = { type: 'object' };
    api.register({ name: 'governance.evaluate', version: '1.0.0', scopes: ['governance:admin'], response: OBJ, handler: async (i) => this.evaluate(i || {}) });
    api.register({ name: 'governance.validate', version: '1.0.0', scopes: ['governance:admin'], request: { type: 'object', required: ['permission'], properties: { permission: { type: 'string' } } }, response: OBJ, handler: async (i) => this.validatePermission(i.permission, i.ctx || {}) });
    api.register({ name: 'governance.approve', version: '1.0.0', scopes: ['governance:admin'], response: OBJ, handler: async (i) => (i.id ? this.resolveApproval(i.id, i.decision || 'grant', i.who) : this.requestApproval(i || {})) });
    api.register({ name: 'governance.incident', version: '1.0.0', scopes: ['governance:admin'], request: { type: 'object', required: ['type'], properties: { type: { type: 'string' } } }, response: OBJ, handler: async (i) => this.reportIncident(i.type, i.detail || {}, i.severity || 'medium') });
    api.register({ name: 'governance.audit', version: '1.0.0', scopes: ['governance:admin'], response: OBJ, handler: async (i) => (i && i.export ? this.exportAudit(i.format || 'json') : this.complianceReport(i || {})) });
    return this;
  }

  _log(action, target, status, meta) { if (this._audit && this._audit.append) try { this._audit.append({ actor: 'governance', action: 'gov:' + action, target: String(target), status, meta }); } catch (_) {} }
}

module.exports = { GovernanceService };
