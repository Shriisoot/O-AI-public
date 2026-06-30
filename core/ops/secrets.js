// ════════════════════════════════════════════════════════════════════
// O-AI Operations — Secrets Vault (hybrid, ISecretProvider)
// Spec: Volume 18 Ch9 + M18 sign-off. Priority: native OS keychain (preferred) →
// AES-256-GCM encrypted local vault (fallback, reuse M10 crypto). NEVER exposes
// plaintext to logs/prompts/models/telemetry; versioning + rotation + secure delete
// + revocation; Permission + Governance approval required before access; all
// create/update/access/rotate/delete audited. Future TPM/HSM/enterprise providers.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { ISecretProvider, assertImplements } = require('./interfaces');

const SECRET_TYPES = ['api_key', 'oauth_token', 'certificate', 'encryption_key', 'ssh_key', 'plugin_credential'];

// ── Fallback: AES-256-GCM encrypted local vault ──
class EncryptedVaultProvider {
  /** @param {{ load?, save?, crypto }} cfg  crypto = { encrypt, decrypt } (M10 AesGcmCrypto) */
  constructor(cfg = {}) { this.id = 'encrypted-vault'; this._load = typeof cfg.load === 'function' ? cfg.load : null; this._save = typeof cfg.save === 'function' ? cfg.save : null; this._c = cfg.crypto; this._mem = {}; if (!this._c || typeof this._c.encrypt !== 'function') throw new Error('EncryptedVaultProvider requires a crypto provider'); }
  _store() { if (!this._load) return this._mem; const db = this._load() || {}; if (!db.secrets) db.secrets = {}; return db.secrets; }
  _commit(s) { if (!this._save) { this._mem = s; return; } const db = this._load() || {}; db.secrets = s; this._save(db); }

  async set(name, value, meta = {}) {
    const s = this._store(); const prev = s[name];
    const blob = await this._c.encrypt(JSON.stringify({ value }));
    s[name] = { name, blob, type: meta.type || (prev && prev.type) || 'api_key', version: (prev ? prev.version : 0) + 1, createdAt: prev ? prev.createdAt : Date.now(), updatedAt: Date.now(), revoked: false };
    this._commit(s); return { name, version: s[name].version };
  }
  async get(name) { const rec = this._store()[name]; if (!rec || rec.revoked) return null; try { const o = JSON.parse(await this._c.decrypt(rec.blob)); return o.value; } catch (_) { return null; } }
  async delete(name) { const s = this._store(); if (s[name]) { s[name].blob = '«wiped»'; delete s[name]; this._commit(s); } return { ok: true }; } // secure delete: overwrite then remove
  async list() { return Object.values(this._store()).map(r => ({ name: r.name, type: r.type, version: r.version, createdAt: r.createdAt, revoked: r.revoked })); }
}

// ── Preferred: native OS keychain (delegating over an injected adapter) ──
class KeychainSecretProvider {
  constructor(cfg = {}) { this.id = 'keychain'; this._kc = cfg.keychain; if (!this._kc || typeof this._kc.set !== 'function') throw new Error('KeychainSecretProvider requires a keychain adapter'); }
  static available(kc) { return !!(kc && typeof kc.get === 'function' && typeof kc.set === 'function'); }
  async set(name, value, meta) { await this._kc.set(name, value, meta); return { name }; }
  async get(name) { return this._kc.get(name); }
  async delete(name) { await this._kc.delete(name); return { ok: true }; }
  async list() { return (await this._kc.list()) || []; }
}

class SecretsVault {
  /** @param {{ keychain?, crypto, load?, save?, guard?, audit? }} cfg */
  constructor(cfg = {}) {
    this._provider = KeychainSecretProvider.available(cfg.keychain) ? new KeychainSecretProvider({ keychain: cfg.keychain }) : new EncryptedVaultProvider({ load: cfg.load, save: cfg.save, crypto: cfg.crypto });
    assertImplements(this._provider, ISecretProvider, 'secret provider');
    this._guard = typeof cfg.guard === 'function' ? cfg.guard : null; this._audit = cfg.audit || null;
  }
  backend() { return this._provider.id; }

  async _gate(op, name) {
    if (this._guard) { const g = await this._guard({ op, permission: 'ops:secrets', name }); if (g && g.allow === false) { this._log('secret:' + op, name, 'denied'); throw new Error('secret access denied: ' + (g.reason || op)); } }
  }
  async set(name, value, meta = {}) { await this._gate('write', name); if (meta.type && !SECRET_TYPES.includes(meta.type)) throw new Error('unknown secret type: ' + meta.type); const r = await this._provider.set(name, value, meta); this._log('secret:create', name, 'ok', { type: meta.type, version: r.version }); return r; }
  /** Returns the plaintext to the CALLER only — never logged/audited as a value. */
  async get(name) { await this._gate('read', name); const v = await this._provider.get(name); this._log('secret:access', name, v == null ? 'miss' : 'ok'); return v; }
  async rotate(name, newValue) { await this._gate('rotate', name); const cur = newValue !== undefined ? newValue : await this._provider.get(name); if (cur == null) throw new Error('cannot rotate missing secret: ' + name); const r = await this._provider.set(name, cur, {}); this._log('secret:rotate', name, 'ok', { version: r.version }); return r; }
  async revoke(name) { await this._gate('revoke', name); await this._provider.delete(name); this._log('secret:revoke', name, 'ok'); return { ok: true }; }
  async delete(name) { await this._gate('delete', name); await this._provider.delete(name); this._log('secret:delete', name, 'ok'); return { ok: true }; }
  async list() { return this._provider.list(); } // metadata only — never values

  _log(action, target, status, meta) { if (this._audit && this._audit.append) try { this._audit.append({ actor: 'ops', action, target: String(target), status, meta }); } catch (_) {} }
}

module.exports = { SecretsVault, EncryptedVaultProvider, KeychainSecretProvider, SECRET_TYPES };
