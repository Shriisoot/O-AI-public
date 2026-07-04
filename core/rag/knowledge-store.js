// ════════════════════════════════════════════════════════════════════
// O-AI RAG — Knowledge Store (IVectorStore implementations)
// Spec: Volume 12 Ch2 (Knowledge Architecture), MEP Part 8 (DB). Single
// responsibility: persist chunk records + vectors and run vector search. The
// RAG service depends ONLY on IVectorStore — storage is fully swappable
// (sqlite-vec / HNSW / Qdrant / Chroma / LanceDB / Milvus later) with no
// pipeline change (SOLID-DIP, GR7).
//
//   • MemoryVectorStore  — in-memory brute-force cosine (default, tests)
//   • SqliteVectorStore  — durable sql.js + brute-force cosine (V1 app)
// ════════════════════════════════════════════════════════════════════
'use strict';

// Cosine similarity (works whether or not vectors are pre-normalized).
function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return (na && nb) ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}
// Filter a chunk against an optional access/scope filter (retrieval-side ACL).
function passesFilter(chunk, filter) {
  if (!filter) return true;
  if (filter.docIds && !filter.docIds.includes(chunk.docId)) return false;
  if (filter.scope && chunk.scope && chunk.scope !== filter.scope) return false;
  if (filter.owner && chunk.owner && chunk.owner !== filter.owner) return false;
  if (filter.accessTags && filter.accessTags.length) {
    const tags = chunk.accessTags || [];
    if (!filter.accessTags.some(t => tags.includes(t))) return false;
  }
  return true;
}
function _search(records, vector, k, filter) {
  const scored = [];
  for (const c of records) {
    if (!passesFilter(c, filter)) continue;
    if (!c.vector) continue;
    scored.push({ chunk: c, score: cosine(vector, c.vector) });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, k || 20);
}

// ── In-memory store (brute-force) ──
class MemoryVectorStore {
  constructor() { this._chunks = new Map(); }
  async upsert(chunks) { (chunks || []).forEach(c => this._chunks.set(c.id, c)); return (chunks || []).length; }
  async search(vector, k, filter) { return _search([...this._chunks.values()], vector, k, filter); }
  async removeDoc(docId) {
    let n = 0;
    for (const [id, c] of this._chunks) if (c.docId === docId) { this._chunks.delete(id); n++; }
    return n;
  }
  get(id) { return this._chunks.get(id) || null; }
  all() { return [...this._chunks.values()]; }
  stats() {
    const docs = new Set([...this._chunks.values()].map(c => c.docId));
    const any = this._chunks.values().next().value;
    return { docs: docs.size, chunks: this._chunks.size, dim: any && any.vector ? any.vector.length : 0 };
  }
}

// ── SQLite store (durable, sql.js) — brute-force cosine over decoded vectors ──
class SqliteVectorStore {
  constructor(db, opts = {}) { this._db = db; this._onSave = opts.onSave || null; this._ensureSchema(); }
  /** Async factory — sql.js init is async. data = Uint8Array of an existing db (optional). */
  static async open(opts = {}) {
    const initSqlJs = require('sql.js');
    const SQL = await initSqlJs(opts.sqlConfig || {});
    const db = opts.data ? new SQL.Database(opts.data) : new SQL.Database();
    return new SqliteVectorStore(db, opts);
  }
  _ensureSchema() {
    this._db.run(`CREATE TABLE IF NOT EXISTS chunks(
      id TEXT PRIMARY KEY, docId TEXT, idx INTEGER, text TEXT, tokens INTEGER,
      model TEXT, dim INTEGER, vector BLOB, source TEXT, contentHash TEXT,
      scope TEXT, owner TEXT, accessTags TEXT, trust REAL, createdAt INTEGER, updatedAt INTEGER);
      CREATE INDEX IF NOT EXISTS idx_docId ON chunks(docId);`);
  }
  _persist() { if (this._onSave) try { this._onSave(this._db.export()); } catch (_) {} }
  async upsert(chunks) {
    const stmt = this._db.prepare(`INSERT OR REPLACE INTO chunks
      (id,docId,idx,text,tokens,model,dim,vector,source,contentHash,scope,owner,accessTags,trust,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const c of (chunks || [])) {
      const buf = new Uint8Array(new Float32Array(c.vector || []).buffer);
      stmt.run([c.id, c.docId, c.index | 0, c.text || '', c.tokens | 0, c.embModel || '', (c.vector || []).length,
        buf, JSON.stringify(c.source || {}), c.contentHash || '', c.scope || '', c.owner || '',
        JSON.stringify(c.accessTags || []), c.sourceTrust == null ? 0.5 : c.sourceTrust, c.createdAt || Date.now(), c.updatedAt || Date.now()]);
    }
    stmt.free(); this._persist();
    return (chunks || []).length;
  }
  _row(r) {
    return {
      id: r.id, docId: r.docId, index: r.idx, text: r.text, tokens: r.tokens, embModel: r.model,
      // Copy into a fresh, 4-byte-aligned buffer first — a Float32Array view over a
      // non-aligned sql.js BLOB byteOffset throws RangeError.
      vector: (() => { const u8 = Uint8Array.from(r.vector); return Array.from(new Float32Array(u8.buffer, 0, r.dim)); })(),
      source: _json(r.source, {}), contentHash: r.contentHash, scope: r.scope, owner: r.owner,
      accessTags: _json(r.accessTags, []), sourceTrust: r.trust, createdAt: r.createdAt, updatedAt: r.updatedAt,
    };
  }
  _all() {
    const res = this._db.exec('SELECT * FROM chunks');
    if (!res.length) return [];
    const cols = res[0].columns;
    return res[0].values.map(vals => { const o = {}; cols.forEach((c, i) => o[c] = vals[i]); return this._row(o); });
  }
  async search(vector, k, filter) { return _search(this._all(), vector, k, filter); }
  async removeDoc(docId) {
    const before = this._db.exec('SELECT COUNT(*) FROM chunks WHERE docId=?', [docId]);
    const n = before.length ? before[0].values[0][0] : 0;
    this._db.run('DELETE FROM chunks WHERE docId=?', [docId]); this._persist();
    return n;
  }
  get(id) { const r = this._db.exec('SELECT * FROM chunks WHERE id=?', [id]); if (!r.length) return null; const cols = r[0].columns; const o = {}; cols.forEach((c, i) => o[c] = r[0].values[0][i]); return this._row(o); }
  stats() {
    const c = this._db.exec('SELECT COUNT(*) c, COUNT(DISTINCT docId) d, MAX(dim) dim FROM chunks');
    if (!c.length) return { docs: 0, chunks: 0, dim: 0 };
    const v = c[0].values[0];
    return { chunks: v[0] || 0, docs: v[1] || 0, dim: v[2] || 0 };
  }
  close() { this._persist(); try { this._db.close(); } catch (_) {} }
}
function _json(s, d) { try { return JSON.parse(s); } catch (_) { return d; } }

module.exports = { MemoryVectorStore, SqliteVectorStore, cosine, passesFilter };
