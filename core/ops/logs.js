// ════════════════════════════════════════════════════════════════════
// O-AI Operations — Structured Logger
// Spec: Volume 18 Ch11 + M18 sign-off (structured logging, exportable logs). Leveled,
// structured, SECRET-REDACTED, bounded ring buffer, queryable + exportable. Built
// into every service; never logs plaintext secrets (privacy/security).
// ════════════════════════════════════════════════════════════════════
'use strict';

const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };
const SECRET = /pass|pwd|token|secret|key|cvv|otp|auth|credential|bearer|cookie|session/i;
function redact(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = Array.isArray(obj) ? [] : {};
  for (const k of Object.keys(obj)) out[k] = SECRET.test(k) ? '«redacted»' : (obj[k] && typeof obj[k] === 'object' ? redact(obj[k]) : obj[k]);
  return out;
}

class StructuredLogger {
  constructor(cfg = {}) { this._limit = cfg.limit || 5000; this._min = LEVELS[cfg.minLevel] != null ? LEVELS[cfg.minLevel] : 0; this._buf = []; this._bus = cfg.bus || null; }
  setMinLevel(level) { if (LEVELS[level] != null) this._min = LEVELS[level]; return this; }

  log(level, msg, fields = {}) {
    const rank = LEVELS[level] != null ? LEVELS[level] : 1;
    if (rank < this._min) return null;
    const rec = { ts: Date.now(), level, msg: String(msg), fields: redact(fields) };
    this._buf.push(rec); if (this._buf.length > this._limit) this._buf.shift();
    if (this._bus) try { this._bus.emit('OpsLog', { level, msg: rec.msg }); } catch (_) {}
    return rec;
  }
  debug(m, f) { return this.log('debug', m, f); }
  info(m, f) { return this.log('info', m, f); }
  warn(m, f) { return this.log('warn', m, f); }
  error(m, f) { return this.log('error', m, f); }

  query(filter = {}) {
    let a = this._buf;
    if (filter.level) { const r = LEVELS[filter.level]; a = a.filter(x => LEVELS[x.level] >= r); }
    if (filter.since) a = a.filter(x => x.ts >= filter.since);
    if (filter.contains) { const c = String(filter.contains).toLowerCase(); a = a.filter(x => (x.msg + JSON.stringify(x.fields)).toLowerCase().includes(c)); }
    return a.slice(-(filter.limit || 200));
  }
  /** Exportable logs (Ch dev features). */
  export(format = 'json') {
    if (format === 'text') return this._buf.map(r => new Date(r.ts).toISOString() + ' [' + r.level.toUpperCase() + '] ' + r.msg + (Object.keys(r.fields).length ? ' ' + JSON.stringify(r.fields) : '')).join('\n');
    return JSON.stringify(this._buf);
  }
  count() { return this._buf.length; }
}

module.exports = { StructuredLogger, LEVELS };
