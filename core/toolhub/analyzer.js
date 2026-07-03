// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem — ToolAnalyzer (IToolAnalyzer)
// Spec: _SPEC_ToolEcosystem_M22.md Decision 1 (Automatic Analysis). Turns a raw
// discovered tool (e.g. a GitHub repo {name,description,language,topics,stars})
// into a fully-populated, searchable record: detect capabilities/runtime/platform/
// dependencies, generate categories + tags, estimate SECURITY RISK + install
// complexity, and write a summary. Deterministic heuristics (no network) so it is
// unit-testable; a real classifier/model is an injectable seam.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IToolAnalyzer, assertImplements } = require('./interfaces');

// keyword → category inference (extensible). First match wins per token group.
const CATEGORY_RULES = [
  [/\b(osint|reconnaissance|footprint)\b/i, ['osint', 'recon']],
  [/\b(subdomain|dns|enumerat)\b/i, ['recon', 'network']],
  [/\b(port ?scan|scanner|nmap|masscan)\b/i, ['network', 'port-scanner', 'security']],
  [/\b(sql ?inject|xss|web ?app|wordpress|fuzz)\b/i, ['web-security', 'security']],
  [/\b(exploit|payload|metasploit|post-exploit|c2)\b/i, ['red-team', 'security']],
  [/\b(malware|yara|sandbox|ioc)\b/i, ['malware-analysis', 'blue-team']],
  [/\b(disassembl|decompil|reverse|debugger)\b/i, ['reverse-engineering']],
  [/\b(forensic|memory dump|autopsy|volatility)\b/i, ['forensics', 'blue-team']],
  [/\b(siem|ids|ips|threat detect|incident)\b/i, ['blue-team', 'security']],
  [/\b(kubernetes|k8s|docker|container|terraform|ansible)\b/i, ['devops', 'cloud']],
  [/\b(llm|transformer|gpt|inference|langchain)\b/i, ['ai', 'llm']],
  [/\b(machine learning|neural|pytorch|tensorflow|scikit)\b/i, ['ai', 'ml']],
  [/\b(image gen|stable diffusion|text-to-image)\b/i, ['ai', 'image', 'image-generation']],
  [/\b(video gen|text-to-video|animate)\b/i, ['ai', 'video', 'video-generation']],
  [/\b(ocr|text recognition)\b/i, ['ocr']],
  [/\b(pdf)\b/i, ['pdf']],
  [/\b(ffmpeg|encode|transcode|audio|video)\b/i, ['media']],
  [/\b(format|lint|prettier|black|ruff)\b/i, ['programming', 'devtools']],
  [/\b(browser automation|selenium|playwright|puppeteer|scrap)\b/i, ['automation', 'browser-automation']],
  [/\b(database|sql|postgres|mongodb|redis)\b/i, ['database']],
  [/\b(game|godot|unity|minecraft)\b/i, ['game-dev']],
  [/\b(robot|ros)\b/i, ['robotics']],
  [/\b(arduino|embedded|iot|firmware)\b/i, ['electronics', 'iot']],
];

// risk inference by capability/keyword (matches execution.js RISK ladder).
const RISK_RULES = [
  [/\b(exploit|payload|metasploit|mimikatz|c2|reverse shell|ransomware)\b/i, 'critical'],
  [/\b(port ?scan|scanner|brute|crack|inject|poison|nmap|masscan|hydra|hashcat)\b/i, 'high'],
  [/\b(osint|recon|enumerat|fuzz|network|packet)\b/i, 'medium'],
];

const RUNTIME_BY_LANG = { python: 'python', javascript: 'node', typescript: 'node', go: 'native', rust: 'native', c: 'native', 'c++': 'native', java: 'jvm', ruby: 'ruby', shell: 'shell', perl: 'perl', php: 'php', haskell: 'native', scala: 'jvm' };

class ToolAnalyzer {
  constructor(cfg = {}) { this._classify = cfg.classifier || null; this._categoryRules = cfg.categoryRules || CATEGORY_RULES; }

  /** Enrich a raw tool into a full searchable record. Idempotent on already-analyzed tools. */
  analyze(raw = {}) {
    const text = `${raw.name || ''} ${raw.description || ''} ${(raw.topics || []).join(' ')} ${(raw.tags || []).join(' ')}`.trim();
    const lang = String(raw.language || 'unknown').toLowerCase();
    const categories = uniq([...(raw.categories || []), ...inferCategories(text, this._categoryRules)]);
    const capabilities = uniq([...(raw.capabilities || []), ...inferCapabilities(text, categories)]);
    const tags = uniq([...(raw.tags || []), ...(raw.topics || []), ...categories.slice(0, 3)]);
    const runtime = raw.runtime || RUNTIME_BY_LANG[lang] || 'unknown';
    const platforms = (raw.platforms && raw.platforms.length) ? raw.platforms : inferPlatforms(text, runtime);
    const dependencies = raw.dependencies || inferDeps(lang);
    const risk = raw.riskHint || inferRisk(text);
    const complexity = inferComplexity(lang, runtime, text);
    let security = raw.security;
    if (security == null) security = risk === 'critical' ? 40 : risk === 'high' ? 55 : risk === 'medium' ? 70 : 85;
    const popularity = raw.popularity != null ? raw.popularity : Math.min(95, Math.round(Math.log10((raw.stars || 0) + 1) / 6 * 100));
    const analyzed = {
      id: raw.id || slug(raw.name || 'tool'), name: raw.name || 'unknown',
      description: raw.description || '', summary: raw.summary || genSummary(raw, categories, capabilities, risk),
      provider: raw.provider || 'unknown', repo: raw.repo || null, homepage: raw.homepage || raw.repo || null,
      license: raw.license || 'unknown', language: raw.language || 'unknown', runtime,
      categories, capabilities, tags, platforms, dependencies,
      popularity, maintenance: raw.maintenance != null ? raw.maintenance : 70, security,
      riskHint: risk, installComplexity: complexity, stars: raw.stars || null, userRating: raw.userRating != null ? raw.userRating : null,
      analyzedAt: new Date().toISOString(),
    };
    if (this._classify) { try { Object.assign(analyzed, this._classify(analyzed) || {}); } catch (_) {} }
    return analyzed;
  }
}

function inferCategories(text, rules) { const out = []; for (const [rx, cats] of rules) if (rx.test(text)) out.push(...cats); return out.length ? out : ['utilities']; }
function inferCapabilities(text, cats) {
  const caps = [];
  if (/\bport ?scan/i.test(text) || cats.includes('port-scanner')) caps.push('port-scanning');
  if (/\bsubdomain|enumerat/i.test(text)) caps.push('subdomain-enumeration');
  if (/\bosint|footprint/i.test(text)) caps.push('osint');
  if (/\bformat/i.test(text)) caps.push('code-formatting');
  if (/\bvideo/i.test(text) && /gen|animate|text-to-video/i.test(text)) caps.push('video-generation');
  if (/\bimage/i.test(text) && /gen|diffusion|text-to-image/i.test(text)) caps.push('image-generation');
  if (/\bocr|recognition/i.test(text)) caps.push('ocr');
  if (/\bexploit/i.test(text)) caps.push('exploitation');
  if (caps.length === 0) caps.push(...cats.slice(0, 2));
  return caps;
}
function inferPlatforms(text, runtime) { if (/\bwindows-only|\.exe\b|win32/i.test(text)) return ['windows']; if (runtime === 'shell') return ['linux', 'macos']; return ['windows', 'linux', 'macos']; }
function inferDeps(lang) { const l = String(lang).toLowerCase(); if (l === 'python') return ['python>=3.8']; if (l === 'javascript' || l === 'typescript') return ['node>=18']; if (l === 'go') return ['go-toolchain']; if (l === 'rust') return ['cargo']; if (l === 'java') return ['jre']; return []; }
function inferRisk(text) { for (const [rx, level] of RISK_RULES) if (rx.test(text)) return level; return 'low'; }
function inferComplexity(lang, runtime, text) { if (/\bmakefile|cmake|autotools|compile from source\b/i.test(text)) return 'high'; if (runtime === 'native' && (lang === 'c' || lang === 'c++')) return 'high'; if (lang === 'python' || lang === 'javascript' || lang === 'typescript' || lang === 'go') return 'medium'; return 'medium'; }
function genSummary(raw, cats, caps, risk) { return `${raw.name || 'Tool'} — ${(raw.description || '').slice(0, 120) || cats.join('/')}. Capabilities: ${caps.slice(0, 4).join(', ')}. Risk: ${risk}.`; }
function uniq(a) { return Array.from(new Set(a.filter(Boolean))); }
function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }

assertImplements(ToolAnalyzer.prototype, IToolAnalyzer, 'ToolAnalyzer');
module.exports = { ToolAnalyzer, inferRisk, CATEGORY_RULES };
