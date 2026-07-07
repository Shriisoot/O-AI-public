// ════════════════════════════════════════════════════════════════════
// O-AI Studio (M25) — barrel + createStudio() default wiring.
// Assembles the full AI Creation Platform, REUSING the M21 training engines
// (IntentAnalyzer, CapabilityVerifier, EvaluationEngine, BenchmarkRunner,
// HardwareDetector — the "still useful" parts the Fable prompt says to reuse),
// the M22 toolhub (tool registry + MCP), and M23 global memory. Everything else
// is provider-independent and modular.
// ════════════════════════════════════════════════════════════════════
'use strict';
const interfaces = require('./interfaces');
const cap = require('./capability');
const P = require('./planners');
const dep = require('./deployment');
const val = require('./validation');
const pack = require('./packaging');
const lib = require('./library');
const pers = require('./personalization');
const { AIBuilderEngine } = require('./builder');
const { StudioService } = require('./studio-service');

function createStudio(cfg = {}) {
  const audit = cfg.audit, bus = cfg.bus;
  const training = safeReq('../training');
  const IntentAnalyzer = training && training.IntentAnalyzer;

  // Understanding
  const capabilityAnalyzer = new cap.CapabilityAnalyzer({ intentAnalyzer: IntentAnalyzer ? new IntentAnalyzer() : null });
  const requirementExtractor = new cap.RequirementExtractor({ capabilityAnalyzer });
  const goalAnalyzer = new cap.GoalAnalyzer({ requirementExtractor });

  // Hardware + model recommendation + deployment
  const hardwareDetector = cfg.hardwareDetector || (training && training.HardwareDetector ? new training.HardwareDetector({ gpuProbe: cfg.gpuProbe || null }) : { detect: () => ({ gpu: { present: false }, ramGb: 0, cpuCores: 0 }) });
  const recommendationEngine = new dep.ModelRecommendationEngine();
  const deploymentEngine = new dep.DeploymentEngine({ hardwareDetector, remoteEndpoint: cfg.remoteEndpoint, keys: cfg.keys });
  const costEstimator = new dep.CostEstimator();

  // Planners (tool planner reuses the M22 tool registry; mcp uses the toolhub)
  const planners = {
    knowledge: new P.KnowledgePlanner(), rag: new P.RAGPlanner(), memory: new P.MemoryPlanner(),
    tool: new P.ToolPlanner({ toolRegistry: cfg.toolRegistry || (cfg.toolhub && cfg.toolhub.registry) || null }),
    workflow: new P.WorkflowPlanner(), agent: new P.AgentPlanner(),
    model: new P.ModelPlanner({ recommendationEngine, hardwareDetector }),
    training: new P.TrainingDecisionEngine(),
    deployment: new P.DeploymentPlanner({ deploymentEngine }),
    evaluation: new P.EvaluationPlanner(), mcp: new P.MCPPlanner({ toolhub: cfg.toolhub || null }),
  };

  // Validation reuses M21 capability verifier + evaluation + benchmark
  const benchmarkRunner = cfg.benchmarkRunner || (training && training.BenchmarkRunner ? new training.BenchmarkRunner() : null);
  const validationEngine = new val.AIValidationEngine({ capabilityVerifier: cfg.capabilityVerifier || null, evaluationEngine: cfg.evaluationEngine || null, benchmarkRunner });

  const packager = new pack.AIPackageManager();
  const documentationGenerator = new pack.DocumentationGenerator();
  const blueprintGenerator = new pack.BlueprintGenerator();
  const library = new lib.AILibrary({ load: cfg.load || null, save: cfg.save || null, audit, bus });
  const personalization = new pers.PersonalizationEngine({ memoryView: cfg.memoryView || null, toolhub: cfg.toolhub || null, memory: cfg.memory || null });

  const builder = new AIBuilderEngine({
    capabilityAnalyzer, requirementExtractor, goalAnalyzer, planners, blueprintGenerator,
    costEstimator, validationEngine, packageManager: packager, documentationGenerator, library,
    personalization, audit, bus,
  });

  return new StudioService({ builder, library, personalization, permission: cfg.permission, governance: cfg.governance, audit, bus });
}

function safeReq(p) { try { return require(p); } catch (_) { return null; } }

module.exports = Object.assign({}, interfaces, cap, P, dep, val, pack, lib, pers, {
  AIBuilderEngine, StudioService, createStudio,
});
