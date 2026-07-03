// ════════════════════════════════════════════════════════════════════
// O-AI Training — Interface Contracts (DIP foundation for M21)
// Spec: _SPEC_Training_M21.md (APPROVED 2026-07-03). Every stage of the
// Dataset-Intelligence + Training pipeline is behind an interface so providers
// register in a registry and are selected by capability/hardware — NEVER
// hardcoded (Golden Rule 7 / OCP). O-AI is never coupled to transformers, PEFT,
// a specific dataset source, or a specific training library: those are all
// pluggable providers behind these contracts.
// ════════════════════════════════════════════════════════════════════
'use strict';

// ── Dataset intelligence ────────────────────────────────────────────
/** @interface IDatasetProvider — discover datasets for an intent (HF/Mock/Local/…). */
const IDatasetProvider = ['id', 'search', 'describe'];
/** @interface IDatasetDownloader — fetch/verify/cache/resume dataset files. */
const IDatasetDownloader = ['id', 'download', 'verify'];
/** @interface IDatasetValidator — license/lang/toxicity/bias/format/usefulness gates. */
const IDatasetValidator = ['validate'];
/** @interface IDatasetCleaner — dedup/near-dup/encoding/empty/spam/low-quality removal. */
const IDatasetCleaner = ['clean'];
/** @interface IDatasetNormalizer — → common {instruction,input,output,meta} representation. */
const IDatasetNormalizer = ['normalize'];
/** @interface IDatasetAugmentor — plan + generate synthetic/paraphrase/CoT/self-instruct. */
const IDatasetAugmentor = ['plan', 'generate'];

// ── Training ────────────────────────────────────────────────────────
/** @interface IHardwareDetector — detect host + estimate VRAM/mem/disk/time/cost. */
const IHardwareDetector = ['detect', 'estimate'];
/** @interface ITrainingPlanner — choose method (LoRA/QLoRA/SFT/DPO/…) + full config. */
const ITrainingPlanner = ['plan'];
/** @interface ITrainingEngine — a Training Provider (LocalGPU/RemoteGPU/Python/Cloud/…).
 *  The orchestration layer depends only on THIS; execution backend is swappable. */
const ITrainingEngine = ['id', 'describe', 'canRun', 'estimate', 'train', 'resume', 'status', 'export'];

// ── Evaluation + verification + reporting ───────────────────────────
/** @interface IEvaluationEngine — run measurable eval tasks against a model. */
const IEvaluationEngine = ['evaluate'];
/** @interface IBenchmarkRunner — run named benchmark suites (pluggable, future-proof). */
const IBenchmarkRunner = ['run'];
/** @interface ICapabilityVerifier — baseline + verify requested capabilities; gate success. */
const ICapabilityVerifier = ['baseline', 'verify'];
/** @interface ITrainingReportGenerator — produce the final training + capability report. */
const ITrainingReportGenerator = ['generate'];

/** Duck-typed contract check (same pattern as every M-subsystem). */
function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (typeof obj[m] !== 'function' && !(m in obj)) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = {
  IDatasetProvider, IDatasetDownloader, IDatasetValidator, IDatasetCleaner,
  IDatasetNormalizer, IDatasetAugmentor, IHardwareDetector, ITrainingPlanner,
  ITrainingEngine, IEvaluationEngine, IBenchmarkRunner, ICapabilityVerifier,
  ITrainingReportGenerator, assertImplements,
};
