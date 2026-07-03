// ════════════════════════════════════════════════════════════════════
// O-AI Training (M21) — test suite
// Spec: _SPEC_Training_M21.md. Exercises the whole Dataset-Intelligence +
// Training pipeline: intent → discovery/rank/combine → validate/clean/normalize/
// augment → hardware → plan → orchestrator+providers → evaluate → capability
// verify → iterate → report. Special focus on the two honesty guarantees:
//   (1) "cannot-run-locally" is surfaced, NOT faked, when no provider can run;
//   (2) training COMPLETING is never treated as success — only the independent
//       CapabilityVerifier decides, on measured improvement over baseline.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');
const T = require('../core/training');

// ── deterministic model runners (stand in for a real loaded model) ──
// strongAll answers contain the signals EVERY capability's eval tasks look for.
const strongAll = () =>
  'def test_solve(index):\n  # docstring: param input, param output, returns csv rows\n' +
  '  requests.get(url); execute(?, param)\n' +
  '  if brute credential attack beacon c2 command exfil script inject browser block iptables firewall count\n' +
  '  hash set dict sort shift mutate shrink while return assert 80 prime yes ok red blue yellow 2 4';
const weak = () => '';
const mediocre = () => 'def foo():\n  return 1\n  while True: break'; // only code-gen/refactor pass

const suite = createSuite('training');
suite.run(async (s) => {
  // ═══ 1. Interfaces ═══
  s.ok('exports 13 interface contracts', ['IDatasetProvider','IDatasetDownloader','IDatasetValidator','IDatasetCleaner','IDatasetNormalizer','IDatasetAugmentor','IHardwareDetector','ITrainingPlanner','ITrainingEngine','IEvaluationEngine','IBenchmarkRunner','ICapabilityVerifier','ITrainingReportGenerator'].every(k => Array.isArray(T[k])));
  s.throws('assertImplements rejects a bad object', () => T.assertImplements({}, T.ITrainingEngine, 'x'));

  // ═══ 2. IntentAnalyzer ═══
  const analyzer = new T.IntentAnalyzer();
  const intent = analyzer.analyze('I want a Python coding model');
  s.eq('code request → modelType code', intent.modelType, 'code');
  s.ok('extracts multiple capabilities', intent.capabilities.length >= 6);
  s.ok('every capability has measurable eval tasks', intent.capabilities.every(c => c.evalTasks.length > 0));
  s.ok('builds a flattened eval plan', intent.evalPlan.tasks.length >= intent.capabilities.length);
  s.ok('empty prompt still yields measurable fallback', analyzer.analyze('').capabilities.length > 0);
  s.ok('security request maps to security capabilities', analyzer.analyze('an ethical cybersecurity assistant').capabilities.some(c => c.domain === 'security'));

  // ═══ 3. Dataset discovery providers + registry + filtering ═══
  const reg = new T.DatasetProviderRegistry();
  reg.register(new T.MockDatasetProvider());
  reg.register(new T.LocalDatasetProvider({ datasets: [{ id: 'local/mine', task: 'text-generation', license: 'user-owned', numExamples: 500 }] }));
  const candidates = await reg.discover(intent);
  s.ok('discovery returns candidates', candidates.length > 0);
  s.ok('candidates carry source + license + score-ready fields', candidates.every(c => c.source && 'license' in c && 'downloads' in c));
  const filtered = reg.filter(candidates, { minExamples: 400 });
  s.ok('advanced filter (minExamples) works', filtered.length <= candidates.length && filtered.every(c => !c.numExamples || c.numExamples >= 400));
  // HuggingFace provider: graceful with no network, maps with a fake fetch
  s.eq('HF provider returns [] without a fetch runtime', (await new T.HuggingFaceProvider({ fetch: null }).search(intent)).length, 0);
  const fakeFetch = async () => ({ ok: true, json: async () => ([{ id: 'org/ds', downloads: 5000, likes: 42, lastModified: '2026-02-01', tags: ['task_categories:text-generation','language:en','license:mit'], cardData: {} }]) });
  const hfHits = await new T.HuggingFaceProvider({ fetch: fakeFetch }).search(intent);
  s.ok('HF provider maps API rows to candidates', hfHits.length === 1 && hfHits[0].license === 'mit' && hfHits[0].source === 'huggingface');

  // ═══ 4. Downloader: cache / checksum / duplicate / update / parallel ═══
  const dl = new T.DatasetDownloader();
  const c1 = candidates[0];
  const r1 = await dl.download(c1);
  s.ok('download produces checksum + bytes + verified', r1.checksum && r1.bytes > 0 && r1.verified);
  s.eq('second download is served from cache', (await dl.download(c1)).cached, true);
  const dupDl = new T.DatasetDownloader({ content: () => Buffer.from('IDENTICAL BYTES') });
  await dupDl.download({ id: 'a', numExamples: 10 });
  s.eq('duplicate detection flags identical content', (await dupDl.download({ id: 'b', numExamples: 10 })).duplicateOf, 'a');
  const updDl = new T.DatasetDownloader();
  await updDl.download({ id: 'x', numExamples: 10, lastUpdated: '2026-01-01' });
  s.eq('update detection fires on version change', (await updDl.download({ id: 'x', numExamples: 10, lastUpdated: '2026-03-01' })).updated, true);
  const par = await dl.downloadAll(candidates.slice(0, 3));
  s.eq('parallel downloadAll preserves order/count', par.length, Math.min(3, candidates.length));

  // ═══ 5. Ranking + best combination ═══
  const ranker = new T.DatasetRanker();
  const ranked = ranker.rank(candidates, intent);
  s.ok('ranking scores every candidate + sorts by overall', ranked.every(c => c.scores && typeof c.scores.overall === 'number') && ranked[0].scores.overall >= ranked[ranked.length - 1].scores.overall);
  s.eq('ranks are 1..n', ranked[0].rank, 1);
  const combo = ranker.recommendCombination(ranked, intent);
  s.ok('recommends a COMBINATION (not a single dataset)', Array.isArray(combo.datasets) && combo.datasets.length >= 1 && 'coveragePct' in combo);

  // ═══ 6. Validation / cleaning / normalization / augmentation ═══
  const validator = new T.DatasetValidator();
  s.eq('non-commercial license is blocked', validator.validate({ id: 'nc', license: 'cc-by-nc-4.0', numExamples: 1 }, []).ok, false);
  s.eq('toxic sample blocks the dataset', validator.validate({ id: 't', license: 'mit', numExamples: 1 }, [{ output: 'this is a slur' }]).ok, false);
  s.eq('clean permissive dataset passes', validator.validate({ id: 'ok', license: 'apache-2.0', numExamples: 1000 }, [{ output: 'hello world how are you' }]).ok, true);

  const cleaner = new T.DatasetCleaner({ nearDupThreshold: 0.6 });
  const cleaned = cleaner.clean([
    { output: 'The quick brown fox jumps over the lazy dog' },
    { output: 'The quick brown fox jumps over the lazy dog' },       // exact dup
    { output: 'The quick brown fox jumps over the lazy dogs today' },// near dup
    { output: '' },                                                  // empty
    { output: 'aaaaaaaaaaaaaaaaaaaaaaaa' },                          // spam
    { output: 'short' },                                             // low quality
    { output: 'A completely different sentence about cats and rain' },
  ]);
  s.eq('cleaner keeps only the two distinct quality records', cleaned.kept, 2);
  s.ok('cleaner reports every removal reason', cleaned.removed.duplicates === 1 && cleaned.removed.nearDuplicates === 1 && cleaned.removed.empty === 1 && cleaned.removed.spam === 1 && cleaned.removed.lowQuality === 1);

  const normalizer = new T.DatasetNormalizer();
  const norm = normalizer.normalize(['plain', { instruction: 'i', output: 'o' }, { messages: [{ role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }] }, { question: 'q', answer: 'ans' }, { prompt: 'p', completion: 'c' }, { text: 't' }, { garbage: true }]);
  s.eq('normalizer maps every known shape', norm.count, 6);
  s.eq('normalizer skips unmappable records', norm.skipped, 1);
  s.ok('chat shape → instruction+output', norm.records.some(r => r.instruction === 'u' && r.output === 'a'));

  const augmentor = new T.DatasetAugmentor({ model: { chat: async () => ({ content: 'synthetic answer' }) } });
  const augPlan = augmentor.plan(intent, new Array(50).fill({ instruction: 'x', output: 'y' }), { licenses: ['mit'] });
  s.ok('augmentation plan permitted for permissive license', augPlan.permissible && augPlan.types.length > 0);
  s.ok('no-derivatives license blocks augmentation', new T.DatasetAugmentor().plan(intent, [], { licenses: ['cc-by-nd-4.0'] }).permissible === false);
  const augGen = await augmentor.generate(augPlan, [{ instruction: 'x', output: 'y' }], { cap: 2 });
  s.ok('augmentor generates synthetic records via the model seam', augGen.generated > 0);
  s.eq('augmentor produces nothing without a model', (await new T.DatasetAugmentor().generate(augPlan, [])).generated, 0);

  // ═══ 7. Hardware detection (honest, GPU-gated) ═══
  const hwNone = new T.HardwareDetector();               // default: no GPU
  const dNone = hwNone.detect();
  s.ok('detects cpu + ram', dNone.cpuCores >= 0 && typeof dNone.ramGb === 'number' && dNone.gpu.present === false);
  const datasets = combo.datasets.length ? combo.datasets : [{ id: 'mock/programming-set-1', source: 'mock', numExamples: 8000, license: 'apache-2.0' }];
  const planner = new T.TrainingPlanner({ hardwareDetector: hwNone });
  const noGpuPlan = planner.plan(intent, datasets, dNone, {});
  s.ok('no-GPU host cannot train locally (honest)', hwNone.canTrainLocally(noGpuPlan, dNone).ok === false);
  const hwBig = new T.HardwareDetector({ gpuProbe: () => ({ present: true, name: 'RTX 4090', vramGb: 24, count: 1 }) });
  s.ok('gpuProbe surfaces a GPU when present', hwBig.detect().gpu.present === true);

  // ═══ 8. Planner ═══
  s.eq('no/low VRAM → QLoRA (4-bit)', noGpuPlan.method, 'qlora');
  s.ok('plan carries full config + lora + stages', noGpuPlan.config.epochs > 0 && noGpuPlan.config.lora && Array.isArray(noGpuPlan.stages) && noGpuPlan.stages.length >= 1);
  s.ok('plan attaches a resource estimate', noGpuPlan.estimate && typeof noGpuPlan.estimate.vramGb === 'number');

  // ═══ 9. Training providers (ITrainingEngine) ═══
  const mock = new T.MockTrainingProvider();
  s.eq('mock trainer is DISABLED without allowSimulated', mock.canRun(noGpuPlan, dNone, {}).ok, false);
  s.eq('mock trainer enabled only in dev/test', mock.canRun(noGpuPlan, dNone, { allowSimulated: true }).ok, true);
  const mrun = await mock.train(noGpuPlan);
  s.ok('mock run completes with checkpoints + loss curve', mrun.status === 'completed' && mrun.checkpoints.length > 0 && mrun.metrics.finalLoss < 2);
  s.ok('mock run is explicitly stamped simulated', mrun.simulated === true && mrun.artifact.simulated === true);
  const exp = mock.export(noGpuPlan, { runId: mrun.runId });
  s.ok('provider can EXPORT a resumable job', exp.kind === 'oai-training-job' && exp.resumeFrom && exp.resumeFrom.step > 0);
  const resumed = await mock.resume(mrun.checkpoints[mrun.checkpoints.length - 1]);
  s.eq('provider resumes from a checkpoint', resumed.status, 'completed');
  const localGpu = new T.LocalGpuTrainingProvider({ exec: async () => ({ ok: true, artifact: { adapterPath: 'model://x' }, metrics: {} }) });
  s.eq('local GPU trainer refuses to run without a GPU', localGpu.canRun(noGpuPlan, dNone, {}).ok, false);
  s.eq('local GPU trainer runs with GPU + exec', localGpu.canRun(noGpuPlan, hwBig.detect(), {}).ok, true);

  // ═══ 10. Orchestrator — selection + HONEST cannot-run + GPU path ═══
  const trainReg = new T.TrainingProviderRegistry();
  [new T.LocalGpuTrainingProvider({}), new T.PythonPeftTrainingProvider({}), new T.RemoteGpuTrainingProvider({}), new T.CloudTrainingProvider({}), new T.ColabTrainingProvider({}), new T.KaggleTrainingProvider({}), new T.MockTrainingProvider({})].forEach(p => trainReg.register(p));
  const orch = new T.TrainingOrchestrator({ registry: trainReg, hardwareDetector: hwNone });
  const cannot = await orch.train(noGpuPlan, { allowSimulated: false });
  s.eq('no capable provider → status cannot-run-locally', cannot.status, 'cannot-run-locally');
  s.eq('cannot-run is NOT reported as trained', cannot.trained, false);
  s.ok('cannot-run explains why (reasons)', cannot.reasons.length > 0);
  s.ok('cannot-run recommends compatible providers', cannot.recommendations.length > 0 && cannot.recommendations.some(r => ['colab','kaggle','cloud','remote-gpu','local-gpu','python-peft'].includes(r.id)));
  s.ok('cannot-run exports a resumable job', cannot.jobExport && cannot.jobExport.kind === 'oai-training-job');
  const simOk = await orch.train(noGpuPlan, { allowSimulated: true });
  s.ok('with allowSimulated the mock provider is selected', simOk.status === 'completed' && simOk.provider === 'mock' && simOk.simulated === true);
  // GPU present + a working local trainer → real provider chosen (not mock)
  const gpuReg = new T.TrainingProviderRegistry();
  gpuReg.register(new T.LocalGpuTrainingProvider({ exec: async () => ({ ok: true, artifact: { adapterPath: 'a' }, metrics: {} }) }));
  gpuReg.register(new T.MockTrainingProvider({}));
  const gpuHw = { gpu: { present: true, vramGb: 24 }, ramGb: 32, cpuCores: 8, diskFreeGb: 200 };
  const gpuOut = await new T.TrainingOrchestrator({ registry: gpuReg, hardwareDetector: hwBig }).train(planner.plan(intent, datasets, gpuHw, {}), { hardware: gpuHw });
  s.ok('GPU host selects the real local-gpu trainer', gpuOut.status === 'completed' && gpuOut.provider === 'local-gpu' && gpuOut.simulated === false);

  // ═══ 11. Evaluation + benchmarks ═══
  const evalEng = new T.EvaluationEngine();
  const tasks = intent.capabilities.flatMap(c => c.evalTasks.map(t => ({ ...t, capability: c.id })));
  const strongEval = await evalEng.evaluate(tasks, strongAll);
  const weakEval = await evalEng.evaluate(tasks, weak);
  s.ok('capable model scores high, empty model scores ~0', strongEval.overall > 0.6 && weakEval.overall === 0);
  s.ok('per-capability scores are produced', Object.keys(strongEval.byCapability).length === intent.capabilities.length);
  const bench = new T.BenchmarkRunner();
  const benchOut = await bench.runAll(strongAll);
  s.ok('benchmark runner runs pluggable suites', bench.list().includes('coding') && typeof benchOut.overall === 'number');

  // ═══ 12. Capability verifier — the honesty gate ═══
  const verifier = new T.CapabilityVerifier({ evaluationEngine: evalEng });
  const baseline = await verifier.baseline(intent, weak, { model: 'base' });
  s.eq('baseline scored on the base model', baseline.overall, 0);
  const goodVerify = await verifier.verify(intent, strongAll, baseline, { plan: noGpuPlan, iteration: 1 });
  s.ok('real improvement over baseline → VERIFIED success', goodVerify.successful === true && goodVerify.overallImprovement > 0 && goodVerify.failed.length === 0);
  s.ok('every capability reports baseline/current/improvement/confidence/pass', goodVerify.capabilities.every(c => 'baselineScore' in c && 'currentScore' in c && 'improvement' in c && 'confidence' in c && typeof c.pass === 'boolean'));
  // CRITICAL: training that "completed" but produced no improvement is NOT success
  const noGain = await verifier.verify(intent, weak, baseline, { plan: noGpuPlan, iteration: 1 });
  s.eq('no improvement is NOT marked successful', noGain.successful, false);
  s.ok('failure yields weakness analysis + recommendations', noGain.weaknesses.length > 0 && noGain.recommendations.length > 0);
  s.ok('verdict text states NOT VERIFIED on failure', /NOT VERIFIED/.test(noGain.verdict));
  s.ok('history records baseline + verify runs', verifier.history().length >= 3);

  // ═══ 13. Report generator ═══
  const report = new T.TrainingReportGenerator().generate({ intent, plan: noGpuPlan, training: simOk, verification: goodVerify, iterations: [{ successful: true, overall: goodVerify.overall.current, failed: [] }], hardware: dNone });
  s.ok('report lists requested + learned + scores', report.requestedCapabilities.length > 0 && report.learnedCapabilities.length > 0 && report.capabilityScores.length > 0);
  s.ok('report renders a human summary', typeof report.text === 'string' && report.text.includes('Capabilities'));
  const cannotReport = new T.TrainingReportGenerator().generate({ intent, plan: noGpuPlan, training: cannot });
  s.ok('cannot-run report is honest (did not run)', /DID NOT RUN/.test(cannotReport.text) && cannotReport.outcome.trained === false);

  // ═══ 14. TrainingService — full pipeline end-to-end ═══
  const svc = T.createTrainingService();
  // (A) simulated run with a genuinely-improved trained model → verified success
  const A = await svc.run('a python coding model', { allowSimulated: true, baseRunner: weak, trainedRunnerFor: () => strongAll });
  s.ok('E2E simulated+improved → completed & successful', A.status === 'completed' && A.successful === true && A.report.outcome.successful === true);
  // (B) honest path on a no-GPU host without simulation → cannot-run-locally
  const B = await svc.run('a python coding model', { allowSimulated: false, baseRunner: weak, trainedRunner: strongAll });
  s.ok('E2E no-GPU honest → cannot-run-locally + recommendations', B.status === 'cannot-run-locally' && B.successful === false && B.report.recommendedNextActions.length > 0);
  // (C) CRITICAL: training completes but no capability gain → NOT successful
  const C = await svc.run('a python coding model', { allowSimulated: true, baseRunner: weak, trainedRunnerFor: () => weak });
  s.ok('E2E completed-but-no-gain is NOT success', C.status === 'completed' && C.successful === false);
  // (D) iterative improvement: iter1 weak-ish fails, iter2 strong passes
  const D = await svc.run('a python coding model', { allowSimulated: true, baseRunner: weak, trainedRunnerFor: (i) => (i === 1 ? mediocre : strongAll) });
  s.ok('E2E iterates until capabilities pass', D.successful === true && D.report.iterations.length === 2);
  // service facade methods
  s.ok('service.analyze/discover/plan/providers work', !!svc.analyze('x').capabilities && (await svc.discover(intent)).ranked.length >= 0 && Array.isArray(svc.providers()) && svc.capabilities().length > 0);
  const v = await svc.verify('model://ref', 'a python coding model', { runner: strongAll, baseRunner: weak });
  s.ok('service.verify verifies an existing model independently', v.successful === true);
});
