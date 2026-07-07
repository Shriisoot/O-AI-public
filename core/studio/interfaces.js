// ════════════════════════════════════════════════════════════════════
// O-AI Studio (M25) — Interface Contracts (DIP foundation)
// Spec: _SPEC_Studio_M25.md / the Fable prompt (Parts 1–8). The Builder is an AI
// Solutions Architect: it never depends on a concrete provider — every planner,
// engine, and store is behind an interface and selected by capability (GR7/OCP).
// ════════════════════════════════════════════════════════════════════
'use strict';

// ── Understanding ──
const ICapabilityAnalyzer = ['analyze'];
const IRequirementExtractor = ['extract'];
const IAIGoalAnalyzer = ['analyze'];
const IExplanationEngine = ['explain'];

// ── Planners (each returns { ...plan, reasoning }) ──
const IKnowledgePlanner = ['plan'];
const IRAGPlanner = ['plan'];
const IMemoryPlanner = ['plan'];
const IToolPlanner = ['plan'];
const IWorkflowPlanner = ['plan'];
const IAgentPlanner = ['plan'];
const IModelPlanner = ['plan'];
const ITrainingDecisionEngine = ['decide'];
const IDeploymentPlanner = ['plan'];
const IEvaluationPlanner = ['plan'];
const IMCPPlanner = ['plan'];

// ── Deployment / model routing ──
const IDeploymentEngine = ['plan', 'validate'];
const IModelRouter = ['route'];
const IModelRecommendationEngine = ['recommend'];
const ICostEstimator = ['estimate'];
const IHardwareDetector = ['detect'];

// ── Builder ──
const IAIBuilderEngine = ['analyze', 'plan', 'blueprint', 'build'];

// ── Validation / QA ──
const IAIValidationEngine = ['validate'];
const ICapabilityVerifier = ['verify'];
const IEvaluationEngine = ['evaluate'];
const IBenchmarkEngine = ['run'];
const IStressTester = ['run'];
const IQualityAnalyzer = ['score'];
const IImprovementPlanner = ['plan'];
const IReportGenerator = ['generate'];

// ── Package / library / versioning ──
const IAIPackageManager = ['pack', 'unpack', 'verify'];
const IAIManifest = ['generate', 'validate'];
const IAILibrary = ['create', 'get', 'list', 'remove'];
const IAIVersionControl = ['commit', 'history', 'restore', 'diff'];
const IAIBuildHistory = ['record', 'list'];
const IAITemplateManager = ['list', 'apply', 'save'];
const IAIDocumentationGenerator = ['generate'];
const IAIMarketplace = ['publish', 'search'];

// ── Personalization ──
const IPersonalizationEngine = ['profile', 'suggest'];
const IUserProfile = ['get', 'set'];
const IConsentManager = ['grant', 'check', 'revoke'];
const IWorkspaceDiscovery = ['discover'];
const IAdaptiveLearningEngine = ['observe', 'suggestions'];
const IPrivacyDashboard = ['snapshot'];

// Data contracts (field lists)
const BLUEPRINT_FIELDS = ['name', 'description', 'purpose', 'capabilities', 'knowledge', 'memory', 'tools', 'agents', 'workflows', 'model', 'deployment', 'training', 'evaluation'];
const MANIFEST_FIELDS = ['name', 'version', 'description', 'capabilities', 'model', 'deployment', 'tools', 'permissions', 'hash'];

function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (typeof obj[m] !== 'function' && !(m in obj)) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = {
  ICapabilityAnalyzer, IRequirementExtractor, IAIGoalAnalyzer, IExplanationEngine,
  IKnowledgePlanner, IRAGPlanner, IMemoryPlanner, IToolPlanner, IWorkflowPlanner, IAgentPlanner,
  IModelPlanner, ITrainingDecisionEngine, IDeploymentPlanner, IEvaluationPlanner, IMCPPlanner,
  IDeploymentEngine, IModelRouter, IModelRecommendationEngine, ICostEstimator, IHardwareDetector,
  IAIBuilderEngine, IAIValidationEngine, ICapabilityVerifier, IEvaluationEngine, IBenchmarkEngine,
  IStressTester, IQualityAnalyzer, IImprovementPlanner, IReportGenerator,
  IAIPackageManager, IAIManifest, IAILibrary, IAIVersionControl, IAIBuildHistory, IAITemplateManager,
  IAIDocumentationGenerator, IAIMarketplace,
  IPersonalizationEngine, IUserProfile, IConsentManager, IWorkspaceDiscovery, IAdaptiveLearningEngine, IPrivacyDashboard,
  BLUEPRINT_FIELDS, MANIFEST_FIELDS, assertImplements,
};
