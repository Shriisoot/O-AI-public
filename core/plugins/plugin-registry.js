// ════════════════════════════════════════════════════════════════════
// O-AI Plugins — Plugin Registry
// Spec: Volume 14 Ch6 (Registry), Ch10 (Health), Ch15 (Telemetry). Mirrors the
// ToolRegistry/AgentRegistry pattern: a catalog of installed plugins with state,
// trust, capability discovery, version tracking, and health. Single
// responsibility: hold records — it does NOT load or execute (that's the Manager).
// ════════════════════════════════════════════════════════════════════
'use strict';

const STATES = ['installed', 'enabled', 'disabled', 'error'];

class PluginRegistry {
  constructor({ bus } = {}) {
    this._bus = bus || null;
    this._plugins = new Map(); // id -> record
  }

  /** Add an installed plugin (disabled until enabled). */
  add(record) {
    if (!record || !record.id) throw new Error('plugin record requires id');
    if (this._plugins.has(record.id)) throw new Error('plugin already registered: ' + record.id);
    this._plugins.set(record.id, {
      id: record.id,
      manifest: record.manifest,
      state: 'installed',
      trust: record.trust || 'unverified',
      integrity: record.integrity || null,
      grantedPermissions: (record.grantedPermissions || []).slice(),
      host: null,                 // live PluginHost while enabled
      instance: null,             // sandbox instance while enabled
      health: { calls: 0, fail: 0, totalMs: 0, lastError: null },
      installedAt: Date.now(),
    });
    return this._plugins.get(record.id);
  }

  has(id) { return this._plugins.has(id); }
  get(id) { return this._plugins.get(id) || null; }
  remove(id) { return this._plugins.delete(id); }

  setState(id, state) {
    if (!STATES.includes(state)) throw new Error('invalid plugin state: ' + state);
    const r = this._plugins.get(id); if (!r) throw new Error('unknown plugin: ' + id);
    r.state = state; return r;
  }

  record(id, { ok, ms, error } = {}) {
    const r = this._plugins.get(id); if (!r) return this;
    r.health.calls++; if (!ok) { r.health.fail++; if (error) r.health.lastError = String(error); }
    r.health.totalMs += (ms || 0); return this;
  }

  health(id) {
    const r = this._plugins.get(id); if (!r) return null;
    const h = r.health;
    return { calls: h.calls, failureRate: h.calls ? +(h.fail / h.calls).toFixed(3) : 0, avgLatency: h.calls ? Math.round(h.totalMs / h.calls) : 0, lastError: h.lastError };
  }

  /** Plugins (optionally only enabled) advertising a capability (Ch6 discovery). */
  discover(capability, { enabledOnly = true } = {}) {
    return [...this._plugins.values()].filter(r =>
      (!enabledOnly || r.state === 'enabled') &&
      Array.isArray(r.manifest.capabilities) && r.manifest.capabilities.includes(capability));
  }

  list() {
    return [...this._plugins.values()].map(r => ({
      id: r.id, name: r.manifest.name, version: r.manifest.version, author: r.manifest.author,
      state: r.state, trust: r.trust, permissions: r.grantedPermissions,
      capabilities: r.manifest.capabilities, health: this.health(r.id),
    }));
  }
}

module.exports = { PluginRegistry, STATES };
