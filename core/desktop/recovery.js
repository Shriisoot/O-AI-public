// ════════════════════════════════════════════════════════════════════
// O-AI Desktop — Error Recovery (the Ch16 ladder)
// Spec: Volume 9 Ch16 (Detect Failure → Capture Context → Retry Action → Restore
// State → Escalate to Planner; bounded + logged). Wraps an action with a fixed
// recovery ladder; `restore` is an injected hook. Never loops forever.
// ════════════════════════════════════════════════════════════════════
'use strict';

class DesktopRecovery {
  constructor(cfg = {}) { this._bus = cfg.bus || null; this._audit = cfg.audit || null; }

  /**
   * @param {Function} actionFn  async () => result
   * @param {{restore?:Function, onEscalate?:Function, label?:string}} opts
   */
  async run(actionFn, opts = {}) {
    const steps = [];
    const ladder = [
      null,
      () => { steps.push('retry-action'); },
      async () => { steps.push('restore-state'); if (opts.restore) await opts.restore(); },
    ];
    let lastErr = null, context = null;
    for (let i = 0; i < ladder.length; i++) {
      if (ladder[i]) { try { await ladder[i](); } catch (_) {} }
      try {
        const result = await actionFn();
        if (i > 0) this._log('recover:ok', opts.label, { steps });
        return { ok: true, result, steps, attempts: i + 1 };
      } catch (e) {
        lastErr = e;
        context = { error: String(e && e.message || e), step: i, at: Date.now() }; // Ch16 capture context
        this._emit('DesktopActionRetry', { label: opts.label, step: steps[steps.length - 1] || 'initial', error: context.error });
      }
    }
    this._log('recover:escalate', opts.label, { steps, error: lastErr && lastErr.message });
    if (opts.onEscalate) return opts.onEscalate(lastErr, { steps, context });
    const err = new Error('desktop action failed after recovery: ' + (lastErr && lastErr.message));
    err.steps = steps; err.escalated = true; err.context = context;
    throw err;
  }

  _emit(ev, p) { if (this._bus) try { this._bus.emit(ev, p); } catch (_) {} }
  _log(action, label, meta) { if (this._audit && this._audit.append) try { this._audit.append({ actor: 'desktop', action: 'desktop:' + action, target: label || 'action', status: action.endsWith('escalate') ? 'error' : 'ok', meta }); } catch (_) {} }
}

module.exports = { DesktopRecovery };
