// ════════════════════════════════════════════════════════════════════
// O-AI Core — Audit Log
// Spec: Volume 16 Ch12 (Audit & Compliance — "immutable and searchable"),
// Volume 7 Ch14 (Audit Logging), MEP Part 15 (zero-trust observability).
//
// Single responsibility: append-only, tamper-EVIDENT record of privileged
// actions. Each entry chains to the previous via a lightweight hash (local-first,
// no crypto deps — integrity check, not cryptographic signing). Secrets redacted.
// Persists via an injected store adapter. Dual-loadable.
// ════════════════════════════════════════════════════════════════════
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.OAIAudit = api;
  else if (typeof globalThis !== 'undefined') globalThis.OAIAudit = api;
})(this, function () {
  'use strict';

  // djb2 string hash → hex. Lightweight integrity chain (not cryptographic).
  function _hash(str) {
    let h = 5381;
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
    return h.toString(16).padStart(8, '0');
  }
  function _redact(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    const out = Array.isArray(obj) ? [] : {};
    for (const k of Object.keys(obj)) {
      out[k] = /pass|pwd|token|secret|key|cvv|otp|auth|credential/i.test(k) ? '«redacted»'
        : (obj[k] && typeof obj[k] === 'object' ? _redact(obj[k]) : obj[k]);
    }
    return out;
  }

  class AuditLog {
    /** @param {{load?:Function, save?:Function, limit?:number}} [backend] */
    constructor(backend = {}) {
      this._load = typeof backend.load === 'function' ? backend.load : null;
      this._save = typeof backend.save === 'function' ? backend.save : null;
      this._limit = backend.limit || 2000;
      this._mem = [];
      this._seq = 0;
    }
    _read() {
      if (!this._load) return this._mem;
      const db = this._load() || {};
      return Array.isArray(db.auditLog) ? db.auditLog : [];
    }
    _write(arr) {
      if (!this._save) { this._mem = arr; return; }
      const db = this._load() || {}; db.auditLog = arr; this._save(db);
    }

    /** Append a record. Returns the stored entry (with id, ts, hash). */
    append(entry = {}) {
      const arr = this._read();
      const prev = arr.length ? arr[arr.length - 1] : null;
      const rec = {
        id: (Date.now().toString(36)) + '-' + (this._seq++).toString(36),
        ts: Date.now(),
        actor: entry.actor || 'system',
        action: entry.action || 'unknown',
        target: entry.target || '',
        status: entry.status || 'ok',
        meta: _redact(entry.meta || {}),
        prevHash: prev ? prev.hash : '0',
      };
      rec.hash = _hash(rec.prevHash + '|' + rec.id + '|' + rec.action + '|' + rec.target + '|' + rec.status + '|' + JSON.stringify(rec.meta) + '|' + rec.ts);
      arr.push(rec);
      while (arr.length > this._limit) arr.shift();
      this._write(arr);
      return rec;
    }

    all() { return this._read().slice(); }
    recent(n) { const a = this._read(); return a.slice(Math.max(0, a.length - (n || 50))); }

    /** Search by actor/action/target/status substring or time range. */
    search(filter = {}) {
      let a = this._read();
      if (filter.actor) a = a.filter(r => r.actor === filter.actor);
      if (filter.action) a = a.filter(r => (r.action || '').includes(filter.action));
      if (filter.status) a = a.filter(r => r.status === filter.status);
      if (filter.since) a = a.filter(r => r.ts >= filter.since);
      if (filter.contains) a = a.filter(r => JSON.stringify(r).toLowerCase().includes(String(filter.contains).toLowerCase()));
      return a.slice(0, filter.limit || 200);
    }

    /**
     * Verify the hash chain end-to-end. Detects tampering / deletion within the
     * retained window (entries before the retained window are not re-derivable).
     * @returns {{ok:boolean, brokenAt?:number}}
     */
    verify() {
      const a = this._read();
      for (let i = 0; i < a.length; i++) {
        const r = a[i];
        const expectedPrev = i === 0 ? a[0].prevHash : a[i - 1].hash;
        if (r.prevHash !== expectedPrev) return { ok: false, brokenAt: i, reason: 'prevHash mismatch' };
        const h = _hash(r.prevHash + '|' + r.id + '|' + r.action + '|' + r.target + '|' + r.status + '|' + JSON.stringify(r.meta) + '|' + r.ts);
        if (h !== r.hash) return { ok: false, brokenAt: i, reason: 'content hash mismatch' };
      }
      return { ok: true, count: a.length };
    }
  }

  return { AuditLog };
});
