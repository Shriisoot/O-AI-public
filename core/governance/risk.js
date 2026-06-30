// ════════════════════════════════════════════════════════════════════
// O-AI Governance — Risk Classifier
// Spec: Volume 16 Ch8 (Low/Medium/High/Critical; the planner uses risk to
// determine approval requirements). Extends the M5 3-tier permission risk with a
// 'critical' tier + CONTEXT SIGNALS (irreversible, external, sensitive, bulk,
// untrusted) that escalate the level. Pure + deterministic + testable.
// ════════════════════════════════════════════════════════════════════
'use strict';

const LEVELS = ['low', 'medium', 'high', 'critical'];
const STRONG_SIGNALS = ['irreversible', 'external', 'sensitive', 'untrusted', 'bulk'];

class RiskClassifier {
  /** @param {{riskFn?:Function, approvalThreshold?:string}} cfg  riskFn = PermissionEngine.risk */
  constructor(cfg = {}) {
    this._riskFn = typeof cfg.riskFn === 'function' ? cfg.riskFn : null;
    this.approvalThreshold = cfg.approvalThreshold || 'high'; // ≥ high ⇒ approval
  }

  _baseLevel(ctx) {
    if (ctx.baseRisk && LEVELS.includes(ctx.baseRisk)) return ctx.baseRisk;
    if (ctx.permission && this._riskFn) { const r = this._riskFn(ctx.permission); return LEVELS.includes(r) ? r : 'low'; }
    return 'low';
  }

  /** @returns {{ level, baseRisk, signals, requiresApproval }} */
  classify(ctx = {}) {
    const base = this._baseLevel(ctx);
    let idx = LEVELS.indexOf(base);
    const signals = [];
    for (const sig of STRONG_SIGNALS) if (ctx[sig]) { signals.push(sig); idx++; }
    // an irreversible + external action is catastrophic by construction
    if (ctx.irreversible && ctx.external) idx++;
    idx = Math.max(0, Math.min(idx, LEVELS.length - 1));
    const level = LEVELS[idx];
    return { level, baseRisk: base, signals, requiresApproval: this._atLeast(level, this.approvalThreshold) };
  }

  _atLeast(level, threshold) { return LEVELS.indexOf(level) >= LEVELS.indexOf(threshold); }
}

module.exports = { RiskClassifier, LEVELS };
