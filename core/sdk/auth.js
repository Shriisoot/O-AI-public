// ════════════════════════════════════════════════════════════════════
// O-AI Developer SDK — Authentication (local API keys)
// Spec: Volume 17 Ch9 (API Keys, "credentials are securely stored"), Ch6 (keys +
// tokens). V1 = app-issued local API keys with SCOPES, HASHED at rest (never
// plaintext), revocable. Implements IAuthProvider so OAuth/device-auth (Ch9) drop
// in later without touching the registry. Persists via an injected {load, save}.
// ════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');

function sha256(s) { return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex'); }

class ApiKeyAuth {
  /** @param {{load?:Function, save?:Function}} backend  persists store.apiKeys */
  constructor(backend = {}) {
    this.id = 'api-key';
    this._load = typeof backend.load === 'function' ? backend.load : null;
    this._save = typeof backend.save === 'function' ? backend.save : null;
    this._mem = [];
  }
  _read() { if (!this._load) return this._mem; const db = this._load() || {}; return Array.isArray(db.apiKeys) ? db.apiKeys : []; }
  _write(arr) { if (!this._save) { this._mem = arr; return; } const db = this._load() || {}; db.apiKeys = arr; this._save(db); }

  /**
   * Issue a key. The plaintext key is returned ONCE (shown to the user) and is
   * NEVER persisted — only its hash. @returns {{ id, key, scopes, label }}
   */
  issue({ scopes = [], label = '' } = {}) {
    const id = 'key_' + crypto.randomBytes(6).toString('hex');
    const secret = crypto.randomBytes(24).toString('base64url');
    const key = id + '.' + secret;                  // presented as the bearer token
    const arr = this._read();
    arr.push({ id, hash: sha256(key), scopes: scopes.slice(), label, createdAt: Date.now(), revoked: false });
    this._write(arr);
    return { id, key, scopes: scopes.slice(), label };  // key shown once
  }

  /** IAuthProvider — turn a presented key into a principal + scopes. */
  authenticate(credential) {
    if (!credential) return { ok: false, reason: 'no credential' };
    const presented = String(credential).replace(/^Bearer\s+/i, '').trim();
    const h = sha256(presented);
    const rec = this._read().find(k => k.hash === h);
    if (!rec) return { ok: false, reason: 'unknown key' };
    if (rec.revoked) return { ok: false, reason: 'key revoked' };
    return { ok: true, principal: { id: rec.id, label: rec.label }, scopes: rec.scopes.slice() };
  }

  revoke(id) { const arr = this._read(); const rec = arr.find(k => k.id === id); if (rec) { rec.revoked = true; rec.revokedAt = Date.now(); this._write(arr); } return !!rec; }
  /** Public listing — never exposes hashes. */
  list() { return this._read().map(k => ({ id: k.id, scopes: k.scopes, label: k.label, createdAt: k.createdAt, revoked: k.revoked })); }
}

module.exports = { ApiKeyAuth, sha256 };
