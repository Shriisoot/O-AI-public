// ════════════════════════════════════════════════════════════════════
// O-AI Desktop — Process Manager
// Spec: Volume 9 Ch7 + M16 sign-off. NodeProcessManager implements IProcessManager
// over an injected spawn adapter (child_process). Every process gets a Process ID,
// captures output, and is permission+governance gated + audited. Resource-limited
// (exec-timeout → kill). Higher levels depend on the interface, never raw Node.
// ════════════════════════════════════════════════════════════════════
'use strict';

let _pid = 0;
function nextId() { _pid = (_pid + 1) % 1e9; return 'proc_' + Date.now().toString(36) + '-' + _pid.toString(36); }

class NodeProcessManager {
  /** @param {{spawn, guard?, audit?, bus?, timeoutMs?}} cfg  spawn(cmd,args,opts)→child */
  constructor(cfg = {}) {
    this._spawn = cfg.spawn; this._guard = typeof cfg.guard === 'function' ? cfg.guard : null;
    this._audit = cfg.audit || null; this._bus = cfg.bus || null; this._timeout = cfg.timeoutMs || 30000;
    if (typeof this._spawn !== 'function') throw new Error('NodeProcessManager requires a spawn adapter');
    this._procs = new Map();
  }

  /** Start a process. @returns {{ ok, pid }} */
  async start(cmd, args = [], opts = {}) {
    if (this._guard) { const g = await this._guard({ op: 'start', permission: 'desktop:process', risk: 'high', cmd }); if (g && g.allow === false) { this._log('start', cmd, 'denied'); return { ok: false, error: 'process start denied: ' + (g.reason || '') }; } }
    const id = nextId();
    let child; try { child = this._spawn(cmd, args, opts); } catch (e) { this._log('start', cmd, 'error', { error: e.message }); return { ok: false, error: e.message }; }
    const rec = { id, pid: child.pid || id, cmd, args, status: 'running', output: [], startedAt: Date.now(), child, _resolve: null };
    rec._done = new Promise(res => { rec._resolve = res; });
    if (child.stdout && child.stdout.on) child.stdout.on('data', d => rec.output.push(String(d)));
    if (child.stderr && child.stderr.on) child.stderr.on('data', d => rec.output.push(String(d)));
    if (child.on) child.on('exit', code => { rec.status = 'exited'; rec.exitCode = code; rec._resolve(rec); this._emit('DesktopProcessExit', { id, code }); });
    const timeout = opts.timeoutMs || this._timeout;
    rec._timer = setTimeout(() => { if (rec.status === 'running') { try { child.kill && child.kill(); } catch (_) {} rec.status = 'timeout'; rec._resolve(rec); } }, timeout);
    this._procs.set(id, rec);
    this._emit('DesktopProcessStart', { id, cmd });
    this._log('start', cmd, 'ok', { id });
    return { ok: true, pid: id };
  }

  async stop(pid) { const r = this._procs.get(pid); if (!r) return { ok: false, error: 'unknown process: ' + pid }; try { r.child.kill && r.child.kill(); } catch (_) {} r.status = 'stopped'; if (r._timer) clearTimeout(r._timer); if (r._resolve) r._resolve(r); this._log('stop', r.cmd, 'ok', { id: pid }); return { ok: true, pid }; }
  status(pid) { const r = this._procs.get(pid); return r ? { ok: true, pid, status: r.status, exitCode: r.exitCode } : { ok: false, error: 'unknown process: ' + pid }; }
  output(pid) { const r = this._procs.get(pid); return r ? { ok: true, pid, output: r.output.join('') } : { ok: false, error: 'unknown process: ' + pid }; }
  list() { return [...this._procs.values()].map(r => ({ id: r.id, cmd: r.cmd, status: r.status, startedAt: r.startedAt })); }
  /** Await process completion (resolves on exit/stop/timeout). */
  wait(pid) { const r = this._procs.get(pid); return r ? r._done : Promise.resolve(null); }

  _emit(ev, p) { if (this._bus) try { this._bus.emit(ev, p); } catch (_) {} }
  _log(op, target, status, meta) { if (this._audit && this._audit.append) try { this._audit.append({ actor: 'desktop', action: 'desktop:process:' + op, target, status, meta }); } catch (_) {} }
}

module.exports = { NodeProcessManager };
