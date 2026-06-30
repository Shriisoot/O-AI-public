// ════════════════════════════════════════════════════════════════════
// O-AI Operations — Runtime Monitor
// Spec: Volume 18 Ch13 + M18 sign-off (process/resource monitoring, failure
// detection, auto-restart, capacity alerts, background-task monitoring). Samples
// resources via the MetricsRegistry, raises capacity alerts on thresholds, detects
// repeated failures and triggers a bounded auto-restart, then escalates to incidents.
// ════════════════════════════════════════════════════════════════════
'use strict';

class RuntimeMonitor {
  /** @param {{ metrics, thresholds?, incidents?, restart?, maxRestarts?, bus? }} cfg */
  constructor(cfg = {}) {
    this._metrics = cfg.metrics; this._thr = Object.assign({ cpuPct: 90, memPct: 90 }, cfg.thresholds);
    this._incidents = cfg.incidents || null; this._restart = typeof cfg.restart === 'function' ? cfg.restart : null;
    this._maxRestarts = cfg.maxRestarts || 3; this._bus = cfg.bus || null;
    this._failures = new Map(); this._restarts = new Map(); this._tasks = new Map(); this._alerts = [];
    this._timer = null;
    if (!this._metrics) throw new Error('RuntimeMonitor requires a MetricsRegistry');
  }

  /** One sampling tick: read resources, raise capacity alerts. @returns {{sample, alerts}} */
  tick() {
    const sample = this._metrics.perf();
    const alerts = [];
    if (sample.cpu && sample.cpu.loadPct >= this._thr.cpuPct) alerts.push(this._alert('cpu-capacity', { loadPct: sample.cpu.loadPct }, 'high'));
    if (sample.memory && sample.memory.pct >= this._thr.memPct) alerts.push(this._alert('memory-capacity', { pct: sample.memory.pct }, 'high'));
    this._metrics.gauge('runtime.cpuPct').set(sample.cpu ? sample.cpu.loadPct : 0);
    this._metrics.gauge('runtime.memPct').set(sample.memory ? sample.memory.pct : 0);
    return { sample, alerts };
  }
  start(intervalMs = 15000) { if (this._timer) return this; this._timer = setInterval(() => { try { this.tick(); } catch (_) {} }, intervalMs); if (this._timer.unref) this._timer.unref(); return this; }
  stop() { if (this._timer) { clearInterval(this._timer); this._timer = null; } return this; }

  /** Report a component failure → bounded auto-restart → escalate to incident. */
  markFailure(component, detail) {
    const n = (this._failures.get(component) || 0) + 1; this._failures.set(component, n);
    this._alert('failure', { component, detail, count: n }, 'high');
    const restarts = this._restarts.get(component) || 0;
    if (this._restart && restarts < this._maxRestarts) { this._restarts.set(component, restarts + 1); try { this._restart(component); } catch (_) {} return { action: 'auto-restart', restart: restarts + 1 }; }
    // restart budget exhausted → incident (M14)
    if (this._incidents && this._incidents.report) { const inc = this._incidents.report('component-failure', { component, count: n }, 'high'); return { action: 'escalated', incident: inc.id }; }
    return { action: 'escalated' };
  }
  recover(component) { this._failures.set(component, 0); this._restarts.set(component, 0); return this; }

  // background task monitoring
  trackTask(id, status, meta) { this._tasks.set(id, { id, status, meta: meta || {}, at: Date.now() }); if (status === 'failed') this._alert('task-failed', { id }, 'medium'); return this; }
  tasks(filter) { const all = [...this._tasks.values()]; return filter && filter.status ? all.filter(t => t.status === filter.status) : all; }

  alerts(n) { return n ? this._alerts.slice(-n) : this._alerts.slice(); }
  _alert(type, detail, severity) { const a = { type, detail, severity: severity || 'medium', at: Date.now() }; this._alerts.push(a); if (this._alerts.length > 500) this._alerts.shift(); if (this._bus) try { this._bus.emit('OpsAlert', a); } catch (_) {} return a; }
}

module.exports = { RuntimeMonitor };
