// ════════════════════════════════════════════════════════════════════
// O-AI Plugins — Plugin Manager (lifecycle authority)
// Spec: Volume 14 Ch2/Ch4/Ch13. Owns the lifecycle Install→Validate→Load→Enable
// →Disable→Update→Uninstall (Ch4), each an audited, EventBus-published transition.
// Validates the manifest + verifies trust BEFORE any code runs (Ch13). Depends
// only on abstractions: ISandbox, ISignatureVerifier, a hostFactory, the registry
// (DIP) — so isolation/trust are swappable without touching this file.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { parseManifest, validateManifest, KNOWN_PERMISSIONS } = require('./manifest');
const { computeIntegrity } = require('./sandbox');

class PluginManager {
  /**
   * @param {{registry, sandbox, verifier, bus?, audit?, hostFactory, apiVersion?,
   *          allowedPermissions?, limits?}} cfg
   *   hostFactory(pluginId, grantedPermissions) → PluginHost (DI to live seams).
   */
  constructor(cfg = {}) {
    if (!cfg.registry) throw new Error('PluginManager requires a registry');
    if (!cfg.sandbox) throw new Error('PluginManager requires a sandbox (ISandbox)');
    if (typeof cfg.hostFactory !== 'function') throw new Error('PluginManager requires a hostFactory');
    this._registry = cfg.registry;
    this._sandbox = cfg.sandbox;
    this._verifier = cfg.verifier || null;
    this._bus = cfg.bus || null;
    this._audit = cfg.audit || null;
    this._hostFactory = cfg.hostFactory;
    this.apiVersion = cfg.apiVersion || '1.0.0';
    this._allowed = cfg.allowedPermissions || KNOWN_PERMISSIONS.slice();
    this._limits = cfg.limits || {};
    this._modules = new Map(); // id -> { module, bytes }
  }

  // ── Install → Validate (Ch3/Ch4/Ch13). Lands as 'installed' (disabled). ──
  install(input = {}, opts = {}) {
    const manifest = parseManifest(input.manifest);
    // record integrity at install if source bytes are provided and none declared.
    if (input.bytes != null && !manifest.integrity) manifest.integrity = computeIntegrity(input.bytes);

    const v = validateManifest(manifest, { hostApiVersion: this.apiVersion, allowedPermissions: this._allowed });
    if (!v.ok) { this._fail('install', manifest.id || '?', v.errors.join('; ')); throw new Error('manifest invalid: ' + v.errors.join('; ')); }

    if (this._verifier) {
      const t = this._verifier.verify(manifest, input.bytes);
      if (!t.ok) { this._fail('install', manifest.id, 'trust: ' + t.reason); throw new Error('trust check failed: ' + t.reason); }
      manifest._trust = t.trust;
    }

    // Least privilege: grant ⊆ requested. Default grant = requested (user installed it).
    const requested = manifest.permissions || [];
    const grant = (opts.grant || requested).filter(p => requested.includes(p));

    const record = this._registry.add({ id: manifest.id, manifest, trust: manifest._trust || 'unverified', integrity: manifest.integrity, grantedPermissions: grant });
    this._modules.set(manifest.id, { module: input.module, bytes: input.bytes });
    this._event('install', manifest.id, { version: manifest.version, trust: record.trust, permissions: grant });
    return { ok: true, id: manifest.id, state: record.state, trust: record.trust, grantedPermissions: grant };
  }

  // ── Load + Enable (Ch4). Wires contributions via the sandbox + host. ──
  async enable(id) {
    const r = this._registry.get(id);
    if (!r) throw new Error('unknown plugin: ' + id);
    if (r.state === 'enabled') return { ok: true, id, state: 'enabled' };
    const mod = this._modules.get(id);
    if (!mod || mod.module == null) throw new Error('plugin has no loadable module: ' + id);

    // Re-verify integrity at load time (tamper-evident, Ch13).
    if (this._verifier) {
      const t = this._verifier.verify(r.manifest, mod.bytes);
      if (!t.ok) { this._registry.setState(id, 'error'); this._fail('enable', id, 'trust: ' + t.reason); throw new Error('trust check failed at load: ' + t.reason); }
    }

    const host = this._hostFactory(id, r.grantedPermissions);
    try {
      const instance = await this._sandbox.load(mod.module, host, this._limits);
      // optional initialize() hook (Ch11)
      if (instance._plugin && typeof instance._plugin.initialize === 'function') await instance.call('initialize');
      r.host = host; r.instance = instance;
      this._registry.setState(id, 'enabled');
      this._event('enable', id, { contributions: host.contributions() });
      return { ok: true, id, state: 'enabled', contributions: host.contributions() };
    } catch (e) {
      try { host.dispose(); } catch (_) {}
      this._registry.setState(id, 'error');
      this._registry.record(id, { ok: false, error: e.message });
      this._fail('enable', id, e.message);
      return { ok: false, id, state: 'error', error: e.message };
    }
  }

  // ── Disable (Ch4 hot-unload). Reverses all registrations + subscriptions. ──
  async disable(id) {
    const r = this._registry.get(id);
    if (!r) throw new Error('unknown plugin: ' + id);
    if (r.state !== 'enabled') return { ok: true, id, state: r.state };
    try { if (r.host) r.host.dispose(); } catch (_) {}
    try { if (r.instance) await this._sandbox.dispose(r.instance); } catch (_) {}
    r.host = null; r.instance = null;
    this._registry.setState(id, 'disabled');
    this._event('disable', id, {});
    return { ok: true, id, state: 'disabled' };
  }

  // ── Update (Ch4): disable → swap + re-validate → enable. ──
  async update(id, input = {}, opts = {}) {
    const r = this._registry.get(id);
    if (!r) throw new Error('unknown plugin: ' + id);
    const wasEnabled = r.state === 'enabled';
    await this.disable(id);
    const manifest = parseManifest(input.manifest);
    if (input.bytes != null && !manifest.integrity) manifest.integrity = computeIntegrity(input.bytes);
    if (manifest.id !== id) throw new Error('update id mismatch: ' + manifest.id + ' != ' + id);
    const v = validateManifest(manifest, { hostApiVersion: this.apiVersion, allowedPermissions: this._allowed });
    if (!v.ok) throw new Error('update manifest invalid: ' + v.errors.join('; '));
    if (this._verifier) { const t = this._verifier.verify(manifest, input.bytes); if (!t.ok) throw new Error('update trust failed: ' + t.reason); manifest._trust = t.trust; }
    r.manifest = manifest; r.trust = manifest._trust || r.trust; r.integrity = manifest.integrity;
    const requested = manifest.permissions || [];
    r.grantedPermissions = (opts.grant || r.grantedPermissions).filter(p => requested.includes(p));
    this._modules.set(id, { module: input.module, bytes: input.bytes });
    this._event('update', id, { version: manifest.version });
    if (wasEnabled) return this.enable(id);
    return { ok: true, id, state: r.state, version: manifest.version };
  }

  // ── Uninstall (Ch4). ──
  async uninstall(id) {
    const r = this._registry.get(id);
    if (!r) return { ok: true, id, removed: false };
    await this.disable(id);
    this._registry.remove(id);
    this._modules.delete(id);
    this._event('uninstall', id, {});
    return { ok: true, id, removed: true };
  }

  list() { return this._registry.list(); }
  discover(capability, opts) { return this._registry.discover(capability, opts); }

  // ── telemetry/audit (Ch15) ──
  _event(phase, id, detail) {
    if (this._bus) try { this._bus.emit('PluginLifecycle', Object.assign({ plugin: id, phase }, detail)); } catch (_) {}
    if (this._audit && typeof this._audit.append === 'function') try { this._audit.append({ actor: 'plugin-manager', action: 'plugin:' + phase, target: id, status: 'ok', meta: detail }); } catch (_) {}
  }
  _fail(phase, id, reason) {
    if (this._bus) try { this._bus.emit('ErrorRaised', { source: 'plugin:' + phase, plugin: id, error: reason }); } catch (_) {}
    if (this._audit && typeof this._audit.append === 'function') try { this._audit.append({ actor: 'plugin-manager', action: 'plugin:' + phase, target: id, status: 'error', meta: { reason } }); } catch (_) {}
  }
}

module.exports = { PluginManager };
