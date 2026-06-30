// ════════════════════════════════════════════════════════════════════
// O-AI Plugins — Manifest parse + validation + semver compatibility
// Spec: Volume 14 Ch3 (Manifest), Ch6 (Registry), Ch7 (Permissions). Pure,
// dependency-free, fully testable. A manifest is validated BEFORE any plugin
// code is loaded (Ch3 "manifest versions are validated before loading").
// ════════════════════════════════════════════════════════════════════
'use strict';

// Required fields (Vol 14 Ch3). `integrity` is added at install time, so it is
// not required at author time.
const REQUIRED_FIELDS = ['id', 'name', 'version', 'author', 'entry', 'permissions', 'capabilities'];
// Permission vocabulary (Vol 14 Ch7). A manifest may not request anything else.
const KNOWN_PERMISSIONS = ['file', 'network', 'browser', 'desktop', 'memory', 'system'];
const ID_RE = /^[a-z0-9]([a-z0-9._-]{1,62}[a-z0-9])$/i; // reverse-dns-ish, 3–64 chars

// ── Minimal semver (no deps). Supports: exact (1.2.3), wildcard (1.x, 1.2.x, *),
//    and >=/<= / > / < comparators. Enough for host↔plugin apiVersion checks. ──
function parseSemver(v) {
  const m = String(v || '').trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? { major: +m[1], minor: +m[2], patch: +m[3] } : null;
}
function cmp(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}
/** Does concrete version `version` satisfy `range`? */
function satisfies(version, range) {
  const v = parseSemver(version);
  if (!v) return false;
  range = String(range || '*').trim();
  if (range === '*' || range === '') return true;
  // wildcard form: "1.x", "1.2.x", "1.*"
  const wc = range.match(/^(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?$/i);
  if (wc) {
    const wantMajor = +wc[1];
    if (v.major !== wantMajor) return false;
    if (wc[2] && wc[2] !== 'x' && wc[2] !== '*') { if (v.minor !== +wc[2]) return false; }
    if (wc[3] && wc[3] !== 'x' && wc[3] !== '*') { if (v.patch !== +wc[3]) return false; }
    return true;
  }
  // comparator form: ">=1.0.0", "<2.0.0", ">1.2.3", "<=1.5.0"
  const c = range.match(/^(>=|<=|>|<)\s*(\d+\.\d+\.\d+)/);
  if (c) {
    const target = parseSemver(c[2]); const d = cmp(v, target);
    return c[1] === '>=' ? d >= 0 : c[1] === '<=' ? d <= 0 : c[1] === '>' ? d > 0 : d < 0;
  }
  // exact
  const ex = parseSemver(range);
  return ex ? cmp(v, ex) === 0 : false;
}

function parseManifest(input) {
  let obj = input;
  if (typeof input === 'string') { try { obj = JSON.parse(input); } catch (e) { throw new Error('manifest: invalid JSON (' + e.message + ')'); } }
  if (!obj || typeof obj !== 'object') throw new Error('manifest: must be an object');
  return {
    id: obj.id, name: obj.name, version: obj.version, author: obj.author,
    apiVersion: obj.apiVersion || '*', entry: obj.entry,
    permissions: Array.isArray(obj.permissions) ? obj.permissions.slice() : obj.permissions,
    capabilities: Array.isArray(obj.capabilities) ? obj.capabilities.slice() : obj.capabilities,
    integrity: obj.integrity || null,
    description: obj.description || '',
  };
}

/**
 * Validate a parsed manifest. Returns { ok, errors:[] }.
 * @param {object} m parsed manifest
 * @param {{hostApiVersion?:string, allowedPermissions?:string[]}} [ctx]
 */
function validateManifest(m, ctx = {}) {
  const errors = [];
  for (const f of REQUIRED_FIELDS) {
    const v = m[f];
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && f !== 'permissions' && f !== 'capabilities' && v.length === 0)) {
      errors.push('missing required field: ' + f);
    }
  }
  if (m.id && !ID_RE.test(m.id)) errors.push('invalid id (expect 3–64 chars, [a-z0-9._-]): ' + m.id);
  if (m.version && !parseSemver(m.version)) errors.push('invalid version (expect x.y.z): ' + m.version);
  if (!Array.isArray(m.permissions)) errors.push('permissions must be an array');
  else {
    for (const p of m.permissions) if (!KNOWN_PERMISSIONS.includes(p)) errors.push('unknown permission: ' + p);
    if (Array.isArray(ctx.allowedPermissions)) {
      for (const p of m.permissions) if (!ctx.allowedPermissions.includes(p)) errors.push('permission not allowed by host: ' + p);
    }
  }
  if (!Array.isArray(m.capabilities)) errors.push('capabilities must be an array');
  // host API compatibility (Ch3): a plugin whose apiVersion range excludes the
  // host's API version is refused.
  if (ctx.hostApiVersion && !satisfies(ctx.hostApiVersion, m.apiVersion)) {
    errors.push('incompatible apiVersion: plugin wants "' + m.apiVersion + '", host is ' + ctx.hostApiVersion);
  }
  return { ok: errors.length === 0, errors };
}

module.exports = { parseManifest, validateManifest, satisfies, parseSemver, REQUIRED_FIELDS, KNOWN_PERMISSIONS };
