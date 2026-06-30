// ════════════════════════════════════════════════════════════════════
// O-AI Developer SDK — Schema validator (zero-dep, JSON-schema subset)
// Spec: Volume 17 Ch6 (predictable errors), Ch11 (typed request/response). Every
// API method publishes typed schemas; the registry validates request + response
// against them so errors are deterministic and SDKs can be generated. Supports:
// type, required, properties, items, enum, nullable, additionalProperties.
// ════════════════════════════════════════════════════════════════════
'use strict';

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (Number.isInteger(v)) return 'integer';
  return typeof v; // string | number | boolean | object | undefined
}
function matchesType(v, t) {
  if (t === 'integer') return Number.isInteger(v);
  if (t === 'number') return typeof v === 'number';
  if (t === 'array') return Array.isArray(v);
  if (t === 'object') return v && typeof v === 'object' && !Array.isArray(v);
  if (t === 'null') return v === null;
  return typeof v === t; // string | boolean
}

/**
 * Validate `value` against `schema`. @returns {{ ok:boolean, errors:string[] }}
 */
function validate(value, schema, path) {
  path = path || '';
  const errors = [];
  if (!schema) return { ok: true, errors };          // no schema = accept anything
  const at = path || '(root)';

  if (value === undefined || value === null) {
    if (schema.nullable && (value === null)) return { ok: true, errors };
    // a top-level/required check is handled by the parent object; bare null/undefined
    if (schema.type && value === null && !schema.nullable) { errors.push(at + ': must not be null'); return { ok: false, errors }; }
    if (value === undefined) return { ok: true, errors };
  }

  if (schema.type && !matchesType(value, schema.type)) {
    errors.push(at + ': expected ' + schema.type + ', got ' + typeOf(value));
    return { ok: false, errors };
  }
  if (schema.enum && !schema.enum.includes(value)) errors.push(at + ': must be one of ' + JSON.stringify(schema.enum));

  if (schema.type === 'object' || schema.properties) {
    const props = schema.properties || {};
    for (const r of (schema.required || [])) {
      if (value[r] === undefined || value[r] === null) errors.push(at + ': missing required "' + r + '"');
    }
    for (const k of Object.keys(props)) {
      if (value[k] !== undefined) { const sub = validate(value[k], props[k], (path ? path + '.' : '') + k); errors.push(...sub.errors); }
    }
    if (schema.additionalProperties === false) {
      for (const k of Object.keys(value)) if (!(k in props)) errors.push(at + ': unexpected property "' + k + '"');
    }
  }
  if (schema.type === 'array' && schema.items && Array.isArray(value)) {
    value.forEach((el, i) => { const sub = validate(el, schema.items, at + '[' + i + ']'); errors.push(...sub.errors); });
  }
  return { ok: errors.length === 0, errors };
}

// Canonical predictable error (Ch6).
function apiError(code, message, details) { return { code, message: message || code, details: details || null }; }

module.exports = { validate, apiError, matchesType };
