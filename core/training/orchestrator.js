// ════════════════════════════════════════════════════════════════════
// O-AI Training — TrainingOrchestrator
// Spec: _SPEC_Training_M21.md Decision 1. Owns the training LIFECYCLE (config →
// checkpoint mgmt → execution → status) and is INDEPENDENT of the execution
// backend. Auto-detects hardware, auto-selects an ITrainingEngine provider whose
// canRun() holds (by priority). If NO provider can run on this host it does NOT
// fake success — it detects the limitation, explains why, recommends compatible
// providers, exports a portable (resumable) training job, and supports resume
// from checkpoint after migration. Business logic never touches a training lib.
// ════════════════════════════════════════════════════════════════════
'use strict';

class TrainingOrchestrator {
  /** @param {{registry, hardwareDetector, audit?, bus?}} cfg */
  constructor(cfg = {}) {
    this._registry = cfg.registry;          // TrainingProviderRegistry (ITrainingEngine providers)
    this._hw = cfg.hardwareDetector;         // IHardwareDetector
    this._audit = cfg.audit || null; this._bus = cfg.bus || null;
    if (!this._registry) throw new Error('TrainingOrchestrator requires a provider registry');
  }

  detectHardware() { return this._hw ? this._hw.detect() : { gpu: { present: false }, ramGb: 0, cpuCores: 0 }; }

  /** Choose the highest-priority provider whose canRun() holds. */
  select(plan, hardware, opts = {}) {
    const hw = hardware || this.detectHardware();
    const evals = this._registry.all().map(p => ({ provider: p, verdict: safeCanRun(p, plan, hw, opts) }));
    const chosen = evals.find(e => e.verdict.ok);
    return { chosen: chosen ? chosen.provider : null, evals, hardware: hw };
  }

  /** Providers that could run this job elsewhere (with what they'd need + estimate/cost). */
  recommendations(plan, hardware, evals) {
    const hw = hardware || this.detectHardware();
    const list = evals || this._registry.all().map(p => ({ provider: p, verdict: safeCanRun(p, plan, hw, {}) }));
    return list
      .filter(e => e.provider.recommendable && !e.verdict.ok)
      .map(e => ({ id: e.provider.id, name: e.provider.describe().name, requirements: e.provider.requirements(), blockedBy: e.verdict.reasons, estimate: safeEstimate(e.provider, plan, hw) }))
      .sort((a, b) => (a.estimate.costUsd || 0) - (b.estimate.costUsd || 0));
  }

  /** Portable, resumable job spec (uses the first exportable provider, else a generic export). */
  exportJob(plan, opts = {}) {
    const exporter = this._registry.get(opts.via) || this._registry.all().find(p => p.recommendable) || this._registry.all()[0];
    return exporter ? exporter.export(plan, opts) : { kind: 'oai-training-job', version: 1, baseModel: plan.baseModel, method: plan.method, datasets: plan.datasets, config: plan.config, resumeFrom: opts.resumeFrom || null };
  }

  /**
   * Run training through the selected provider. Returns a UNIFIED outcome.
   * When nothing can run locally → { status:'cannot-run-locally', … } (never faked success).
   */
  async train(plan, opts = {}) {
    const { chosen, evals, hardware } = this.select(plan, opts.hardware, opts);
    this._emit('training:orchestrate', { model: plan.baseModel, method: plan.method, provider: chosen ? chosen.id : null });
    if (!chosen) {
      const reasons = evals.filter(e => !e.provider.simulated).flatMap(e => e.verdict.reasons.map(r => `${e.provider.id}: ${r}`));
      const recommendations = this.recommendations(plan, hardware, evals);
      const jobExport = this.exportJob(plan, opts);
      this._audit && this._audit.record && this._audit.record({ action: 'training.cannot_run_locally', meta: { model: plan.baseModel, reasons: reasons.slice(0, 6) } });
      return {
        status: 'cannot-run-locally', trained: false, hardware,
        message: 'This machine cannot execute this training job. It has not been faked — here is why and where to run it.',
        reasons, recommendations, jobExport,
        resumeSupported: true,
      };
    }
    const run = await chosen.train(plan, opts);
    return { status: run.status, trained: run.status === 'completed', provider: chosen.id, simulated: !!run.simulated, hardware, run };
  }

  /** Resume an interrupted job (possibly after migrating to another provider). */
  async resume(ref, opts = {}) {
    const providerId = opts.provider; const p = providerId ? this._registry.get(providerId) : null;
    if (p) { const run = await p.resume(ref, opts); return { status: run.status, provider: p.id, run }; }
    // no provider hint → re-select for the plan and resume there
    const { chosen } = this.select(opts.plan || {}, opts.hardware, opts);
    if (!chosen) return { status: 'cannot-run-locally', trained: false, message: 'No provider can resume here — export/migrate the job.' };
    const run = await chosen.resume(ref, opts);
    return { status: run.status, provider: chosen.id, run };
  }

  status(runId) { for (const p of this._registry.all()) { const s = p.status(runId); if (s) return s; } return null; }

  _emit(ev, data) { if (this._bus && this._bus.emit) { try { this._bus.emit(ev, data); } catch (_) {} } }
}

function safeCanRun(p, plan, hw, opts) { try { const v = p.canRun(plan, hw, opts) || {}; return { ok: !!v.ok, reasons: v.reasons || [] }; } catch (e) { return { ok: false, reasons: ['canRun error: ' + e.message] }; } }
function safeEstimate(p, plan, hw) { try { return p.estimate(plan, hw) || {}; } catch (_) { return {}; } }

module.exports = { TrainingOrchestrator };
