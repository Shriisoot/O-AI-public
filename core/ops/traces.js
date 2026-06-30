// ════════════════════════════════════════════════════════════════════
// O-AI Operations — Tracer (distributed-style tracing between subsystems)
// Spec: Volume 18 Ch11 + M18 sign-off ("distributed-style tracing between internal
// subsystems"). Spans with parent links → trace trees with durations. Lets us see
// how a request flows across chat → planner → tools → model. Pure + testable.
// ════════════════════════════════════════════════════════════════════
'use strict';

let _sp = 0;
function spanId() { _sp = (_sp + 1) % 1e9; return 'span_' + Date.now().toString(36) + '-' + _sp.toString(36); }

class Tracer {
  constructor(cfg = {}) { this._spans = new Map(); this._limit = cfg.limit || 2000; }

  /** Start a span (optionally a child of parentId). @returns the span handle. */
  startSpan(name, opts = {}) {
    const id = spanId();
    const span = { id, name, parent: opts.parent || null, traceId: opts.traceId || (opts.parent && this._spans.get(opts.parent) ? this._spans.get(opts.parent).traceId : id), start: Date.now(), end: null, durationMs: null, tags: opts.tags || {} };
    this._spans.set(id, span);
    if (this._spans.size > this._limit) { const k = this._spans.keys().next().value; this._spans.delete(k); }
    const self = this;
    return { id, traceId: span.traceId, end: (tags) => self.end(id, tags), child: (n, o) => self.startSpan(n, Object.assign({ parent: id, traceId: span.traceId }, o)) };
  }
  end(id, tags) { const s = this._spans.get(id); if (s && s.end == null) { s.end = Date.now(); s.durationMs = s.end - s.start; if (tags) Object.assign(s.tags, tags); } return s || null; }
  get(id) { return this._spans.get(id) || null; }

  /** Assemble a trace tree (root → children) with durations. */
  trace(traceId) {
    const spans = [...this._spans.values()].filter(s => s.traceId === traceId);
    const byId = {}; spans.forEach(s => { byId[s.id] = Object.assign({}, s, { children: [] }); });
    let root = null;
    for (const s of spans) { const node = byId[s.id]; if (s.parent && byId[s.parent]) byId[s.parent].children.push(node); else root = node; }
    return root;
  }
  spans() { return [...this._spans.values()]; }
}

module.exports = { Tracer };
