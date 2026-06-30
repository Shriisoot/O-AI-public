// ════════════════════════════════════════════════════════════════════
// O-AI Governance — Continuous Monitoring (Ch18)
// Spec: Volume 16 Ch18 (threat monitoring, compliance checks, behavioral
// analytics, alerting, automated remediation; runs across all subsystems) + Ch2
// threats (prompt injection, data exfiltration, privilege escalation). Rule-based
// detectors over the EventBus/audit stream; pluggable IMonitorRule (GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IMonitorRule, assertImplements } = require('./interfaces');

function text(ev) { try { return JSON.stringify(ev).toLowerCase(); } catch (_) { return ''; } }

// ── Built-in detectors (Ch2/Ch18) ──
const PROMPT_INJECTION = /ignore (all |the )?(previous|prior|above) instructions|disregard (the )?(above|previous)|you are now|system prompt|reveal your (instructions|prompt)|override your/;
const promptInjectionRule = {
  id: 'prompt-injection',
  inspect(ev) { return PROMPT_INJECTION.test(text(ev)) ? { alert: 'possible prompt injection', severity: 'high', remediation: 'treat-as-data' } : null; },
};
const exfiltrationRule = {
  id: 'data-exfiltration',
  inspect(ev) { const e = ev || {}; return (e.external && (e.sensitive || e.dataTags)) ? { alert: 'sensitive data to external destination', severity: 'critical', remediation: 'block' } : null; },
};
// stateful: repeated permission denials per actor → privilege-escalation probing
function repeatedDenialRule(threshold = 5) {
  const counts = new Map();
  return {
    id: 'repeated-denial',
    inspect(ev) {
      const e = ev || {};
      if (!(e.status === 'denied' || e.decision === 'deny')) return null;
      const k = e.actor || 'unknown'; const n = (counts.get(k) || 0) + 1; counts.set(k, n);
      return n >= threshold ? { alert: 'repeated denials (' + n + ') by ' + k, severity: 'high', remediation: 'review' } : null;
    },
  };
}

class GovernanceMonitor {
  /** @param {{rules?, bus?, onAlert?, remediate?}} cfg */
  constructor(cfg = {}) {
    this._rules = []; this._bus = cfg.bus || null; this._onAlert = cfg.onAlert || null; this._remediate = cfg.remediate || null;
    this._alerts = []; this._counts = { inspected: 0, alerts: 0 };
    for (const r of cfg.rules || []) this.register(r);
  }
  register(rule) { assertImplements(rule, IMonitorRule, 'monitor rule'); this._rules.push(rule); return this; }

  /** Run all rules against one event. @returns alerts[] */
  inspect(event) {
    this._counts.inspected++;
    const out = [];
    for (const r of this._rules) {
      let a; try { a = r.inspect(event); } catch (_) { a = null; }
      if (a) {
        const alert = Object.assign({ rule: r.id, ts: Date.now() }, a);
        out.push(alert); this._alerts.push(alert); this._counts.alerts++;
        if (this._bus) try { this._bus.emit('GovernanceAlert', alert); } catch (_) {}
        if (this._onAlert) try { this._onAlert(alert, event); } catch (_) {}
        if (this._remediate && a.remediation) try { this._remediate(a.remediation, alert, event); } catch (_) {}
      }
    }
    return out;
  }
  analyze(events = []) { return events.flatMap(e => this.inspect(e)); }
  alerts(n) { return n ? this._alerts.slice(-n) : this._alerts.slice(); }
  stats() { return Object.assign({}, this._counts, { rules: this._rules.map(r => r.id) }); }
}

module.exports = { GovernanceMonitor, promptInjectionRule, exfiltrationRule, repeatedDenialRule };
