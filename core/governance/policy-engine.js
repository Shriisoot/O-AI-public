// ════════════════════════════════════════════════════════════════════
// O-AI Governance — Policy Engine
// Spec: Volume 16 Ch4 (policy enforcement). Declarative policies evaluate an
// action context and return an effect; evaluate() returns the STRONGEST effect
// across all matches (deny > approve > alert > allow). Default = allow, so an
// empty policy set is permissive (behavior-preserving when wired). Pluggable (GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IPolicy, assertImplements } = require('./interfaces');

const EFFECT_RANK = { deny: 3, approve: 2, alert: 1, allow: 0 };

// Helper to build a simple match→effect policy.
function policy(id, matchFn, effect, reason) {
  if (!EFFECT_RANK.hasOwnProperty(effect)) throw new Error('invalid effect: ' + effect);
  return { id, evaluate: (ctx) => { try { return matchFn(ctx) ? { effect, reason: reason || id } : null; } catch (_) { return null; } } };
}

class PolicyEngine {
  constructor() { this._policies = []; }
  register(p) { assertImplements(p, IPolicy, 'policy'); if (this._policies.some(x => x.id === p.id)) throw new Error('policy already registered: ' + p.id); this._policies.push(p); return this; }
  remove(id) { this._policies = this._policies.filter(p => p.id !== id); return this; }
  list() { return this._policies.map(p => p.id); }

  /** @returns {{ effect, reason, matched:[{id,effect,reason}], alerts:string[] }} */
  evaluate(ctx = {}) {
    const matched = [];
    for (const p of this._policies) {
      let r; try { r = p.evaluate(ctx); } catch (_) { r = null; }
      if (r && r.effect) matched.push({ id: p.id, effect: r.effect, reason: r.reason || p.id });
    }
    let best = { effect: 'allow', reason: 'no matching policy' };
    for (const m of matched) if (EFFECT_RANK[m.effect] > EFFECT_RANK[best.effect]) best = { effect: m.effect, reason: m.reason };
    const alerts = matched.filter(m => m.effect === 'alert').map(m => m.reason);
    return { effect: best.effect, reason: best.reason, matched, alerts };
  }
}

module.exports = { PolicyEngine, policy, EFFECT_RANK };
