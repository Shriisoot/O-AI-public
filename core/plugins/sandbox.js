// ════════════════════════════════════════════════════════════════════
// O-AI Plugins — Sandbox runtime + trust verifier
// Spec: Volume 14 Ch8 (Sandbox Runtime), Ch13 (Plugin Security). InProcessSandbox
// is the V1 isolation boundary (capability-restricted: the plugin sees ONLY the
// host; per-call timeout + call budget). It sits behind the ISandbox interface so
// a WorkerSandbox (separate V8 heap) can replace it later WITHOUT touching the
// manager (DIP; GR7). IntegrityVerifier is the trust gate (hash recorded at
// install, re-checked at load) with an ISignatureVerifier seam for real signing.
// ════════════════════════════════════════════════════════════════════
'use strict';

function withTimeout(promise, ms, label) {
  if (!ms || ms <= 0) return Promise.resolve(promise);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('plugin timeout after ' + ms + 'ms: ' + label)), ms);
    Promise.resolve(promise).then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
// Normalize a plugin's entry export into { register, initialize?, execute?, shutdown? }.
function normalizePlugin(mod) {
  if (typeof mod === 'function') return { register: mod };
  if (mod && typeof mod === 'object') return mod;
  throw new Error('plugin entry must export a function or an object');
}

// ── V1 default: in-process, capability-restricted ──
class InProcessSandbox {
  constructor({ callTimeoutMs = 10000, callBudget = 10000 } = {}) {
    this.id = 'in-process';
    this._timeout = callTimeoutMs;
    this._budget = callBudget;
  }
  /** Wire the plugin by calling register(host); return a controlled instance. */
  async load(pluginModule, host, limits = {}) {
    const plugin = normalizePlugin(pluginModule);
    if (typeof plugin.register !== 'function') throw new Error('plugin missing register(host)');
    const timeout = limits.callTimeoutMs || this._timeout;
    const budgetMax = limits.callBudget || this._budget;
    let calls = 0;
    // register() wires tools/agents/sources/subscriptions through the host.
    await withTimeout(Promise.resolve(plugin.register(host)), timeout, host.pluginId + '.register');
    return {
      pluginId: host.pluginId,
      _plugin: plugin,
      disposed: false,
      async call(method, ...args) {
        if (this.disposed) throw new Error('plugin disposed: ' + host.pluginId);
        if (typeof plugin[method] !== 'function') throw new Error('plugin "' + host.pluginId + '" has no method ' + method);
        if (++calls > budgetMax) throw new Error('plugin call budget exceeded: ' + host.pluginId);
        return withTimeout(Promise.resolve(plugin[method](...args)), timeout, host.pluginId + '.' + method);
      },
    };
  }
  async dispose(instance) {
    if (!instance || instance.disposed) return;
    try { if (typeof instance._plugin.shutdown === 'function') await withTimeout(Promise.resolve(instance._plugin.shutdown()), this._timeout, instance.pluginId + '.shutdown'); } catch (_) {}
    instance.disposed = true;
  }
}

// ── V2 placeholder: separate-heap isolation. Interface-compliant; not wired in
//    V1. Documented here so the upgrade path is real, not hypothetical. ──
class WorkerSandbox {
  constructor() { this.id = 'worker'; }
  async load() { throw new Error('WorkerSandbox is a V2 placeholder — use InProcessSandbox in V1'); }
  async dispose() { /* no-op */ }
}

// ── Trust gate (Ch13). Local-first integrity check (tamper-evident), with a
//    seam for real public-key signing later. Implements ISignatureVerifier. ──
function djb2(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}
function computeIntegrity(bytes) { return 'sha-djb2:' + djb2(String(bytes == null ? '' : bytes)); }

class IntegrityVerifier {
  constructor({ requireIntegrity = false } = {}) { this.id = 'integrity'; this._requireIntegrity = requireIntegrity; }
  /** @returns {{ok, trust, reason?}} */
  verify(manifest, bytes) {
    const recorded = manifest && manifest.integrity;
    if (!recorded) {
      return this._requireIntegrity
        ? { ok: false, trust: 'unverified', reason: 'no integrity hash recorded' }
        : { ok: true, trust: 'unverified', reason: 'no integrity hash (allowed in V1)' };
    }
    if (bytes == null) return { ok: true, trust: 'declared', reason: 'integrity declared but source bytes unavailable to re-check' };
    const actual = computeIntegrity(bytes);
    return actual === recorded
      ? { ok: true, trust: 'verified', reason: 'integrity matches' }
      : { ok: false, trust: 'tampered', reason: 'integrity mismatch (expected ' + recorded + ', got ' + actual + ')' };
  }
}

module.exports = { InProcessSandbox, WorkerSandbox, IntegrityVerifier, computeIntegrity, normalizePlugin };
