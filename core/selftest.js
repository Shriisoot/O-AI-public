// ════════════════════════════════════════════════════════════════════
// O-AI Core — Self-Test Runner (admin diagnostics engine)
// Runs a battery of feature tests one-by-one and produces an HONEST structured
// report: every test either passes with evidence, fails with the reason, or is
// skipped/unverifiable — a test NEVER forces a green result. The actual probes
// (chat, agent, o-code, extension) are injected by the caller; this module only
// sequences them, bounds each with a timeout, captures throws, and formats the
// report. No I/O, no model calls. Dual-loadable (Node + renderer).
// ════════════════════════════════════════════════════════════════════
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.OAISelfTest = api;
  else if (typeof globalThis !== 'undefined') globalThis.OAISelfTest = api;
})(this, function () {
  'use strict';

  function _now() { return Date.now(); }
  function withTimeout(p, ms, label) {
    return Promise.race([
      Promise.resolve().then(() => p),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timed out after ' + Math.round(ms / 1000) + 's' + (label ? ' (' + label + ')' : ''))), ms)),
    ]);
  }

  // Normalize whatever a probe returns into a result record. A probe may return:
  //   true / false, or { ok, detail, output, skipped, evidence }
  function _normalize(raw) {
    if (raw === true) return { ok: true };
    if (raw === false) return { ok: false };
    if (!raw || typeof raw !== 'object') return { ok: false, detail: 'no result returned' };
    return {
      ok: raw.skipped ? null : !!raw.ok,
      skipped: !!raw.skipped,
      detail: raw.detail || '',
      output: raw.output != null ? String(raw.output) : '',
      evidence: raw.evidence || null,
    };
  }

  class SelfTestRunner {
    /** @param {{onProgress?:Function, timeoutMs?:number}} [cfg]
     *  onProgress({phase, index, total, test, result}) fires as each test starts/ends. */
    constructor(cfg = {}) {
      this._onProgress = typeof cfg.onProgress === 'function' ? cfg.onProgress : null;
      this._timeoutMs = cfg.timeoutMs || 180000; // 3 min default per test (some are long)
      this._cancelled = false;
    }
    cancel() { this._cancelled = true; }

    _emit(ev) { if (this._onProgress) { try { this._onProgress(ev); } catch (_) {} } }

    /** @param {Array<{id,name,group,timeoutMs?,run:Function}>} tests */
    async run(tests) {
      const list = Array.isArray(tests) ? tests.filter(t => t && typeof t.run === 'function') : [];
      const results = [];
      const startedAt = _now();
      for (let i = 0; i < list.length; i++) {
        if (this._cancelled) break;
        const t = list[i];
        this._emit({ phase: 'start', index: i, total: list.length, test: { id: t.id, name: t.name, group: t.group } });
        const t0 = _now();
        let rec;
        try {
          const raw = await withTimeout(t.run(), t.timeoutMs || this._timeoutMs, t.name);
          rec = _normalize(raw);
        } catch (e) {
          rec = { ok: false, detail: (e && e.message) || String(e), error: true };
        }
        rec.id = t.id; rec.name = t.name; rec.group = t.group || 'general'; rec.ms = _now() - t0;
        results.push(rec);
        this._emit({ phase: 'end', index: i, total: list.length, test: { id: t.id, name: t.name, group: t.group }, result: rec });
      }
      const finishedAt = _now();
      return { startedAt, finishedAt, ms: finishedAt - startedAt, cancelled: this._cancelled, results, summary: summarize(results) };
    }
  }

  function summarize(results) {
    let passed = 0, failed = 0, skipped = 0;
    for (const r of results) { if (r.skipped || r.ok === null) skipped++; else if (r.ok) passed++; else failed++; }
    return { total: results.length, passed, failed, skipped };
  }

  function _status(r) { return (r.skipped || r.ok === null) ? '⚠ SKIP/UNVERIFIED' : (r.ok ? '✓ PASS' : '✗ FAIL'); }

  /** Human/paste-friendly markdown report — the thing the user hands back for review. */
  function formatReport(report, meta = {}) {
    const s = report.summary || summarize(report.results || []);
    const lines = [];
    lines.push('# O-AI Self-Test Report');
    if (meta.appVersion) lines.push('App: O-AI v' + meta.appVersion);
    if (meta.brain) lines.push('Active brain: ' + meta.brain);
    lines.push('When: ' + new Date(report.startedAt || Date.now()).toLocaleString());
    lines.push('Duration: ' + Math.round((report.ms || 0) / 1000) + 's' + (report.cancelled ? ' (CANCELLED)' : ''));
    lines.push('');
    lines.push('**Summary: ' + s.passed + ' passed, ' + s.failed + ' failed, ' + s.skipped + ' skipped/unverified of ' + s.total + '**');
    lines.push('');
    let group = null;
    for (const r of (report.results || [])) {
      if (r.group !== group) { group = r.group; lines.push('## ' + group); }
      lines.push('### ' + _status(r) + ' — ' + r.name + '  _(' + Math.round((r.ms || 0) / 1000 * 10) / 10 + 's)_');
      if (r.detail) lines.push(r.detail);
      if (r.output) { lines.push(''); lines.push('```'); lines.push(String(r.output).slice(0, 2000)); lines.push('```'); }
      lines.push('');
    }
    if (s.failed || s.skipped) {
      lines.push('## Needs attention');
      for (const r of (report.results || [])) {
        if (!r.skipped && r.ok === false) lines.push('- ✗ ' + r.name + ' — ' + (r.detail || 'failed'));
      }
      for (const r of (report.results || [])) {
        if (r.skipped || r.ok === null) lines.push('- ⚠ ' + r.name + ' — ' + (r.detail || 'could not verify'));
      }
    }
    return lines.join('\n');
  }

  return { SelfTestRunner, summarize, formatReport, _normalize };
});
