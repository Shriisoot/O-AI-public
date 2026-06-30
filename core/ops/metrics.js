// ════════════════════════════════════════════════════════════════════
// O-AI Operations — Metrics Registry
// Spec: Volume 18 Ch10/Ch11 + M18 sign-off (performance metrics CPU/GPU/RAM/disk/
// network). Counters / gauges / histograms (with p50/p95) + a perf() sampler over
// Node os/process; GPU/disk/network come from an injected sampler (best-effort,
// platform-agnostic). Built-in observability primitive for every service.
// ════════════════════════════════════════════════════════════════════
'use strict';
const os = require('os');

function percentile(sorted, p) { if (!sorted.length) return 0; const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length)); return sorted[i]; }

class MetricsRegistry {
  constructor(cfg = {}) { this._counters = new Map(); this._gauges = new Map(); this._hist = new Map(); this._sampler = cfg.sampler || null; this._histLimit = cfg.histLimit || 2000; }

  counter(name) { if (!this._counters.has(name)) this._counters.set(name, { value: 0 }); const c = this._counters.get(name); return { inc: (n = 1) => { c.value += n; return c.value; }, get: () => c.value }; }
  gauge(name) { if (!this._gauges.has(name)) this._gauges.set(name, { value: 0 }); const g = this._gauges.get(name); return { set: (v) => { g.value = v; return v; }, get: () => g.value }; }
  histogram(name) { if (!this._hist.has(name)) this._hist.set(name, []); const arr = this._hist.get(name); return { observe: (v) => { arr.push(v); if (arr.length > this._histLimit) arr.shift(); return v; } }; }

  /** Snapshot all metrics, computing histogram stats. */
  snapshot() {
    const counters = {}; for (const [k, v] of this._counters) counters[k] = v.value;
    const gauges = {}; for (const [k, v] of this._gauges) gauges[k] = v.value;
    const histograms = {};
    for (const [k, arr] of this._hist) {
      if (!arr.length) { histograms[k] = { count: 0 }; continue; }
      const s = arr.slice().sort((a, b) => a - b);
      const sum = s.reduce((a, b) => a + b, 0);
      histograms[k] = { count: s.length, avg: +(sum / s.length).toFixed(3), min: s[0], max: s[s.length - 1], p50: percentile(s, 50), p95: percentile(s, 95) };
    }
    return { counters, gauges, histograms, at: Date.now() };
  }

  /** Live performance metrics (Ch10/Ch11). GPU/disk/net via injected sampler. */
  perf() {
    const total = os.totalmem(), free = os.freemem(), used = total - free;
    const load = os.loadavg ? os.loadavg()[0] : 0;
    const cpuCount = os.cpus ? os.cpus().length : 1;
    const base = {
      cpu: { loadAvg1: +load.toFixed(2), cores: cpuCount, loadPct: cpuCount ? +Math.min(100, (load / cpuCount) * 100).toFixed(1) : 0 },
      memory: { totalMB: Math.round(total / 1048576), usedMB: Math.round(used / 1048576), freeMB: Math.round(free / 1048576), pct: +((used / total) * 100).toFixed(1) },
      process: { rssMB: Math.round((process.memoryUsage ? process.memoryUsage().rss : 0) / 1048576), uptimeS: Math.round(process.uptime ? process.uptime() : 0) },
      platform: os.platform(), at: Date.now(),
    };
    if (this._sampler) { try { Object.assign(base, this._sampler()); } catch (_) {} } // gpu/disk/network
    return base;
  }
}

module.exports = { MetricsRegistry, percentile };
