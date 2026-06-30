// ════════════════════════════════════════════════════════════════════
// O-AI Core — Tool Registry & Execution
// Spec: Volume 2 Ch5 (Tool Registry), Volume 7 (Tool Execution Framework),
// MEP Part 9 (API Engineering). Single responsibility: register tools with
// typed metadata + permissions, and execute them observably (timeout, audit,
// lifecycle events). "Tools never reason. They only execute." (Vol 2 Ch5)
// ════════════════════════════════════════════════════════════════════
'use strict';

const { CORE_EVENTS, newCorrelationId } = require('./event-bus');

/**
 * @typedef {Object} ToolDef
 * @property {string} id                unique Tool ID
 * @property {string} [name]
 * @property {string} [description]
 * @property {string[]} [permissions]   e.g. ['network'],['filesystem:write']
 * @property {(input:any)=>(true|string)} [validate]  return true or an error msg
 * @property {number} [timeoutMs]
 * @property {(input:any, ctx:object)=>Promise<any>} run   the executor
 */

class ToolRegistry {
  /** @param {{bus?:object, auditLimit?:number, permissionEngine?:object, auditLog?:object}} [opts] */
  constructor(opts = {}) {
    this._tools = new Map();
    this._bus = opts.bus || null;
    this._audit = [];
    this._auditLimit = opts.auditLimit || 1000;
    // M5 (optional): zero-trust permission decisions + tamper-evident audit log.
    this._perms = opts.permissionEngine || null;
    this._auditLog = opts.auditLog || null;
    // M14 (optional): governance policy gate. fn(ctx)→{decision:'allow'|'deny'|'approve', reason}.
    // Consulted AFTER permissions; unattached or default-allow ⇒ behavior-preserving.
    this._governance = typeof opts.governance === 'function' ? opts.governance : null;
  }
  /** Attach/replace the governance gate at runtime (M14). */
  setGovernance(fn) { this._governance = typeof fn === 'function' ? fn : null; return this; }

  register(def) {
    if (!def || !def.id) throw new Error('Tool requires an id');
    if (typeof def.run !== 'function') throw new Error('Tool "' + def.id + '" requires a run() function');
    if (this._tools.has(def.id)) throw new Error('Tool already registered: ' + def.id);
    this._tools.set(def.id, Object.assign({ permissions: [], timeoutMs: 30000 }, def));
    return this;
  }

  has(id) { return this._tools.has(id); }
  get(id) { return this._tools.get(id) || null; }
  /** Remove a tool (used for plugin hot-disable, M9). No-op if absent. */
  unregister(id) { return this._tools.delete(id); }
  /** Public catalog (metadata only — never the run fn). */
  list() {
    return [...this._tools.values()].map(t => ({ id: t.id, name: t.name || t.id, description: t.description || '', permissions: t.permissions, timeoutMs: t.timeoutMs }));
  }

  /**
   * Execute a tool by id. Validates input, enforces permissions + timeout,
   * emits ToolStarted/ToolFinished/ErrorRaised, and writes an audit record.
   * Returns { ok, result?, error?, correlationId, ms }.
   */
  async execute(id, input = {}, ctx = {}) {
    const correlationId = ctx.correlationId || newCorrelationId();
    const tool = this._tools.get(id);
    if (!tool) return this._fail(id, 'Unknown tool: ' + id, correlationId, 0);

    // Permission gate.
    if (this._perms && tool.permissions.length) {
      // Zero-trust engine (M5): allow / deny / needs-approval per permission.
      const d = this._perms.checkAll(tool.permissions, ctx);
      if (d.decision === 'deny') { this._logAudit(id, 'denied', ctx, { permission: d.permission, reason: d.reason }); return this._fail(id, 'Permission denied: ' + d.permission + ' (' + d.reason + ')', correlationId, 0); }
      if (d.decision === 'approve') { this._logAudit(id, 'needs-approval', ctx, { permission: d.permission, risk: d.risk }); return { ok: false, needsApproval: true, permission: d.permission, risk: d.risk, reason: d.reason, correlationId, ms: 0 }; }
    } else {
      // Simple gate (no engine): caller must grant every declared permission.
      const granted = ctx.permissions || ctx.grantedPermissions || null; // null = trusted/local
      if (granted && tool.permissions.length) {
        const missing = tool.permissions.filter(p => !granted.includes(p));
        if (missing.length) return this._fail(id, 'Permission denied: ' + missing.join(', '), correlationId, 0);
      }
    }
    // M14: governance policy gate (after permissions). Default-allow when no rules.
    if (this._governance) {
      let g; try { g = this._governance({ tool: id, permission: tool.permissions[0] || null, permissions: tool.permissions, input: _redact(input), actor: ctx.actor, purpose: ctx.purpose, ctx }); } catch (_) { g = null; }
      if (g && g.decision === 'deny') { this._logAudit(id, 'policy-denied', ctx, { reason: g.reason }); return this._fail(id, 'Policy denied: ' + (g.reason || 'governance'), correlationId, 0); }
      if (g && g.decision === 'approve') { this._logAudit(id, 'policy-approval', ctx, { reason: g.reason }); return { ok: false, needsApproval: true, reason: g.reason, correlationId, ms: 0 }; }
    }
    // Input validation contract.
    if (typeof tool.validate === 'function') {
      const v = tool.validate(input);
      if (v !== true) return this._fail(id, 'Invalid input: ' + (v || 'validation failed'), correlationId, 0);
    }

    const started = Date.now();
    this._emit(CORE_EVENTS.TOOL_STARTED, { tool: id, input: _redact(input) }, correlationId);
    try {
      const result = await _withTimeout(tool.run(input, Object.assign({ correlationId }, ctx)), tool.timeoutMs, id);
      const ms = Date.now() - started;
      this._record({ id, ok: true, ms, correlationId });
      this._logAudit(id, 'ok', ctx, { ms, input: _redact(input) });
      this._emit(CORE_EVENTS.TOOL_FINISHED, { tool: id, ok: true, ms }, correlationId);
      return { ok: true, result, correlationId, ms };
    } catch (e) {
      const ms = Date.now() - started;
      this._record({ id, ok: false, ms, correlationId, error: e.message });
      this._logAudit(id, 'error', ctx, { ms, error: e.message });
      this._emit(CORE_EVENTS.ERROR_RAISED, { tool: id, error: e.message }, correlationId);
      this._emit(CORE_EVENTS.TOOL_FINISHED, { tool: id, ok: false, ms, error: e.message }, correlationId);
      return { ok: false, error: e.message, correlationId, ms };
    }
  }

  audit() { return this._audit.slice(); }
  _logAudit(id, status, ctx, meta) {
    if (!this._auditLog) return;
    try { this._auditLog.append({ actor: (ctx && ctx.actor) || 'agent', action: 'tool:' + id, target: id, status, meta }); } catch (_) {}
  }

  _fail(id, error, correlationId, ms) {
    this._record({ id, ok: false, ms, correlationId, error });
    this._emit(CORE_EVENTS.ERROR_RAISED, { tool: id, error }, correlationId);
    return { ok: false, error, correlationId, ms };
  }
  _record(rec) { this._audit.push(Object.assign({ ts: Date.now() }, rec)); if (this._audit.length > this._auditLimit) this._audit.shift(); }
  _emit(type, payload, correlationId) { if (this._bus) try { this._bus.emit(type, payload, correlationId); } catch (_) {} }
}

function _withTimeout(promise, ms, id) {
  if (!ms || ms <= 0) return Promise.resolve(promise);
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, rej) => setTimeout(() => rej(new Error('Tool "' + id + '" timed out after ' + ms + 'ms')), ms)),
  ]);
}
// Never let secrets land in the audit log / events (MEP: never log secrets).
function _redact(input) {
  if (!input || typeof input !== 'object') return input;
  const out = {};
  for (const k of Object.keys(input)) out[k] = /pass|token|secret|key|cvv|otp|auth/i.test(k) ? '«redacted»' : input[k];
  return out;
}

module.exports = { ToolRegistry };
