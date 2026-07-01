// ════════════════════════════════════════════════════════════════════
// O-AI QA — Release Validator
// Spec: Volume 19 Ch18 (functional / security / performance / compatibility /
// documentation verification; every release must satisfy predefined quality gates).
// Registers verifications per kind; validate() aggregates. Feeds the M18 release
// health check so a bad release auto-rolls-back.
// ════════════════════════════════════════════════════════════════════
'use strict';

const KINDS = ['functional', 'security', 'performance', 'compatibility', 'documentation'];

class ReleaseValidator {
  constructor(cfg = {}) { this._checks = []; this._gates = cfg.gates || null; this._audit = cfg.audit || null; }
  /** @param kind one of KINDS @param fn (ctx)→{ok, detail} (sync/async) */
  register(kind, name, fn) { if (!KINDS.includes(kind)) throw new Error('invalid verification kind: ' + kind); if (typeof fn !== 'function') throw new TypeError('verification fn required'); this._checks.push({ kind, name, fn }); return this; }

  async validate(ctx = {}) {
    const verifications = [];
    for (const c of this._checks) { let r; try { r = await c.fn(ctx); } catch (e) { r = { ok: false, detail: e.message }; } verifications.push({ kind: c.kind, name: c.name, ok: r && r.ok !== false, detail: (r && r.detail) || '' }); }
    // fold in the quality-gates verdict if a gates engine is attached
    let gates = null; if (this._gates) { gates = this._gates.evaluate(ctx); }
    const failed = verifications.filter(v => !v.ok).map(v => v.kind + ':' + v.name);
    const ok = failed.length === 0 && (!gates || gates.passed);
    const status = ok ? 'validated' : 'blocked';
    if (this._audit && this._audit.append) try { this._audit.append({ actor: 'qa', action: 'qa:release-validate', target: ctx.version || 'release', status: ok ? 'ok' : 'error', meta: { failed, gatesFailed: gates ? gates.failed : [] } }); } catch (_) {}
    return { ok, status, verifications, gates, failed };
  }
  kinds() { return KINDS.slice(); }
}

module.exports = { ReleaseValidator, KINDS };
