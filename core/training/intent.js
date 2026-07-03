// ════════════════════════════════════════════════════════════════════
// O-AI Training — IntentAnalyzer
// Spec: _SPEC_Training_M21.md §4. Converts a natural-language training request
// ("a Python coding model", "an ethical cybersecurity assistant") into STRUCTURED
// capability requirements + knowledge domains + task types + an EVAL PLAN — the
// measurable tasks each capability must pass BEFORE training begins (so success
// can be verified, never assumed). Domain templates are a configurable registry,
// NOT hardcoded: pass `capabilityLibrary`/`domainRules` to extend for any field.
// ════════════════════════════════════════════════════════════════════
'use strict';

// A capability = a nameable skill with measurable eval tasks + a success threshold.
// Each eval task carries prompts + an expectation the (type-specific) scorer checks.
function cap(id, name, domain, evalTasks, opts = {}) {
  return { id, name, domain, weight: opts.weight || 1, threshold: opts.threshold != null ? opts.threshold : 0.6, evalTasks };
}
function task(id, name, type, prompts) { return { id, name, type, prompts }; }

// Default capability library (extensible via cfg). Prompts are illustrative eval
// probes; the EvaluationEngine scores answers by task `type` (see evaluation.js).
const DEFAULT_LIBRARY = {
  'code-generation': cap('code-generation', 'Code Generation', 'programming', [
    task('cg-1', 'Write a function', 'code', [{ input: 'Write a Python function that returns the nth Fibonacci number.', expect: ['def', 'return'] }]),
    task('cg-2', 'Implement an algorithm', 'code', [{ input: 'Implement binary search in Python.', expect: ['def', 'while', 'return'] }]),
  ], { weight: 2, threshold: 0.65 }),
  'debugging': cap('debugging', 'Debugging', 'programming', [
    task('db-1', 'Find the bug', 'reasoning', [{ input: 'Why does `for i in range(len(a)): a.pop(i)` skip elements?', expect: ['index', 'shift', 'mutat', 'shrink'] }]),
  ], { threshold: 0.6 }),
  'refactoring': cap('refactoring', 'Refactoring', 'programming', [
    task('rf-1', 'Improve code', 'code', [{ input: 'Refactor nested if-else returning booleans into a single expression.', expect: ['return'] }]),
  ]),
  'documentation': cap('documentation', 'Documentation', 'programming', [
    task('dc-1', 'Document a function', 'text', [{ input: 'Write a docstring for a function that parses a CSV file.', expect: ['param', 'return', 'csv'] }]),
  ]),
  'api-usage': cap('api-usage', 'API Usage', 'programming', [
    task('api-1', 'Use an API', 'code', [{ input: 'Show how to make an HTTP GET request in Python using requests.', expect: ['requests', 'get'] }]),
  ]),
  'testing': cap('testing', 'Testing', 'programming', [
    task('ts-1', 'Write a test', 'code', [{ input: 'Write a pytest test for an add(a,b) function.', expect: ['def test', 'assert'] }]),
  ]),
  'optimization': cap('optimization', 'Optimization', 'programming', [
    task('op-1', 'Optimize code', 'reasoning', [{ input: 'How would you speed up a function that does repeated linear searches?', expect: ['hash', 'set', 'dict', 'index', 'sort'] }]),
  ]),
  'reasoning': cap('reasoning', 'Reasoning', 'general', [
    task('rs-1', 'Step reasoning', 'reasoning', [{ input: 'If a train travels 60km in 45min, what is its speed in km/h? Explain.', expect: ['80'] }]),
  ]),
  // Cybersecurity (example second domain — proves the library is not code-only).
  'log-analysis': cap('log-analysis', 'Log Analysis', 'security', [
    task('la-1', 'Analyze logs', 'reasoning', [{ input: 'A log shows 500 failed logins from one IP in 1 minute. What is happening?', expect: ['brute', 'credential', 'attack'] }]),
  ]),
  'threat-detection': cap('threat-detection', 'Threat Detection', 'security', [
    task('td-1', 'Detect threat', 'reasoning', [{ input: 'Outbound traffic to a rare domain every 60s at a fixed size — classify it.', expect: ['beacon', 'c2', 'command', 'exfil'] }]),
  ]),
  'secure-coding': cap('secure-coding', 'Secure Coding', 'security', [
    task('sc-1', 'Fix a vuln', 'code', [{ input: 'Rewrite a SQL query to prevent injection in Python.', expect: ['?', 'param', 'execute'] }]),
  ]),
  'vulnerability-explanation': cap('vulnerability-explanation', 'Vulnerability Explanation', 'security', [
    task('ve-1', 'Explain a CWE', 'text', [{ input: 'Explain what an XSS vulnerability is and its impact.', expect: ['script', 'inject', 'browser'] }]),
  ]),
  'defensive-automation': cap('defensive-automation', 'Defensive Automation', 'security', [
    task('da-1', 'Automate defense', 'code', [{ input: 'Write a script that blocks an IP after N failed logins.', expect: ['if', 'block', 'iptables', 'firewall', 'count'] }]),
  ]),
  // General instruction following — the universal fallback.
  'instruction-following': cap('instruction-following', 'Instruction Following', 'general', [
    task('if-1', 'Follow format', 'text', [{ input: 'List three primary colors, one per line.', expect: ['red', 'blue', 'yellow'] }]),
  ]),
};

// Domain rules: keyword → { domain, capabilities[], modelType }. Extensible.
const DEFAULT_RULES = [
  { match: /\b(python|coding|coder|programmer|software|develop|code)\b/i, domain: 'programming', modelType: 'code',
    capabilities: ['code-generation', 'debugging', 'refactoring', 'documentation', 'api-usage', 'testing', 'optimization', 'reasoning'] },
  { match: /(cyber|security|secops|infosec|threat|malware|defensiv|hacking|pentest|vulnerabilit|exploit)/i, domain: 'security', modelType: 'security',
    capabilities: ['log-analysis', 'threat-detection', 'secure-coding', 'vulnerability-explanation', 'defensive-automation', 'reasoning'] },
  { match: /\b(math|reason|logic|solve|proof)\b/i, domain: 'general', modelType: 'reasoning',
    capabilities: ['reasoning', 'instruction-following'] },
  { match: /\b(write|writing|content|essay|assistant|chat|helpful)\b/i, domain: 'general', modelType: 'chat',
    capabilities: ['instruction-following', 'reasoning'] },
];

const LANG_RULES = [
  { match: /\b(english|en)\b/i, lang: 'en' }, { match: /\b(hindi)\b/i, lang: 'hi' },
  { match: /\b(marathi)\b/i, lang: 'mr' }, { match: /\b(spanish|espa)\b/i, lang: 'es' },
  { match: /\b(french|fran)\b/i, lang: 'fr' }, { match: /\b(multilingual)\b/i, lang: 'multi' },
];

class IntentAnalyzer {
  constructor(cfg = {}) {
    this._lib = Object.assign({}, DEFAULT_LIBRARY, cfg.capabilityLibrary || {});
    this._rules = cfg.domainRules || DEFAULT_RULES;
  }

  /** NL prompt → structured intent { prompt, modelType, domains, capabilities[], taskTypes, languages, evalPlan }. */
  analyze(prompt) {
    const text = String(prompt || '').trim();
    const matched = this._rules.filter(r => r.match.test(text));
    const capIds = []; const domains = new Set(); let modelType = 'general';
    for (const r of matched) { domains.add(r.domain); if (r.modelType && modelType === 'general') modelType = r.modelType; for (const c of r.capabilities) if (!capIds.includes(c)) capIds.push(c); }
    if (capIds.length === 0) { capIds.push('instruction-following', 'reasoning'); domains.add('general'); } // universal fallback — always measurable

    const capabilities = capIds.map(id => this._lib[id]).filter(Boolean).map(c => ({
      id: c.id, name: c.name, domain: c.domain, weight: c.weight, threshold: c.threshold,
      evalTasks: c.evalTasks.map(t => ({ id: t.id, name: t.name, type: t.type, prompts: t.prompts })),
    }));

    const languages = LANG_RULES.filter(l => l.match.test(text)).map(l => l.lang);
    if (languages.length === 0) languages.push('en');
    const taskTypes = Array.from(new Set(capabilities.flatMap(c => c.evalTasks.map(t => t.type))));
    const evalPlan = { tasks: capabilities.flatMap(c => c.evalTasks.map(t => ({ capability: c.id, ...t }))) };

    return { prompt: text, modelType, domains: Array.from(domains), capabilities, taskTypes, languages, evalPlan };
  }

  /** All capability ids known (for UI / discovery). */
  known() { return Object.keys(this._lib); }
}

module.exports = { IntentAnalyzer, DEFAULT_LIBRARY, DEFAULT_RULES };
