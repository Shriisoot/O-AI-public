// ════════════════════════════════════════════════════════════════════
// O-AI Operations — Release Manager (IReleaseManager) + Update Provider seam
// Spec: Volume 18 Ch7/Ch10 + M18 sign-off. Semver releases; channels Stable/Beta/
// Nightly; M11 feature-flag integration; an automatic rollback CHECKPOINT before
// every update; AUTO-RESTORE to the last-known-good if a post-update health check
// fails; integrity verification (signed manifest + checksum); delta-capable.
// Updater-independent: updates come from a pluggable IUpdateProvider (GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');
const { FeatureFlags, cmpSemver } = require('../sdk/versioning');
const { IUpdateProvider, assertImplements } = require('./interfaces');

const CHANNELS = ['stable', 'beta', 'nightly'];
function checksum(bytes) { return crypto.createHash('sha256').update(String(bytes == null ? '' : bytes)).digest('hex'); }

class ReleaseManager {
  /** @param {{ currentVersion, channel?, flags?, updateProvider, snapshot?, restore?, healthCheck?, audit?, bus? }} cfg */
  constructor(cfg = {}) {
    this._version = cfg.currentVersion || '0.0.0';
    this._channel = CHANNELS.includes(cfg.channel) ? cfg.channel : 'stable';
    this._flags = cfg.flags || new FeatureFlags();
    this._provider = cfg.updateProvider || null;
    if (this._provider) assertImplements(this._provider, IUpdateProvider, 'update provider');
    this._snapshot = typeof cfg.snapshot === 'function' ? cfg.snapshot : (() => ({ version: this._version }));
    this._restore = typeof cfg.restore === 'function' ? cfg.restore : (() => {});
    this._health = typeof cfg.healthCheck === 'function' ? cfg.healthCheck : (async () => ({ status: 'healthy' }));
    this._audit = cfg.audit || null; this._bus = cfg.bus || null;
    this._checkpoint = null; this._history = []; this._deploys = 0; this._rollbacks = 0;
  }

  currentVersion() { return this._version; }
  channel() { return this._channel; }
  setChannel(ch) { if (!CHANNELS.includes(ch)) throw new Error('unknown channel: ' + ch); this._channel = ch; return ch; }
  flags() { return this._flags; }
  /** Deterministic canary gate: is this install in the rollout cohort? */
  canary(percent, key) { const h = crypto.createHash('sha256').update(String(key || 'install')).digest(); return (h[0] % 100) < Math.max(0, Math.min(100, percent)); }

  _makeCheckpoint() { this._checkpoint = Object.assign({ version: this._version, at: Date.now() }, this._snapshot()); this._log('release:checkpoint', this._version, 'ok'); return this._checkpoint; }

  /**
   * Run the update lifecycle: checkpoint → check → download → verify → apply →
   * health check → (auto-rollback on failure). @returns {{ ok, version?, rolledBack? }}
   */
  async update(opts = {}) {
    if (!this._provider) return { ok: false, error: 'no update provider' };
    const check = await this._provider.check(this._channel);
    if (!check || !check.available) return { ok: true, upToDate: true, version: this._version };
    if (cmpSemver(check.version, this._version) <= 0 && !opts.force) return { ok: true, upToDate: true, version: this._version };

    this._makeCheckpoint(); // rollback checkpoint BEFORE the update (Ch7)
    const dl = await this._provider.download(check.version);
    const bytes = dl && dl.bytes;
    // integrity: signed-manifest verify + checksum match (M18 req)
    const v = this._provider.verify(bytes, check.manifest);
    const sumOk = !check.checksum || checksum(bytes) === check.checksum;
    if (!v || v.ok === false || !sumOk) { this._log('release:verify', check.version, 'error', { reason: v && v.reason || 'checksum mismatch' }); return { ok: false, error: 'update integrity check failed' }; }

    const from = this._version; this._version = check.version; this._deploys++;
    this._history.push({ kind: 'update', from, to: check.version, at: Date.now() });
    this._log('release:apply', check.version, 'ok', { from, delta: !!check.delta });

    // post-update health check → auto-restore on failure (Ch7)
    let health; try { health = await this._health(); } catch (e) { health = { status: 'unhealthy', detail: e.message }; }
    if (!health || health.status === 'unhealthy') {
      this._rollbackTo(this._checkpoint, 'failed-health-check'); this._rollbacks++;
      this._history.push({ kind: 'auto-rollback', from: check.version, to: from, at: Date.now(), reason: 'health-check' });
      this._log('release:auto-rollback', from, 'ok', { fromBad: check.version });
      return { ok: false, rolledBack: true, restoredVersion: from, reason: 'post-update health check failed' };
    }
    this._emit('ReleaseUpdated', { version: check.version, from });
    return { ok: true, version: check.version, fromVersion: from };
  }

  /** Emergency rollback to the last checkpoint. */
  rollback() {
    if (!this._checkpoint) return { ok: false, error: 'no checkpoint' };
    const bad = this._version; this._rollbackTo(this._checkpoint, 'manual'); this._rollbacks++;
    this._history.push({ kind: 'rollback', from: bad, to: this._checkpoint.version, at: Date.now() });
    this._log('release:rollback', this._checkpoint.version, 'ok', { from: bad });
    return { ok: true, restoredVersion: this._checkpoint.version };
  }
  _rollbackTo(cp, reason) { try { this._restore(cp, { reason }); } catch (_) {} this._version = cp.version; this._emit('ReleaseRolledBack', { version: cp.version, reason }); }

  history() { return this._history.slice(); }
  metrics() { const total = this._deploys + this._rollbacks; return { version: this._version, channel: this._channel, deploys: this._deploys, rollbacks: this._rollbacks, deploySuccessRate: this._deploys ? +(((this._deploys - this._rollbacks) / this._deploys)).toFixed(3) : 1, rollbackFrequency: total ? +(this._rollbacks / total).toFixed(3) : 0 }; }

  _emit(ev, p) { if (this._bus) try { this._bus.emit(ev, p); } catch (_) {} }
  _log(action, target, status, meta) { if (this._audit && this._audit.append) try { this._audit.append({ actor: 'ops', action, target: String(target), status, meta }); } catch (_) {} }
}

// Deterministic update provider for tests.
class MockUpdateProvider {
  constructor(opts = {}) { this.id = 'mock-update'; this._next = opts; }
  async check() { return { available: !!this._next.available, version: this._next.version, manifest: this._next.manifest || { signed: true }, checksum: this._next.checksum, delta: !!this._next.delta }; }
  async download(version) { return { bytes: this._next.bytes != null ? this._next.bytes : ('UPDATE-' + version) }; }
  verify(bytes, manifest) { if (this._next.failVerify) return { ok: false, reason: 'bad signature' }; return { ok: !!(manifest && manifest.signed) }; }
}

module.exports = { ReleaseManager, MockUpdateProvider, CHANNELS, checksum };
