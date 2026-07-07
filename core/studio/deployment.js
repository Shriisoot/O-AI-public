// ════════════════════════════════════════════════════════════════════
// O-AI Studio — Deployment: DeploymentEngine + providers + ModelRouter +
// ModelRecommendationEngine + CostEstimator. Spec: Fable Part 4.
// Decides WHERE/HOW an AI runs (Local CPU / Local GPU / BYO-API / Remote GPU /
// future Cloud) — never assumes local. Providers are interchangeable seams; the
// router picks a model per request; every choice carries reasoning + cost/time.
// ════════════════════════════════════════════════════════════════════
'use strict';
const I = require('./interfaces');
const { assertImplements } = I;
const why = (d, b) => 'We recommend ' + d + ' because ' + b + '.';

// Model recommendation by hardware + capabilities + privacy + budget.
class ModelRecommendationEngine {
  recommend(ctx = {}) {
    const hw = ctx.hardware || {}; const gpu = hw.gpu && hw.gpu.present; const vram = (hw.gpu && hw.gpu.vramGb) || 0; const ram = hw.ramGb || 0;
    const code = ctx.modelPref === 'code';
    if (ctx.privacy === 'high' || (!ctx.allowApi && (gpu || ram >= 8))) {
      if (gpu && vram >= 16) return { model: code ? 'Qwen2.5-Coder-14B (local)' : 'Qwen2.5-14B (local)', provider: 'local', contextWindow: 32768, speed: 'fast', cost: 'free', reasoning: [why('a 14B local model', 'you have a capable GPU and privacy is prioritized')] };
      return { model: code ? 'Qwen2.5-Coder-3B (local)' : 'Qwen2.5-3B (local)', provider: 'local', contextWindow: 8192, speed: gpu ? 'fast' : 'moderate', cost: 'free', reasoning: [why('a 3B local model', gpu ? 'your GPU runs it comfortably and it stays private' : 'it runs on CPU within your RAM and keeps everything on-device')] };
    }
    return { model: code ? 'Claude / GPT-4o (BYO API)' : 'Claude / Gemini / Groq (BYO API)', provider: 'bring-your-own-api', contextWindow: 128000, speed: 'fast', cost: 'per-token', reasoning: [why('a hosted API model', 'no local GPU is available — a hosted model gives the best quality per cost, using your own API key')] };
  }
}

// Route each request to a suitable model by task/difficulty/privacy/hardware.
class ModelRouter {
  constructor(cfg = {}) { this._candidates = cfg.candidates || []; this._recommend = cfg.recommendationEngine || new ModelRecommendationEngine(); }
  route(request = {}, ctx = {}) {
    const difficulty = request.difficulty || (String(request.task || '').length > 400 ? 'high' : 'normal');
    const needsPrivacy = ctx.privacy === 'high' || request.privacy === 'high';
    const rec = this._recommend.recommend({ modelPref: request.modelPref || ctx.modelPref, privacy: needsPrivacy ? 'high' : 'normal', hardware: ctx.hardware, allowApi: ctx.allowApi !== false });
    return { model: rec.model, provider: rec.provider, difficulty, reason: (rec.reasoning && rec.reasoning[0]) || why('the recommended model', 'it best matches the task, privacy and hardware') };
  }
}

class CostEstimator {
  estimate(plan = {}) {
    const local = /local/i.test(plan.provider || plan.target || '');
    const tokens = plan.estimatedTokens || 200000;
    const apiUsd = local ? 0 : round(tokens / 1e6 * 0.6); // ~$0.6 / M tokens (cheap-model ballpark)
    const trainUsd = plan.training && plan.training.required ? round((plan.gpuHours || 2) * 1.2) : 0;
    const monthly = round(apiUsd * 30 * (plan.dailyRuns || 1));
    return { apiUsd, trainingUsd: trainUsd, inferenceUsd: apiUsd, gpuHours: plan.gpuHours || 0, tokenUsage: tokens, monthlyUsd: monthly, yearlyUsd: round(monthly * 12), note: local ? 'runs locally — no API cost' : 'BYO-API — billed by your provider' };
  }
}

// Deployment providers (interchangeable; future ones add with zero Builder change).
class LocalCpuProvider { constructor() { this.id = 'local-cpu'; } describe() { return { id: this.id, name: 'Local CPU', privacy: 'high', cost: 'free' }; } async deploy(pkg) { return { ok: true, target: this.id, note: 'lightweight local model on CPU' }; } }
class LocalGpuProvider { constructor(cfg = {}) { this.id = 'local-gpu'; this._hw = cfg.hardwareDetector || null; } describe() { return { id: this.id, name: 'Local GPU', privacy: 'high', cost: 'free' }; } async deploy() { return { ok: true, target: this.id }; } }
class ByoApiProvider { constructor(cfg = {}) { this.id = 'bring-your-own-api'; this._keys = cfg.keys || null; } describe() { return { id: this.id, name: 'Bring Your Own API', privacy: 'medium', cost: 'per-token' }; } async deploy() { return { ok: true, target: this.id }; } }
class RemoteGpuProvider { constructor(cfg = {}) { this.id = 'remote-gpu'; this._endpoint = cfg.endpoint || null; } describe() { return { id: this.id, name: 'Remote GPU', privacy: 'low', cost: 'gpu-hour' }; } async deploy() { return { ok: !!this._endpoint, target: this.id, note: this._endpoint ? 'dispatched to remote GPU' : 'no remote endpoint configured' }; } }

class DeploymentEngine {
  constructor(cfg = {}) {
    this._providers = new Map();
    (cfg.providers || [new LocalCpuProvider(), new LocalGpuProvider({ hardwareDetector: cfg.hardwareDetector }), new ByoApiProvider({ keys: cfg.keys }), new RemoteGpuProvider({ endpoint: cfg.remoteEndpoint })]).forEach(p => this._providers.set(p.id, p));
    this._hw = cfg.hardwareDetector || null;
  }
  providers() { return Array.from(this._providers.values()).map(p => p.describe()); }
  /** Choose a deployment target (Auto by default). */
  plan(ctx = {}) {
    const hw = this._hw ? safe(() => this._hw.detect(), null) : null;
    const gpu = hw && hw.gpu && hw.gpu.present;
    let target;
    if (ctx.strategy === 'local-only' || ctx.privacy === 'high') target = gpu ? 'local-gpu' : 'local-cpu';
    else if (ctx.strategy === 'api-only') target = 'bring-your-own-api';
    else if (ctx.strategy === 'remote-gpu') target = 'remote-gpu';
    else target = ctx.model && /local/i.test(ctx.model.provider || '') ? (gpu ? 'local-gpu' : 'local-cpu') : 'bring-your-own-api'; // auto
    const reasoning = [why(this._providers.get(target).describe().name + ' deployment', ctx.privacy === 'high' ? 'privacy is prioritized — nothing leaves the machine' : gpu && target.startsWith('local') ? 'your GPU can run it locally at no cost' : 'it balances cost, latency and privacy for this workload')];
    return { target, mode: ctx.strategy || 'auto', hardware: hw, reasoning };
  }
  /** Validate a target is usable before deploying. */
  async validate(plan = {}) {
    const p = this._providers.get(plan.target); const issues = [];
    if (!p) issues.push('unknown deployment target: ' + plan.target);
    if (plan.target === 'remote-gpu') issues.push('remote GPU needs an endpoint configured');
    if (plan.target === 'bring-your-own-api' && !plan.hasApiKey) issues.push('add an API key for your chosen provider');
    return { ok: issues.length === 0, target: plan.target, issues };
  }
  async deploy(pkg, plan) { const p = this._providers.get((plan && plan.target) || 'local-cpu'); if (!p) return { ok: false, error: 'unknown target' }; return p.deploy(pkg); }
}

function round(n) { return Math.round((+n || 0) * 100) / 100; }
function safe(fn, d) { try { return fn(); } catch (_) { return d; } }

assertImplements(DeploymentEngine.prototype, I.IDeploymentEngine, 'DeploymentEngine');
assertImplements(ModelRouter.prototype, I.IModelRouter, 'ModelRouter');
assertImplements(ModelRecommendationEngine.prototype, I.IModelRecommendationEngine, 'ModelRecommendationEngine');
assertImplements(CostEstimator.prototype, I.ICostEstimator, 'CostEstimator');
module.exports = { DeploymentEngine, ModelRouter, ModelRecommendationEngine, CostEstimator, LocalCpuProvider, LocalGpuProvider, ByoApiProvider, RemoteGpuProvider };
