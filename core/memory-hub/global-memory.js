// ════════════════════════════════════════════════════════════════════
// O-AI Global Memory Manager (M23, Feature #2)
// One synchronized, persistent, namespaced memory shared by EVERY module —
// Chat, Agent, Extensions, Co-Work, Virtual Machine, Tool Runner, MCP, and future
// modules. Because all modules hold the SAME instance, a change in one is visible
// everywhere immediately; subscribers + the EventBus are notified on every write.
// Persists via injected load/save (debounced) so state survives restarts.
// ════════════════════════════════════════════════════════════════════
'use strict';

const DEFAULT_NAMESPACES = ['shared', 'chat', 'agent', 'extensions', 'cowork', 'vm', 'toolrunner', 'mcp'];

class GlobalMemory {
  /** @param {{load?:Function, save?:Function, bus?, debounceMs?:number, maxHistory?:number}} cfg */
  constructor(cfg = {}) {
    this._load = typeof cfg.load === 'function' ? cfg.load : null;
    this._save = typeof cfg.save === 'function' ? cfg.save : null;
    this._bus = cfg.bus || null;
    this._debounceMs = cfg.debounceMs != null ? cfg.debounceMs : 250;
    this._maxHistory = cfg.maxHistory || 200;
    this._subs = new Set();
    this._history = [];
    this._timer = null;
    this._data = this._hydrate();
  }

  _hydrate() {
    let base = {};
    if (this._load) { try { const db = this._load() || {}; base = db.globalMemory || {}; } catch (_) {} }
    const out = {};
    for (const ns of DEFAULT_NAMESPACES) out[ns] = {};
    for (const ns of Object.keys(base)) out[ns] = Object.assign(out[ns] || {}, base[ns] || {});
    return out;
  }

  namespaces() { return Object.keys(this._data); }
  _ns(ns) { if (!this._data[ns]) this._data[ns] = {}; return this._data[ns]; }

  get(ns, key) { const n = this._data[ns]; return n ? (key === undefined ? { ...n } : n[key]) : (key === undefined ? {} : undefined); }
  getNamespace(ns) { return { ...(this._data[ns] || {}) }; }

  /** Set a single key. Notifies subscribers + bus + persists. */
  set(ns, key, value) { this._ns(ns)[key] = value; this._changed(ns, key, value, 'set'); return value; }
  /** Merge an object into a namespace. */
  merge(ns, obj = {}) { const n = this._ns(ns); for (const k of Object.keys(obj)) n[k] = obj[k]; this._changed(ns, null, obj, 'merge'); return { ...n }; }
  delete(ns, key) { const n = this._data[ns]; if (n && key in n) { delete n[key]; this._changed(ns, key, undefined, 'delete'); return true; } return false; }
  clearNamespace(ns) { this._data[ns] = {}; this._changed(ns, null, null, 'clear'); }

  /** Subscribe to every change. Returns an unsubscribe fn. */
  subscribe(fn) { if (typeof fn === 'function') { this._subs.add(fn); return () => this._subs.delete(fn); } return () => {}; }

  snapshot() { return JSON.parse(JSON.stringify(this._data)); }
  restore(obj = {}) { this._data = {}; for (const ns of DEFAULT_NAMESPACES) this._data[ns] = {}; for (const ns of Object.keys(obj)) this._data[ns] = { ...(obj[ns] || {}) }; this._persistNow(); this._notify({ ns: '*', op: 'restore' }); }
  history(limit) { return limit ? this._history.slice(-limit) : this._history.slice(); }
  stats() { const counts = {}; let total = 0; for (const ns of Object.keys(this._data)) { const c = Object.keys(this._data[ns]).length; counts[ns] = c; total += c; } return { namespaces: Object.keys(this._data).length, keys: total, perNamespace: counts, subscribers: this._subs.size }; }

  /** A namespaced VIEW so a module can read/write its own scope + the shared scope. */
  view(ns) {
    const self = this;
    return {
      ns,
      get: (k) => self.get(ns, k),
      set: (k, v) => self.set(ns, k, v),
      merge: (o) => self.merge(ns, o),
      delete: (k) => self.delete(ns, k),
      all: () => self.getNamespace(ns),
      shared: () => self.getNamespace('shared'),
      setShared: (k, v) => self.set('shared', k, v),
      subscribe: (fn) => self.subscribe((e) => { if (e.ns === ns || e.ns === 'shared' || e.ns === '*') fn(e); }),
    };
  }

  _changed(ns, key, value, op) {
    const evt = { ns, key, value, op, at: Date.now() };
    this._history.push(evt); if (this._history.length > this._maxHistory) this._history.shift();
    this._notify(evt);
    this._persist();
  }
  _notify(evt) {
    for (const fn of this._subs) { try { fn(evt); } catch (_) {} }
    if (this._bus && this._bus.emit) { try { this._bus.emit('memory:changed', evt); } catch (_) {} }
  }
  _persist() { if (!this._save) return; if (this._debounceMs <= 0) return this._persistNow(); if (this._timer) return; this._timer = setTimeout(() => { this._timer = null; this._persistNow(); }, this._debounceMs); }
  _persistNow() { if (!this._save || !this._load) { if (this._save) { try { this._save({ globalMemory: this._data }); } catch (_) {} } return; } try { const db = this._load() || {}; db.globalMemory = this._data; this._save(db); } catch (_) {} }
  flush() { if (this._timer) { clearTimeout(this._timer); this._timer = null; } this._persistNow(); }
}

module.exports = { GlobalMemory, DEFAULT_NAMESPACES };
