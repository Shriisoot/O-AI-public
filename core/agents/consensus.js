// ════════════════════════════════════════════════════════════════════
// O-AI Multi-Agent — Consensus strategies
// Spec: Volume 13 Ch9/Ch13 (conflict resolution & consensus). When several
// agents produce competing outputs for one node, a strategy chooses — and
// records its rationale (conflicts never silently overwrite; mirrors the
// MemoryService conflict rule). Strategies implement IConsensusStrategy and are
// pluggable via ConsensusRegistry (DIP; GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IConsensusStrategy, assertImplements } = require('./interfaces');

function _valid(candidates) {
  return (candidates || []).filter(c => c && c.ok !== false && c.output != null && c.output !== '');
}

// DEFAULT — pick the highest-confidence candidate. A `verifier` agent (if the
// orchestrator schedules one) sanity-checks it downstream (Vol 13 Ch13).
const HighestConfidenceStrategy = {
  id: 'highest-confidence',
  resolve(candidates) {
    const valid = _valid(candidates);
    if (!valid.length) return { chosen: null, rationale: 'no valid candidates' };
    const sorted = valid.slice().sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
    return { chosen: sorted[0], rationale: 'highest confidence ' + (sorted[0].confidence) + ' of ' + valid.length };
  },
};

// Majority-vote — N agents answer the same question; pick the modal output,
// breaking ties by summed confidence.
const MajorityVoteStrategy = {
  id: 'majority-vote',
  resolve(candidates, ctx = {}) {
    const valid = _valid(candidates);
    if (!valid.length) return { chosen: null, rationale: 'no valid candidates' };
    const keyOf = ctx.key || ((o) => (typeof o === 'string' ? o.trim().toLowerCase() : JSON.stringify(o)));
    const tally = new Map();
    for (const c of valid) {
      const k = keyOf(c.output);
      const t = tally.get(k) || { count: 0, conf: 0, c };
      t.count++; t.conf += (c.confidence || 0);
      tally.set(k, t);
    }
    let best = null;
    for (const t of tally.values()) {
      if (!best || t.count > best.count || (t.count === best.count && t.conf > best.conf)) best = t;
    }
    return { chosen: best.c, rationale: 'majority ' + best.count + '/' + valid.length };
  },
};

// Planner-decides — orchestrator/model adjudicates via an injected decide().
function plannerDecidesStrategy(decide) {
  if (typeof decide !== 'function') throw new TypeError('plannerDecidesStrategy requires a decide(candidates,ctx) function');
  return {
    id: 'planner-decides',
    resolve(candidates, ctx = {}) {
      const valid = _valid(candidates);
      if (!valid.length) return { chosen: null, rationale: 'no valid candidates' };
      const chosen = decide(valid, ctx) || null;
      return { chosen, rationale: 'planner adjudicated' };
    },
  };
}

class ConsensusRegistry {
  constructor() { this._s = new Map(); this._default = null; }
  register(strategy, asDefault = false) {
    assertImplements(strategy, IConsensusStrategy, 'consensus strategy');
    this._s.set(strategy.id, strategy);
    if (asDefault || !this._default) this._default = strategy.id;
    return this;
  }
  get(id) { return this._s.get(id || this._default) || null; }
  list() { return [...this._s.keys()]; }
  resolve(candidates, ctx = {}) {
    const s = this.get(ctx.strategy);
    if (!s) throw new Error('no consensus strategy registered');
    return s.resolve(candidates, ctx);
  }
}

module.exports = { HighestConfidenceStrategy, MajorityVoteStrategy, plannerDecidesStrategy, ConsensusRegistry };
