// ════════════════════════════════════════════════════════════════════
// O-AI Governance — Consent & Privacy Framework
// Spec: Volume 16 Ch14 (data minimization, purpose limitation, user consent,
// configurable retention, right to delete; applies across all subsystems). V1:
// SENSITIVE purposes require consent (default-deny without it); non-sensitive
// proceeds. Per-category retention + right-to-delete. Persists via {load, save}.
// ════════════════════════════════════════════════════════════════════
'use strict';

// Purposes that touch sensitive data → require explicit consent (Ch9/Ch14).
const SENSITIVE_PURPOSES = ['voice-profile', 'background-listening', 'screen-capture', 'camera', 'browser-history', 'cloud-sync', 'location'];

class ConsentManager {
  /** @param {{load?, save?, sensitive?:string[]}} backend */
  constructor(backend = {}) {
    this._load = typeof backend.load === 'function' ? backend.load : null;
    this._save = typeof backend.save === 'function' ? backend.save : null;
    this._sensitive = new Set(backend.sensitive || SENSITIVE_PURPOSES);
    this._mem = { consents: {}, retention: {}, data: {} };
  }
  _state() { if (!this._load) return this._mem; const db = this._load() || {}; if (!db.privacy) db.privacy = { consents: {}, retention: {}, data: {} }; return db.privacy; }
  _commit(p) { if (!this._save) { this._mem = p; return; } const db = this._load() || {}; db.privacy = p; this._save(db); }

  isSensitive(purpose) { return this._sensitive.has(purpose); }

  grant(purpose, opts = {}) { const s = this._state(); s.consents[purpose] = { purpose, grantedAt: Date.now(), expiresAt: opts.ttlMs ? Date.now() + opts.ttlMs : null }; this._commit(s); return s.consents[purpose]; }
  revoke(purpose) { const s = this._state(); delete s.consents[purpose]; this._commit(s); return this; }
  has(purpose) { const c = this._state().consents[purpose]; return !!(c && (!c.expiresAt || Date.now() < c.expiresAt)); }

  /** Gate sensitive-data use. @returns {{ allowed, reason, requiresConsent }} */
  check(purpose) {
    if (!this.isSensitive(purpose)) return { allowed: true, requiresConsent: false };
    if (this.has(purpose)) return { allowed: true, requiresConsent: true };
    return { allowed: false, requiresConsent: true, reason: 'consent required for sensitive purpose: ' + purpose };
  }

  // ── retention + right-to-delete (Ch14) ──
  setRetention(category, ttlMs) { const s = this._state(); s.retention[category] = ttlMs; this._commit(s); return this; }
  record(category, ref) { const s = this._state(); (s.data[category] = s.data[category] || []).push({ ref, ts: Date.now() }); this._commit(s); return this; }
  /** Right to delete — remove all records for a category. @returns count removed. */
  forget(category) { const s = this._state(); const n = (s.data[category] || []).length; delete s.data[category]; this._commit(s); return n; }
  /** Enforce per-category retention TTLs; returns total expired records removed. */
  enforceRetention(now = Date.now()) { const s = this._state(); let removed = 0; for (const cat of Object.keys(s.data)) { const ttl = s.retention[cat]; if (!ttl) continue; const before = s.data[cat].length; s.data[cat] = s.data[cat].filter(r => now - r.ts < ttl); removed += before - s.data[cat].length; } if (removed) this._commit(s); return removed; }

  /** Data minimization: keep only declared categories. */
  minimize(obj, allowed) { const set = new Set(allowed || []); const out = {}; for (const k of Object.keys(obj || {})) if (set.has(k)) out[k] = obj[k]; return out; }

  consents() { return Object.values(this._state().consents); }
}

module.exports = { ConsentManager, SENSITIVE_PURPOSES };
