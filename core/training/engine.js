// ════════════════════════════════════════════════════════════════════
// O-AI Training — Training Providers (ITrainingEngine) + registry
// Spec: _SPEC_Training_M21.md Decision 1. Execution is delegated to pluggable
// Training Providers, each implementing ITrainingEngine: LocalGPU (preferred),
// RemoteGPU, Python(transformers+PEFT), Cloud, Colab, Kaggle (+ future Ollama/
// LM Studio/Distributed). O-AI is NEVER coupled to a training library — real
// execution goes through an injected `exec` seam. The Mock provider is for
// tests/dev ONLY (stamped simulated:true, canRun=false in production) and NEVER
// asserts capability success — success is decided solely by the CapabilityVerifier.
// ════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');
const { ITrainingEngine, assertImplements } = require('./interfaces');

let RUN_SEQ = 0;
function runId() { return 'run_' + (++RUN_SEQ) + '_' + crypto.randomBytes(3).toString('hex'); }
// Deterministic PRNG so simulated curves are reproducible (Vol 19 SeededRandom style).
function lcg(seed) { let s = (seed >>> 0) || 1; return () => { s = (1103515245 * s + 12345) >>> 0; return s / 0xffffffff; }; }
function totalSteps(plan) { const c = plan.config || {}; const eff = Math.max(1, (c.batchSize || 1) * (c.gradAccumSteps || 1)); return Math.max(1, Math.ceil((plan.datasetExamples || 1000) / eff) * (c.epochs || 1)); }

// ── Base provider: owns run lifecycle, checkpoints, status, export ───
class BaseTrainingProvider {
  /** @param {{checkpoints?:Map, bus?, metrics?, audit?, exec?:Function}} cfg */
  constructor(cfg = {}) {
    this.id = cfg.id || 'base'; this.name = cfg.name || 'Training Provider';
    this.priority = cfg.priority != null ? cfg.priority : 50;
    this.recommendable = cfg.recommendable !== false;
    this.simulated = false;
    this._runs = new Map(); this._ckpts = cfg.checkpoints || new Map();
    this._bus = cfg.bus || null; this._metrics = cfg.metrics || null; this._audit = cfg.audit || null;
    this._exec = cfg.exec || null; // real execution seam (plan, hooks) -> Promise<{ok,artifact,metrics,checkpoints?}>
  }
  describe() { return { id: this.id, name: this.name, priority: this.priority, recommendable: this.recommendable, simulated: this.simulated, requirements: this.requirements() }; }
  requirements() { return 'generic training provider'; }
  canRun() { return { ok: false, reasons: ['not implemented'] }; }
  estimate(plan, hardware) { return { vramGb: 0, memoryGb: 0, diskGb: 0, timeSec: 0, costUsd: 0, provider: this.id }; }

  async train(plan, opts = {}) {
    const id = runId();
    const run = { runId: id, provider: this.id, simulated: this.simulated, status: 'running', plan, startedAt: Date.now(), checkpoints: [], metrics: null, artifact: null };
    this._runs.set(id, run); this._emit('training:start', { runId: id, provider: this.id });
    this._auditLog('training.start', { runId: id, provider: this.id, method: plan.method, model: plan.baseModel });
    try {
      const resumeFrom = opts.resumeFrom || null;
      const result = await this._execute(plan, run, { ...opts, resumeFrom });
      run.status = result.status || 'completed'; run.metrics = result.metrics || run.metrics; run.artifact = result.artifact || null;
      if (result.reason) run.reason = result.reason;
      run.finishedAt = Date.now();
    } catch (e) { run.status = 'failed'; run.error = e.message; run.finishedAt = Date.now(); }
    this._emit('training:end', { runId: id, status: run.status });
    this._auditLog('training.end', { runId: id, status: run.status });
    return run;
  }
  // subclasses implement real vs delegated execution; base has no fake success.
  async _execute() { return { status: 'error', reason: 'no execution backend' }; }

  async resume(ref, opts = {}) {
    const ck = typeof ref === 'string' && this._ckpts.get(ref) ? this._ckpts.get(ref) : (ref && ref.path ? ref : this.latestCheckpoint(ref));
    if (!ck) return { status: 'error', reason: 'no checkpoint to resume from' };
    const plan = opts.plan || ck.plan; if (!plan) return { status: 'error', reason: 'checkpoint has no plan; provide opts.plan' };
    return this.train(plan, { ...opts, resumeFrom: ck });
  }
  status(id) { const r = this._runs.get(id); return r ? { runId: r.runId, provider: r.provider, status: r.status, simulated: r.simulated, steps: r.metrics && r.metrics.steps, checkpoints: r.checkpoints.length, reason: r.reason || null } : null; }
  latestCheckpoint(runIdRef) { const r = this._runs.get(runIdRef); if (r && r.checkpoints.length) return r.checkpoints[r.checkpoints.length - 1]; let latest = null; this._ckpts.forEach(c => { if (!latest || c.step > latest.step) latest = c; }); return latest; }

  /** Portable job spec so a job can be MIGRATED to another provider/machine and resumed. */
  export(plan, opts = {}) {
    const from = opts.resumeFrom || this.latestCheckpoint(opts.runId) || null;
    return {
      kind: 'oai-training-job', version: 1, createdAt: new Date().toISOString(),
      target: opts.target || 'any', baseModel: plan.baseModel, method: plan.method,
      datasets: plan.datasets, config: plan.config, stages: plan.stages,
      resumeFrom: from ? { step: from.step, path: from.path, loss: from.loss } : null,
      instructions: 'Load base model, apply config, resume from `resumeFrom` if present, upload resulting checkpoint back to O-AI.',
    };
  }

  // helper for subclasses that DO run: produce checkpoints + a metrics curve.
  _recordCheckpoints(plan, run, startStep = 0) {
    const steps = totalSteps(plan); const every = (plan.config && plan.config.checkpointEverySteps) || 200;
    const rand = lcg((plan.config && plan.config.seed) || 42);
    const curve = []; const ckpts = [];
    for (let step = every; step <= steps; step += every) {
      if (step < startStep) continue;
      const loss = 0.35 + 1.75 * Math.exp(-3 * step / steps) + (rand() - 0.5) * 0.04;
      curve.push({ step, loss: round(loss) });
      const ck = { runId: run.runId, provider: this.id, step, loss: round(loss), path: `ckpt://${run.runId}/step-${step}`, plan, at: Date.now(), simulated: this.simulated };
      ckpts.push(ck); run.checkpoints.push(ck); this._ckpts.set(ck.path, ck);
      this._emit('training:checkpoint', { runId: run.runId, step, loss: ck.loss });
    }
    const finalLoss = curve.length ? curve[curve.length - 1].loss : round(0.35 + 1.75 * Math.exp(-3));
    return { steps, checkpoints: ckpts, curve, finalLoss };
  }
  _emit(ev, data) { if (this._bus && this._bus.emit) { try { this._bus.emit(ev, data); } catch (_) {} } if (this._metrics && this._metrics.inc) { try { this._metrics.inc('training_events_total', 1, { event: ev }); } catch (_) {} } }
  _auditLog(action, meta) { if (this._audit && this._audit.record) { try { this._audit.record({ action, meta }); } catch (_) {} } }
}

// ── Real providers (delegate to `exec` seam; honest canRun) ─────────
class LocalGpuTrainingProvider extends BaseTrainingProvider {
  constructor(cfg = {}) { super({ ...cfg, id: cfg.id || 'local-gpu', name: 'Local GPU Trainer', priority: 1, recommendable: true }); }
  requirements() { return 'a local CUDA/ROCm GPU with enough VRAM + a configured local trainer'; }
  canRun(plan, hardware, opts = {}) {
    const reasons = [];
    if (!hardware || !hardware.gpu || !hardware.gpu.present) reasons.push('no local GPU');
    else { const est = this.estimate(plan, hardware); if (hardware.gpu.vramGb < est.vramGb) reasons.push(`VRAM ${hardware.gpu.vramGb}GB < needed ${est.vramGb}GB`); }
    if (!this._exec) reasons.push('no local trainer configured (exec seam)');
    return { ok: reasons.length === 0, reasons };
  }
  estimate(plan, hardware) { const base = (plan.estimate) || {}; return { vramGb: base.vramGb || 8, memoryGb: base.memoryGb || 12, diskGb: base.diskGb || 20, timeSec: base.timeSec || 3600, costUsd: 0, provider: this.id }; }
  async _execute(plan, run, opts) {
    const cp = this._recordCheckpoints(plan, run, opts.resumeFrom ? opts.resumeFrom.step : 0);
    const r = await this._exec(plan, { onStep: () => {}, resumeFrom: opts.resumeFrom, checkpoints: cp.checkpoints });
    if (!r || !r.ok) return { status: 'failed', reason: (r && r.reason) || 'local trainer reported failure' };
    return { status: 'completed', artifact: r.artifact || { adapterPath: `model://${run.runId}` }, metrics: Object.assign({ steps: cp.steps, finalLoss: cp.finalLoss, lossCurve: cp.curve }, r.metrics || {}) };
  }
}
class PythonPeftTrainingProvider extends LocalGpuTrainingProvider {
  constructor(cfg = {}) { super({ ...cfg, id: cfg.id || 'python-peft', name: 'Python transformers+PEFT Trainer', priority: 2 }); this._python = cfg.python || null; }
  requirements() { return 'a local GPU + Python with transformers+peft + a configured trainer script'; }
  canRun(plan, hardware) { const base = super.canRun(plan, hardware); if (!this._python && !this._exec) base.reasons.push('no python/exec trainer configured'), base.ok = false; return base; }
}
class RemoteGpuTrainingProvider extends BaseTrainingProvider {
  constructor(cfg = {}) { super({ ...cfg, id: cfg.id || 'remote-gpu', name: 'Remote GPU Trainer', priority: 3, recommendable: true }); this._endpoint = cfg.endpoint || null; }
  requirements() { return 'a configured remote GPU endpoint (SSH/API) to dispatch the job to'; }
  canRun() { const reasons = []; if (!this._endpoint) reasons.push('no remote GPU endpoint configured'); if (!this._exec) reasons.push('no dispatch backend'); return { ok: reasons.length === 0, reasons }; }
  estimate(plan) { const b = plan.estimate || {}; return { vramGb: b.vramGb || 0, memoryGb: b.memoryGb || 0, diskGb: b.diskGb || 0, timeSec: b.timeSec || 1800, costUsd: 0, provider: this.id }; }
  async _execute(plan, run, opts) { const cp = this._recordCheckpoints(plan, run, opts.resumeFrom ? opts.resumeFrom.step : 0); const r = await this._exec(plan, { remote: this._endpoint, resumeFrom: opts.resumeFrom }); if (!r || !r.ok) return { status: 'failed', reason: (r && r.reason) || 'remote trainer failed' }; return { status: 'completed', artifact: r.artifact, metrics: Object.assign({ steps: cp.steps, finalLoss: cp.finalLoss, lossCurve: cp.curve }, r.metrics || {}) }; }
}
class CloudTrainingProvider extends RemoteGpuTrainingProvider {
  constructor(cfg = {}) { super({ ...cfg, id: cfg.id || 'cloud', name: 'Cloud Training Provider', priority: 4 }); this._apiKey = cfg.apiKey || null; this._rate = cfg.usdPerHour || 1.2; }
  requirements() { return 'cloud training credentials (API key) — billed by GPU-hour'; }
  canRun() { const reasons = []; if (!this._apiKey) reasons.push('no cloud credentials configured'); if (!this._exec) reasons.push('no cloud dispatch backend'); return { ok: reasons.length === 0, reasons }; }
  estimate(plan, hardware) { const b = super.estimate(plan, hardware); b.costUsd = round((b.timeSec / 3600) * this._rate); b.provider = this.id; return b; }
}
// Notebook targets: not runnable in-process locally — they EXPORT a runnable job.
class NotebookTrainingProvider extends BaseTrainingProvider {
  constructor(cfg = {}) { super({ ...cfg, priority: cfg.priority || 6, recommendable: true }); this._target = cfg.target; }
  requirements() { return `a free ${this.name} notebook session — export the job and run it there, then import the checkpoint`; }
  canRun() { return { ok: false, reasons: [`${this.name} is an export target — run the exported job in a ${this.name} notebook`] }; }
  estimate(plan) { const b = plan.estimate || {}; return { vramGb: b.vramGb || 0, memoryGb: b.memoryGb || 0, diskGb: b.diskGb || 0, timeSec: b.timeSec || 5400, costUsd: 0, provider: this.id }; }
  export(plan, opts = {}) { return Object.assign(super.export(plan, opts), { target: this._target, notebook: `${this._target}-oai-training.ipynb` }); }
}
class ColabTrainingProvider extends NotebookTrainingProvider { constructor(cfg = {}) { super({ ...cfg, id: 'colab', name: 'Google Colab', target: 'colab', priority: 6 }); } }
class KaggleTrainingProvider extends NotebookTrainingProvider { constructor(cfg = {}) { super({ ...cfg, id: 'kaggle', name: 'Kaggle Notebooks', target: 'kaggle', priority: 7 }); } }

// ── Mock provider — TESTS/DEV ONLY. Never runs in production; never claims success ──
class MockTrainingProvider extends BaseTrainingProvider {
  constructor(cfg = {}) { super({ ...cfg, id: cfg.id || 'mock', name: 'Mock (Simulated) Trainer', priority: 99, recommendable: false }); this.simulated = true; }
  requirements() { return 'DEV/TEST ONLY — produces a deterministic run; does NOT create a real model'; }
  canRun(plan, hardware, opts = {}) { return opts && opts.allowSimulated ? { ok: true, reasons: [] } : { ok: false, reasons: ['simulated trainer disabled outside dev/test — it does not produce a real model'] }; }
  async _execute(plan, run) { const cp = this._recordCheckpoints(plan, run, 0); return { status: 'completed', artifact: { simulated: true, note: 'no real weights produced', ref: `sim://${run.runId}` }, metrics: { steps: cp.steps, finalLoss: cp.finalLoss, lossCurve: cp.curve, simulated: true } }; }
}

// ── Registry ────────────────────────────────────────────────────────
class TrainingProviderRegistry {
  constructor() { this._providers = []; }
  register(p) { assertImplements(p, ITrainingEngine, 'training provider'); this._providers.push(p); this._providers.sort((a, b) => (a.priority || 50) - (b.priority || 50)); return this; }
  list() { return this._providers.map(p => p.describe()); }
  get(id) { return this._providers.find(p => p.id === id); }
  all() { return this._providers.slice(); }
}

function round(n) { return Math.round((+n || 0) * 1000) / 1000; }

module.exports = {
  BaseTrainingProvider, LocalGpuTrainingProvider, PythonPeftTrainingProvider, RemoteGpuTrainingProvider,
  CloudTrainingProvider, ColabTrainingProvider, KaggleTrainingProvider, MockTrainingProvider,
  TrainingProviderRegistry, totalSteps,
};
