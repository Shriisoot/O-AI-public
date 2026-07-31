// ════════════════════════════════════════════════════════════════════
// O-AI Studio (M25) — test suite
// Spec: the Fable prompt (Parts 1–8). Exercises the AI Creation Platform:
// understanding → planners → blueprint → build → validate → package → library →
// personalization, PLUS the Part-8 ToneForge END-TO-END build (create a complete,
// validated, certified AI package and store it in the Library). Key guarantees:
// training is NOT the default (with reasoning), and an AI is NOT "done" just
// because the build finished — it must pass validation to be production-ready.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');
const S = require('../core/studio');

const suite = createSuite('studio');
suite.run(async (s) => {
  // ═══ 1. Interfaces + understanding ═══
  s.ok('exports core builder + service + createStudio', typeof S.AIBuilderEngine === 'function' && typeof S.StudioService === 'function' && typeof S.createStudio === 'function');
  const capA = new S.CapabilityAnalyzer();
  const sec = capA.analyze('I want an AI Cybersecurity Expert for OSINT and threat analysis');
  s.ok('capability analyzer detects the security domain + high risk', sec.domains.includes('cybersecurity') && sec.risk === 'high' && sec.capabilities.length > 0);
  const prog = capA.analyze('I want an AI capable of building complete desktop applications');
  s.ok('capability analyzer detects programming', prog.domains.includes('programming') && prog.capabilities.includes('code-generation'));
  const ext = new S.RequirementExtractor();
  const r = ext.extract('an AI that writes professional Java applications with Spring');
  s.ok('requirement extractor pulls language + tools + knowledge', r.languages.includes('java') && r.tools.includes('git') && r.knowledge.length > 0);
  const goalA = new S.GoalAnalyzer();
  const goal = goalA.analyze('a private offline coding assistant');
  s.ok('goal analyzer builds a goal profile (privacy honored)', goal.privacy === 'high' && goal.deployment === 'local' && !!goal.requirements);

  // ═══ 2. Planners (with reasoning) ═══
  const req = ext.extract('an AI cybersecurity expert with OSINT and log analysis');
  const kn = new S.KnowledgePlanner().plan(req, goal);
  s.ok('knowledge planner recommends a strategy + reasoning', ['rag', 'hybrid', 'knowledge-index'].includes(kn.strategy) && kn.reasoning.length > 0);
  const mem = new S.MemoryPlanner().plan(ext.extract('a coding assistant'), goal);
  s.eq('coding AI → project memory', mem.type, 'project');
  const td = new S.TrainingDecisionEngine().decide(req, { knowledge: kn, tools: { tools: [{ name: 'nmap' }] } });
  s.ok('training is NOT the default (with reasoning)', td.strategy === 'no-training' && td.required === false && /because/.test(td.reasoning[0]));
  const td2 = new S.TrainingDecisionEngine().decide(ext.extract('I want to train my own custom model with a proprietary style'), {});
  s.ok('training recommended only when explicitly a custom model', td2.strategy === 'lora' && td2.required === true);
  const modelPlanner = new S.ModelPlanner({ recommendationEngine: new S.ModelRecommendationEngine(), hardwareDetector: { detect: () => ({ gpu: { present: false }, ramGb: 4 }) } });
  const mp = modelPlanner.plan(ext.extract('a helpful assistant'), goal);
  s.ok('model planner picks a model + provider + reasoning', !!mp.baseModel && !!mp.provider && mp.reasoning.length > 0);

  // ═══ 3. Deployment / recommendation / cost ═══
  const rec = new S.ModelRecommendationEngine();
  s.eq('no GPU → hosted API model', rec.recommend({ hardware: { gpu: { present: false }, ramGb: 4 }, allowApi: true }).provider, 'bring-your-own-api');
  s.eq('GPU present → local model', rec.recommend({ hardware: { gpu: { present: true, vramGb: 24 }, ramGb: 32 }, privacy: 'high' }).provider, 'local');
  const de = new S.DeploymentEngine({ hardwareDetector: { detect: () => ({ gpu: { present: false } }) } });
  const dplan = de.plan({ privacy: 'high' });
  s.ok('deployment: privacy → local target + reasoning', dplanLocal(dplan) && dplan.reasoning.length > 0);
  s.ok('deployment validate flags a missing API key', (await de.validate({ target: 'bring-your-own-api', hasApiKey: false })).ok === false);
  const cost = new S.CostEstimator().estimate({ provider: 'local' });
  s.eq('local deployment costs nothing', cost.apiUsd, 0);

  // ═══ 4. Blueprint + packaging + integrity ═══
  const bpGen = new S.BlueprintGenerator();
  const plans = { knowledge: kn, rag: {}, memory: mem, tools: { tools: [{ name: 'git' }] }, agents: { agents: [{ role: 'coding' }] }, workflows: { workflows: [{ name: 'w', steps: ['a'] }] }, model: mp, deployment: dplan, mcp: { recommend: [] }, training: td, evaluation: { tasks: [], benchmarks: ['reasoning'] } };
  const bp = bpGen.generate(goal, plans, cost, { human: '10 sec' });
  s.ok('blueprint has all required sections + aggregated reasoning', S.BLUEPRINT_FIELDS.every(f => f in bp) && bp.reasoning.length > 0 && bp.approved === false);
  const pm = new S.AIPackageManager();
  const pkg = pm.pack(bp, { version: '1.0.0' });
  s.ok('package has a manifest + integrity hash + signature', pkg.manifest && pkg.manifest.hash && pkg.integrityHash && pkg.signature);
  s.ok('package verifies its own integrity', pm.verify(pkg).ok);
  const tampered = JSON.parse(JSON.stringify(pkg)); tampered.blueprint.name = 'HACKED';
  s.ok('tampering breaks integrity verification', pm.verify(tampered).ok === false);

  // ═══ 5. Validation (verified, not just built) ═══
  const ve = new S.AIValidationEngine({});
  const validation = await ve.validate(pkg, {});
  s.ok('validation runs the full pipeline + quality score', validation.stages && typeof validation.quality.overall === 'number' && validation.report.text.includes('Certification'));
  s.ok('validation assigns a certification level', ['development', 'beta', 'stable', 'production-ready', 'enterprise-ready', 'experimental'].includes(validation.certification));
  // an AI missing its model must NOT be production-ready even though "build finished"
  const badPkg = pm.pack({ ...bp, model: null, name: null, capabilities: bp.capabilities }, {});
  const badVal = await ve.validate(badPkg, {});
  s.ok('NOT production-ready when config is invalid (build finishing ≠ done)', badVal.productionReady === false && badVal.certification === 'experimental');
  const imp = new S.ImprovementPlanner().plan(['knowledge', 'documentation']);
  s.ok('improvement planner explains recommendations (never auto-retrains)', imp.recommendations.length === 2 && /never auto-retrain/i.test(imp.note));

  // ═══ 6. Library (versioned projects) ═══
  let store = {}; const load = () => store, save = (db) => { store = db; };
  const library = new S.AILibrary({ load, save });
  const ai = library.create(pkg, validation, { tags: ['security'] });
  s.ok('library stores a created AI (versioned)', !!ai.id && library.get(ai.id) && library.versions.history(ai.id).length === 1);
  s.ok('library lists + filters', library.list({ tag: 'security' }).some(a => a.id === ai.id));
  const dup = library.duplicate(ai.id);
  s.ok('library duplicates an AI', dup && dup.id !== ai.id && /copy/.test(dup.name));
  const exported = library.export(ai.id);
  const lib2 = new S.AILibrary({});
  const imported = lib2.import(exported);
  s.ok('export → import round-trips with integrity', imported.ok && imported.integrity.ok);
  s.ok('a fresh library rehydrates from the store (restart-safe)', new S.AILibrary({ load, save }).get(ai.id));
  s.ok('templates are available', library.templates.list().some(t => t.id === 'coding-assistant'));
  s.ok('build history recorded', library.builds.list(ai.id).length >= 1);

  // ═══ 7. Personalization (privacy-first, opt-in) ═══
  const gm = safeGlobalMemory();
  const person = new S.PersonalizationEngine({ memoryView: gm });
  person.profile.set({ personality: 'mentor', languages: ['python'] });
  s.eq('profile persists via the memory view', person.profile.get('personality'), 'mentor');
  s.eq('consent defaults to NOT granted', person.consent.check('workspace'), false);
  person.consent.grant('workspace', 'to index your project folder');
  s.ok('consent can be granted then revoked', person.consent.check('workspace') === true && (person.consent.revoke('workspace'), person.consent.check('workspace') === false));
  s.ok('workspace discovery refuses without consent', new S.WorkspaceDiscovery({ consent: person.consent }).discover(['/tmp']).ok === false);
  const learn = new S.AdaptiveLearningEngine({ minObservations: 3 });
  for (let i = 0; i < 3; i++) learn.observe({ type: 'language', value: 'python' });
  s.ok('adaptive learning suggests only after enough observations', learn.suggestions().some(x => x.value === 'python' && /would you like/i.test(x.suggestion)));
  const personalized = person.personalize({ name: 'X' });
  s.eq('personalization folds the profile into a blueprint', personalized.personality, 'mentor');

  // ═══ 8. END-TO-END: build the Part-8 "ToneForge" AI ═══
  const studio = S.createStudio({});
  const toneforge = 'Build me ToneForge: an advanced software engineering and audio signal processing assistant that designs, builds, debugs and optimizes cross-platform desktop applications capable of recognizing and analyzing guitar tones using Python, C++, Electron, audio DSP, FFT and machine learning.';
  const built = await studio.createAI(toneforge, { autoApprove: true, name: 'ToneForge' });
  s.ok('E2E: ToneForge builds into a complete AI package', built.ok && built.package && built.package.manifest && built.package.integrityHash);
  s.ok('E2E: blueprint reflects programming + audio capabilities', built.blueprint.capabilities.some(c => /code|audio|dsp|signal/i.test(c)) && built.blueprint.tools.length > 0);
  s.ok('E2E: training decided NOT required (knowledge+tools suffice) with reasoning', built.blueprint.training.strategy === 'no-training' && built.blueprint.training.reasoning.length > 0);
  s.ok('E2E: validation produced a quality score + certification', built.validation && typeof built.validation.quality.overall === 'number' && !!built.certification);
  s.ok('E2E: documentation generated', built.documentation && /ToneForge/.test(built.documentation.markdown));
  s.ok('E2E: stored in the AI Library (versioned)', !!studio.get(built.aiId) && studio.versions(built.aiId).length >= 1);
  s.ok('E2E: build report is human-readable', built.report && built.report.text.includes('Capabilities'));

  // ═══ 9. Service facade + API surface ═══
  const registered = [];
  studio.registerApi({ register: (m) => registered.push(m.name) });
  s.ok('registerApi exposes studio.* methods', ['studio.analyze', 'studio.blueprint', 'studio.build', 'studio.create', 'studio.list', 'studio.templates'].every(m => registered.includes(m)));
  s.ok('service stats aggregate the library', studio.stats().count >= 1 && Array.isArray(studio.stats().folders));

  // ═══ 10. Training must actually SUCCEED — no "says done but isn't" ═══
  // A prompt that genuinely needs fine-tuning must NOT certify as production-ready if the
  // training didn't really happen (crashed, or no trainer configured). Regression guard.
  const trainPrompt = 'Fine-tune a custom model that is an expert for pharmacy — train a model on drug interactions in our own style.';
  const bpTrain = studio.blueprint(trainPrompt); bpTrain.approved = true;
  s.ok('training-needed prompt is classified as requiring training', bpTrain.training.required === true);

  const failBuild = await studio.build(bpTrain, { autoApprove: true, trainer: async () => ({ ok: false, error: 'simulated trainer crash' }) });
  s.ok('FAILED training → not production-ready (no false success)', failBuild.productionReady === false && failBuild.certification === 'experimental');
  s.ok('FAILED training → build stage records the failure', failBuild.package.buildSummary.stages.some(x => x.stage === 'training' && x.ok === false));

  const bpTrain2 = studio.blueprint(trainPrompt); bpTrain2.approved = true;
  const noTrainer = await studio.build(bpTrain2, { autoApprove: true }); // trainer NOT configured
  s.ok('training needed but NO trainer configured → not production-ready', noTrainer.productionReady === false && noTrainer.certification === 'experimental');
  s.ok('no-trainer case explains how to fix it', noTrainer.package.buildSummary.stages.some(x => x.stage === 'training' && /no trainer is configured/i.test(x.error || '')));

  const bpTrain3 = studio.blueprint(trainPrompt); bpTrain3.approved = true;
  const okBuild = await studio.build(bpTrain3, { autoApprove: true, trainer: async () => ({ ok: true, files: ['OAI.gguf'] }) });
  s.ok('SUCCESSFUL training → production-ready again', okBuild.productionReady === true);
});

function dplanLocal(p) { return p.target === 'local-cpu' || p.target === 'local-gpu'; }
function safeGlobalMemory() { try { const { GlobalMemory } = require('../core/memory-hub'); return new GlobalMemory({}).view('shared'); } catch (_) { return null; } }
