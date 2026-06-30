// ════════════════════════════════════════════════════════════════════
// O-AI Browser — Retry & Recovery (the Ch16 bounded ladder)
// Spec: Volume 8 Ch16 (Failure → capture diagnostics → retry locator → retry
// action → refresh page → restart session → escalate to Planner; bounded + logged).
// Wraps an action with a fixed recovery ladder — re-running the action re-resolves
// the locator + retries; refresh/restart are injected hooks. Never loops forever.
// ════════════════════════════════════════════════════════════════════
'use strict';

class RetryRecovery {
  /** @param {{bus?, audit?}} cfg */
  constructor(cfg = {}) { this._bus = cfg.bus || null; this._audit = cfg.audit || null; }

  /**
   * Run an action with the bounded recovery ladder.
   * @param {Function} actionFn  async () => result   (re-run = retry locator + action)
   * @param {{refresh?:Function, restart?:Function, onEscalate?:Function, label?:string}} opts
   * @returns {{ ok, result?, steps, attempts }} or throws (escalated) when exhausted.
   */
  async run(actionFn, opts = {}) {
    const steps = [];
    // ladder: initial → retry-locator → retry-action → refresh → restart-session
    const ladder = [
      null,
      () => { steps.push('retry-locator'); },
      () => { steps.push('retry-action'); },
      async () => { steps.push('refresh'); if (opts.refresh) await opts.refresh(); },
      async () => { steps.push('restart-session'); if (opts.restart) await opts.restart(); },
    ];
    let lastErr = null, diagnostics = null;
    for (let i = 0; i < ladder.length; i++) {
      if (ladder[i]) { try { await ladder[i](); } catch (_) {} }
      try {
        const result = await actionFn();
        if (i > 0) this._log('recover:ok', opts.label, { steps });
        return { ok: true, result, steps, attempts: i + 1 };
      } catch (e) {
        lastErr = e;
        diagnostics = { error: String(e && e.message || e), step: i, at: Date.now() }; // Ch16 capture diagnostics
        this._emit('BrowserActionRetry', { label: opts.label, step: steps[steps.length - 1] || 'initial', error: diagnostics.error });
      }
    }
    // exhausted → escalate to the planner (Ch16)
    this._log('recover:escalate', opts.label, { steps, error: lastErr && lastErr.message });
    if (opts.onEscalate) return opts.onEscalate(lastErr, { steps, diagnostics });
    const err = new Error('browser action failed after recovery: ' + (lastErr && lastErr.message));
    err.steps = steps; err.escalated = true; err.diagnostics = diagnostics;
    throw err;
  }

  _emit(ev, p) { if (this._bus) try { this._bus.emit(ev, p); } catch (_) {} }
  _log(action, label, meta) { if (this._audit && this._audit.append) try { this._audit.append({ actor: 'browser', action: 'browser:' + action, target: label || 'action', status: action.endsWith('escalate') ? 'error' : 'ok', meta }); } catch (_) {} }
}

module.exports = { RetryRecovery };
