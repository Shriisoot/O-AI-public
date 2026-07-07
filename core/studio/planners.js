// ════════════════════════════════════════════════════════════════════
// O-AI Studio — Planners. Spec: Fable Part 2/3. Each planner turns the extracted
// requirements + goal profile into a concrete plan WITH REASONING (the user must
// always understand WHY). The TrainingDecisionEngine makes training the EXCEPTION,
// not the default — prompt/knowledge/RAG/memory/tools are preferred.
// ════════════════════════════════════════════════════════════════════
'use strict';
const I = require('./interfaces');
const { assertImplements } = I;

const why = (decision, because) => 'We recommend ' + decision + ' because ' + because + '.';

class KnowledgePlanner {
  plan(req, goal) {
    const sources = (req.knowledge || []).map(k => ({ name: k, kind: guessKind(k) }));
    const fresh = /doc|reference|api|current|latest/i.test((req.knowledge || []).join(' '));
    const strategy = fresh ? 'rag' : (sources.length > 6 ? 'hybrid' : 'knowledge-index');
    const reasoning = [why(strategy.toUpperCase(), fresh ? 'the required knowledge (docs/APIs) changes and must stay current' : 'the knowledge is fairly static and can be indexed once')];
    return { sources, strategy, importers: uniq(sources.map(s => s.kind)), reasoning };
  }
}
class RAGPlanner {
  plan(req) {
    const big = (req.knowledge || []).length > 6 || (req.domains || []).includes('programming');
    const p = { chunkSize: big ? 800 : 512, chunkOverlap: 80, embeddingModel: 'bge-small (local)', vectorStore: big ? 'sqlite (local)' : 'memory', retrieval: 'hybrid', reRank: true, hybridSearch: true, incrementalUpdates: true, autoRefresh: req.privacy !== 'high', metadata: ['source', 'title', 'date'] };
    p.reasoning = [why('hybrid semantic + keyword retrieval', 'it recovers both meaning and exact terms (APIs, error codes)'), why('local embeddings + a local vector store', 'privacy-first, no data leaves the machine')];
    return p;
  }
}
class MemoryPlanner {
  plan(req, goal) {
    let type = 'conversation';
    if ((req.capabilities || []).includes('code-generation') || (req.domains || []).includes('programming')) type = 'project';
    else if ((req.domains || []).includes('company') || (req.capabilities || []).includes('research')) type = 'workspace';
    else if (/personal|remember me|my preferences/i.test(req.description || '')) type = 'long-term';
    const reasoning = [why(labelMem(type) + ' Memory', type === 'project' ? 'the AI must remember project context across sessions' : type === 'workspace' ? 'it works over a body of documents/files' : type === 'long-term' ? 'personalization was requested' : 'short-term conversation context is sufficient')];
    return { type, retention: type === 'long-term' ? 'persistent' : 'session+', deletionPolicy: 'user-controlled', backup: true, permissions: ['memory:read', 'memory:write'], reasoning };
  }
}
class ToolPlanner {
  constructor(cfg = {}) { this._registry = cfg.toolRegistry || null; } // reuse M22 toolhub
  plan(req) {
    const wanted = uniq(req.tools || []);
    const tools = wanted.map(name => {
      let found = null;
      if (this._registry) { try { found = this._registry.get(name) || (this._registry.list && this._registry.list({}).find(t => (t.id === name || t.name.toLowerCase() === name))) || null; } catch (_) {} }
      return { name, available: !!found, risk: (found && found.riskHint) || (/(nmap|wireshark|burp|amass|subfinder)/i.test(name) ? 'high' : 'low'), fromRegistry: !!found };
    });
    const reasoning = [why('the tools ' + wanted.slice(0, 6).join(', '), 'the requested capabilities need them (every tool is drawn from the Tool Registry and permission-gated)')];
    return { tools, install: tools.filter(t => !t.available).map(t => t.name), reasoning };
  }
}
class WorkflowPlanner {
  plan(req) {
    const steps = (req.workflows || ['answer']);
    const workflows = [{ name: (req.domains && req.domains[0] || 'task') + '-workflow', steps }];
    return { workflows, reasoning: [why('a ' + workflows[0].name, 'the goal is a multi-step task best done as: ' + steps.join(' → '))] };
  }
}
class AgentPlanner {
  plan(req) {
    const names = uniq(req.agents || ['coordinator']);
    const multi = names.length > 1;
    const agents = names.map(n => ({ name: n + '-agent', role: n }));
    if (multi && !agents.some(a => a.role === 'coordinator')) agents.unshift({ name: 'coordinator-agent', role: 'coordinator' });
    return { agents, multiAgent: agents.length > 1, reasoning: [why(agents.length > 1 ? 'a multi-agent team (' + agents.map(a => a.role).join(', ') + ')' : 'a single agent', agents.length > 1 ? 'the task spans distinct specialities that benefit from dedicated agents coordinated by a planner' : 'the task is focused enough for one agent')] };
  }
}
class ModelPlanner {
  constructor(cfg = {}) { this._recommend = cfg.recommendationEngine || null; this._hardware = cfg.hardwareDetector || null; }
  plan(req, goal) {
    const hw = this._hardware ? safe(() => this._hardware.detect(), null) : null;
    let rec = null;
    if (this._recommend) rec = safe(() => this._recommend.recommend({ capabilities: req.capabilities, privacy: req.privacy, modelPref: req.modelPref, hardware: hw }), null);
    const base = rec || defaultModel(req, hw);
    return { baseModel: base.model, provider: base.provider, contextWindow: base.contextWindow, vision: (req.capabilities || []).includes('vision'), speed: base.speed, cost: base.cost, privacy: req.privacy, reasoning: base.reasoning || [why('the ' + base.model + ' via ' + base.provider, base.because || 'it fits the capability, privacy and hardware profile')] };
  }
}
class TrainingDecisionEngine {
  /** THE replacement for the old trainer: decides IF training is even needed. */
  decide(req, plans = {}) {
    const caps = req.capabilities || [];
    const hasKnowledge = !!(plans.knowledge && (plans.knowledge.sources || []).length);
    const hasTools = !!(plans.tools && (plans.tools.tools || []).length);
    // Reasons training might help: a genuinely NOVEL skill not achievable via
    // knowledge+tools+prompt (rare), or a strict style/format the base model lacks.
    const novel = /\b(fine-?tune|custom model|proprietary style|our own model|train (a|my) model)\b/i.test(req.description || '');
    let strategy = 'no-training';
    if (novel) strategy = req.privacy === 'high' ? 'lora' : 'lora';
    const reasoning = [];
    if (strategy === 'no-training') reasoning.push(why('NO fine-tuning', (hasKnowledge ? 'the requested capability is achievable with Knowledge' + (hasTools ? ' + Tools' : '') + ' + Prompt Engineering' : 'prompt engineering + tools cover the requested capability') + ' — training has no measurable benefit here and adds cost/complexity'));
    else reasoning.push(why('LoRA fine-tuning as an optional stage', 'you explicitly asked for a custom model/style the base model cannot reproduce — but it stays optional and gated on a measured improvement'));
    return { strategy, required: strategy !== 'no-training', alternatives: ['prompt-engineering', 'knowledge-index', 'rag', 'memory', 'tool-integration'], reasoning };
  }
}
class DeploymentPlanner {
  constructor(cfg = {}) { this._engine = cfg.deploymentEngine || null; }
  plan(req, model) {
    if (this._engine) { const r = safe(() => this._engine.plan({ privacy: req.privacy, model }), null); if (r) return r; }
    const target = req.privacy === 'high' ? 'local' : (model && model.provider && model.provider !== 'local' ? 'bring-your-own-api' : 'local');
    return { target, mode: 'auto', reasoning: [why(target + ' deployment', req.privacy === 'high' ? 'privacy was requested, so nothing leaves the machine' : 'it balances cost, latency and privacy for this workload')] };
  }
}
class EvaluationPlanner {
  plan(req) {
    const tasks = (req.capabilities || []).slice(0, 10).map(c => ({ capability: c, task: 'Demonstrate ' + c.replace(/-/g, ' ') }));
    return { tasks, benchmarks: benchFor(req), threshold: 0.6, reasoning: [why('a per-capability evaluation + benchmark suite', 'the AI is only "done" once each requested capability is measurably verified, never just because the build finished')] };
  }
}
class MCPPlanner {
  constructor(cfg = {}) { this._toolhub = cfg.toolhub || null; }
  plan(req) {
    const recommend = [];
    if ((req.domains || []).includes('programming')) recommend.push('filesystem-mcp', 'git-mcp');
    if ((req.domains || []).includes('company')) recommend.push('knowledge-mcp');
    return { recommend, capabilities: ['discover', 'install', 'enable', 'health', 'hot-reload'], reasoning: recommend.length ? [why('the MCP servers ' + recommend.join(', '), 'they extend the AI with capabilities it needs, managed + permissioned via the MCP layer')] : [] };
  }
}

function defaultModel(req, hw) {
  const gpu = hw && hw.gpu && hw.gpu.present;
  if (req.privacy === 'high' || (hw && (gpu || (hw.ramGb || 0) >= 8))) {
    const m = req.modelPref === 'code' ? 'Qwen2.5-Coder-3B (local)' : 'Qwen2.5-3B (local)';
    return { model: m, provider: 'local', contextWindow: 8192, speed: gpu ? 'fast' : 'moderate', cost: 'free', because: 'privacy is prioritized and the hardware can run it locally' };
  }
  return { model: 'Claude / GPT-4o-mini (BYO API)', provider: 'bring-your-own-api', contextWindow: 128000, speed: 'fast', cost: 'per-token', because: 'no local GPU — a hosted API gives the best reasoning quality for the cost' };
}
function benchFor(req) { const b = ['instruction', 'reasoning']; if ((req.capabilities || []).includes('code-generation')) b.push('coding'); if ((req.domains || []).includes('cybersecurity')) b.push('safety'); return b; }
function guessKind(k) { if (/pdf/i.test(k)) return 'pdf'; if (/repo|git|code/i.test(k)) return 'git'; if (/doc|api|reference|owasp|mitre|cve/i.test(k)) return 'website'; return 'markdown'; }
function labelMem(t) { return t.charAt(0).toUpperCase() + t.slice(1); }
function uniq(a) { return Array.from(new Set((a || []).filter(Boolean))); }
function safe(fn, d) { try { return fn(); } catch (_) { return d; } }

[[KnowledgePlanner, I.IKnowledgePlanner], [RAGPlanner, I.IRAGPlanner], [MemoryPlanner, I.IMemoryPlanner], [ToolPlanner, I.IToolPlanner], [WorkflowPlanner, I.IWorkflowPlanner], [AgentPlanner, I.IAgentPlanner], [ModelPlanner, I.IModelPlanner], [DeploymentPlanner, I.IDeploymentPlanner], [EvaluationPlanner, I.IEvaluationPlanner], [MCPPlanner, I.IMCPPlanner]].forEach(([C, i]) => assertImplements(C.prototype, i, C.name));
assertImplements(TrainingDecisionEngine.prototype, I.ITrainingDecisionEngine, 'TrainingDecisionEngine');

module.exports = { KnowledgePlanner, RAGPlanner, MemoryPlanner, ToolPlanner, WorkflowPlanner, AgentPlanner, ModelPlanner, TrainingDecisionEngine, DeploymentPlanner, EvaluationPlanner, MCPPlanner };
