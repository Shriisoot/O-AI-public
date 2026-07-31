// ════════════════════════════════════════════════════════════════════
// O-AI Studio — AIBuilderEngine (the brain). Spec: Fable Part 2/8.
// Orchestrates the planners (it never does everything itself), produces an
// editable Blueprint with reasoning, and — only after approval — builds, validates,
// packages, documents, and stores the AI in the Library. Every stage is logged.
// Training is only ever one optional strategy chosen by the decision engine.
// ════════════════════════════════════════════════════════════════════
'use strict';
const I = require('./interfaces');
const { assertImplements } = I;

class AIBuilderEngine {
  constructor(cfg = {}) {
    this.capability = cfg.capabilityAnalyzer;
    this.extractor = cfg.requirementExtractor;
    this.goal = cfg.goalAnalyzer;
    this.planners = cfg.planners;                 // {knowledge,rag,memory,tool,workflow,agent,model,training,deployment,evaluation,mcp}
    this.blueprintGen = cfg.blueprintGenerator;
    this.cost = cfg.costEstimator;
    this.validation = cfg.validationEngine;
    this.packager = cfg.packageManager;
    this.docs = cfg.documentationGenerator;
    this.library = cfg.library;
    this.personalization = cfg.personalization || null;
    this._audit = cfg.audit || null; this._bus = cfg.bus || null;
    for (const k of ['capability', 'extractor', 'goal', 'planners', 'blueprintGen', 'validation', 'packager', 'library']) if (!this[k]) throw new Error('AIBuilderEngine missing dependency: ' + k);
  }

  analyze(description) { const requirements = this.extractor.extract(description); const goal = this.goal.analyze(description); return { requirements, goal }; }

  /** Run every planner over the requirements → a full set of plans (with reasoning). */
  plan(description) {
    const { requirements, goal } = this.analyze(description);
    const P = this.planners;
    const knowledge = P.knowledge.plan(requirements, goal);
    const rag = knowledge.strategy !== 'knowledge-index' ? P.rag.plan(requirements) : { strategy: 'not-used', reasoning: [] };
    const memory = P.memory.plan(requirements, goal);
    const tools = P.tool.plan(requirements);
    const workflows = P.workflow.plan(requirements);
    const agents = P.agent.plan(requirements);
    const model = P.model.plan(requirements, goal);
    const deployment = P.deployment.plan(requirements, model);
    const mcp = P.mcp.plan(requirements);
    const evaluation = P.evaluation.plan(requirements);
    const training = P.training.decide(requirements, { knowledge, tools });
    return { requirements, goal, plans: { knowledge, rag, memory, tools, workflows, agents, model, deployment, mcp, evaluation, training } };
  }

  /** Generate the editable Blueprint (shown to the user before building). */
  blueprint(description, opts = {}) {
    const { requirements, goal, plans } = this.plan(description);
    const cost = this.cost ? this.cost.estimate({ provider: plans.model.provider, training: plans.training, estimatedTokens: opts.estimatedTokens }) : null;
    const time = estimateTime(plans);
    let bp = this.blueprintGen.generate(goal, { ...plans, name: opts.name }, cost, time);
    if (this.personalization) bp = this.personalization.personalize(bp);
    this._log('studio.blueprint', { name: bp.name, training: plans.training.strategy });
    this._emit('studio:blueprint', { name: bp.name });
    return bp;
  }

  /**
   * Build the AI from an APPROVED blueprint: assemble package → validate → document
   * → store in the library. Real knowledge-index/tool-install/training run via
   * injected seams (opts.knowledgeIndexer / toolInstaller / trainer); otherwise
   * they are recorded as planned. Never "done" until validation passes.
   */
  async build(blueprint, opts = {}) {
    if (!blueprint) return { ok: false, error: 'no blueprint' };
    if (!blueprint.approved && !opts.autoApprove) return { ok: false, error: 'blueprint must be approved before building' };
    const t0 = Date.now();
    this._emit('studio:build:start', { name: blueprint.name });

    // Build stages (each real op is a seam; recorded either way)
    const stages = [];
    let indexedDocs = 0;
    if (opts.knowledgeIndexer && (blueprint.knowledge && blueprint.knowledge.sources || []).length) {
      try { const r = await opts.knowledgeIndexer(blueprint.knowledge); indexedDocs = (r && r.indexed) || 0; stages.push({ stage: 'knowledge-index', ok: true, indexed: indexedDocs }); }
      catch (e) { stages.push({ stage: 'knowledge-index', ok: false, error: e.message }); }
    } else stages.push({ stage: 'knowledge-index', ok: true, planned: true, strategy: blueprint.knowledge && blueprint.knowledge.strategy });
    stages.push({ stage: 'memory-init', ok: true, type: blueprint.memory && blueprint.memory.type });
    stages.push({ stage: 'tools', ok: true, count: (blueprint.tools || []).length });
    stages.push({ stage: 'agents', ok: true, count: (blueprint.agents || []).length });
    const trainingRequired = !!(blueprint.training && blueprint.training.required);
    if (trainingRequired && opts.trainer) { try { const r = await opts.trainer(blueprint.training); stages.push({ stage: 'training', ok: !!(r && r.ok), detail: r }); } catch (e) { stages.push({ stage: 'training', ok: false, error: e.message }); } }
    else if (trainingRequired) {
      // The planner decided this AI genuinely needs fine-tuning, but no trainer is wired
      // up (e.g. Remote Training / Kaggle isn't configured) — this is NOT the same as
      // "training wasn't needed" and must NOT report success. Silently marking this ok:true
      // was exactly the "says done but isn't" bug: an AI that needs training but never got
      // it would still certify as production-ready.
      stages.push({ stage: 'training', ok: false, skipped: true, error: 'This AI needs fine-tuning (' + blueprint.training.strategy + ') but no trainer is configured — set up Remote Training (Kaggle) in Settings, or approve the RAG/prompt-grounded fallback instead.' });
    }
    else stages.push({ stage: 'training', ok: true, skipped: true, notRequired: true, strategy: blueprint.training && blueprint.training.strategy });

    // Package
    const buildSummary = { stages, indexedDocs };
    const pkg = this.packager.pack(blueprint, { version: opts.version, author: opts.author, indexedDocs, buildSummary });

    // Validate (never complete just because build finished)
    const validation = await this.validation.validate(pkg, { runner: opts.runner, intent: opts.intent, baseline: opts.baseline });

    // Documentation
    const documentation = this.docs ? this.docs.generate(blueprint, validation) : null;
    pkg.documentation = documentation;
    pkg.evaluationResults = validation.capabilityResults;
    pkg.benchmarkResults = validation.benchmark;

    // Store in library (versioned)
    const ai = this.library.create(pkg, validation, { tags: opts.tags, folder: opts.folder });

    const durationMs = Date.now() - t0;
    this._emit('studio:build:end', { name: blueprint.name, certification: validation.certification, productionReady: validation.productionReady });
    this._log('studio.build', { name: blueprint.name, certification: validation.certification, ok: validation.productionReady });
    return { ok: true, aiId: ai.id, ai, package: pkg, validation, report: validation.report, documentation, durationMs, productionReady: validation.productionReady, certification: validation.certification };
  }

  /** Convenience: describe → blueprint → (approve) → build. */
  async createAI(description, opts = {}) {
    const bp = this.blueprint(description, opts);
    if (opts.approve || opts.autoApprove) bp.approved = true;
    if (!bp.approved) return { ok: false, needsApproval: true, blueprint: bp };
    const built = await this.build(bp, { ...opts, autoApprove: true });
    return { ok: built.ok, blueprint: bp, ...built };
  }

  _emit(ev, d) { if (this._bus && this._bus.emit) { try { this._bus.emit(ev, d); } catch (_) {} } }
  _log(a, m) { if (this._audit && this._audit.record) { try { this._audit.record({ action: a, meta: m }); } catch (_) {} } }
}

function estimateTime(plans) {
  let sec = 5;
  const kn = (plans.knowledge && plans.knowledge.sources || []).length; sec += kn * 8;
  if (plans.training && plans.training.required) sec += 1800;
  return { indexSec: kn * 8, buildSec: sec, human: sec > 120 ? Math.round(sec / 60) + ' min' : sec + ' sec' };
}

assertImplements(AIBuilderEngine.prototype, I.IAIBuilderEngine, 'AIBuilderEngine');
module.exports = { AIBuilderEngine };
