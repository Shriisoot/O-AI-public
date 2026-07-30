// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem — CoWorkEngine (ICoWorkEngine)
// Spec: _SPEC_ToolEcosystem_M22.md (Co-Work Mode). Long-running autonomous
// engineering sessions: build/compile/test/run-commands/fix-errors/retry/continue,
// with task memory and LIVE progress. The PLANNER decides (a seam: plan(goal,memory)
// → next tasks); the engine only ACTS via an executor seam (which routes through the
// guarded ToolRunner/desktop). The user can interrupt at any time. Every step audited.
// ════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');
const { ICoWorkEngine, assertImplements } = require('./interfaces');

class CoWorkEngine {
  /** @param {{planner?, execute:Function, maxSteps?, maxRetries?, audit?, bus?}} cfg
   *   planner.plan(goal, memory, lastResult) → [{id?,type,command?,args?,desc?}] | one task | null(done)
   *   execute(task, session) → { ok, output?, error?, done? } */
  constructor(cfg = {}) {
    this._planner = cfg.planner || null;
    this._execute = cfg.execute; if (typeof this._execute !== 'function') throw new Error('CoWorkEngine requires an execute() seam');
    this._maxSteps = cfg.maxSteps || 50; this._maxRetries = cfg.maxRetries || 2;
    // A hung step (a shell command that never returns, a stuck automation click, a dead
    // network call) used to freeze the whole session forever — step() awaited execute()
    // with no timeout, and interrupt() only checked status before/after that await, never
    // during it, so it couldn't break a stuck step either. This bounds every step so a hang
    // surfaces as a normal, retryable failure instead of a silent freeze.
    this._stepTimeoutMs = cfg.stepTimeoutMs || 90000;
    this._audit = cfg.audit || null; this._bus = cfg.bus || null; this._sessions = new Map();
  }

  /** Begin a session for a goal. Seeds an initial task queue from the planner. */
  async start(goal, opts = {}) {
    const id = 'cw_' + crypto.randomBytes(4).toString('hex');
    // background (default true): work stays off-screen — files/web/headless shell, no
    // desktop input takeover. When false the executor may surface results in the foreground.
    const session = { id, goal, status: 'running', memory: opts.memory || {}, background: opts.background !== false, tasks: [], done: [], log: [], step: 0, startedAt: Date.now() };
    const initial = await this._plan(session, null);
    session.tasks.push(...initial);
    this._sessions.set(id, session);
    this._emit('cowork:start', { id, goal, tasks: session.tasks.length }); this._log('cowork.start', { id, goal });
    if (opts.autoRun) return this.run(id, opts);
    return this._snapshot(session);
  }

  /** Execute exactly one task (observe → retry/replan → update memory). */
  async step(id) {
    const s = this._sessions.get(id); if (!s) return { ok: false, error: 'unknown session' };
    if (s.status !== 'running') return this._snapshot(s);
    if (s.step >= this._maxSteps) { s.status = 'stopped'; s.reason = 'max steps reached'; return this._snapshot(s); }
    // Queue empty ⇒ the plan is done. We do NOT re-plan here (that would loop on a
    // non-idempotent planner). Recovery re-planning happens only in the failure branch.
    if (!s.tasks.length) { s.status = 'completed'; this._emit('cowork:done', { id }); return this._snapshot(s); }
    const task = s.tasks.shift(); s.step++;
    this._emit('cowork:step', { id, step: s.step, task: task.desc || task.type });
    let result, attempt = 0;
    do {
      if (s.status === 'interrupted') return this._snapshot(s);
      try { result = await this._runWithTimeout(task, s); }
      catch (e) { result = { ok: false, error: e.message, timedOut: e.timedOut || false }; }
      attempt++;
      if (!result.ok && attempt <= this._maxRetries) { task._retry = attempt; this._emit('cowork:retry', { id, step: s.step, attempt, timedOut: !!result.timedOut }); }
    } while (!result.ok && attempt <= this._maxRetries);
    const entry = { step: s.step, task: task.desc || task.type, ok: !!result.ok, output: result.output || null, error: result.error || null, attempts: attempt };
    s.log.push(entry); s.done.push(task); s.lastResult = result;
    s.memory[task.id || ('t' + s.step)] = { ok: !!result.ok, output: result.output || null }; // task memory
    this._log('cowork.step', { id, step: s.step, ok: !!result.ok });
    // An interrupt that arrived WHILE this step was in flight must be honored: record
    // the step (work isn't lost) but do NOT flip to completed or continue/recover.
    if (s.status === 'interrupted') { return { ...this._snapshot(s), lastStep: entry }; }
    if (result.done) { s.status = 'completed'; this._emit('cowork:done', { id }); }
    else if (!result.ok && attempt > this._maxRetries) { const recovery = await this._plan(s, result); if (recovery.length) s.tasks.unshift(...recovery); else if (!s.tasks.length) { s.status = 'failed'; s.reason = 'unrecoverable: ' + (result.error || 'step failed'); } }
    return { ...this._snapshot(s), lastStep: entry };
  }

  /** Run autonomously until done/failed/interrupted/max-steps. Live progress via events. */
  async run(id, opts = {}) {
    const s = this._sessions.get(id); if (!s) return { ok: false, error: 'unknown session' };
    const cap = opts.maxSteps || this._maxSteps;
    while (s.status === 'running' && s.step < cap) { await this.step(id); if (s.status !== 'running') break; }
    return this._snapshot(s);
  }

  // Races execute() against a timer so a hung step can't freeze the session forever.
  // Note: this only stops WAITING on the step — if execute() spawned something real (a
  // shell process, a browser action), that keeps running in the background; the session
  // just stops blocking on it and treats it as a failed step, which the normal
  // retry/replan path already handles.
  _runWithTimeout(task, s) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return; settled = true;
        resolve({ ok: false, error: 'Step timed out after ' + Math.round(this._stepTimeoutMs / 1000) + 's: ' + (task.desc || task.type), timedOut: true });
      }, this._stepTimeoutMs);
      Promise.resolve().then(() => this._execute(task, s)).then((r) => {
        if (settled) return; settled = true; clearTimeout(timer); resolve(r || { ok: false, error: 'No result from step' });
      }).catch((e) => {
        if (settled) return; settled = true; clearTimeout(timer); resolve({ ok: false, error: e.message });
      });
    });
  }

  interrupt(id) { const s = this._sessions.get(id); if (!s) return { ok: false, error: 'unknown session' }; s.status = 'interrupted'; s.interruptedAt = Date.now(); this._emit('cowork:interrupt', { id }); this._log('cowork.interrupt', { id }); return { ok: true, ...this._snapshot(s) }; }
  status(id) { const s = this._sessions.get(id); return s ? this._snapshot(s) : null; }
  sessions() { return Array.from(this._sessions.values()).map(s => ({ id: s.id, goal: s.goal, status: s.status, step: s.step })); }

  async _plan(session, lastResult) {
    if (this._planner && typeof this._planner.plan === 'function') { try { const p = await this._planner.plan(session.goal, session.memory, lastResult); if (!p) return []; return (Array.isArray(p) ? p : [p]).map(normTask); } catch (_) { return []; } }
    return []; // no planner ⇒ engine only runs pre-seeded tasks
  }
  _snapshot(s) { return { id: s.id, goal: s.goal, status: s.status, step: s.step, pending: s.tasks.length, completed: s.done.length, reason: s.reason || null, log: s.log.slice(-20), memoryKeys: Object.keys(s.memory) }; }
  _emit(ev, d) { if (this._bus && this._bus.emit) { try { this._bus.emit(ev, d); } catch (_) {} } }
  _log(a, m) { if (this._audit && this._audit.record) { try { this._audit.record({ action: a, meta: m }); } catch (_) {} } }
}

function normTask(t) { if (typeof t === 'string') return { type: 'command', command: t, desc: t }; return { id: t.id, type: t.type || 'command', command: t.command, args: t.args || [], path: t.path, content: t.content, query: t.query, desc: t.desc || t.command || t.path || t.type, tool: t.tool, done: !!t.done, risk: t.risk, approved: t.approved }; }

assertImplements(CoWorkEngine.prototype, ICoWorkEngine, 'CoWorkEngine');
module.exports = { CoWorkEngine };
