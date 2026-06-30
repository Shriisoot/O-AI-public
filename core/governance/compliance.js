// ════════════════════════════════════════════════════════════════════
// O-AI Governance — Compliance Reporter
// Spec: Volume 16 Ch12 (immutable audit logs, compliance reports, policy
// verification, change tracking, evidence retention; searchable + EXPORTABLE).
// Reads the M5 AuditLog (already immutable + hash-chained) and produces reports +
// JSON/CSV exports + a policy-presence check. Pure aggregation over the audit.
// ════════════════════════════════════════════════════════════════════
'use strict';

class ComplianceReporter {
  /** @param {{audit, policyEngine?}} cfg */
  constructor(cfg = {}) { this._audit = cfg.audit; this._policy = cfg.policyEngine || null; if (!this._audit) throw new Error('ComplianceReporter requires an AuditLog'); }

  /** Aggregate report over the audit (optionally since a timestamp). */
  report(opts = {}) {
    const records = opts.since ? this._audit.search({ since: opts.since, limit: 100000 }) : this._audit.all();
    const byAction = {}, byStatus = {}, byActor = {};
    for (const r of records) { byAction[r.action] = (byAction[r.action] || 0) + 1; byStatus[r.status] = (byStatus[r.status] || 0) + 1; byActor[r.actor] = (byActor[r.actor] || 0) + 1; }
    return {
      ok: true, period: { since: opts.since || null, until: Date.now() }, total: records.length,
      byAction, byStatus, byActor,
      integrity: this._audit.verify ? this._audit.verify() : { ok: null },
      policies: this._policy ? this._policy.list() : [],
    };
  }

  /** Export the immutable audit (Ch12 exportable). @param format 'json'|'csv' */
  exportAudit(format = 'json') {
    const records = this._audit.all();
    if (format === 'csv') {
      const head = 'id,ts,actor,action,target,status';
      const rows = records.map(r => [r.id, r.ts, r.actor, r.action, r.target, r.status].map(csv).join(','));
      return { format: 'csv', content: [head, ...rows].join('\n'), count: records.length };
    }
    return { format: 'json', content: JSON.stringify(records), count: records.length };
  }

  /** Policy verification (Ch12): are the required policies registered? */
  verifyPolicies(required = []) {
    const have = new Set(this._policy ? this._policy.list() : []);
    const missing = required.filter(id => !have.has(id));
    return { ok: missing.length === 0, present: required.filter(id => have.has(id)), missing };
  }
}

function csv(v) { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }

module.exports = { ComplianceReporter };
