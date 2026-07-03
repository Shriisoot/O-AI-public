// ════════════════════════════════════════════════════════════════════
// O-AI Training — TrainingService (orchestrator + iterative loop + API)
// Spec: _SPEC_Training_M21.md §6. The facade over the whole pipeline:
//   analyze → discover → rank/combine → validate → download → clean → normalize
//   → augment(plan) → hardware → plan → baseline → TRAIN (orchestrator/providers)
//   → verify → (iterate on weakness) → benchmark → report.
// Success is decided SOLELY by the CapabilityVerifier — training completing is
// never treated as success. training:run is permission + governance gated.
// ════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');

function svcRunId() { return 'trs_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex'); }

class TrainingService {
  constructor(cfg = {}) {
    this._intent = cfg.intentAnalyzer;
    this._providers = cfg.providerRegistry;
    this._downloader = cfg.downloader;
    this._ranker = cfg.ranker;
    this._validator = cfg.validator;
    this._cleaner = cfg.cleaner;
    this._normalizer = cfg.normalizer;
    this._augmentor = cfg.augmentor || null;
    this._hw = cfg.hardwareDetector;
    this._planner = cfg.planner;
    this._orchestrator = cfg.orchestrator;
    this._eval = cfg.evaluationEngine;
    this._bench = cfg.benchmarkRunner || null;
    this._verifier = cfg.capabilityVerifier;
    this._report = cfg.reportGenerator;
    this._models = cfg.models || null;        // seam: runner(ref) → model runner (M17)
    this._audit = cfg.audit || null; this._bus = cfg.bus || null;
    this._permission = cfg.permission || null; this._governance = cfg.governance || null;
    this._maxIterations = cfg.maxIterations || 3;
    this._runs = new Map();
    const req = ['_intent', '_providers', '_ranker', '_hw', '_planner', '_orchestrator', '_eval', '_verifier', '_report'];
    for (const r of req) if (!this[r]) throw new Error('TrainingService missing dependency: ' + r.slice(1));
  }

  // ── Stage 1: NL → structured intent (capabilities + eval plan) ──
  analyze(prompt) { return this._intent.analyze(prompt); }

  // ── Stage 2: discover + rank + recommend a dataset COMBINATION ──
  async discover(intent, opts = {}) {
    const candidates = await this._providers.discover(intent, opts);
    const ranked = this._ranker.rank(candidates, intent);
    const combination = this._ranker.recommendCombination(ranked, intent, opts);
    return { candidates: candidates.length, ranked, combination };
  }

  // ── Stage 3: plan method + config (hardware-aware) ──
  plan(intent, datasets, opts = {}) { return this._planner.plan(intent, datasets, this._hw.detect(), opts); }

  // Prepare a small real sample (download→validate→clean→normalize) for the chosen datasets.
  async _prepare(combination, intent, opts = {}) {
    const chosen = combination.datasets || [];
    const validations = chosen.map(d => this._validator ? this._validator.validate(d, []) : { datasetId: d.id, ok: true, flags: [] });
    const usable = chosen.filter((d, i) => validations[i].ok);
    let records = [];
    if (this._downloader) {
      const dl = await this._downloader.downloadAll(usable, { keepBuffer: true, concurrency: opts.concurrency || 3 });
      for (const r of dl) { if (r && r._buf) { for (const line of r._buf.toString('utf8').split('\n')) { if (line.trim()) { try { records.push(JSON.parse(line)); } catch (_) { records.push({ text: line }); } } } } }
    }
    const cleaned = this._cleaner ? this._cleaner.clean(records) : { records, removed: {} };
    const normalized = this._normalizer ? this._normalizer.normalize(cleaned.records, { source: 'combined' }) : { records: cleaned.records };
    let augmentation = null;
    if (this._augmentor) { const p = this._augmentor.plan(intent, normalized.records, { licenses: usable.map(d => d.license) }); augmentation = { plan: p }; }
    return { validations, usable, cleaning: cleaned.removed, normalizedCount: normalized.records.length, sample: normalized.records.slice(0, 5), augmentation };
  }

  // ── The full pipeline + iterative improvement loop ──
  async run(request, opts = {}) {
    const gate = this._gate('training:run', { op: 'run' });
    if (!gate.ok) return { status: 'denied', reason: gate.reason };

    const intent = typeof request === 'string' ? this.analyze(request) : (request.capabilities ? request : this.analyze(request.prompt || ''));
    const discovery = await this.discover(intent, opts.discovery || {});
    const prep = await this._prepare(discovery.combination, intent, opts);
    const hardware = this._hw.detect();
    let plan = this._planner.plan(intent, discovery.combination.datasets, hardware, opts.plan || {});

    // Baseline BEFORE training (so improvement is measurable). Needs a base-model runner.
    const baseRunner = opts.baseRunner || (this._models && this._models.runner ? this._models.runner(plan.baseModel) : null);
    const baseline = await this._verifier.baseline(intent, baseRunner, { model: plan.baseModel });

    const iterations = []; let training = null; let verification = null; let trainedRunner = null;
    const maxIter = opts.maxIterations || this._maxIterations;
    for (let i = 1; i <= maxIter; i++) {
      training = await this._orchestrator.train(plan, { hardware, allowSimulated: !!opts.allowSimulated, resumeFrom: opts.resumeFrom });
      if (training.status === 'cannot-run-locally') break; // honest stop — nothing to verify (no model produced)
      if (training.status !== 'completed') break;          // failed run — do not verify a non-model

      trainedRunner = opts.trainedRunnerFor ? opts.trainedRunnerFor(i, plan) : (opts.trainedRunner || (this._models && this._models.runner ? this._models.runner(training.run.artifact) : baseRunner));
      verification = await this._verifier.verify(intent, trainedRunner, baseline, { plan, iteration: i, userAccepted: opts.userAccepted, model: 'trained' });
      iterations.push({ iteration: i, successful: verification.successful, overall: verification.overall.current, failed: verification.failed });
      if (verification.successful || verification.shouldStop) break;
      plan = this._applyRecommendations(plan, verification.recommendations, discovery); // iterate: adjust + retrain
    }

    let benchmarks = null;
    if (this._bench && trainedRunner && training && training.status === 'completed') { try { benchmarks = await this._bench.runAll(trainedRunner); } catch (_) {} }

    const report = this._report.generate({ intent, plan, discovery, training, verification, benchmarks, iterations, hardware, preparation: prep });
    const id = svcRunId();
    this._runs.set(id, { id, intent, plan, discovery, training, verification, benchmarks, iterations, report, at: Date.now() });
    this._audit && this._audit.record && this._audit.record({ action: 'training.run', meta: { id, status: training ? training.status : 'none', successful: !!(verification && verification.successful) } });
    this._emit('training:run', { id, status: training ? training.status : 'none', successful: !!(verification && verification.successful) });
    return { runId: id, status: training ? training.status : 'none', successful: !!(verification && verification.successful), report };
  }

  // Verify an existing model against an intent (independent of a training run).
  async verify(modelRef, request, opts = {}) {
    const intent = typeof request === 'string' ? this.analyze(request) : request;
    const runner = opts.runner || (this._models && this._models.runner ? this._models.runner(modelRef) : null);
    const baseline = opts.baseline || await this._verifier.baseline(intent, opts.baseRunner || runner, { model: 'base' });
    return this._verifier.verify(intent, runner, baseline, { ...opts, model: modelRef });
  }

  report(runId) { const r = this._runs.get(runId); return r ? r.report : null; }
  status(runId) { const r = this._runs.get(runId); if (r) return { runId, status: r.training ? r.training.status : 'none', successful: !!(r.verification && r.verification.successful), iterations: r.iterations.length }; return this._orchestrator.status(runId); }
  providers() { return this._orchestrator._registry.list(); }
  capabilities() { return this._intent.known(); }
  hardware() { return this._hw.detect(); }

  // Deterministically fold recommendations into the next plan (iterative improvement).
  _applyRecommendations(plan, recs = [], discovery) {
    const next = JSON.parse(JSON.stringify(plan));
    for (const r of recs) {
      if (r.type === 'hyperparameters') { next.config.epochs = (next.config.epochs || 3) + 1; if (next.config.lora) next.config.lora.rank = Math.min(64, (next.config.lora.rank || 16) * 2); }
      else if (r.type === 'more-training') { next.stages = (next.stages || []).concat([{ name: 'stage-extra-' + (next.stages ? next.stages.length + 1 : 1), method: next.method, epochs: 1, curriculum: 'specialization' }]); }
      else if (r.type === 'add-dataset' && discovery && discovery.ranked) { const extra = discovery.ranked.find(d => !next.datasets.some(x => x.id === d.id)); if (extra) next.datasets.push({ id: extra.id, source: extra.source, numExamples: extra.numExamples, license: extra.license }); }
    }
    next._iteratedFrom = plan.createdAt; return next;
  }

  _gate(perm, meta) {
    if (this._permission && typeof this._permission.check === 'function') { try { if (this._permission.check(perm, meta || {}).decision === 'deny') return { ok: false, reason: 'permission denied: ' + perm }; } catch (_) {} }
    if (this._governance && typeof this._governance.gate === 'function') { try { if (this._governance.gate({ tool: 'training', permission: perm, meta }).decision === 'deny') return { ok: false, reason: 'governance denied' }; } catch (_) {} }
    return { ok: true };
  }
  _emit(ev, data) { if (this._bus && this._bus.emit) { try { this._bus.emit(ev, data); } catch (_) {} } }

  registerApi(api) {
    if (!api || typeof api.register !== 'function') return this;
    const OBJ = { type: 'object' };
    api.register({ name: 'training.analyze', version: '1.0.0', scopes: ['training:read'], response: OBJ, handler: async (i) => this.analyze((i && i.prompt) || '') });
    api.register({ name: 'training.discover', version: '1.0.0', scopes: ['training:read'], response: OBJ, handler: async (i) => this.discover(this.analyze((i && i.prompt) || ''), (i && i.opts) || {}) });
    api.register({ name: 'training.plan', version: '1.0.0', scopes: ['training:read'], response: OBJ, handler: async (i) => { const intent = this.analyze((i && i.prompt) || ''); const d = await this.discover(intent, (i && i.opts) || {}); return this.plan(intent, d.combination.datasets, (i && i.planOpts) || {}); } });
    api.register({ name: 'training.providers', version: '1.0.0', scopes: ['training:read'], response: OBJ, handler: async () => ({ providers: this.providers(), hardware: this.hardware() }) });
    api.register({ name: 'training.capabilities', version: '1.0.0', scopes: ['training:read'], response: OBJ, handler: async () => ({ capabilities: this.capabilities() }) });
    api.register({ name: 'training.status', version: '1.0.0', scopes: ['training:read'], response: OBJ, handler: async (i) => this.status(i && i.runId) });
    api.register({ name: 'training.report', version: '1.0.0', scopes: ['training:read'], response: OBJ, handler: async (i) => this.report(i && i.runId) });
    api.register({ name: 'training.run', version: '1.0.0', scopes: ['training:run'], response: OBJ, handler: async (i) => this.run((i && i.prompt) || '', (i && i.opts) || {}) });
    api.register({ name: 'training.verify', version: '1.0.0', scopes: ['training:run'], response: OBJ, handler: async (i) => this.verify(i && i.model, (i && i.prompt) || '', (i && i.opts) || {}) });
    return this;
  }
}

module.exports = { TrainingService };
