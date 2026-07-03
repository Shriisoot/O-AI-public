// ════════════════════════════════════════════════════════════════════
// O-AI Training (M21) — module barrel + a default wiring helper.
// Spec: _SPEC_Training_M21.md. Re-exports every piece and offers
// createTrainingService() which assembles the whole pipeline with the default
// (local-first, GPU-free-safe) providers. Real GPU/cloud trainers, real dataset
// providers, and a real model runner are all injectable seams.
// ════════════════════════════════════════════════════════════════════
'use strict';
const interfaces = require('./interfaces');
const { IntentAnalyzer } = require('./intent');
const { HardwareDetector } = require('./hardware');
const { DatasetProviderRegistry, MockDatasetProvider, HuggingFaceProvider, LocalDatasetProvider } = require('./providers');
const { DatasetDownloader } = require('./downloader');
const { DatasetRanker } = require('./ranking');
const { DatasetValidator, DatasetCleaner, DatasetNormalizer, DatasetAugmentor } = require('./preprocessing');
const { TrainingPlanner } = require('./planner');
const engine = require('./engine');
const { TrainingOrchestrator } = require('./orchestrator');
const { EvaluationEngine, BenchmarkRunner } = require('./evaluation');
const { CapabilityVerifier, inMemoryHistory } = require('./capability-verifier');
const { TrainingReportGenerator } = require('./report');
const { TrainingService } = require('./training-service');

/**
 * Assemble a TrainingService with sensible local-first defaults.
 * @param {{ audit?, bus?, permission?, governance?, models?, huggingFace?:boolean,
 *           localDatasets?, gpuProbe?, exec?, history?, providers?:Array }} cfg
 */
function createTrainingService(cfg = {}) {
  const hardwareDetector = new HardwareDetector({ gpuProbe: cfg.gpuProbe || null, diskProbe: cfg.diskProbe || null });

  const providerRegistry = new DatasetProviderRegistry();
  providerRegistry.register(new MockDatasetProvider());
  if (cfg.huggingFace) providerRegistry.register(new HuggingFaceProvider({ fetch: cfg.fetch }));
  providerRegistry.register(new LocalDatasetProvider({ datasets: cfg.localDatasets || [] }));

  const checkpoints = new Map();
  const trainReg = new engine.TrainingProviderRegistry();
  // Real providers first (auto-selected when the host/config supports them)…
  trainReg.register(new engine.LocalGpuTrainingProvider({ checkpoints, exec: cfg.exec || null, bus: cfg.bus, metrics: cfg.metrics, audit: cfg.audit }));
  trainReg.register(new engine.PythonPeftTrainingProvider({ checkpoints, exec: cfg.pythonExec || null, python: cfg.python || null, bus: cfg.bus, audit: cfg.audit }));
  trainReg.register(new engine.RemoteGpuTrainingProvider({ checkpoints, endpoint: cfg.remoteEndpoint || null, exec: cfg.remoteExec || null, bus: cfg.bus, audit: cfg.audit }));
  trainReg.register(new engine.CloudTrainingProvider({ checkpoints, apiKey: cfg.cloudApiKey || null, exec: cfg.cloudExec || null, bus: cfg.bus, audit: cfg.audit }));
  trainReg.register(new engine.ColabTrainingProvider({ checkpoints }));
  trainReg.register(new engine.KaggleTrainingProvider({ checkpoints }));
  // …Mock last (only usable when a caller passes allowSimulated in dev/test).
  trainReg.register(new engine.MockTrainingProvider({ checkpoints, bus: cfg.bus, audit: cfg.audit }));
  (cfg.providers || []).forEach(p => trainReg.register(p)); // extra/custom providers

  const orchestrator = new TrainingOrchestrator({ registry: trainReg, hardwareDetector, audit: cfg.audit, bus: cfg.bus });
  const evaluationEngine = new EvaluationEngine();
  const benchmarkRunner = new BenchmarkRunner({ evaluationEngine });
  const capabilityVerifier = new CapabilityVerifier({ evaluationEngine, history: cfg.history || inMemoryHistory() });

  return new TrainingService({
    intentAnalyzer: new IntentAnalyzer(cfg.intent || {}),
    providerRegistry, downloader: new DatasetDownloader({ fetch: cfg.fetch }),
    ranker: new DatasetRanker(cfg.ranking || {}),
    validator: new DatasetValidator({ governance: cfg.governance }),
    cleaner: new DatasetCleaner(), normalizer: new DatasetNormalizer(),
    augmentor: new DatasetAugmentor({ model: cfg.models || null }),
    hardwareDetector, planner: new TrainingPlanner({ hardwareDetector }),
    orchestrator, evaluationEngine, benchmarkRunner, capabilityVerifier,
    reportGenerator: new TrainingReportGenerator(),
    models: cfg.models || null, audit: cfg.audit, bus: cfg.bus,
    permission: cfg.permission, governance: cfg.governance,
  });
}

module.exports = Object.assign({}, interfaces, engine, {
  IntentAnalyzer, HardwareDetector, DatasetProviderRegistry, MockDatasetProvider, HuggingFaceProvider, LocalDatasetProvider,
  DatasetDownloader, DatasetRanker, DatasetValidator, DatasetCleaner, DatasetNormalizer, DatasetAugmentor,
  TrainingPlanner, TrainingOrchestrator, EvaluationEngine, BenchmarkRunner, CapabilityVerifier, inMemoryHistory,
  TrainingReportGenerator, TrainingService, createTrainingService,
});
