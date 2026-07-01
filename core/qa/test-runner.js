// ════════════════════════════════════════════════════════════════════
// O-AI QA — Test Runner (ITestRunner) — programmatic layer above M6
// Spec: Volume 19 Ch13 + M19 sign-off. Registers suites and runs them with
// configurable concurrency, retry policies, failure classification, dependency-
// aware + selective execution, regression detection, perf benchmarking, and
// structured reporting. Records every run. Does NOT replace the M6 file runner or
// createSuite — it sits above them (a suite fn may wrap a createSuite body).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { ITestRunner } = require('./interfaces');

function classify(err) {
  const m = String(err && err.message || err || '').toLowerCase();
  if (/timeout|timed out/.test(m)) return 'timeout';
  if (/assert|expect|failed/.test(m)) return 'assertion';
  if (/cannot|undefined|is not a function|reference/.test(m)) return 'crash';
  return 'unknown';
}

class TestRunner {
  constructor(cfg = {}) { this._suites = new Map(); this._history = []; this._audit = cfg.audit || null; this._slowMs = cfg.slowMs || 1000; }

  /** Register a suite. fn()→{passed,failed} (or throws). opts: {deps, tags, level}. */
  register(name, fn, opts = {}) { if (typeof fn !== 'function') throw new TypeError('suite fn required'); this._suites.set(name, { name, fn, deps: opts.deps || [], tags: opts.tags || [], level: opts.level || 'unit' }); return this; }
  list() { return [...this._suites.values()].map(s => ({ name: s.name, deps: s.deps, tags: s.tags, level: s.level })); }

  /** Run suites. opts: {concurrency, retries, only, tags, level, baselineFailures, slowMs}. */
  async run(opts = {}) {
    const concurrency = Math.max(1, opts.concurrency || 4);
    const retries = opts.retries || 0;
    const slowMs = opts.slowMs || this._slowMs;
    let suites = [...this._suites.values()];
    if (opts.only) suites = suites.filter(s => opts.only.includes(s.name));                     // selective
    if (opts.tags) suites = suites.filter(s => (s.tags || []).some(t => opts.tags.includes(t)));
    if (opts.level) suites = suites.filter(s => s.level === opts.level);
    const names = new Set(suites.map(s => s.name));
    const results = new Map();
    const failedOrSkipped = (n) => { const r = results.get(n); return r && (r.ok === false || r.skipped); };
    const ready = () => suites.filter(s => !results.has(s.name) && (s.deps || []).every(d => !names.has(d) || results.has(d)));
    const t0 = Date.now();
    let guard = suites.length * 4 + 8;

    while (results.size < suites.length && guard-- > 0) {
      const batch = ready().slice(0, concurrency);
      if (!batch.length) { for (const s of suites) if (!results.has(s.name)) results.set(s.name, { name: s.name, skipped: true, reason: 'unresolved deps' }); break; }
      await Promise.all(batch.map(async (s) => {
        if ((s.deps || []).some(d => names.has(d) && failedOrSkipped(d))) { results.set(s.name, { name: s.name, skipped: true, reason: 'dependency failed', tags: s.tags, level: s.level }); return; }
        let r = null, err = null, attempts = 0; const st = Date.now();
        for (let i = 0; i <= retries; i++) { attempts++; try { r = await s.fn(); if (r && r.failed > 0) err = new Error(r.failed + ' assertions failed'); else { err = null; break; } } catch (e) { err = e; } if (!err) break; }
        const ok = !err;
        results.set(s.name, { name: s.name, ok, passed: (r && r.passed) || 0, failed: (r && r.failed) || (ok ? 0 : 1), attempts, retried: attempts > 1, durationMs: Date.now() - st, classification: ok ? null : classify(err), error: ok ? null : String(err && err.message || err), slow: (Date.now() - st) > slowMs, tags: s.tags, level: s.level });
      }));
    }

    const all = [...results.values()];
    const failed = all.filter(r => r.ok === false).map(r => r.name);
    const skipped = all.filter(r => r.skipped).map(r => r.name);
    const baseline = new Set(opts.baselineFailures || []);
    const regressions = failed.filter(n => !baseline.has(n));                                    // new failures = regressions
    const totalPassed = all.reduce((a, r) => a + (r.passed || 0), 0);
    const totalFailed = all.reduce((a, r) => a + (r.failed || 0), 0);
    const report = {
      ok: failed.length === 0 && regressions.length === 0, at: Date.now(), durationMs: Date.now() - t0,
      suites: all, totals: { suites: all.length, passed: totalPassed, failed: totalFailed, failedSuites: failed.length, skipped: skipped.length },
      failed, skipped, regressions, slow: all.filter(r => r.slow).map(r => r.name),
      classifications: all.filter(r => r.classification).reduce((m, r) => { m[r.classification] = (m[r.classification] || 0) + 1; return m; }, {}),
    };
    this._history.unshift({ at: report.at, ok: report.ok, totals: report.totals, regressions: report.regressions }); if (this._history.length > 50) this._history.pop();
    if (this._audit && this._audit.append) try { this._audit.append({ actor: 'qa', action: 'qa:run', target: 'test-runner', status: report.ok ? 'ok' : 'error', meta: report.totals }); } catch (_) {}
    return report;
  }

  history() { return this._history.slice(); }
}

module.exports = { TestRunner, classify };
