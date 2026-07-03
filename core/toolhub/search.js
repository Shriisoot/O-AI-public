// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem — ToolIndexer (IToolIndexer) + ToolSearch (IToolSearch)
// Spec: _SPEC_ToolEcosystem_M22.md Decision 1 (Search). Search understands
// MEANING, not just repo keywords: keyword + semantic (hashed BoW cosine) +
// capability + category + tag + fuzzy + natural-language, combined and ranked by
// capability-match, community quality, security reputation, maintenance, update
// frequency, popularity, compatibility, provider trust, and user ratings. Zero
// external deps; a real embedder is an injectable seam.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IToolIndexer, IToolSearch, assertImplements } = require('./interfaces');

const DIMS = 128;
const STOP = new Set(['the', 'a', 'an', 'of', 'for', 'to', 'and', 'or', 'with', 'in', 'on', 'tool', 'tools', 'find', 'search', 'best', 'good', 'me']);
// natural-language → capability/keyword expansion (so "port scanner" hits port-scanning tools).
const SYNONYMS = {
  'port scanner': ['port-scanning', 'scanner', 'nmap'], 'port scanning': ['port-scanning'],
  'video generator': ['video-generation', 'video'], 'video generation': ['video-generation'],
  'image generator': ['image-generation', 'image'], 'python formatter': ['code-formatting', 'python', 'formatter'],
  'code formatter': ['code-formatting', 'formatter'], 'subdomain finder': ['subdomain-enumeration'],
  'password cracker': ['password-cracking'], 'packet sniffer': ['packet-capture'],
  'reverse engineering': ['reverse-engineering', 'disassembly'], 'vulnerability scanner': ['vulnerability-scanning'],
};

function tokenize(s) { return String(s || '').toLowerCase().split(/[^a-z0-9+#.]+/).filter(w => w && w.length > 1 && !STOP.has(w)); }
function hashDim(tok) { let h = 5381; for (let i = 0; i < tok.length; i++) h = ((h << 5) + h + tok.charCodeAt(i)) >>> 0; return h % DIMS; }
function vecOf(tokens) { const v = new Float32Array(DIMS); for (const t of tokens) v[hashDim(t)] += 1; let n = 0; for (let i = 0; i < DIMS; i++) n += v[i] * v[i]; n = Math.sqrt(n) || 1; for (let i = 0; i < DIMS; i++) v[i] /= n; return v; }
function cosine(a, b) { let d = 0; for (let i = 0; i < DIMS; i++) d += a[i] * b[i]; return d; }
function lev(a, b) { a = String(a); b = String(b); const m = a.length, n = b.length; if (!m) return n; if (!n) return m; const dp = Array.from({ length: m + 1 }, (_, i) => i); for (let j = 1; j <= n; j++) { let prev = dp[0]; dp[0] = j; for (let i = 1; i <= m; i++) { const tmp = dp[i]; dp[i] = Math.min(dp[i] + 1, dp[i - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = tmp; } } return dp[m]; }

// ── Indexer ─────────────────────────────────────────────────────────
class ToolIndexer {
  constructor(cfg = {}) { this._embed = cfg.embed || null; this._tools = new Map(); this._vec = new Map(); this._inv = new Map(); }
  index(tool) {
    if (!tool || !tool.id) return this;
    this._tools.set(tool.id, tool);
    const nameToks = tokenize(tool.name);
    const bodyToks = tokenize(`${tool.name} ${tool.description} ${tool.summary || ''} ${(tool.categories || []).join(' ')} ${(tool.capabilities || []).join(' ')} ${(tool.tags || []).join(' ')}`);
    this._vec.set(tool.id, this._embed ? this._embed(bodyToks.join(' ')) : vecOf(bodyToks));
    for (const tk of new Set(bodyToks)) { if (!this._inv.has(tk)) this._inv.set(tk, new Set()); this._inv.get(tk).add(tool.id); }
    tool._nameToks = nameToks;
    return this;
  }
  indexAll(tools) { for (const t of tools) this.index(t); return this; }
  remove(id) { this._tools.delete(id); this._vec.delete(id); return this; }
  get(id) { return this._tools.get(id); }
  all() { return Array.from(this._tools.values()); }
  vec(id) { return this._vec.get(id); }
  stats() { return { tools: this._tools.size, terms: this._inv.size, dims: DIMS }; }
}

// ── Search ──────────────────────────────────────────────────────────
class ToolSearch {
  constructor(cfg = {}) { this._indexer = cfg.indexer; this._embed = cfg.embed || null; this._weights = Object.assign({ relevance: 0.7, popularity: 0.12, maintenance: 0.05, security: 0.05, trust: 0.04, rating: 0.04 }, cfg.weights || {}); if (!this._indexer) throw new Error('ToolSearch requires an indexer'); }

  /** Rank tools for a query. opts: {category, tag, capability, platform, limit, minScore}. */
  search(query, opts = {}) {
    const q = String(query || '').toLowerCase().trim();
    const expanded = expand(q);
    const qToks = uniq([...tokenize(q), ...expanded]);
    const qVec = qToks.length ? (this._embed ? this._embed(qToks.join(' ')) : vecOf(qToks)) : null;
    const pool = this._indexer.all().filter(t => this._facetOk(t, opts));

    const scored = pool.map(t => {
      const rel = q ? this._relevance(t, q, qToks, qVec) : 0.5;
      const factors = {
        relevance: rel,
        popularity: (t.popularity || 0) / 100,
        maintenance: (t.maintenance || 0) / 100,
        security: (t.security || 0) / 100,
        trust: (providerTrust(t) ) / 100,
        rating: (t.userRating != null ? t.userRating : 3.2) / 5,
      };
      let score = 0; for (const k of Object.keys(this._weights)) score += (factors[k] || 0) * this._weights[k];
      if (opts.platform && (t.platforms || []).includes(opts.platform)) score += 0.03; // compatibility boost
      return { tool: t, score: round(score), relevance: round(rel), factors, matched: this._matched(t, qToks) };
    });
    scored.sort((a, b) => b.score - a.score);
    const min = opts.minScore != null ? opts.minScore : (q ? 0.06 : 0);
    const out = scored.filter(x => x.relevance >= (q ? min : 0) || !q);
    return (opts.limit ? out.slice(0, opts.limit) : out);
  }

  _facetOk(t, o) {
    if (o.category && !(t.categories || []).includes(o.category)) return false;
    if (o.tag && !(t.tags || []).includes(o.tag)) return false;
    if (o.capability && !(t.capabilities || []).includes(o.capability)) return false;
    if (o.license && t.license !== o.license) return false;
    if (o.provider && t.provider !== o.provider) return false;
    if (o.maxRisk && riskRank(t.riskHint) > riskRank(o.maxRisk)) return false;
    return true;
  }
  _relevance(t, q, qToks, qVec) {
    const hay = `${t.name} ${t.description} ${t.summary || ''} ${(t.categories || []).join(' ')} ${(t.capabilities || []).join(' ')} ${(t.tags || []).join(' ')}`.toLowerCase();
    // exact/substring on name or a capability/category/tag is the strongest signal
    let facet = 0;
    for (const tk of qToks) {
      if ((t.capabilities || []).includes(tk)) facet = Math.max(facet, 1);          // exact capability
      else if ((t.categories || []).includes(tk)) facet = Math.max(facet, 0.9);      // exact category
      else if (String(t.name).toLowerCase().includes(tk)) facet = Math.max(facet, 0.88);
      else if ((t.tags || []).includes(tk)) facet = Math.max(facet, 0.82);           // exact tag
      else if ((t.capabilities || []).some(c => c.includes(tk) || tk.includes(c))) facet = Math.max(facet, 0.8); // partial capability
    }
    const kwHits = qToks.filter(tk => hay.includes(tk)).length;
    const keyword = qToks.length ? kwHits / qToks.length : 0;
    const semantic = qVec ? Math.max(0, cosine(qVec, this._indexer.vec(t.id) || vecOf([]))) : 0;
    let rel = Math.max(facet, keyword * 0.9, semantic * 0.55); // trimmed: hashed-BoW cosine is noisy
    if (rel < 0.5) { // fuzzy fallback on the tool name (typo tolerance) — must beat semantic noise
      const best = Math.min(...qToks.map(tk => Math.min(...(t._nameToks || tokenize(t.name)).map(nt => lev(tk, nt)))));
      if (isFinite(best)) { if (best === 1) rel = Math.max(rel, 0.85); else if (best === 2) rel = Math.max(rel, 0.62); }
    }
    return Math.min(1, rel);
  }
  _matched(t, qToks) { const m = []; for (const tk of qToks) { if ((t.capabilities || []).some(c => c.includes(tk))) m.push('capability:' + tk); else if ((t.categories || []).includes(tk)) m.push('category:' + tk); } return m; }
}

function expand(q) { const out = []; for (const [phrase, exp] of Object.entries(SYNONYMS)) if (q.includes(phrase)) out.push(...exp); return out; }
function providerTrust(t) { return t.provider === 'seed' ? 95 : t.provider === 'local' ? 100 : t.provider === 'mcp-registry' ? 75 : t.provider === 'github' ? 70 : t.provider === 'gitlab' ? 65 : 50; }
function riskRank(r) { return { safe: 0, low: 1, medium: 2, high: 3, critical: 4 }[r] != null ? { safe: 0, low: 1, medium: 2, high: 3, critical: 4 }[r] : 1; }
function uniq(a) { return Array.from(new Set(a)); }
function round(n) { return Math.round((+n || 0) * 1000) / 1000; }

assertImplements(ToolIndexer.prototype, IToolIndexer, 'ToolIndexer');
assertImplements(ToolSearch.prototype, IToolSearch, 'ToolSearch');
module.exports = { ToolIndexer, ToolSearch, tokenize, vecOf, cosine };
