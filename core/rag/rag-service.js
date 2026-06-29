// ════════════════════════════════════════════════════════════════════
// O-AI RAG — Service (orchestrator)
// Spec: Volume 12 Ch16 (RAG Orchestrator), Ch3/Ch4 (ingestion/indexing). Single
// responsibility: orchestrate ingestion (source→chunk→embed→store) and delegate
// retrieval. Depends ONLY on injected abstractions: Chunker, EmbeddingManager,
// IVectorStore, Retriever, SourceRegistry (SOLID-DIP; no hardcoded providers).
// Indexing is OPT-IN (only what the caller explicitly passes). Incremental via
// content-hash. Permission enforcement lives at the Tool layer, not here.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IVectorStore, assertImplements } = require('./interfaces');
const { Retriever } = require('./retriever');

function djb2(str) { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0; return h.toString(16); }

class RAGService {
  /** @param {{chunker, embeddings, store, retriever?, sources?, bus?, audit?}} deps */
  constructor(deps = {}) {
    if (!deps.chunker || typeof deps.chunker.chunk !== 'function') throw new TypeError('RAGService requires a Chunker');
    if (!deps.embeddings || typeof deps.embeddings.embed !== 'function') throw new TypeError('RAGService requires an EmbeddingManager');
    assertImplements(deps.store, IVectorStore, 'vector store');
    this._chunker = deps.chunker;
    this._emb = deps.embeddings;
    this._store = deps.store;
    this._sources = deps.sources || null;
    this._bus = deps.bus || null;
    this._audit = deps.audit || null;
    this._retriever = deps.retriever || new Retriever({ store: deps.store, embeddings: deps.embeddings, weights: deps.weights });
  }

  /**
   * Index ONE document (opt-in). Incremental: unchanged content (same hash) is
   * skipped. Replaces prior chunks for the docId on change.
   * @returns {{ok, docId, chunks, skipped?}}
   */
  async indexDocument(doc, opts = {}) {
    if (!doc || !doc.docId) return { ok: false, error: 'docId required' };
    const content = String(doc.content || '');
    const contentHash = djb2(content);
    const existing = this._store.get ? this._store.get(doc.docId + ':0') : null;
    if (existing && existing.contentHash === contentHash && !opts.force) {
      this._emit('TaskUpdated', { rag: 'index-skip', docId: doc.docId });
      return { ok: true, docId: doc.docId, chunks: 0, skipped: true };
    }
    const pieces = this._chunker.chunk(content, opts.chunkOpts);
    if (!pieces.length) { await this._store.removeDoc(doc.docId); return { ok: true, docId: doc.docId, chunks: 0 }; }
    const vectors = await this._emb.embed(pieces.map(p => p.text));
    const now = Date.now();
    const records = pieces.map((p, i) => ({
      id: doc.docId + ':' + i, docId: doc.docId, index: i, text: p.text, tokens: p.tokens,
      embModel: this._emb.model, vector: vectors[i],
      source: { type: doc.sourceType || 'file', uri: doc.uri || doc.docId, title: doc.title || doc.docId },
      contentHash, scope: doc.scope || 'project', owner: doc.owner || '', accessTags: doc.accessTags || [],
      sourceTrust: doc.sourceTrust != null ? doc.sourceTrust : 0.6, createdAt: now, updatedAt: now,
    }));
    await this._store.removeDoc(doc.docId);
    await this._store.upsert(records);
    this._emit('TaskUpdated', { rag: 'indexed', docId: doc.docId, chunks: records.length });
    this._log('rag:index', doc.docId, 'ok', { chunks: records.length, model: this._emb.model });
    return { ok: true, docId: doc.docId, chunks: records.length };
  }

  /** Index an explicit selection from a registered source (opt-in). */
  async indexFromSource(sourceId, selector, meta = {}) {
    if (!this._sources || !this._sources.has(sourceId)) return { ok: false, error: 'unknown source: ' + sourceId };
    const src = this._sources.get(sourceId);
    const docs = await src.list(selector);
    let chunks = 0, indexed = 0, skipped = 0;
    for (const d of docs) {
      try {
        const full = await src.read(d.docId);
        const r = await this.indexDocument(Object.assign({ sourceType: src.type }, d, full, meta));
        if (r.ok) { chunks += r.chunks; r.skipped ? skipped++ : indexed++; }
      } catch (e) { this._emit('ErrorRaised', { rag: 'index', docId: d.docId, error: e.message }); }
    }
    return { ok: true, source: sourceId, docs: docs.length, indexed, skipped, chunks };
  }

  async query(text, opts = {}) {
    const r = await this._retriever.query(text, opts);
    this._log('rag:query', '', r.ok ? 'ok' : 'empty', { q: String(text).slice(0, 80), hits: r.results.length });
    this._emit('ModelResponse', { rag: 'query', hits: r.results.length });
    return r;
  }
  async removeDoc(docId) { const n = await this._store.removeDoc(docId); this._log('rag:remove', docId, 'ok', { removed: n }); return { ok: true, removed: n }; }
  stats() { return Object.assign({ model: this._emb.model, dim: this._emb.dim, degraded: this._emb.degraded }, this._store.stats()); }

  _emit(type, payload) { if (this._bus) try { this._bus.emit(type, payload); } catch (_) {} }
  _log(action, target, status, meta) { if (this._audit) try { this._audit.append({ actor: 'rag', action, target, status, meta }); } catch (_) {} }
}

module.exports = { RAGService };
