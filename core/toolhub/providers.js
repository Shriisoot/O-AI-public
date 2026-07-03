// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem — Tool Discovery Providers (IToolProvider) + registry
// Spec: _SPEC_ToolEcosystem_M22.md Decision 1. Layer 2 of the hybrid registry:
// live discovery. SeedProvider serves the curated catalog; GitHub/GitLab/MCP-
// registry providers query live sources (opt-in, graceful without network) and
// feed raw results through the ToolAnalyzer. LocalToolProvider surfaces installed
// tools. The registry is NEVER coupled to GitHub — future providers plug in here.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IToolProvider, assertImplements } = require('./interfaces');
const { SEED } = require('./catalog');

// ── SeedProvider — curated catalog (offline, high precision) ────────
class SeedProvider {
  constructor(cfg = {}) { this.id = 'seed'; this._tools = cfg.tools || SEED; this.trust = 95; }
  describe() { return { id: this.id, name: 'Curated Seed Catalog', online: false, count: this._tools.length, trust: this.trust }; }
  all() { return this._tools.slice(); }
  async search() { return this._tools.slice(); } // registry/search does the ranking/filtering
}

// ── GitHubProvider — live discovery (opt-in; analyzer enriches) ─────
class GitHubProvider {
  constructor(cfg = {}) { this.id = 'github'; this._fetch = cfg.fetch || (typeof fetch === 'function' ? fetch : null); this._base = cfg.baseUrl || 'https://api.github.com'; this._limit = cfg.limit || 15; this.trust = 70; }
  describe() { return { id: this.id, name: 'GitHub', online: true, trust: this.trust }; }
  async search(query) {
    if (!this._fetch || !query) return [];
    const url = `${this._base}/search/repositories?q=${encodeURIComponent(query)}&sort=stars&order=desc&per_page=${this._limit}`;
    try {
      const r = await this._fetch(url, { headers: { 'Accept': 'application/vnd.github+json' } });
      if (!r || !r.ok) return [];
      const data = await r.json(); const items = (data && data.items) || [];
      return items.map(it => rawFrom('github', { name: it.name, full: it.full_name, description: it.description, language: it.language, topics: it.topics || [], stars: it.stargazers_count, repo: it.html_url, homepage: it.homepage, license: it.license && it.license.spdx_id, updatedAt: it.updated_at }));
    } catch (_) { return []; }
  }
}

// ── GitLabProvider — live discovery (opt-in) ────────────────────────
class GitLabProvider {
  constructor(cfg = {}) { this.id = 'gitlab'; this._fetch = cfg.fetch || (typeof fetch === 'function' ? fetch : null); this._base = cfg.baseUrl || 'https://gitlab.com/api/v4'; this._limit = cfg.limit || 15; this.trust = 65; }
  describe() { return { id: this.id, name: 'GitLab', online: true, trust: this.trust }; }
  async search(query) {
    if (!this._fetch || !query) return [];
    try {
      const r = await this._fetch(`${this._base}/projects?search=${encodeURIComponent(query)}&order_by=star_count&sort=desc&per_page=${this._limit}`);
      if (!r || !r.ok) return [];
      const items = await r.json();
      return (Array.isArray(items) ? items : []).map(it => rawFrom('gitlab', { name: it.name, description: it.description, stars: it.star_count, repo: it.web_url, updatedAt: it.last_activity_at, topics: it.topics || [] }));
    } catch (_) { return []; }
  }
}

// ── McpRegistryProvider — discover MCP servers as tools (opt-in) ────
class McpRegistryProvider {
  constructor(cfg = {}) { this.id = 'mcp-registry'; this._fetch = cfg.fetch || (typeof fetch === 'function' ? fetch : null); this._base = cfg.baseUrl || null; this.trust = 75; this._static = cfg.servers || null; }
  describe() { return { id: this.id, name: 'MCP Registry', online: true, trust: this.trust }; }
  async search(query) {
    if (this._static) return this._static.filter(s => !query || (s.name + ' ' + (s.description || '')).toLowerCase().includes(String(query).toLowerCase())).map(s => rawFrom('mcp-registry', { name: s.name, description: s.description, repo: s.repo, topics: ['mcp', ...(s.capabilities || [])], categories: ['api', 'automation'], capabilities: s.capabilities || [], mcp: true, endpoint: s.endpoint }));
    if (!this._base || !this._fetch || !query) return [];
    try { const r = await this._fetch(`${this._base}?q=${encodeURIComponent(query)}`); if (!r || !r.ok) return []; const list = await r.json(); return (Array.isArray(list) ? list : []).map(s => rawFrom('mcp-registry', { name: s.name, description: s.description, repo: s.repo, topics: ['mcp'], mcp: true, endpoint: s.endpoint })); }
    catch (_) { return []; }
  }
}

// ── LocalToolProvider — installed / user-supplied tools ─────────────
class LocalToolProvider {
  constructor(cfg = {}) { this.id = 'local'; this._tools = cfg.tools || []; this.trust = 100; }
  describe() { return { id: this.id, name: 'Local / Installed', online: false, count: this._tools.length, trust: this.trust }; }
  add(tool) { this._tools.push(tool); return this; }
  async search() { return this._tools.map(t => ({ ...t, provider: 'local' })); }
}

// Raw candidate shape (analyzer enriches into a full record).
function rawFrom(provider, o) { return { provider, name: o.name, description: o.description || '', language: o.language || 'unknown', topics: o.topics || [], stars: o.stars || 0, repo: o.repo || null, homepage: o.homepage || null, license: o.license || 'unknown', updatedAt: o.updatedAt || null, categories: o.categories || [], capabilities: o.capabilities || [], mcp: !!o.mcp, endpoint: o.endpoint || null }; }

// ── Provider registry ───────────────────────────────────────────────
class ToolProviderRegistry {
  constructor() { this._providers = new Map(); }
  register(p) { assertImplements(p, IToolProvider, 'tool provider'); this._providers.set(p.id, p); return this; }
  get(id) { return this._providers.get(id); }
  list() { return Array.from(this._providers.values()).map(p => p.describe()); }
  ids() { return Array.from(this._providers.keys()); }
  seed() { const s = this._providers.get('seed'); return s && s.all ? s.all() : []; }
  /** Query a subset (or all) live providers for a query string. */
  async discover(query, opts = {}) {
    const ids = (opts.sources && opts.sources.length ? opts.sources : this.ids()).filter(id => id !== 'seed' || opts.includeSeed);
    const batches = await Promise.all(ids.map(async id => { const p = this._providers.get(id); if (!p) return []; try { return await p.search(query, opts) || []; } catch (_) { return []; } }));
    return batches.flat();
  }
}

// self-check against instances ('id' is an instance field, not on the prototype)
[SeedProvider, GitHubProvider, GitLabProvider, McpRegistryProvider, LocalToolProvider].forEach(C => assertImplements(new C(), IToolProvider, C.name));
module.exports = { ToolProviderRegistry, SeedProvider, GitHubProvider, GitLabProvider, McpRegistryProvider, LocalToolProvider, rawFrom };
