// ════════════════════════════════════════════════════════════════════
// O-AI Studio — Blueprint + AI Package + Manifest + Documentation.
// Spec: Fable Part 3/5. The Blueprint is the editable plan shown BEFORE building.
// The AI Package is the deployable artifact (manifest+config+knowledge index+
// tools+agents+workflows+eval results+docs+hash) — everything to recreate the AI.
// ════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');
const I = require('./interfaces');
const { assertImplements } = I;

class BlueprintGenerator {
  /** Assemble the editable Blueprint from the goal profile + all plans. */
  generate(goal, plans, cost, time) {
    const bp = {
      name: plans.name || suggestName(goal),
      description: goal.purpose,
      purpose: goal.purpose,
      targetUsers: goal.targetUsers,
      capabilities: goal.requirements.capabilities,
      knowledge: plans.knowledge,
      rag: plans.rag,
      memory: plans.memory,
      tools: (plans.tools && plans.tools.tools) || [],
      agents: (plans.agents && plans.agents.agents) || [],
      workflows: (plans.workflows && plans.workflows.workflows) || [],
      model: plans.model,
      deployment: plans.deployment,
      mcp: plans.mcp,
      training: plans.training,
      evaluation: plans.evaluation,
      estimatedCost: cost, estimatedTime: time,
      hardwareRequirements: (plans.deployment && plans.deployment.hardware) || null,
      securityNotes: goal.security === 'strict' ? 'High-risk tools are VM-isolated and approval-gated.' : 'Standard permission + governance gating.',
      privacyNotes: goal.privacy === 'high' ? 'Runs fully local; no data leaves the device.' : 'May use a hosted API with your key.',
      expectedPerformance: goal.performance,
      limitations: limitations(goal, plans),
      futureImprovements: ['add more knowledge sources', 'enable long-term memory', 'add benchmark coverage'],
      reasoning: aggregateReasoning(plans),
      createdAt: new Date().toISOString(),
      approved: false,
    };
    return bp;
  }
}

class AIManifest {
  generate(blueprint, opts = {}) {
    const m = {
      name: blueprint.name, version: opts.version || '1.0.0', description: blueprint.description,
      author: opts.author || 'O-AI Studio', createdAt: new Date().toISOString(), builderVersion: 'M25',
      capabilities: blueprint.capabilities, knowledgeSources: (blueprint.knowledge && blueprint.knowledge.sources) || [],
      memory: blueprint.memory && blueprint.memory.type, deployment: blueprint.deployment && blueprint.deployment.target,
      model: blueprint.model && blueprint.model.baseModel, provider: blueprint.model && blueprint.model.provider,
      tools: (blueprint.tools || []).map(t => t.name || t), mcp: (blueprint.mcp && blueprint.mcp.recommend) || [],
      permissions: derivePermissions(blueprint), securityPolicy: blueprint.securityNotes, license: opts.license || 'user-owned',
      dependencies: (blueprint.tools || []).map(t => t.name || t),
    };
    m.hash = sha256(JSON.stringify(m));
    return m;
  }
  validate(manifest) { const errors = []; for (const f of I.MANIFEST_FIELDS) if (manifest[f] == null) errors.push('missing ' + f); return { ok: errors.length === 0, errors }; }
}

class DocumentationGenerator {
  generate(blueprint, validation) {
    const L = [];
    L.push('# ' + blueprint.name); L.push(''); L.push('> ' + blueprint.description); L.push('');
    L.push('## Purpose'); L.push(blueprint.purpose); L.push('');
    L.push('## Capabilities'); (blueprint.capabilities || []).forEach(c => L.push('- ' + c)); L.push('');
    L.push('## Architecture');
    L.push('- **Model:** ' + (blueprint.model && blueprint.model.baseModel) + ' (' + (blueprint.model && blueprint.model.provider) + ')');
    L.push('- **Knowledge:** ' + (blueprint.knowledge && blueprint.knowledge.strategy));
    L.push('- **Memory:** ' + (blueprint.memory && blueprint.memory.type));
    L.push('- **Tools:** ' + (blueprint.tools || []).map(t => t.name || t).join(', '));
    L.push('- **Agents:** ' + (blueprint.agents || []).map(a => a.role || a.name).join(', '));
    L.push('- **Deployment:** ' + (blueprint.deployment && blueprint.deployment.target)); L.push('');
    if (validation) { L.push('## Quality'); L.push('- Certification: **' + validation.certification + '**'); L.push('- Quality score: ' + (validation.quality && validation.quality.overall)); L.push(''); }
    L.push('## Limitations'); (blueprint.limitations || []).forEach(x => L.push('- ' + x)); L.push('');
    L.push('## Future improvements'); (blueprint.futureImprovements || []).forEach(x => L.push('- ' + x));
    return { markdown: L.join('\n'), sections: ['purpose', 'capabilities', 'architecture', 'quality', 'limitations', 'future'] };
  }
}

class AIPackageManager {
  /** Assemble a deployable, verifiable package (manifest + everything). */
  pack(blueprint, opts = {}) {
    const manifest = new AIManifest().generate(blueprint, opts);
    const pkg = {
      kind: 'oai-ai-package', version: 1, manifest, blueprint,
      config: { prompt: opts.prompt || null, model: blueprint.model, memory: blueprint.memory, tools: blueprint.tools, agents: blueprint.agents, workflows: blueprint.workflows, deployment: blueprint.deployment },
      knowledgeIndex: opts.knowledgeIndex || { strategy: blueprint.knowledge && blueprint.knowledge.strategy, indexed: opts.indexedDocs || 0 },
      permissions: manifest.permissions, evaluationResults: opts.evaluation || null, benchmarkResults: opts.benchmark || null,
      documentation: opts.documentation || null, metadata: { buildId: opts.buildId || buildId(), createdAt: new Date().toISOString() },
      buildSummary: opts.buildSummary || null,
    };
    pkg.integrityHash = sha256(JSON.stringify({ manifest: pkg.manifest, blueprint: pkg.blueprint }));
    pkg.signature = sha256(pkg.integrityHash + (opts.signingKey || 'oai'));
    return pkg;
  }
  unpack(pkg) { if (!pkg || pkg.kind !== 'oai-ai-package') return { ok: false, error: 'not an O-AI AI package' }; const v = this.verify(pkg); return { ok: v.ok, manifest: pkg.manifest, blueprint: pkg.blueprint, integrity: v }; }
  verify(pkg) {
    if (!pkg || !pkg.manifest) return { ok: false, reason: 'no manifest' };
    const expect = sha256(JSON.stringify({ manifest: pkg.manifest, blueprint: pkg.blueprint }));
    const manifestOk = pkg.manifest.hash === sha256(JSON.stringify(withoutHash(pkg.manifest)));
    return { ok: expect === pkg.integrityHash && manifestOk, integrity: expect === pkg.integrityHash, manifest: manifestOk };
  }
}

function suggestName(goal) { const d = (goal.requirements && goal.requirements.domains && goal.requirements.domains[0]) || 'ai'; return d.charAt(0).toUpperCase() + d.slice(1) + ' Assistant'; }
function limitations(goal, plans) { const out = []; if (plans.training && plans.training.strategy === 'no-training') out.push('reasoning is bounded by the base model (no fine-tuning)'); if (goal.privacy === 'high') out.push('local model quality is lower than large hosted models'); if ((plans.knowledge && plans.knowledge.strategy) === 'rag') out.push('answers are only as current as the indexed knowledge'); return out.length ? out : ['none significant']; }
function aggregateReasoning(plans) { const r = []; for (const k of Object.keys(plans)) { const p = plans[k]; if (p && Array.isArray(p.reasoning)) r.push(...p.reasoning); } return r; }
function derivePermissions(bp) { const perms = new Set(['memory:read']); (bp.tools || []).forEach(t => { const n = (t.name || t || '').toLowerCase(); if (/nmap|scan|network/.test(n)) perms.add('network'); if (/git|file|filesystem/.test(n)) perms.add('filesystem:write'); if (/terminal|python/.test(n)) perms.add('execute'); if (/browser/.test(n)) perms.add('browser'); }); if (bp.memory && bp.memory.type !== 'none') perms.add('memory:write'); return Array.from(perms); }
function withoutHash(m) { const c = { ...m }; delete c.hash; return c; }
function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function buildId() { return 'build_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex'); }

assertImplements(AIPackageManager.prototype, I.IAIPackageManager, 'AIPackageManager');
assertImplements(AIManifest.prototype, I.IAIManifest, 'AIManifest');
assertImplements(DocumentationGenerator.prototype, I.IAIDocumentationGenerator, 'DocumentationGenerator');
module.exports = { BlueprintGenerator, AIManifest, DocumentationGenerator, AIPackageManager, buildId, sha256 };
