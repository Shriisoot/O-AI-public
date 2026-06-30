// ════════════════════════════════════════════════════════════════════
// O-AI Developer SDK — Reference client
// Spec: Volume 17 Ch3 (SDK), Ch8 (SDK runtime: request handling, retry,
// serialization). Transport-agnostic: give it any dispatch(ref, input, ctx) — an
// in-process ApiRegistry.dispatch (tests) OR an HTTP transport (real apps). The
// canonical client every generated language SDK mirrors. Unwraps the envelope:
// returns data on success, throws a typed error on failure.
// ════════════════════════════════════════════════════════════════════
'use strict';

class ApiClientError extends Error {
  constructor(err) { super((err && err.message) || 'api error'); this.name = 'ApiClientError'; this.code = err && err.code; this.details = err && err.details; }
}

class OaiClient {
  /** @param {{ dispatch:Function, credential?:string, retries?:number }} cfg */
  constructor(cfg = {}) {
    if (typeof cfg.dispatch !== 'function') throw new Error('OaiClient requires a dispatch function');
    this._dispatch = cfg.dispatch;
    this._credential = cfg.credential || null;
    this._retries = cfg.retries || 0;
  }
  withCredential(credential) { return new OaiClient({ dispatch: this._dispatch, credential, retries: this._retries }); }

  /** Call a method; returns its data or throws ApiClientError. */
  async call(method, input = {}, opts = {}) {
    let lastErr = null;
    const attempts = (opts.idempotent ? this._retries : 0) + 1;
    for (let i = 0; i < attempts; i++) {
      const env = await this._dispatch(method, input, { credential: this._credential, requestId: opts.requestId });
      if (env && env.ok) return env.data;
      lastErr = env && env.error;
      if (!lastErr || lastErr.code !== 'handler_error') break; // only transient handler errors retry
    }
    throw new ApiClientError(lastErr);
  }
}

/** Build a client bound to an in-process registry (the common case in tests). */
function fromRegistry(registry, opts = {}) {
  return new OaiClient(Object.assign({ dispatch: (ref, input, ctx) => registry.dispatch(ref, input, ctx) }, opts));
}

/** Build a client over HTTP (real apps). fetchImpl defaults to global fetch. */
function fromHttp(baseUrl, opts = {}) {
  const fetchImpl = opts.fetch || (typeof fetch !== 'undefined' ? fetch : null);
  if (!fetchImpl) throw new Error('fromHttp requires a fetch implementation');
  const dispatch = async (ref, input, ctx) => {
    const name = String(ref).split('@')[0];
    const headers = { 'Content-Type': 'application/json' };
    if (ctx && ctx.credential) headers['Authorization'] = 'Bearer ' + ctx.credential;
    const r = await fetchImpl(baseUrl.replace(/\/$/, '') + '/api/v1/' + name, { method: 'POST', headers, body: JSON.stringify(input || {}) });
    return r.json();
  };
  return new OaiClient(Object.assign({ dispatch }, opts));
}

module.exports = { OaiClient, ApiClientError, fromRegistry, fromHttp };
