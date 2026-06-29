// ════════════════════════════════════════════════════════════════════
// O-AI Multi-Agent — Agent Registry
// Spec: Volume 13 Ch2 (Agent model), Ch8 (work distribution), Ch10 (health).
// Mirrors the ToolRegistry pattern: agents register here and are selected by
// CAPABILITY + health/load — never hardcoded by id (DIP; GR7). Single
// responsibility: hold agents, track health, choose the best-fit for a need.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IAgent, assertImplements } = require('./interfaces');

class AgentRegistry {
  constructor({ bus } = {}) {
    this._bus = bus || null;
    this._agents = new Map();   // id -> agent
    this._health = new Map();   // id -> { ok, fail, totalMs, calls, available }
  }

  register(agent) {
    assertImplements(agent, IAgent, 'agent "' + (agent && agent.id) + '"');
    if (typeof agent.handle !== 'function') throw new TypeError('agent.handle must be a function');
    if (!Array.isArray(agent.capabilities)) throw new TypeError('agent.capabilities must be an array');
    if (this._agents.has(agent.id)) throw new Error('agent already registered: ' + agent.id);
    this._agents.set(agent.id, agent);
    this._health.set(agent.id, { ok: 0, fail: 0, totalMs: 0, calls: 0, available: true });
    if (this._bus) try { this._bus.emit('ToolStarted', { kind: 'agent-registered', id: agent.id }); } catch (_) {}
    return this;
  }

  unregister(id) { this._agents.delete(id); this._health.delete(id); return this; }
  has(id) { return this._agents.has(id); }
  get(id) { return this._agents.get(id) || null; }

  list() {
    return [...this._agents.values()].map(a => ({
      id: a.id, role: a.role, capabilities: a.capabilities.slice(),
      permissions: (a.permissions || []).slice(), health: this.health(a.id),
    }));
  }

  health(id) {
    const h = this._health.get(id);
    if (!h) return null;
    return {
      available: h.available, calls: h.calls,
      failureRate: h.calls ? +(h.fail / h.calls).toFixed(3) : 0,
      avgLatency: h.calls ? Math.round(h.totalMs / h.calls) : 0,
    };
  }

  setAvailable(id, v) { const h = this._health.get(id); if (h) h.available = !!v; return this; }
  record(id, { ok, ms }) {
    const h = this._health.get(id); if (!h) return this;
    h.calls++; ok ? h.ok++ : h.fail++; h.totalMs += (ms || 0); return this;
  }

  /** Every available agent advertising `capability` (used for consensus fan-out). */
  selectAll(capability, ctx = {}) {
    const exclude = new Set(ctx.exclude || []);
    return [...this._agents.values()].filter(a =>
      !exclude.has(a.id) &&
      (this._health.get(a.id) || {}).available !== false &&
      a.capabilities.includes(capability));
  }

  /** Best-fit: capability match → lowest failureRate → lowest latency (Ch8/Ch10). */
  select(capability, ctx = {}) {
    const cands = this.selectAll(capability, ctx);
    if (!cands.length) return null;
    cands.sort((a, b) => {
      const ha = this.health(a.id), hb = this.health(b.id);
      if (ha.failureRate !== hb.failureRate) return ha.failureRate - hb.failureRate;
      if (ha.avgLatency !== hb.avgLatency) return ha.avgLatency - hb.avgLatency;
      return ha.calls - hb.calls; // prefer the least-loaded as final tiebreak
    });
    return cands[0];
  }
}

module.exports = { AgentRegistry };
