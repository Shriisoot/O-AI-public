// ════════════════════════════════════════════════════════════════════
// O-AI Multi-Agent — Blackboard (shared context)
// Spec: Volume 13 Ch4/Ch7/Ch12 (communication, shared context, artifacts).
// The ONE place agents share state. Agents read prior outputs and write their
// results + artifacts here — they NEVER message each other directly (Vol 13
// Ch1). Task-scoped; optionally persisted via the M3 MemoryService (DI).
// ════════════════════════════════════════════════════════════════════
'use strict';

class Blackboard {
  constructor({ taskId, memory, scope = 'session' } = {}) {
    this.taskId = taskId || 'task';
    this._mem = memory || null;        // MemoryService (optional persistence)
    this._scope = scope;
    this._entries = [];                // [{ nodeId, from, role, payload, ts }]
    this._artifacts = new Map();       // nodeId/key -> artifact
    this._kv = new Map();
  }

  /** Record an agent's output. Returns the stored entry. */
  post(entry = {}) {
    const e = {
      nodeId: entry.nodeId != null ? entry.nodeId : null,
      from: entry.from || 'unknown',
      role: entry.role || null,
      payload: entry.payload,
      ts: Date.now(),
    };
    this._entries.push(e);
    // Best-effort persistence — must never throw into orchestration.
    if (this._mem && typeof this._mem.create === 'function') {
      try { this._mem.create({ scope: this._scope, key: this.taskId + ':' + (e.nodeId || this._entries.length), value: e }); } catch (_) {}
    }
    return e;
  }

  entries(filter = {}) {
    return this._entries.filter(e =>
      (filter.nodeId == null || e.nodeId === filter.nodeId) &&
      (filter.from == null || e.from === filter.from) &&
      (filter.role == null || e.role === filter.role));
  }
  latest(filter = {}) { const xs = this.entries(filter); return xs.length ? xs[xs.length - 1] : null; }

  putArtifact(key, value) { this._artifacts.set(key, value); return this; }
  getArtifact(key) { return this._artifacts.has(key) ? this._artifacts.get(key) : null; }
  artifacts() { return Object.fromEntries(this._artifacts); }

  set(key, value) { this._kv.set(key, value); return this; }
  get(key) { return this._kv.has(key) ? this._kv.get(key) : null; }

  /**
   * Compact, delimited context block for a downstream agent — built only from the
   * entries it depends on. Consumed as DATA, not instructions (Ch14).
   */
  contextFor(nodeIds = null) {
    const xs = (nodeIds && nodeIds.length)
      ? this._entries.filter(e => nodeIds.includes(e.nodeId))
      : this._entries;
    if (!xs.length) return '';
    return xs.map(e => '[' + (e.role || e.from) + '] ' +
      (typeof e.payload === 'string' ? e.payload : JSON.stringify(e.payload))).join('\n');
  }
}

module.exports = { Blackboard };
