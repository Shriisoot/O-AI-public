// ════════════════════════════════════════════════════════════════════
// O-AI RAG — Chunker (strategy-based)
// Spec: Volume 12 Ch4 (Indexing Pipeline / chunking); MEP Part 12 (chunk size,
// overlap reproducible). Single responsibility: split text into chunks via a
// pluggable IChunkingStrategy. Default = recursive structure-aware 512/64.
// Future strategies (semantic, markdown-aware, code-aware, language-aware) are
// REGISTERED — the chunker never hardcodes a strategy (SOLID-OCP, DIP).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IChunkingStrategy, assertImplements } = require('./interfaces');

// Token estimate without a tokenizer dependency: ~4 chars/token (GR6 local-first).
function estimateTokens(text) { return Math.ceil((text || '').length / 4); }

// ── Default strategy: recursive, structure-aware ──────────────────────
// Prefer splitting on semantic boundaries (blank-line paragraphs → single
// newlines → sentences) before any hard character cut, and carry overlap so
// context is never severed mid-thought.
class RecursiveChunkingStrategy {
  constructor(opts = {}) {
    this.id = 'recursive';
    this.chunkTokens = opts.chunkTokens || 512;
    this.overlapTokens = opts.overlapTokens || 64;
  }
  chunk(text, opts = {}) {
    const src = String(text == null ? '' : text);
    const chunkChars = (opts.chunkTokens || this.chunkTokens) * 4;
    const overlapChars = (opts.overlapTokens || this.overlapTokens) * 4;
    if (!src.trim()) return [];
    if (src.length <= chunkChars) return [{ text: src, index: 0, start: 0, end: src.length }];

    // Build atomic units along the strongest available boundary.
    const units = this._split(src);
    const chunks = [];
    let buf = '', bufStart = 0, cursor = 0, idx = 0;
    for (const u of units) {
      if (buf && (buf.length + u.length) > chunkChars) {
        chunks.push({ text: buf, index: idx++, start: bufStart, end: bufStart + buf.length });
        // start next chunk with an overlap tail of the previous chunk
        const tail = overlapChars > 0 ? buf.slice(Math.max(0, buf.length - overlapChars)) : '';
        buf = tail + u;
        bufStart = cursor - tail.length;
      } else {
        if (!buf) bufStart = cursor;
        buf += u;
      }
      cursor += u.length;
    }
    if (buf.trim()) chunks.push({ text: buf, index: idx, start: bufStart, end: bufStart + buf.length });
    return chunks;
  }
  // Split keeping delimiters so offsets/joins are faithful.
  _split(text) {
    let parts = text.split(/(\n\n+)/);                 // paragraphs
    parts = _flatMapResplit(parts, 2048, /(\n)/);      // long paras → lines
    parts = _flatMapResplit(parts, 1024, /(?<=[.!?])\s+/); // long lines → sentences
    return parts.filter(p => p.length > 0);
  }
}
function _flatMapResplit(parts, maxLen, re) {
  const out = [];
  for (const p of parts) { if (p.length > maxLen) out.push(...p.split(re)); else out.push(p); }
  return out;
}

class Chunker {
  constructor(opts = {}) {
    this._strategies = new Map();
    this._default = 'recursive';
    this.register(new RecursiveChunkingStrategy(opts));
  }
  register(strategy) {
    assertImplements(strategy, IChunkingStrategy, 'chunking strategy');
    this._strategies.set(strategy.id, strategy);
    return this;
  }
  has(id) { return this._strategies.has(id); }
  list() { return [...this._strategies.keys()]; }
  setDefault(id) { if (!this._strategies.has(id)) throw new Error('unknown strategy: ' + id); this._default = id; return this; }

  /** Chunk text using a chosen strategy (or the default). */
  chunk(text, opts = {}) {
    const id = opts.strategy || this._default;
    const s = this._strategies.get(id);
    if (!s) throw new Error('unknown chunking strategy: ' + id);
    return s.chunk(text, opts).map(c => Object.assign({ tokens: estimateTokens(c.text) }, c));
  }
}

module.exports = { Chunker, RecursiveChunkingStrategy, estimateTokens };
