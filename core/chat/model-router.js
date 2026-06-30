// ════════════════════════════════════════════════════════════════════
// O-AI Chat — Model Router (single model entry point)
// Spec: Volume 3 Ch8 + M17 sign-off. ALL model requests go through the router; it
// selects the best IModelProvider by user preference / task / capabilities /
// hardware / context window / latency / cost / online-offline, falls back
// automatically on failure, and AUDITS selection + fallback + latency + failures.
// Default wraps the local LLM; cloud providers plug in via the same interface (GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IModelProvider, assertImplements } = require('./interfaces');

class ModelRouter {
  /** @param {{providers?, preference?, hardware?, audit?, bus?}} cfg */
  constructor(cfg = {}) {
    this._providers = new Map();
    this._preference = cfg.preference || null;         // preferred provider id
    this._hardware = cfg.hardware || { gpu: false, ramGB: 8 };
    this._audit = cfg.audit || null; this._bus = cfg.bus || null;
    for (const p of cfg.providers || []) this.register(p);
  }
  register(p) { assertImplements(p, IModelProvider, 'model provider'); if (!Array.isArray(p.capabilities)) throw new TypeError('provider.capabilities must be an array'); this._providers.set(p.id, p); return this; }
  setPreference(id) { this._preference = id; return this; }
  list() { return [...this._providers.values()].map(p => ({ id: p.id, capabilities: p.capabilities, contextWindow: p.contextWindow || null, online: p.online !== false, costPer1k: p.costPer1k || 0, avgLatencyMs: p.avgLatencyMs || 0 })); }

  /** Ranked candidates for a request (best first). @returns IModelProvider[] */
  candidates(ctx = {}) {
    const need = ctx.capability || 'chat';
    const minCtx = ctx.maxContext || 0;
    let cands = [...this._providers.values()].filter(p =>
      (p.capabilities || []).includes(need) &&
      (!ctx.preferOffline || p.online === false) &&
      (!minCtx || (p.contextWindow || Infinity) >= minCtx));
    if (!cands.length) cands = [...this._providers.values()].filter(p => (p.capabilities || []).includes(need)); // relax ctx/offline
    const pref = ctx.preference || this._preference;
    cands.sort((a, b) => {
      if (a.id === pref && b.id !== pref) return -1;
      if (b.id === pref && a.id !== pref) return 1;
      // local (online:false / cost 0) preferred for local-first; then lower latency, lower cost
      const ao = a.online === false ? 0 : 1, bo = b.online === false ? 0 : 1;
      if (ao !== bo) return ao - bo;
      if ((a.avgLatencyMs || 0) !== (b.avgLatencyMs || 0)) return (a.avgLatencyMs || 0) - (b.avgLatencyMs || 0);
      return (a.costPer1k || 0) - (b.costPer1k || 0);
    });
    return cands;
  }
  select(ctx) { return this.candidates(ctx)[0] || null; }

  /** Generate via the best candidate, falling back on failure. Audited. */
  async generate(prompt, ctx = {}) {
    const cands = this.candidates(ctx);
    if (!cands.length) { this._log('route:none', null, 'error', { capability: ctx.capability || 'chat' }); return { ok: false, error: 'no model provider for capability: ' + (ctx.capability || 'chat') }; }
    const fallbacks = [];
    for (const p of cands) {
      const started = Date.now();
      try {
        const r = await p.generate(prompt, ctx);
        const ms = Date.now() - started;
        this._log('route:select', p.id, 'ok', { ms, fallbacks: fallbacks.slice(), capability: ctx.capability || 'chat' });
        this._emit('ChatModelSelected', { provider: p.id, ms, fallbacks });
        return { ok: true, provider: p.id, latencyMs: ms, fallbacks, text: (r && r.text != null) ? r.text : r };
      } catch (e) {
        fallbacks.push(p.id);
        this._log('route:fallback', p.id, 'error', { error: String(e && e.message || e) });
      }
    }
    this._log('route:exhausted', null, 'error', { fallbacks });
    return { ok: false, error: 'all model providers failed', fallbacks };
  }

  _emit(ev, p) { if (this._bus) try { this._bus.emit(ev, p); } catch (_) {} }
  _log(action, target, status, meta) { if (this._audit && this._audit.append) try { this._audit.append({ actor: 'chat', action: 'model:' + action, target: target || 'router', status, meta }); } catch (_) {} }
}

// Default provider wrapping the app's local LLM (injected generate fn).
class LocalModelProvider {
  constructor(opts = {}) { this.id = opts.id || 'local'; this.capabilities = opts.capabilities || ['chat', 'reasoning', 'coding']; this.contextWindow = opts.contextWindow || 8192; this.online = false; this.costPer1k = 0; this.avgLatencyMs = opts.avgLatencyMs || 800; this._fn = opts.generate; if (typeof this._fn !== 'function') throw new Error('LocalModelProvider requires a generate fn'); }
  async generate(prompt, opts) { const r = await this._fn(prompt, opts); return { text: typeof r === 'string' ? r : (r && r.text) || '' }; }
}

// Deterministic mock for tests.
class MockModelProvider {
  constructor(opts = {}) { this.id = opts.id || 'mock'; this.capabilities = opts.capabilities || ['chat']; this.contextWindow = opts.contextWindow || 4096; this.online = opts.online !== undefined ? opts.online : false; this.costPer1k = opts.costPer1k || 0; this.avgLatencyMs = opts.avgLatencyMs || 1; this._response = opts.response || 'mock response'; this._fail = !!opts.fail; }
  async generate(prompt) { if (this._fail) throw new Error('mock provider failure'); return { text: typeof this._response === 'function' ? this._response(prompt) : this._response }; }
}

module.exports = { ModelRouter, LocalModelProvider, MockModelProvider };
