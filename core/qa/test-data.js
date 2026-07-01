// ════════════════════════════════════════════════════════════════════
// O-AI QA — Test Data Management
// Spec: Volume 19 Ch9 (synthetic datasets, fixtures, seeded randomness, dataset
// versioning, automatic cleanup; "production data is never used directly").
// Deterministic SeededRandom + a versioned FixtureRegistry + synthetic generation.
// Zero-dep + reproducible → stable tests.
// ════════════════════════════════════════════════════════════════════
'use strict';

// mulberry32 — a tiny deterministic PRNG (reproducible test data).
class SeededRandom {
  constructor(seed = 1) { this._s = seed >>> 0 || 1; }
  next() { let t = (this._s += 0x6d2b79f5); t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
  int(min, max) { return Math.floor(this.next() * (max - min + 1)) + min; }
  pick(arr) { return arr[this.int(0, arr.length - 1)]; }
  shuffle(arr) { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = this.int(0, i); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  bool(p = 0.5) { return this.next() < p; }
}

class FixtureRegistry {
  constructor() { this._f = new Map(); this._cleanups = []; this.synthetic = true; } // never production data
  register(name, factory, opts = {}) { this._f.set(name, { name, factory, version: opts.version || '1.0.0' }); return this; }
  get(name, seed = 1) { const f = this._f.get(name); if (!f) throw new Error('unknown fixture: ' + name); return f.factory(new SeededRandom(seed)); }
  version(name) { const f = this._f.get(name); return f ? f.version : null; }
  list() { return [...this._f.values()].map(f => ({ name: f.name, version: f.version })); }
  onCleanup(fn) { this._cleanups.push(fn); return this; }
  cleanup() { let n = 0; for (const fn of this._cleanups) { try { fn(); n++; } catch (_) {} } this._cleanups = []; return n; }
}

/** Generate a synthetic dataset of `n` records from a field spec (deterministic). */
function synthesize(spec = {}, n = 10, seed = 1) {
  const rng = new SeededRandom(seed); const out = [];
  for (let i = 0; i < n; i++) {
    const rec = {};
    for (const key of Object.keys(spec)) {
      const t = spec[key];
      rec[key] = t === 'int' ? rng.int(0, 1000) : t === 'bool' ? rng.bool() : Array.isArray(t) ? rng.pick(t) : t === 'id' ? 'rec_' + i : 'val_' + rng.int(0, 9999);
    }
    out.push(rec);
  }
  return out;
}

module.exports = { SeededRandom, FixtureRegistry, synthesize };
