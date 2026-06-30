// ════════════════════════════════════════════════════════════════════
// O-AI Browser — Authentication & Profiles
// Spec: Volume 8 Ch8 (cookies, sessions, OAuth flows, multi-profile storage;
// "credentials are never exposed to language models"). Stores opaque cookie/
// session blobs per profile; the model-facing view is ALWAYS redacted. Entering
// passwords/MFA stays the user's action (prohibited-action boundary).
// ════════════════════════════════════════════════════════════════════
'use strict';

const SECRET_KEY = /pass|pwd|token|secret|cookie|session|auth|cvv|otp|credential|bearer/i;
function redact(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = Array.isArray(obj) ? [] : {};
  for (const k of Object.keys(obj)) out[k] = SECRET_KEY.test(k) ? '«redacted»' : (obj[k] && typeof obj[k] === 'object' ? redact(obj[k]) : obj[k]);
  return out;
}

class BrowserAuth {
  constructor(backend = {}) { this._load = typeof backend.load === 'function' ? backend.load : null; this._save = typeof backend.save === 'function' ? backend.save : null; this._mem = {}; }
  _store() { if (!this._load) return this._mem; const db = this._load() || {}; if (!db.browserAuth) db.browserAuth = {}; return db.browserAuth; }
  _commit(s) { if (!this._save) { this._mem = s; return; } const db = this._load() || {}; db.browserAuth = s; this._save(db); }

  /** Save a profile's opaque cookie/session material (never the password). */
  saveProfile(name, data = {}) { const s = this._store(); s[name] = { name, cookies: data.cookies || [], session: data.session || null, oauth: data.oauth || null, savedAt: Date.now() }; this._commit(s); return { ok: true, name }; }
  /** Full profile — for the DRIVER only (applies cookies); never goes to the model. */
  getProfile(name) { return this._store()[name] || null; }
  removeProfile(name) { const s = this._store(); delete s[name]; this._commit(s); return this; }

  /** Model-facing listing — names + metadata ONLY, no credentials (Ch8). */
  list() { return Object.values(this._store()).map(p => ({ name: p.name, hasCookies: (p.cookies || []).length > 0, hasSession: !!p.session, savedAt: p.savedAt })); }
  /** Redacted view of a profile — safe to put in model context. */
  exposeToModel(name) { const p = this.getProfile(name); return p ? redact(p) : null; }
  hasProfile(name) { return !!this._store()[name]; }
}

module.exports = { BrowserAuth, redact };
