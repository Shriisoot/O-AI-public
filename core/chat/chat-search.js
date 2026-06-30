// ════════════════════════════════════════════════════════════════════
// O-AI Chat — Chat Search (IChatSearch)
// Spec: Volume 3 Ch13 + M17 sign-off. A unified engine combining full-text and
// semantic (vector) search over messages, kept in sync on index(). Rich filters
// (conversation/project/workspace/agent/date/tags/role/attachments/pinned) and
// ranking factors (semantic sim, keyword relevance, recency, pinned, importance,
// access). Reuses an injected embedder (RAG infra); storage/embedding-independent.
// ════════════════════════════════════════════════════════════════════
'use strict';

function tokens(t) { return (String(t || '').toLowerCase().match(/[a-z0-9]+/g)) || []; }
function hashedVec(text, dim) {
  const v = new Array(dim).fill(0);
  for (const t of tokens(text)) { let h = 2166136261; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); } v[Math.abs(h) % dim] += 1; }
  let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; return v.map(x => x / n);
}
function cosine(a, b) { if (!a || !b) return 0; let d = 0; const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) d += a[i] * b[i]; return d; }

class ChatSearch {
  /** @param {{ embedder?, dim?, weights? }} cfg  embedder(text)→vector (RAG infra) */
  constructor(cfg = {}) {
    this._dim = cfg.dim || 128;
    this._embed = typeof cfg.embedder === 'function' ? cfg.embedder : (t) => hashedVec(t, this._dim);
    this._w = Object.assign({ semantic: 0.5, keyword: 0.3, recency: 0.1, pinned: 0.05, importance: 0.05 }, cfg.weights);
    this._docs = new Map();   // id -> { doc, terms:Set, vec }
    this._access = new Map();
  }

  /** Index a message; keeps the FT + vector indexes synchronized. */
  async index(message = {}) {
    if (!message.id) throw new Error('index requires a message id');
    const text = String(message.text || '');
    const vec = await Promise.resolve(this._embed(text));
    this._docs.set(message.id, { doc: Object.assign({ ts: Date.now(), role: 'user' }, message), terms: new Set(tokens(text)), vec });
    return this;
  }
  remove(id) { this._docs.delete(id); return this; }
  size() { return this._docs.size; }

  _passes(doc, f = {}) {
    if (f.conversation && doc.conversationId !== f.conversation) return false;
    if (f.project && doc.project !== f.project) return false;
    if (f.workspace && doc.workspace !== f.workspace) return false;
    if (f.agent && doc.agent !== f.agent) return false;
    if (f.role && doc.role !== f.role) return false;
    if (f.pinned && !doc.pinned) return false;
    if (f.attachments && !(doc.attachments && doc.attachments.length)) return false;
    if (Array.isArray(f.tags) && f.tags.length && !f.tags.every(t => (doc.tags || []).includes(t))) return false;
    if (Array.isArray(f.dateRange)) { const [from, to] = f.dateRange; if ((from && doc.ts < from) || (to && doc.ts > to)) return false; }
    return true;
  }

  /** Hybrid query → ranked results with scores + highlights (Ch13). */
  async query(text, opts = {}) {
    const filters = opts.filters || {};
    const qTerms = tokens(text); const qSet = new Set(qTerms);
    const qVec = await Promise.resolve(this._embed(text));
    const now = Date.now(), DAY = 86400000;
    const out = [];
    for (const [id, rec] of this._docs) {
      if (!this._passes(rec.doc, filters)) continue;
      const overlap = qTerms.length ? [...qSet].filter(t => rec.terms.has(t)).length / qSet.size : 0;
      const sem = cosine(qVec, rec.vec);
      if (overlap === 0 && sem < (opts.minSemantic || 0.05)) continue;
      const ageDays = (now - (rec.doc.ts || now)) / DAY;
      const recency = 1 / (1 + ageDays);
      const score = this._w.semantic * sem + this._w.keyword * overlap + this._w.recency * recency
        + this._w.pinned * (rec.doc.pinned ? 1 : 0) + this._w.importance * (rec.doc.importance || 0)
        + 0.02 * Math.min(1, (this._access.get(id) || 0) / 5);
      out.push({ id, score: +score.toFixed(4), semantic: +sem.toFixed(4), keyword: +overlap.toFixed(4), conversationId: rec.doc.conversationId, role: rec.doc.role, ts: rec.doc.ts, highlights: [...qSet].filter(t => rec.terms.has(t)), snippet: this._snippet(rec.doc.text, qSet) });
    }
    out.sort((a, b) => b.score - a.score);
    const top = out.slice(0, opts.limit || 20);
    for (const r of top) this._access.set(r.id, (this._access.get(r.id) || 0) + 1); // access frequency
    return { ok: true, total: out.length, results: top };
  }

  _snippet(text, qSet) {
    const words = String(text || '').split(/\s+/);
    const hit = words.findIndex(w => qSet.has(w.toLowerCase().replace(/[^a-z0-9]/g, '')));
    const start = Math.max(0, hit - 6);
    return words.slice(start, start + 16).map(w => qSet.has(w.toLowerCase().replace(/[^a-z0-9]/g, '')) ? '**' + w + '**' : w).join(' ');
  }
}

module.exports = { ChatSearch, hashedVec, cosine };
