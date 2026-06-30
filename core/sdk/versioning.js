// ════════════════════════════════════════════════════════════════════
// O-AI Developer SDK — Versioning & Compatibility framework
// Spec: Volume 17 Ch4 (Versioning), Ch18 (Compatibility). Semver method
// versioning, deprecation windows, feature flags, and AUTOMATED backward-compat
// contract validation — so the test gate proves "backward compatibility" (Goal)
// by failing the build if a new schema version breaks an old contract.
// ════════════════════════════════════════════════════════════════════
'use strict';

function parseSemver(v) {
  const m = String(v || '').trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? { major: +m[1], minor: +m[2], patch: +m[3] } : null;
}
function cmpSemver(a, b) {
  a = parseSemver(a); b = parseSemver(b);
  if (!a || !b) return 0;
  return (a.major - b.major) || (a.minor - b.minor) || (a.patch - b.patch);
}
/** Does concrete `version` satisfy `range`? Supports *, x.y.x wildcards, >=/<=, exact. */
function satisfies(version, range) {
  const v = parseSemver(version); if (!v) return false;
  range = String(range == null ? '*' : range).trim();
  if (range === '*' || range === '') return true;
  const wc = range.match(/^(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?$/i);
  if (wc) {
    if (v.major !== +wc[1]) return false;
    if (wc[2] && wc[2] !== 'x' && wc[2] !== '*' && v.minor !== +wc[2]) return false;
    if (wc[3] && wc[3] !== 'x' && wc[3] !== '*' && v.patch !== +wc[3]) return false;
    return true;
  }
  const c = range.match(/^(>=|<=|>|<)\s*(\d+\.\d+\.\d+)/);
  if (c) { const d = cmpSemver(version, c[2]); return c[1] === '>=' ? d >= 0 : c[1] === '<=' ? d <= 0 : c[1] === '>' ? d > 0 : d < 0; }
  return cmpSemver(version, range) === 0;
}

// ── Feature flags (Ch18) — gate unstable methods. ──
class FeatureFlags {
  constructor(initial = {}) { this._f = Object.assign({}, initial); }
  enable(name) { this._f[name] = true; return this; }
  disable(name) { this._f[name] = false; return this; }
  isEnabled(name) { return this._f[name] === true; }
  all() { return Object.assign({}, this._f); }
}

/**
 * Automated backward-compatibility check (Ch18 "contract validation").
 * A NEW response/request schema must not break clients of the OLD one:
 *  - no removed required field (request) / removed produced field (response)
 *  - no narrowed type
 *  - no removed enum value
 * @returns {{ ok:boolean, breaking:string[] }}
 */
function assertBackwardCompatible(oldSchema, newSchema, path) {
  path = path || '(root)';
  const breaking = [];
  if (!oldSchema) return { ok: true, breaking };
  if (!newSchema) { breaking.push(path + ': schema removed'); return { ok: false, breaking }; }

  if (oldSchema.type && newSchema.type && oldSchema.type !== newSchema.type) breaking.push(path + ': type changed ' + oldSchema.type + '→' + newSchema.type);

  const oldReq = oldSchema.required || [], newReq = newSchema.required || [];
  for (const r of newReq) if (!oldReq.includes(r)) breaking.push(path + ': new required field "' + r + '" (old clients omit it)');

  if (oldSchema.enum && newSchema.enum) {
    for (const e of oldSchema.enum) if (!newSchema.enum.includes(e)) breaking.push(path + ': enum value removed "' + e + '"');
  }
  const oldProps = oldSchema.properties || {}, newProps = newSchema.properties || {};
  for (const k of Object.keys(oldProps)) {
    if (!newProps[k]) { if ((oldSchema.required || []).includes(k)) breaking.push(path + '.' + k + ': required property removed'); continue; }
    const sub = assertBackwardCompatible(oldProps[k], newProps[k], path + '.' + k);
    breaking.push(...sub.breaking);
  }
  if (oldSchema.items && newSchema.items) breaking.push(...assertBackwardCompatible(oldSchema.items, newSchema.items, path + '[]').breaking);
  return { ok: breaking.length === 0, breaking };
}

module.exports = { parseSemver, cmpSemver, satisfies, FeatureFlags, assertBackwardCompatible };
