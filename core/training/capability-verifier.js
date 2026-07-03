// ════════════════════════════════════════════════════════════════════
// O-AI Training — CapabilityVerifier (ICapabilityVerifier) — THE honesty gate
// Spec: _SPEC_Training_M21.md Decision 3. Training is NEVER "successful" just
// because it completed. Every requested capability is turned into measurable eval
// objectives; each is scored independently on the TRAINED model and compared to
// the BASE model (real improvement). Per capability: Baseline / Current /
// Improvement / Confidence / Pass|Needs-Improvement. On shortfall: identify weak
// capabilities + likely missing/low-quality datasets and recommend datasets /
// preprocessing / hyperparameters / stages / curriculum / stop. Independent of
// the Training Engine; all results + history recorded for future comparison.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { ICapabilityVerifier, assertImplements } = require('./interfaces');
const { datasetDomains } = require('./ranking');

class CapabilityVerifier {
  /** @param {{evaluationEngine, history?, requireImprovement?, minImprovement?, maxIterations?}} cfg */
  constructor(cfg = {}) {
    if (!cfg.evaluationEngine) throw new Error('CapabilityVerifier requires an evaluationEngine');
    this._eval = cfg.evaluationEngine;
    this._history = cfg.history || inMemoryHistory();
    this._requireImprovement = cfg.requireImprovement !== false; // default: real gain required
    this._minImprovement = cfg.minImprovement != null ? cfg.minImprovement : 0.02;
    this._maxIterations = cfg.maxIterations || 3;
  }

  /** Establish BASELINE capability scores on the base (untrained) model. */
  async baseline(intent, baseRunner, opts = {}) {
    const perCap = await this._scoreCapabilities(intent, baseRunner, opts);
    const record = { kind: 'baseline', at: new Date().toISOString(), model: opts.model || 'base', capabilities: perCap.scores, overall: perCap.overall };
    this._history.record(record);
    return { capabilities: perCap.scores, byTask: perCap.byTask, overall: perCap.overall, at: record.at };
  }

  /** VERIFY the trained model against the requested capabilities + baseline. Gates success honestly. */
  async verify(intent, trainedRunner, baseline, opts = {}) {
    const cur = await this._scoreCapabilities(intent, trainedRunner, opts);
    const base = (baseline && baseline.capabilities) || {};
    const results = (intent.capabilities || []).map(c => {
      const currentScore = cur.scores[c.id] != null ? cur.scores[c.id] : 0;
      const baselineScore = base[c.id] != null ? base[c.id] : 0;
      const improvement = round(currentScore - baselineScore);
      const nPrompts = (c.evalTasks || []).reduce((s, t) => s + (t.prompts || []).length, 0);
      const pass = currentScore >= c.threshold && (!this._requireImprovement || improvement >= this._minImprovement || baselineScore >= c.threshold);
      return {
        id: c.id, name: c.name, domain: c.domain, weight: c.weight,
        baselineScore, currentScore, improvement,
        confidence: this._confidence(nPrompts, currentScore, c.threshold),
        threshold: c.threshold, pass, status: pass ? 'pass' : 'needs-improvement',
      };
    });

    const required = results.filter(r => true); // all requested capabilities are required unless caller filters
    const failed = required.filter(r => !r.pass);
    const objectivesMet = failed.length === 0;
    const overallImprovement = round(cur.overall - (baseline ? baseline.overall : 0));
    const improvedOverBaseline = overallImprovement >= this._minImprovement;
    const userAccepted = !!opts.userAccepted;
    // "successful" NEVER means "training finished" — it means verified objectives + real gain (or explicit user acceptance).
    const successful = userAccepted || (objectivesMet && (!this._requireImprovement || improvedOverBaseline));

    const iteration = opts.iteration || 1;
    const weaknesses = this._weaknessAnalysis(failed, intent, opts.plan);
    const recommendations = successful ? [] : this._recommend(failed, weaknesses, intent, opts, iteration, overallImprovement);
    const shouldStop = successful || iteration >= this._maxIterations || (recommendations.some(r => r.type === 'stop'));

    const report = {
      successful, objectivesMet, improvedOverBaseline, overallImprovement, userAccepted,
      capabilities: results, failed: failed.map(f => f.id), weaknesses,
      recommendations, shouldStop, iteration,
      datasetContribution: this._contribution(intent, opts.plan, results),
      overall: { baseline: baseline ? baseline.overall : 0, current: cur.overall },
      verdict: successful ? 'VERIFIED — capabilities demonstrably improved above thresholds'
        : `NOT VERIFIED — ${failed.length} capability(ies) below threshold or no real improvement; training is NOT considered successful`,
    };
    this._history.record({ kind: 'verify', at: new Date().toISOString(), model: opts.model || 'trained', iteration, successful, capabilities: cur.scores, overall: cur.overall });
    return report;
  }

  history(filter) { return this._history.list(filter); }

  // ── internals ──
  async _scoreCapabilities(intent, runner, opts) {
    const tasks = (intent.capabilities || []).flatMap(c => (c.evalTasks || []).map(t => ({ ...t, capability: c.id })));
    const res = await this._eval.evaluate(tasks, runner, opts);
    const scores = {}; (intent.capabilities || []).forEach(c => { scores[c.id] = res.byCapability[c.id] != null ? res.byCapability[c.id] : 0; });
    return { scores, byTask: res.tasks, overall: res.overall };
  }
  _confidence(nPrompts, score, threshold) {
    const sample = Math.min(1, nPrompts / 4);            // more probes ⇒ more confidence
    const margin = Math.min(1, Math.abs(score - threshold) / 0.3); // clearer verdict ⇒ more confidence
    return round(0.4 + 0.35 * sample + 0.25 * margin);
  }
  _weaknessAnalysis(failed, intent, plan) {
    const chosen = (plan && plan.datasets) || [];
    return failed.map(f => {
      const covering = chosen.filter(d => datasetDomains({ id: d.id, name: d.id, description: '', task: d.task }).includes(f.domain));
      return {
        capability: f.id, domain: f.domain, currentScore: f.currentScore, improvement: f.improvement,
        likelyCause: covering.length === 0 ? 'no dataset covered this capability domain'
          : f.improvement <= 0 ? 'datasets present but training produced no gain (data quality / hyperparameters)'
          : 'partial gain — needs more/better data or more training',
        coveringDatasets: covering.map(d => d.id),
      };
    });
  }
  _recommend(failed, weaknesses, intent, opts, iteration, overallImprovement) {
    const recs = [];
    for (const w of weaknesses) {
      if (w.likelyCause.startsWith('no dataset')) recs.push({ type: 'add-dataset', capability: w.capability, action: `discover datasets for "${w.domain}" capability "${w.capability}"`, detail: 'coverage gap — missing training signal' });
      else if (w.improvement <= 0) { recs.push({ type: 'hyperparameters', capability: w.capability, action: 'increase epochs and/or LoRA rank; verify data quality', detail: 'no measurable gain from current data' }); recs.push({ type: 'preprocessing', capability: w.capability, action: 're-clean + augment (paraphrase/CoT) this capability’s data', detail: 'likely low-quality or too-small signal' }); }
      else recs.push({ type: 'more-training', capability: w.capability, action: 'add a specialization stage on this capability', detail: 'partial improvement — continue training' });
    }
    if (failed.some(f => f.domain) && new Set(failed.map(f => f.domain)).size > 1) recs.push({ type: 'curriculum', action: 'reorder stages: foundation → weakest specialization last', detail: 'multi-domain weakness' });
    // stop if we are out of iterations OR gains have plateaued
    const plateau = overallImprovement < this._minImprovement && iteration > 1;
    if (iteration >= this._maxIterations || plateau) recs.push({ type: 'stop', action: 'stop iterating and present the report for user acceptance', detail: plateau ? 'improvement has plateaued' : 'reached max iterations' });
    return recs;
  }
  _contribution(intent, plan, results) {
    const chosen = (plan && plan.datasets) || []; const map = {};
    for (const d of chosen) { const doms = datasetDomains({ id: d.id, name: d.id, description: '', task: d.task }); map[d.id] = results.filter(r => doms.includes(r.domain)).map(r => ({ capability: r.id, improvement: r.improvement })); }
    return map;
  }
}

function inMemoryHistory() { const arr = []; return { record: (r) => { arr.push(r); return r; }, list: (f) => f && f.kind ? arr.filter(x => x.kind === f.kind) : arr.slice() }; }
function round(n) { return Math.round((+n || 0) * 1000) / 1000; }

assertImplements(CapabilityVerifier.prototype, ICapabilityVerifier, 'CapabilityVerifier');
module.exports = { CapabilityVerifier, inMemoryHistory };
