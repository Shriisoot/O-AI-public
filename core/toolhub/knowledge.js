// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem — Knowledge Refresh (IKnowledgeRefreshProvider)
// Spec: _SPEC_ToolEcosystem_M22.md (Knowledge Refresh). SKILLS (trained, M21) are
// separated from KNOWLEDGE (retrieved, indexed, refreshable). Rapidly-changing
// info — docs, provider APIs, tool registries, repo metadata, release feeds,
// user-approved web — is fetched, normalized, and indexed (into M7 RAG when
// available, else a local store) so O-AI stays current WITHOUT retraining. Every
// retrieved item stays ATTRIBUTABLE to its source. Fetching is a provider seam.
// ════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');
const { IKnowledgeRefreshProvider, assertImplements } = require('./interfaces');

// ── Providers (each fetch() → [{id,title,text,source,url,fetchedAt}]) ──
class ToolRegistryKnowledgeProvider { // indexes the tool catalog itself → tools become "knowledge"
  constructor(cfg = {}) { this.id = 'tool-registry'; this._catalog = cfg.catalog || (() => []); }
  async fetch() { const tools = typeof this._catalog === 'function' ? this._catalog() : this._catalog; return tools.map(t => doc('tool:' + t.id, t.name, `${t.name}: ${t.description}. Categories: ${(t.categories || []).join(', ')}. Capabilities: ${(t.capabilities || []).join(', ')}. Repo: ${t.repo || 'n/a'}.`, 'tool-registry', t.repo || t.homepage)); }
}
class ReleaseFeedProvider {
  constructor(cfg = {}) { this.id = 'release-feed'; this._fetch = cfg.fetch || null; this._feeds = cfg.feeds || []; }
  async fetch(opts = {}) { const feeds = (opts.feeds || this._feeds); if (!this._fetch || !feeds.length) return []; const out = []; for (const f of feeds) { try { const r = await this._fetch(f.url); if (r && r.ok) { const data = await r.json(); (Array.isArray(data) ? data : (data.releases || [])).slice(0, 10).forEach(rel => out.push(doc('rel:' + f.name + ':' + (rel.tag_name || rel.version), `${f.name} ${rel.tag_name || rel.version}`, rel.body || rel.name || '', 'release-feed', rel.html_url || f.url))); } } catch (_) {} } return out; }
}
class DocsProvider {
  constructor(cfg = {}) { this.id = 'docs'; this._fetch = cfg.fetch || null; this._sources = cfg.sources || []; }
  async fetch(opts = {}) { const srcs = opts.sources || this._sources; if (!this._fetch || !srcs.length) return []; const out = []; for (const s of srcs) { try { const r = await this._fetch(s.url); if (r && r.ok) { const text = await r.text(); out.push(doc('doc:' + s.name, s.name, String(text).slice(0, 20000), 'docs', s.url)); } } catch (_) {} } return out; }
}
class ApprovedWebProvider { // ONLY user-approved URLs are fetched (privacy/safety)
  constructor(cfg = {}) { this.id = 'approved-web'; this._fetch = cfg.fetch || null; this._approved = new Set(cfg.approved || []); }
  approve(url) { this._approved.add(url); return this; }
  async fetch(opts = {}) { const urls = (opts.urls || Array.from(this._approved)).filter(u => this._approved.has(u)); if (!this._fetch || !urls.length) return []; const out = []; for (const u of urls) { try { const r = await this._fetch(u); if (r && r.ok) out.push(doc('web:' + u, u, String(await r.text()).slice(0, 20000), 'approved-web', u)); } catch (_) {} } return out; }
}
class MockKnowledgeProvider { // deterministic (tests)
  constructor(cfg = {}) { this.id = cfg.id || 'mock-knowledge'; this._docs = cfg.docs || [doc('k1', 'Sample', 'Current information sample.', 'mock', null)]; }
  async fetch() { return this._docs.slice(); }
}

// ── Local knowledge store (fallback when M7 RAG is unavailable) ─────
class KnowledgeStore {
  constructor() { this._docs = new Map(); }
  index(docs) { let n = 0; for (const d of docs) { this._docs.set(d.id, { ...d, version: hash(d.text) }); n++; } return n; }
  query(q, limit = 5) { const ql = String(q || '').toLowerCase(); return Array.from(this._docs.values()).map(d => ({ d, score: overlap(ql, (d.title + ' ' + d.text).toLowerCase()) })).filter(x => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map(x => ({ id: x.d.id, title: x.d.title, source: x.d.source, url: x.d.url, snippet: x.d.text.slice(0, 240), score: round(x.score) })); }
  size() { return this._docs.size; }
  get(id) { return this._docs.get(id); }
}

// ── Refresh pipeline ────────────────────────────────────────────────
class KnowledgeRefreshPipeline {
  /** @param {{providers?:Array, rag?, store?, audit?, bus?}} cfg  rag.index(docs)/rag.query(q) is the M7 seam. */
  constructor(cfg = {}) { this._providers = new Map(); (cfg.providers || []).forEach(p => this.register(p)); this._rag = cfg.rag || null; this._store = cfg.store || new KnowledgeStore(); this._audit = cfg.audit || null; this._bus = cfg.bus || null; this._sources = new Map(); }
  register(p) { assertImplements(p, IKnowledgeRefreshProvider, 'knowledge provider'); this._providers.set(p.id, p); return this; }
  providers() { return Array.from(this._providers.keys()); }

  /** Fetch from enabled providers → normalize → index (RAG or local) → attributable. NO retraining. */
  async refresh(opts = {}) {
    const ids = opts.sources && opts.sources.length ? opts.sources : this.providers();
    const batches = await Promise.all(ids.map(async id => { const p = this._providers.get(id); if (!p) return []; try { const docs = await p.fetch(opts) || []; return docs.map(d => ({ ...d, provider: id })); } catch (_) { return []; } }));
    const docs = batches.flat().filter(d => d && d.id && d.text);
    let indexed = 0;
    if (this._rag && typeof this._rag.index === 'function') { try { const r = await this._rag.index(docs); indexed = (typeof r === 'number') ? r : docs.length; } catch (_) { indexed = this._store.index(docs); } } // honor a real 0 (all-dupes) instead of over-reporting
    else indexed = this._store.index(docs);
    docs.forEach(d => this._sources.set(d.id, { source: d.source, url: d.url, provider: d.provider, fetchedAt: d.fetchedAt }));
    this._audit && this._audit.record && this._audit.record({ action: 'knowledge.refresh', meta: { indexed, sources: ids } });
    this._emit('knowledge:refresh', { indexed, sources: ids });
    return { ok: true, indexed, docs: docs.length, sources: ids, refreshedAt: new Date().toISOString() };
  }

  /** Retrieve current knowledge, WITH attribution to source. */
  async query(q, opts = {}) {
    let hits;
    if (this._rag && typeof this._rag.query === 'function') { try { hits = await this._rag.query(q, opts.limit || 5); } catch (_) { hits = null; } }
    if (!hits) hits = this._store.query(q, opts.limit || 5);
    return { query: q, results: hits, attributions: hits.map(h => ({ id: h.id, source: h.source || (this._sources.get(h.id) || {}).source, url: h.url || (this._sources.get(h.id) || {}).url })) };
  }
  stats() { return { providers: this.providers(), stored: this._store.size(), backend: this._rag ? 'rag' : 'local' }; }
  _emit(ev, d) { if (this._bus && this._bus.emit) { try { this._bus.emit(ev, d); } catch (_) {} } }
}

function doc(id, title, text, source, url) { return { id, title, text: String(text || ''), source, url: url || null, fetchedAt: new Date().toISOString() }; }
function hash(s) { return crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 12); }
function overlap(q, hay) { const qs = q.split(/\s+/).filter(w => w.length > 2); if (!qs.length) return 0; let hit = 0; for (const w of qs) if (hay.includes(w)) hit++; return hit / qs.length; }
function round(n) { return Math.round((+n || 0) * 1000) / 1000; }

// self-check against instances ('id' is an instance field, not on the prototype)
[ToolRegistryKnowledgeProvider, ReleaseFeedProvider, DocsProvider, ApprovedWebProvider, MockKnowledgeProvider].forEach(C => assertImplements(new C(), IKnowledgeRefreshProvider, C.name));
module.exports = { KnowledgeRefreshPipeline, KnowledgeStore, ToolRegistryKnowledgeProvider, ReleaseFeedProvider, DocsProvider, ApprovedWebProvider, MockKnowledgeProvider };
