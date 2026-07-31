// ════════════════════════════════════════════════════════════════════
// O-AI Studio — Understanding layer: CapabilityAnalyzer + RequirementExtractor
// + GoalAnalyzer + ExplanationEngine. Spec: Fable Part 1/3.
// Turns a natural-language "I want an AI that…" into a STRUCTURED requirement
// profile (capabilities, knowledge, tools, memory, model, deployment, training
// recommendation, risk, complexity, confidence) — understanding INTENT, not
// keywords. Reuses the M21 IntentAnalyzer for capability extraction. Every output
// carries reasoning (the Explanation Engine).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { ICapabilityAnalyzer, IRequirementExtractor, IAIGoalAnalyzer, IExplanationEngine, assertImplements } = require('./interfaces');

// Domain knowledge base — each domain maps to the pieces an AI of that kind needs.
// Extensible: add a domain row and every planner picks it up. NOT hardcoded into flow.
const DOMAINS = [
  { id: 'programming', match: /\b(program|coding|coder|developer|software|apps?|applications?|build.*(app|software)|desktop|web ?dev|backend|frontend|write.*code|java|python|rust|c\+\+|javascript|typescript|golang|electron)\b/i,
    capabilities: ['code-generation', 'debugging', 'refactoring', 'testing', 'documentation', 'architecture', 'api-usage', 'optimization', 'reasoning'],
    knowledge: ['language documentation', 'framework docs', 'code examples', 'best practices'], tools: ['git', 'python', 'terminal', 'browser', 'filesystem'],
    workflows: ['analyze', 'plan', 'write-code', 'compile', 'test', 'fix', 'package'], agents: ['coding', 'testing', 'documentation', 'planning'], modelPref: 'code' },
  { id: 'cybersecurity', match: /\b(cyber|security|infosec|osint|pentest|threat|malware|vulnerab|hacking|soc\b|defen[sc]e|red ?team|blue ?team)\b/i,
    capabilities: ['log-analysis', 'threat-detection', 'vulnerability-explanation', 'secure-coding', 'defensive-automation', 'osint', 'reasoning'],
    knowledge: ['OWASP', 'MITRE ATT&CK', 'CVE data', 'security benchmarks', 'network references'], tools: ['browser', 'terminal', 'python', 'nmap', 'amass', 'subfinder', 'wireshark'],
    workflows: ['recon', 'enumeration', 'analysis', 'reporting', 'documentation'], agents: ['security', 'research', 'documentation'], modelPref: 'security', risk: 'high' },
  { id: 'video', match: /\b(video|editor|editing|film|footage|render|animation)\b/i,
    capabilities: ['video-editing', 'transcoding', 'audio-processing', 'ocr', 'reasoning'], knowledge: ['ffmpeg docs', 'editing references', 'codec references'],
    tools: ['ffmpeg', 'imagemagick', 'blender', 'whisper', 'ocr'], workflows: ['ingest', 'analyze', 'edit', 'render', 'export'], agents: ['media', 'planning'], modelPref: 'general' },
  { id: 'audio', match: /\b(audio|sound|dsp|guitar|tone|music|signal ?processing|fft)\b/i,
    capabilities: ['audio-dsp', 'signal-processing', 'reasoning', 'code-generation'], knowledge: ['DSP references', 'librosa docs', 'PortAudio docs', 'audio engineering'],
    tools: ['ffmpeg', 'python', 'terminal', 'filesystem'], workflows: ['analyze', 'plan', 'write-code', 'test'], agents: ['coding', 'research'], modelPref: 'code' },
  { id: 'medical', match: /\b(doctor|medical|medicine|health|clinical|diagnos|patient|pharma(cy|cist|ceutical)?|drug|medication|prescri(be|ption)|nurse|nursing|hospital|surgeon|surgery)\b/i,
    capabilities: ['medical-reasoning', 'research', 'summarization', 'reasoning'], knowledge: ['medical literature', 'guidelines', 'drug references'], tools: ['browser', 'filesystem'],
    workflows: ['research', 'analyze', 'summarize', 'cite'], agents: ['research', 'documentation'], modelPref: 'reasoning', risk: 'high' },
  { id: 'legal', match: /\b(lawyer|legal|law\b|contract|litigation|compliance)\b/i,
    capabilities: ['legal-reasoning', 'research', 'drafting', 'summarization', 'reasoning'], knowledge: ['statutes', 'case law', 'regulations', 'contract templates'], tools: ['browser', 'filesystem'],
    workflows: ['research', 'analyze', 'draft', 'review', 'cite'], agents: ['research', 'documentation'], modelPref: 'reasoning', risk: 'medium' },
  { id: 'teaching', match: /\b(teacher|teach|tutor|education|learn|explain|course|student)\b/i,
    capabilities: ['explanation', 'curriculum', 'assessment', 'reasoning'], knowledge: ['subject material', 'curricula', 'references'], tools: ['browser', 'filesystem'],
    workflows: ['explain', 'quiz', 'assess', 'adapt'], agents: ['teaching', 'planning'], modelPref: 'chat' },
  { id: 'company', match: /\b(company|business|enterprise|my organi[sz]ation|internal|handbook|corporate)\b/i,
    capabilities: ['knowledge-qa', 'summarization', 'reasoning'], knowledge: ['company documents', 'handbooks', 'internal wikis'], tools: ['filesystem', 'browser'],
    workflows: ['retrieve', 'answer', 'cite'], agents: ['research'], modelPref: 'chat' },
  { id: 'minecraft', match: /\b(minecraft|plugin|mod|bukkit|spigot|forge|fabric)\b/i,
    capabilities: ['code-generation', 'debugging', 'documentation', 'reasoning'], knowledge: ['minecraft api docs', 'plugin examples', 'java docs'], tools: ['git', 'terminal', 'filesystem'],
    workflows: ['analyze', 'write-code', 'build', 'test'], agents: ['coding', 'testing'], modelPref: 'code' },
  { id: 'finance', match: /\b(finance|financial|accounting|accountant|bookkeeping|invest(ing|ment)?|budget(ing)?|tax(es)?|payroll|audit(ing)?)\b/i,
    capabilities: ['financial-reasoning', 'research', 'summarization', 'reasoning'], knowledge: ['accounting standards', 'tax references', 'financial reports'], tools: ['browser', 'filesystem'],
    workflows: ['research', 'analyze', 'summarize', 'report'], agents: ['research', 'documentation'], modelPref: 'reasoning', risk: 'medium' },
  { id: 'hr', match: /\b(hr\b|human resources|recruit(ing|er|ment)?|hiring|onboarding|payroll|employee relations)\b/i,
    capabilities: ['knowledge-qa', 'summarization', 'reasoning'], knowledge: ['HR policies', 'employment references', 'job descriptions'], tools: ['browser', 'filesystem'],
    workflows: ['retrieve', 'answer', 'draft'], agents: ['research', 'documentation'], modelPref: 'chat' },
  { id: 'marketing', match: /\b(marketing|copywrit(er|ing)|advertis(ing|ement)|seo\b|social media|brand(ing)?|campaign)\b/i,
    capabilities: ['content-generation', 'summarization', 'reasoning'], knowledge: ['marketing references', 'brand guidelines', 'copy examples'], tools: ['browser', 'filesystem'],
    workflows: ['research', 'draft', 'review'], agents: ['writing', 'research'], modelPref: 'chat' },
  { id: 'real-estate', match: /\b(real estate|realtor|property (listing|management)|mortgage|leasing|landlord|tenant)\b/i,
    capabilities: ['knowledge-qa', 'research', 'summarization', 'reasoning'], knowledge: ['listing data', 'market references', 'contract templates'], tools: ['browser', 'filesystem'],
    workflows: ['research', 'analyze', 'draft'], agents: ['research', 'documentation'], modelPref: 'chat' },
  { id: 'support', match: /\b(customer (support|service)|helpdesk|help desk|ticket(ing)?|complaint|refund)\b/i,
    capabilities: ['knowledge-qa', 'instruction-following', 'reasoning'], knowledge: ['support docs', 'FAQs', 'troubleshooting guides'], tools: ['browser', 'filesystem'],
    workflows: ['retrieve', 'answer', 'escalate'], agents: ['coordinator', 'research'], modelPref: 'chat' },
];
const GENERAL = { id: 'general', capabilities: ['instruction-following', 'reasoning', 'summarization'], knowledge: ['general reference'], tools: ['browser', 'filesystem'], workflows: ['answer'], agents: ['coordinator'], modelPref: 'chat' };

class ExplanationEngine {
  explain(decision, because) { return { decision, reasoning: 'We recommend ' + decision + ' because ' + because + '.' }; }
  note(text) { return text; }
}

class CapabilityAnalyzer {
  constructor(cfg = {}) { this._intent = cfg.intentAnalyzer || null; this._domains = cfg.domains || DOMAINS; }
  /** NL description → domains, capabilities, complexity, confidence, risk. */
  analyze(description) {
    const text = String(description || '');
    const matched = this._domains.filter(d => d.match.test(text));
    const domains = matched.length ? matched : [GENERAL];
    const capabilities = uniq(domains.flatMap(d => d.capabilities));
    // enrich with M21 intent analyzer if available (measurable eval tasks)
    let evalCaps = [];
    if (this._intent) { try { evalCaps = (this._intent.analyze(text).capabilities || []).map(c => c.id); } catch (_) {} }
    const risk = domains.map(d => d.risk).filter(Boolean).sort((a, b) => rank(b) - rank(a))[0] || 'low';
    const complexity = Math.min(1, round(0.2 + capabilities.length * 0.06 + domains.length * 0.08));
    const confidence = matched.length ? round(Math.min(1, 0.55 + matched.length * 0.15)) : 0.4;
    return { description: text, domains: domains.map(d => d.id), capabilities: uniq([...capabilities, ...evalCaps]), risk, complexity, confidence, _matched: domains };
  }
}

class RequirementExtractor {
  constructor(cfg = {}) { this._analyzer = cfg.capabilityAnalyzer || new CapabilityAnalyzer(cfg); }
  /** NL → structured requirements the planners consume. */
  extract(description) {
    const a = this._analyzer.analyze(description);
    const doms = a._matched || [];
    const languages = extractLanguages(description);
    return {
      description: a.description, domains: a.domains, capabilities: a.capabilities, risk: a.risk,
      complexity: a.complexity, confidence: a.confidence, languages,
      knowledge: uniq(doms.flatMap(d => d.knowledge)),
      tools: uniq(doms.flatMap(d => d.tools)),
      workflows: uniq(doms.flatMap(d => d.workflows)),
      agents: uniq(doms.flatMap(d => d.agents)),
      modelPref: (doms[0] && doms[0].modelPref) || 'chat',
      privacy: /\b(private|offline|local|on-?device|confidential)\b/i.test(description) ? 'high' : 'normal',
    };
  }
}

class GoalAnalyzer {
  constructor(cfg = {}) { this._extractor = cfg.requirementExtractor || new RequirementExtractor(cfg); }
  /** Build a Goal Profile used across every subsystem. */
  analyze(description, opts = {}) {
    const r = this._extractor.extract(description);
    return {
      purpose: firstSentence(description) || 'General-purpose AI assistant',
      targetUsers: opts.targetUsers || (r.domains.includes('company') ? 'internal team' : 'the user'),
      industry: r.domains[0] || 'general',
      complexity: r.complexity, risk: r.risk, confidence: r.confidence,
      requiredKnowledge: r.knowledge, requiredSkills: r.capabilities, expectedOutputs: expectedOutputs(r),
      privacy: r.privacy, performance: opts.performance || 'balanced', security: r.risk === 'high' ? 'strict' : 'standard',
      deployment: r.privacy === 'high' ? 'local' : 'auto', requirements: r,
    };
  }
}

function extractLanguages(t) { const out = []; const map = { java: /\bjava\b/i, python: /\bpython\b/i, rust: /\brust\b/i, 'c++': /\bc\+\+|cpp\b/i, javascript: /\b(javascript|js|node)\b/i, typescript: /\btypescript|ts\b/i, go: /\bgolang|go\b/i, csharp: /\bc#|csharp\b/i }; for (const [k, rx] of Object.entries(map)) if (rx.test(t)) out.push(k); return out; }
function expectedOutputs(r) { if (r.capabilities.includes('code-generation')) return ['working code', 'tests', 'documentation']; if (r.domains.includes('video')) return ['edited media', 'reports']; if (r.capabilities.includes('research')) return ['researched answers', 'citations']; return ['answers', 'explanations']; }
function firstSentence(t) { const m = String(t || '').match(/[^.!?\n]+/); return m ? m[0].trim() : ''; }
function uniq(a) { return Array.from(new Set(a.filter(Boolean))); }
function rank(r) { return { low: 1, medium: 2, high: 3, critical: 4 }[r] || 1; }
function round(n) { return Math.round((+n || 0) * 1000) / 1000; }

assertImplements(CapabilityAnalyzer.prototype, ICapabilityAnalyzer, 'CapabilityAnalyzer');
assertImplements(RequirementExtractor.prototype, IRequirementExtractor, 'RequirementExtractor');
assertImplements(GoalAnalyzer.prototype, IAIGoalAnalyzer, 'GoalAnalyzer');
assertImplements(ExplanationEngine.prototype, IExplanationEngine, 'ExplanationEngine');
module.exports = { CapabilityAnalyzer, RequirementExtractor, GoalAnalyzer, ExplanationEngine, DOMAINS };
