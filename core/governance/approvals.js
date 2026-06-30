// ════════════════════════════════════════════════════════════════════
// O-AI Governance — Approval Workflow (human oversight)
// Spec: Volume 16 Ch4 (approval workflows, human oversight). High/critical-risk
// actions become PENDING approvals the user grants or denies; requests expire.
// Every transition is audited. The user is the oversight authority (no auto-grant).
// ════════════════════════════════════════════════════════════════════
'use strict';

let _seq = 0;
function approvalId() { _seq = (_seq + 1) % 1e9; return 'apr_' + Date.now().toString(36) + '-' + _seq.toString(36); }

class ApprovalWorkflow {
  /** @param {{audit?, ttlMs?}} cfg */
  constructor(cfg = {}) { this._audit = cfg.audit || null; this._ttl = cfg.ttlMs || 5 * 60 * 1000; this._items = new Map(); }

  /** Create a pending approval. @returns the record. */
  request(ctx = {}) {
    const id = approvalId();
    const rec = { id, status: 'pending', action: ctx.action || ctx.tool || 'action', risk: ctx.risk || null, reason: ctx.reason || '', ctx, createdAt: Date.now(), expiresAt: Date.now() + (ctx.ttlMs || this._ttl) };
    this._items.set(id, rec);
    this._log('approval:request', id, 'pending', { action: rec.action, risk: rec.risk });
    return rec;
  }
  /** Human decision. @param decision 'grant'|'deny' */
  resolve(id, decision, who = 'user') {
    const rec = this._items.get(id); if (!rec) throw new Error('unknown approval: ' + id);
    if (rec.status !== 'pending') return rec;
    if (this._expired(rec)) { rec.status = 'expired'; this._log('approval:expire', id, 'expired', {}); return rec; }
    rec.status = decision === 'grant' ? 'granted' : 'denied'; rec.resolvedBy = who; rec.resolvedAt = Date.now();
    this._log('approval:' + rec.status, id, rec.status, { who });
    return rec;
  }
  get(id) { const r = this._items.get(id); if (r && r.status === 'pending' && this._expired(r)) { r.status = 'expired'; } return r || null; }
  isApproved(id) { const r = this.get(id); return !!(r && r.status === 'granted'); }
  list(status) { const all = [...this._items.values()].map(r => (r.status === 'pending' && this._expired(r) ? Object.assign(r, { status: 'expired' }) : r)); return status ? all.filter(r => r.status === status) : all; }
  pending() { return this.list('pending'); }

  _expired(rec) { return Date.now() > rec.expiresAt; }
  _log(action, id, status, meta) { if (this._audit && this._audit.append) try { this._audit.append({ actor: 'governance', action, target: id, status, meta }); } catch (_) {} }
}

module.exports = { ApprovalWorkflow };
