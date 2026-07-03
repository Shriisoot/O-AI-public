// ════════════════════════════════════════════════════════════════════
// O-AI Training — TrainingReportGenerator (ITrainingReportGenerator)
// Spec: _SPEC_Training_M21.md Decision 3 (Reporting). Produces the Capability
// Report: requested vs learned capabilities, per-capability scores + improvement
// over baseline, failed capabilities, dataset contribution analysis, benchmark
// results, weakness analysis, and recommended next actions — plus a human
// summary. Pure formatter over the pipeline records (no side effects).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { ITrainingReportGenerator, assertImplements } = require('./interfaces');

class TrainingReportGenerator {
  /** @param {object} ctx { intent, plan, discovery, training, verification, benchmarks, iterations, hardware } */
  generate(ctx = {}) {
    const intent = ctx.intent || {}; const ver = ctx.verification || {}; const plan = ctx.plan || {};
    const caps = ver.capabilities || [];
    const requested = (intent.capabilities || []).map(c => c.id);
    const learned = caps.filter(c => c.pass).map(c => c.id);
    const failed = caps.filter(c => !c.pass).map(c => c.id);
    const training = ctx.training || {};

    const report = {
      title: `Training Report — ${plan.baseModel || 'model'} (${plan.method || 'n/a'})`,
      generatedAt: new Date().toISOString(),
      request: intent.prompt || null, modelType: intent.modelType || null,
      hardware: ctx.hardware || null,
      // outcome — honest about whether it even ran
      outcome: {
        status: training.status || 'unknown',
        trained: !!training.trained,
        provider: training.provider || null,
        simulated: !!training.simulated,
        successful: !!ver.successful,
        verdict: ver.verdict || (training.status === 'cannot-run-locally' ? training.message : 'no verification performed'),
      },
      // capabilities
      requestedCapabilities: requested, learnedCapabilities: learned, failedCapabilities: failed,
      capabilityScores: caps.map(c => ({ id: c.id, name: c.name, baseline: c.baselineScore, current: c.currentScore, improvement: c.improvement, confidence: c.confidence, threshold: c.threshold, status: c.status })),
      improvementOverBaseline: ver.overallImprovement != null ? ver.overallImprovement : null,
      // data + training
      datasets: (plan.datasets || []).map(d => ({ id: d.id, source: d.source, examples: d.numExamples, license: d.license })),
      datasetContribution: ver.datasetContribution || {},
      trainingConfig: plan.config ? { method: plan.method, epochs: plan.config.epochs, lr: plan.config.learningRate, precision: plan.config.precision, stages: (plan.stages || []).length } : null,
      metrics: training.run && training.run.metrics ? { steps: training.run.metrics.steps, finalLoss: training.run.metrics.finalLoss } : null,
      benchmarks: ctx.benchmarks || null,
      // analysis + next actions
      weaknessAnalysis: ver.weaknesses || [],
      recommendedNextActions: ver.recommendations || (training.recommendations ? training.recommendations.map(r => ({ type: 'run-elsewhere', action: `use provider ${r.id}`, detail: r.requirements })) : []),
      iterations: (ctx.iterations || []).map((it, i) => ({ iteration: i + 1, successful: it.successful, overall: it.overall, failed: it.failed })),
    };
    report.text = this._text(report, training);
    return report;
  }

  _text(r, training) {
    const L = [];
    L.push(`# ${r.title}`);
    L.push(`Request: ${r.request || '(none)'}  •  ${r.generatedAt}`);
    if (training.status === 'cannot-run-locally') {
      L.push('');
      L.push('⚠️  TRAINING DID NOT RUN ON THIS MACHINE (not faked).');
      L.push(training.message || '');
      (r.recommendedNextActions || []).slice(0, 5).forEach(a => L.push(`  → ${a.action} — ${a.detail || ''}`));
      return L.join('\n');
    }
    L.push('');
    L.push(`Outcome: ${r.outcome.successful ? '✅ VERIFIED SUCCESS' : '❌ NOT VERIFIED'} — ${r.outcome.verdict}`);
    if (r.outcome.simulated) L.push('   (provider: SIMULATED — no real model was produced; scores reflect the test harness)');
    L.push(`Overall improvement over baseline: ${r.improvementOverBaseline}`);
    L.push('');
    L.push('Capabilities:');
    r.capabilityScores.forEach(c => L.push(`  ${c.status === 'pass' ? '✓' : '✗'} ${c.name}: ${c.baseline} → ${c.current} (Δ${c.improvement}, conf ${c.confidence}, thr ${c.threshold})`));
    if (r.failedCapabilities.length) {
      L.push('');
      L.push('Recommended next actions:');
      (r.recommendedNextActions || []).forEach(a => L.push(`  → [${a.type}] ${a.action}${a.detail ? ' — ' + a.detail : ''}`));
    }
    return L.join('\n');
  }
}

assertImplements(TrainingReportGenerator.prototype, ITrainingReportGenerator, 'TrainingReportGenerator');
module.exports = { TrainingReportGenerator };
