// ════════════════════════════════════════════════════════════════════
// O-AI Multi-Agent — Scheduler (dependency-aware, bounded concurrency)
// Spec: Volume 13 Ch3 (delegation), Ch8 (work distribution), Ch18 (resource
// coordination). Pure coordination over the M2 PlanGraph: repeatedly takes
// readyNodes(), runs up to maxConcurrency in parallel, marks status, repeats
// until the graph completes or stalls. It knows NOTHING about agents — it calls
// an injected dispatch(node) (DIP). Recovery/selection live in the Orchestrator.
// ════════════════════════════════════════════════════════════════════
'use strict';

function withTimeout(promise, ms, label) {
  if (!ms || ms <= 0) return Promise.resolve(promise);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout after ' + ms + 'ms: ' + label)), ms);
    Promise.resolve(promise).then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); });
  });
}

class Scheduler {
  constructor({ maxConcurrency = 3, timeoutMs = 30000, bus = null } = {}) {
    this.maxConcurrency = Math.max(1, maxConcurrency | 0);
    this.timeoutMs = timeoutMs;
    this._bus = bus;
  }

  /**
   * @param {PlanGraph} graph  M2 plan graph (mutated: statuses set as it runs)
   * @param {(node, ctx)=>Promise<{ok,...}>} dispatch  runs one node
   * @returns {{ok, complete, failed:string[], trace, peakConcurrency}}
   */
  async run(graph, dispatch, ctx = {}) {
    const trace = [];
    const running = new Map();           // nodeId -> promise<{node,res,ms}>
    let peak = 0;

    const launch = (node) => {
      graph.markStatus(node.id, 'running');
      const started = Date.now();
      const p = Promise.resolve()
        .then(() => withTimeout(dispatch(node, ctx), this.timeoutMs, node.id))
        .then(
          (res) => ({ node, res: res || { ok: true }, ms: Date.now() - started }),
          (err) => ({ node, res: { ok: false, error: String(err && err.message || err) }, ms: Date.now() - started }));
      running.set(node.id, p);
    };

    // Hard upper bound on iterations — defends against a malformed graph.
    let guard = graph.nodes().length * 4 + 16;
    while (!graph.isComplete() && guard-- > 0) {
      const ready = graph.readyNodes().filter(n => !running.has(n.id));
      while (running.size < this.maxConcurrency && ready.length) launch(ready.shift());
      if (!running.size) break;          // nothing ready and nothing running → stalled (blocked deps)
      peak = Math.max(peak, running.size);

      const done = await Promise.race(running.values());
      running.delete(done.node.id);
      const ok = done.res && done.res.ok !== false;
      graph.markStatus(done.node.id, ok ? 'done' : 'failed');
      trace.push({ node: done.node.id, agent: (done.res && done.res.agent) || null, status: ok ? 'done' : 'failed', ms: done.ms, output: done.res && done.res.output });
      if (this._bus) try { this._bus.emit(ok ? 'ToolFinished' : 'ErrorRaised', { node: done.node.id, ms: done.ms }, ctx.correlationId); } catch (_) {}
    }

    // Drain anything still in flight (e.g. after a stall).
    for (const [id, p] of running) {
      const done = await p;
      const ok = done.res && done.res.ok !== false;
      try { graph.markStatus(id, ok ? 'done' : 'failed'); } catch (_) {}
      trace.push({ node: id, agent: (done.res && done.res.agent) || null, status: ok ? 'done' : 'failed', ms: done.ms, output: done.res && done.res.output });
    }

    const failed = graph.failedNodes().map(n => n.id);
    return { ok: graph.isComplete() && failed.length === 0, complete: graph.isComplete(), failed, trace, peakConcurrency: peak };
  }
}

module.exports = { Scheduler, withTimeout };
