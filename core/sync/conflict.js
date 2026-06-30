// ════════════════════════════════════════════════════════════════════
// O-AI Cloud Sync — Conflict resolution (version vectors + strategies)
// Spec: Volume 15 Ch7. Per-record version vectors detect TRUE concurrency
// (neither side dominates); a pluggable IConflictStrategy then decides. Default
// = last-write-wins. Conflicts are never silently dropped — the resolution +
// losing value are reported so the engine can audit them (mirrors M8 consensus).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IConflictStrategy, assertImplements } = require('./interfaces');

// ── Version vectors: { deviceId: counter } ──
function vvBump(vv, deviceId) { const out = Object.assign({}, vv); out[deviceId] = (out[deviceId] || 0) + 1; return out; }
function vvMerge(a, b) { const out = Object.assign({}, a || {}); for (const k of Object.keys(b || {})) out[k] = Math.max(out[k] || 0, b[k]); return out; }
/** 'eq' | 'dominates' (a≥b, a≠b) | 'dominated' (b≥a, a≠b) | 'concurrent'. */
function vvCompare(a, b) {
  a = a || {}; b = b || {};
  let aGreater = false, bGreater = false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const av = a[k] || 0, bv = b[k] || 0;
    if (av > bv) aGreater = true; else if (bv > av) bGreater = true;
  }
  if (aGreater && bGreater) return 'concurrent';
  if (aGreater) return 'dominates';
  if (bGreater) return 'dominated';
  return 'eq';
}

// ── Strategies (entries are { value, vv, ts, deviceId, deleted? }) ──
const LastWriteWins = {
  id: 'last-write-wins',
  resolve(local, remote) {
    // tie broken deterministically by deviceId so all devices converge identically
    const lt = local.ts || 0, rt = remote.ts || 0;
    const pick = lt > rt ? local : rt > lt ? remote : ((local.deviceId || '') >= (remote.deviceId || '') ? local : remote);
    return { chosen: pick, rationale: 'last-write-wins (ts ' + lt + ' vs ' + rt + ')' };
  },
};

// Field-level merge for plain-object values; falls back to LWW otherwise.
const MergeFields = {
  id: 'merge',
  resolve(local, remote) {
    const lv = local.value, rv = remote.value;
    if (lv && rv && typeof lv === 'object' && typeof rv === 'object' && !Array.isArray(lv) && !Array.isArray(rv)) {
      // newer side wins per-key collisions
      const newer = (local.ts || 0) >= (remote.ts || 0) ? local : remote, older = newer === local ? remote : local;
      const merged = Object.assign({}, older.value, newer.value);
      return { chosen: { value: merged, ts: Math.max(local.ts || 0, remote.ts || 0), deviceId: newer.deviceId }, rationale: 'field-merge' };
    }
    return LastWriteWins.resolve(local, remote);
  },
};

// Defer to the user — engine keeps local + records a pending conflict.
const UserConfirm = {
  id: 'user-confirm',
  resolve(local, remote) { return { chosen: local, needsUser: true, rationale: 'awaiting user confirmation', candidates: { local, remote } }; },
};

class ConflictResolver {
  constructor() { this._s = new Map(); this._default = null; }
  register(strategy, asDefault = false) { assertImplements(strategy, IConflictStrategy, 'conflict strategy'); this._s.set(strategy.id, strategy); if (asDefault || !this._default) this._default = strategy.id; return this; }
  get(id) { return this._s.get(id || this._default) || null; }
  resolve(local, remote, ctx = {}) { const s = this.get(ctx.strategy); if (!s) throw new Error('no conflict strategy'); return s.resolve(local, remote, ctx); }
}

module.exports = { vvBump, vvMerge, vvCompare, LastWriteWins, MergeFields, UserConfirm, ConflictResolver };
