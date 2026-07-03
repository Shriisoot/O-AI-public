// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem — ToolHubRegistry (IToolRegistry) — the hybrid registry
// Spec: _SPEC_ToolEcosystem_M22.md Decision 1. Four layers behind one interface:
//   (1) curated seed catalog  (2) live provider discovery  (3) community metadata
//   (4) local installed tools. Search runs over the unified index; if curated
// results are insufficient it AUTO-QUERIES enabled live providers, analyzes +
// indexes the new tools, and re-searches. Installed tools bridge their entry
// points into the M1 planner ToolRegistry so they become usable from chat.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IToolRegistry, assertImplements } = require('./interfaces');

class ToolHubRegistry {
  /** @param {{providerRegistry, indexer, search, analyzer, community?, audit?, bus?}} cfg */
  constructor(cfg = {}) {
    this._providers = cfg.providerRegistry; this._indexer = cfg.indexer; this._search = cfg.search; this._analyzer = cfg.analyzer;
    this._community = cfg.community || null; this._audit = cfg.audit || null; this._bus = cfg.bus || null;
    this._installed = new Map();
    if (!this._providers || !this._indexer || !this._search) throw new Error('ToolHubRegistry requires providerRegistry + indexer + search');
    this._indexSeed();
  }
  _indexSeed() { for (const t of this._providers.seed()) this._indexer.index(this._overlay(t)); this._emit('toolhub:indexed', this._indexer.stats()); }
  _overlay(tool) { if (!this._community) return tool; try { const c = this._community.get(tool.id); if (c) return { ...tool, userRating: c.userRating != null ? c.userRating : tool.userRating, maintenance: c.maintenance != null ? c.maintenance : tool.maintenance, security: c.security != null ? c.security : tool.security }; } catch (_) {} return tool; }

  /** Hybrid search: curated first; if insufficient AND live enabled, discover + index + re-search. */
  async search(query, opts = {}) {
    let results = this._search.search(query, opts);
    const minResults = opts.minResults != null ? opts.minResults : 3;
    if (query && results.length < minResults && opts.live) {
      const discovered = await this.discover(query, opts);
      if (discovered.length) results = this._search.search(query, opts);
    }
    return results.map(r => ({ ...r.tool, _score: r.score, _relevance: r.relevance, _matched: r.matched }));
  }

  /** Live discovery: query providers → analyze → index → return newly-found tools. */
  async discover(query, opts = {}) {
    const raw = await this._providers.discover(query, opts);
    const added = [];
    for (const r of raw) { const tool = this._analyzer.analyze(r); if (!this._indexer.get(tool.id)) { this._indexer.index(this._overlay(tool)); added.push(tool); } }
    if (added.length) { this._audit && this._audit.record && this._audit.record({ action: 'toolhub.discover', meta: { query, found: added.length } }); this._emit('toolhub:discover', { query, found: added.length }); }
    return added;
  }

  get(id) { return this._indexer.get(id) || null; }
  list(filter = {}) { let all = this._indexer.all(); if (filter.category) all = all.filter(t => (t.categories || []).includes(filter.category)); if (filter.provider) all = all.filter(t => t.provider === filter.provider); if (filter.installed) all = all.filter(t => this._installed.has(t.id)); return all; }
  categories() { const counts = {}; for (const t of this._indexer.all()) for (const c of (t.categories || [])) counts[c] = (counts[c] || 0) + 1; return Object.entries(counts).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count); }
  stats() { return { ...this._indexer.stats(), installed: this._installed.size, providers: this._providers.ids() }; }

  /** Register an installed tool (from the installer) — indexed + tracked + bridge-ready. */
  addInstalled(record) { const tool = record.tool || {}; const merged = { ...tool, manifest: record.manifest, installed: true, installComplexity: tool.installComplexity }; this._indexer.index(merged); this._installed.set(merged.id, { record, tool: merged }); this._audit && this._audit.record && this._audit.record({ action: 'toolhub.installed', meta: { id: merged.id } }); this._emit('toolhub:installed', { id: merged.id }); return merged; }
  installed() { return Array.from(this._installed.values()).map(x => ({ id: x.tool.id, name: x.tool.name, manifest: x.record.manifest, installed: x.record.installed })); }

  /**
   * Bridge installed tools into the M1 planner ToolRegistry so they are usable in
   * chat. The registered tool runs through the GUARDED ToolRunner (perm+gov+risk).
   */
  bridgeToPlanner(m1Registry, runner) {
    if (!m1Registry || !runner) return 0; let n = 0;
    for (const { tool, record } of this._installed.values()) {
      const eps = (record.manifest && record.manifest.entryPoints) || [];
      const ep = eps[0]; if (!ep) continue;
      const toolId = 'ext:' + tool.id;
      try {
        m1Registry.register({
          id: toolId, name: tool.name, description: tool.description || tool.summary || '',
          permissions: (record.manifest.permissions || ['execute']),
          run: (input) => runner.run({ ...tool, manifest: record.manifest }, { command: ep.command, args: (input && input.args) || ep.args || [] }, { approved: !!(input && input.approved) }),
        });
        n++;
      } catch (_) {}
    }
    if (n) this._emit('toolhub:bridged', { count: n });
    return n;
  }
  _emit(ev, d) { if (this._bus && this._bus.emit) { try { this._bus.emit(ev, d); } catch (_) {} } }
}

assertImplements(ToolHubRegistry.prototype, IToolRegistry, 'ToolHubRegistry');
module.exports = { ToolHubRegistry };
