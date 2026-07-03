// ════════════════════════════════════════════════════════════════════
// O-AI Training — TrainingPlanner (ITrainingPlanner)
// Spec: _SPEC_Training_M21.md §5. Given the intent, chosen datasets, and detected
// hardware, recommends a training METHOD (LoRA/QLoRA/SFT/DPO/ORPO/adapter/
// continued-pretrain) + a full CONFIG (lr/epochs/batch/optimizer/scheduler/
// precision/ctx/eval+checkpoint freq/early-stop) and a multi-stage / curriculum
// plan. Base models are a configurable registry (NOT hardcoded to one model).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { ITrainingPlanner, assertImplements } = require('./interfaces');

// Base-model registry by target type (extensible via cfg.baseModels).
const DEFAULT_BASE = {
  code: { id: 'Qwen2.5-Coder-3B-Instruct', sizeB: 3 },
  security: { id: 'Qwen2.5-3B-Instruct', sizeB: 3 },
  reasoning: { id: 'Qwen2.5-3B-Instruct', sizeB: 3 },
  chat: { id: 'Qwen2.5-3B-Instruct', sizeB: 3 },
  general: { id: 'Qwen2.5-3B-Instruct', sizeB: 3 },
};

class TrainingPlanner {
  constructor(cfg = {}) { this._base = Object.assign({}, DEFAULT_BASE, cfg.baseModels || {}); this._detector = cfg.hardwareDetector || null; }

  /** Produce a training plan. `datasets` = chosen combination; `hardware` = detected host. */
  plan(intent, datasets = [], hardware = null, opts = {}) {
    const base = opts.baseModel || this._base[intent.modelType] || this._base.general;
    const examples = datasets.reduce((s, d) => s + (d.numExamples || 0), 0) || opts.datasetExamples || 5000;
    const gpu = hardware && hardware.gpu && hardware.gpu.present ? hardware.gpu : null;
    const vram = gpu ? gpu.vramGb : 0;

    // Method selection — honest about the host.
    let method = opts.method;
    if (!method) {
      if (opts.objective === 'preference' || opts.hasPreferenceData) method = vram >= 24 ? 'dpo' : 'orpo';
      else if (opts.objective === 'pretrain') method = 'continued-pretrain';
      else if (!gpu || vram < 6) method = 'qlora';       // low/no VRAM ⇒ 4-bit QLoRA (or export via orchestrator)
      else if (vram < 16) method = 'lora';
      else method = examples > 50000 ? 'sft' : 'lora';
    }

    const config = this._config(method, examples, base.sizeB, vram, opts);
    const stages = this._stages(intent, datasets, method, config, opts);
    const plan = {
      intentPrompt: intent.prompt, modelType: intent.modelType,
      baseModel: base.id, modelSizeB: base.sizeB, method,
      datasets: datasets.map(d => ({ id: d.id, source: d.source, numExamples: d.numExamples, license: d.license })),
      datasetExamples: examples, config, stages,
      capabilities: (intent.capabilities || []).map(c => c.id),
      createdAt: new Date().toISOString(),
    };
    if (this._detector) { try { plan.estimate = this._detector.estimate(plan, hardware); } catch (_) {} }
    return plan;
  }

  _config(method, examples, sizeB, vram, opts) {
    const isPeft = method === 'lora' || method === 'qlora' || method === 'adapter';
    const precision = method === 'qlora' ? 'int4' : (vram >= 16 ? 'bf16' : 'fp16');
    const epochs = opts.epochs || (examples < 2000 ? 4 : examples < 20000 ? 3 : 2);
    const batchSize = vram >= 24 ? 8 : vram >= 12 ? 4 : vram >= 6 ? 2 : 1;
    const gradAccum = Math.max(1, Math.round(16 / batchSize));
    const cfg = {
      learningRate: isPeft ? 2e-4 : (method === 'dpo' || method === 'orpo' ? 5e-6 : 2e-5),
      epochs, batchSize, gradAccumSteps: gradAccum, optimizer: vram && vram < 12 ? 'adamw_8bit' : 'adamw',
      scheduler: 'cosine', warmupRatio: 0.03, precision, contextLength: opts.contextLength || 2048,
      weightDecay: 0.01, maxGradNorm: 1.0,
      evalEverySteps: 100, checkpointEverySteps: 200, earlyStopping: { patience: 2, metric: 'eval_loss', mode: 'min' },
      saveTotalLimit: 3, seed: opts.seed || 42,
    };
    if (isPeft) cfg.lora = { rank: method === 'qlora' ? 16 : 32, alpha: 32, dropout: 0.05, targetModules: ['q_proj', 'k_proj', 'v_proj', 'o_proj'] };
    if (method === 'qlora') cfg.quantization = { bits: 4, type: 'nf4', doubleQuant: true };
    return cfg;
  }

  _stages(intent, datasets, method, config, opts) {
    const domains = Array.from(new Set((intent.capabilities || []).map(c => c.domain)));
    // Curriculum: broad/general first, then specialized — only when multiple domains warrant it.
    if (opts.multiStage === false || domains.length < 2) return [{ name: 'main', method, epochs: config.epochs, datasets: datasets.map(d => d.id) }];
    const order = ['general', 'programming', 'security'];
    const sorted = domains.slice().sort((a, b) => order.indexOf(a) - order.indexOf(b));
    return sorted.map((dom, i) => ({
      name: `stage-${i + 1}-${dom}`, method, epochs: i === 0 ? Math.max(1, config.epochs - 1) : config.epochs,
      datasets: datasets.filter(d => (d.id || '').toLowerCase().includes(dom) || dom === 'general').map(d => d.id),
      curriculum: i === 0 ? 'foundation' : 'specialization',
    }));
  }
}

assertImplements(TrainingPlanner.prototype, ITrainingPlanner, 'TrainingPlanner');
module.exports = { TrainingPlanner, DEFAULT_BASE };
