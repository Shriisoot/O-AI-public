// ════════════════════════════════════════════════════════════════════
// O-AI Developer SDK — ApiRegistry (the transport-agnostic command surface)
// Spec: Volume 17 Ch2 (transport-agnostic), Ch6 (stateless, predictable errors),
// Ch11 (typed). ONE place all transports (HTTP/IPC/WS) dispatch into. Per call:
// resolve method+version (semver) → authenticate → authorize (scopes) → validate
// request → run handler (delegates to a seam) → validate response → typed envelope.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IApiMethod, assertImplements } = require('./interfaces');
const { validate, apiError } = require('./schema');
const { satisfies, cmpSemver } = require('./versioning');

let _req = 0;
function newRequestId() { _req = (_req + 1) % 1e9; return 'req-' + Date.now().toString(36) + '-' + _req.toString(36); }

class ApiRegistry {
  /** @param {{auth?, flags?, bus?, audit?, apiVersion?}} cfg */
  constructor(cfg = {}) {
    this._methods = new Map();          // name -> [method sorted desc by version]
    this._auth = cfg.auth || null;
    this._flags = cfg.flags || null;
    this._bus = cfg.bus || null;
    this._audit = cfg.audit || null;
    this.apiVersion = cfg.apiVersion || '1.0.0';
  }

  register(method) {
    assertImplements(method, IApiMethod, 'api method');
    if (typeof method.handler !== 'function') throw new TypeError('method.handler must be a function');
    const list = this._methods.get(method.name) || [];
    if (list.some(m => m.version === method.version)) throw new Error('method already registered: ' + method.name + '@' + method.version);
    list.push(Object.assign({ scopes: [], request: null, response: null }, method));
    list.sort((a, b) => cmpSemver(b.version, a.version)); // newest first
    this._methods.set(method.name, list);
    return this;
  }

  has(name) { return this._methods.has(name); }
  /** Resolve a method by 'name' or 'name@range' → best matching version. */
  resolve(ref) {
    const [name, range] = String(ref).split('@');
    const list = this._methods.get(name);
    if (!list || !list.length) return null;
    if (!range || range === 'latest') return list[0];
    return list.find(m => satisfies(m.version, range)) || null;
  }
  list() {
    const out = [];
    for (const list of this._methods.values()) for (const m of list) out.push({ name: m.name, version: m.version, scopes: m.scopes, deprecated: m.deprecated || null, request: m.request || null, response: m.response || null, description: m.description || '' });
    return out;
  }

  /**
   * Dispatch a call. @returns {{ ok, data?, error?, requestId, apiVersion, deprecation? }}
   * ctx: { credential?, principal?, scopes? }
   */
  async dispatch(ref, input = {}, ctx = {}) {
    const requestId = ctx.requestId || newRequestId();
    const env = (extra) => Object.assign({ requestId, apiVersion: this.apiVersion }, extra);
    const method = this.resolve(ref);
    if (!method) return env({ ok: false, error: apiError('unknown_method', 'no such method: ' + ref) });

    // feature flag gate (Ch18)
    if (method.flag && this._flags && !this._flags.isEnabled(method.flag)) return env({ ok: false, error: apiError('not_enabled', 'method behind disabled feature flag: ' + method.flag) });

    // authenticate (Ch9) — only methods WITH scopes require a principal
    let principal = ctx.principal || null, scopes = ctx.scopes || [];
    if ((method.scopes || []).length) {
      if (!principal && ctx.credential != null && this._auth) {
        const a = this._auth.authenticate(ctx.credential);
        if (!a.ok) return env({ ok: false, error: apiError('unauthorized', 'authentication failed: ' + a.reason) });
        principal = a.principal; scopes = a.scopes;
      }
      if (!principal) return env({ ok: false, error: apiError('unauthorized', 'authentication required') });
      const missing = method.scopes.filter(s => !scopes.includes(s));
      if (missing.length) return env({ ok: false, error: apiError('forbidden', 'missing scopes: ' + missing.join(', '), { missing }) });
    }

    // validate request (Ch6/Ch11)
    if (method.request) { const v = validate(input, method.request); if (!v.ok) return env({ ok: false, error: apiError('invalid_request', 'request schema validation failed', v.errors) }); }

    const deprecation = method.deprecated ? { since: method.deprecated.since, sunset: method.deprecated.sunset, replacement: method.deprecated.replacement } : undefined;
    this._emit('TaskCreated', { api: method.name, version: method.version, requestId });
    let data;
    try {
      data = await method.handler(input, { principal, scopes, requestId, apiVersion: this.apiVersion });
    } catch (e) {
      this._audited(method, principal, 'error', requestId, e.message);
      return env({ ok: false, error: apiError('handler_error', String(e && e.message || e)), deprecation });
    }
    // validate response (contract integrity)
    if (method.response) { const v = validate(data, method.response); if (!v.ok) { this._audited(method, principal, 'invalid_response', requestId, v.errors.join('; ')); return env({ ok: false, error: apiError('invalid_response', 'response schema validation failed', v.errors), deprecation }); } }
    this._audited(method, principal, 'ok', requestId);
    return env({ ok: true, data, deprecation });
  }

  _emit(ev, payload) { if (this._bus) try { this._bus.emit(ev, payload); } catch (_) {} }
  _audited(method, principal, status, requestId, detail) {
    this._emit('TaskUpdated', { api: method.name, status, requestId });
    if (this._audit && typeof this._audit.append === 'function') try { this._audit.append({ actor: principal ? 'apikey:' + principal.id : 'anonymous', action: 'api:' + method.name + '@' + method.version, target: method.name, status, meta: { requestId, detail } }); } catch (_) {}
  }
}

module.exports = { ApiRegistry, newRequestId };
