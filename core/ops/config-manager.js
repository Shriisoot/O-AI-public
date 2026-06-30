// ════════════════════════════════════════════════════════════════════
// O-AI Operations — Configuration Manager
// Spec: Volume 18 Ch3/Ch4 + M18 sign-off (env profiles dev/test/staging/prod;
// versioned + auditable; schema validation; rollback; environment overrides; drift
// detection). Reuses the M11 schema validator. Persists via {load, save}.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { validate } = require('../sdk/schema');

const ENVIRONMENTS = ['development', 'testing', 'staging', 'production'];

class ConfigManager {
  /** @param {{load?, save?, schema?, env?, base?}} cfg */
  constructor(cfg = {}) {
    this._load = typeof cfg.load === 'function' ? cfg.load : null; this._save = typeof cfg.save === 'function' ? cfg.save : null;
    this._schema = cfg.schema || null; this._audit = cfg.audit || null;
    this._mem = { env: cfg.env || 'development', base: cfg.base || {}, overrides: {}, versions: [] };
    if (this._load) { const s = this._state(); if (cfg.base && !Object.keys(s.base).length) { s.base = cfg.base; this._commit(s); } if (cfg.env) { s.env = cfg.env; this._commit(s); } }
  }
  _state() { if (!this._load) return this._mem; const db = this._load() || {}; if (!db.opsConfig) db.opsConfig = { env: 'development', base: {}, overrides: {}, versions: [] }; return db.opsConfig; }
  _commit(s) { if (!this._save) { this._mem = s; return; } const db = this._load() || {}; db.opsConfig = s; this._save(db); }

  env() { return this._state().env; }
  setEnv(env) { if (!ENVIRONMENTS.includes(env)) throw new Error('unknown environment: ' + env); const s = this._state(); s.env = env; this._commit(s); this._log('config:env', env, 'ok'); return env; }

  /** Resolve: env override > base. */
  get(key, env) { const s = this._state(); const e = env || s.env; const ov = (s.overrides[e] || {}); return key in ov ? ov[key] : s.base[key]; }
  all(env) { const s = this._state(); const e = env || s.env; return Object.assign({}, s.base, s.overrides[e] || {}); }

  /** Validate (if schema), version, then set. */
  set(key, value, opts = {}) {
    const s = this._state();
    if (this._schema && this._schema.properties && this._schema.properties[key]) { const v = validate(value, this._schema.properties[key]); if (!v.ok) throw new Error('config validation failed for "' + key + '": ' + v.errors.join('; ')); }
    s.versions.push({ at: Date.now(), env: opts.env || null, base: JSON.parse(JSON.stringify(s.base)), overrides: JSON.parse(JSON.stringify(s.overrides)) });
    if (s.versions.length > 50) s.versions.shift();
    if (opts.env) { (s.overrides[opts.env] = s.overrides[opts.env] || {})[key] = value; } else { s.base[key] = value; }
    this._commit(s); this._log('config:set', key, 'ok', { env: opts.env || 'base' });
    return value;
  }
  validateAll(config) { if (!this._schema) return { ok: true }; return validate(config, this._schema); }

  /** Roll back to a prior version (Ch4). */
  rollback(steps = 1) {
    const s = this._state();
    if (!s.versions.length) return { ok: false, error: 'no versions' };
    const idx = Math.max(0, s.versions.length - steps);
    const v = s.versions[idx]; s.base = JSON.parse(JSON.stringify(v.base)); s.overrides = JSON.parse(JSON.stringify(v.overrides));
    s.versions = s.versions.slice(0, idx); this._commit(s); this._log('config:rollback', 'v' + idx, 'ok');
    return { ok: true, restoredTo: idx };
  }
  versions() { return this._state().versions.map((v, i) => ({ index: i, at: v.at, env: v.env })); }

  /** Drift: keys whose current value differs from an expected baseline (Ch10). */
  drift(expected = {}, env) { const cur = this.all(env); const drifted = []; for (const k of Object.keys(expected)) if (JSON.stringify(cur[k]) !== JSON.stringify(expected[k])) drifted.push({ key: k, expected: expected[k], actual: cur[k] }); return { drifted, count: drifted.length }; }

  export() { const s = this._state(); return { env: s.env, base: s.base, overrides: s.overrides }; }
  _log(action, target, status, meta) { if (this._audit && this._audit.append) try { this._audit.append({ actor: 'ops', action, target: String(target), status, meta }); } catch (_) {} }
}

module.exports = { ConfigManager, ENVIRONMENTS };
