// ════════════════════════════════════════════════════════════════════
// O-AI Core — Memory Service
// Spec: Volume 6 (Memory System), Volume 2 Ch9 (Memory Layer), MEP Part 12
// (Memory Engineering). Single responsibility: the ONE access layer for all
// persistent memory. "Models never access storage directly." (Vol 6 MR-0001/2)
//
// Storage-agnostic: takes a backend adapter { load(): obj, save(obj): void }.
// In the app the adapter wraps readStore/writeStore (store.json); in tests it
// wraps an in-memory object. Wraps the EXISTING data shapes so behavior is
// preserved (conversationHistory:[{role,text,at}], agentNotes:[{text}],
// userProfile:{}, facts via userProfile/ext).
// ════════════════════════════════════════════════════════════════════
'use strict';

const VALID_SCOPES = ['session', 'conversation', 'project', 'user', 'long_term'];

class MemoryService {
  /** @param {{load:Function, save:Function, bus?:object, convoLimit?:number, notesLimit?:number}} backend */
  constructor(backend) {
    if (!backend || typeof backend.load !== 'function' || typeof backend.save !== 'function') {
      throw new Error('MemoryService requires a backend adapter with load() and save()');
    }
    this._load = backend.load;
    this._save = backend.save;
    this._bus = backend.bus || null;
    this._convoLimit = backend.convoLimit || 50;
    this._notesLimit = backend.notesLimit || 100;
    // Pluggable embedder (Vol 6 Ch9). Default = local lexical term-vector (no deps).
    this._embedder = typeof backend.embedder === 'function' ? backend.embedder : null;
  }

  _db() { return this._load() || {}; }
  _commit(db) { this._save(db); }

  // ── Conversation memory (Vol 6 Ch4) ──────────────────────────────
  getConversation(limit) {
    const h = this._db().conversationHistory || [];
    return limit ? h.slice(-limit) : h.slice();
  }
  appendConversation(role, text, meta = {}) {
    const db = this._db();
    db.conversationHistory = Array.isArray(db.conversationHistory) ? db.conversationHistory : [];
    db.conversationHistory.push(Object.assign({ role: role || 'user', text: String(text || '').slice(0, 1000), at: Date.now() }, meta));
    if (db.conversationHistory.length > this._convoLimit) db.conversationHistory = db.conversationHistory.slice(-this._convoLimit);
    this._commit(db);
    return db.conversationHistory.length;
  }

  // ── Notes / durable facts (Vol 6 Ch7 user memory) ─────────────────
  getNotes() { return (this._db().agentNotes || []).slice(); }
  addNote(text, opts = {}) {
    const db = this._db();
    db.agentNotes = Array.isArray(db.agentNotes) ? db.agentNotes : [];
    const t = String(text || '').trim();
    if (!t) return false;
    // de-dupe + optional prefix replacement (e.g. all "ext: ..." notes)
    if (opts.replacePrefix) db.agentNotes = db.agentNotes.filter(n => !String((n && n.text) || n).startsWith(opts.replacePrefix));
    if (!db.agentNotes.some(n => ((n && n.text) || n) === t)) db.agentNotes.unshift({ text: t, at: Date.now() });
    db.agentNotes = db.agentNotes.slice(0, this._notesLimit);
    this._commit(db);
    return true;
  }
  /** Replace ALL notes carrying a prefix with a fresh set, in ONE commit (for /profile ext-facts). */
  replacePrefixNotes(prefix, lines) {
    const db = this._db();
    db.agentNotes = Array.isArray(db.agentNotes) ? db.agentNotes : [];
    db.agentNotes = db.agentNotes.filter(n => !String((n && n.text) || n).startsWith(prefix));
    (lines || []).slice().reverse().forEach(l => { const t = String(l || '').trim(); if (t) db.agentNotes.unshift({ text: t, at: Date.now() }); });
    db.agentNotes = db.agentNotes.slice(0, this._notesLimit);
    this._commit(db);
    return db.agentNotes.length;
  }
  /** Append several conversation turns, skipping near-duplicates, in ONE commit. */
  appendConversationDedup(items) {
    const db = this._db();
    db.conversationHistory = Array.isArray(db.conversationHistory) ? db.conversationHistory : [];
    const seen = new Set(db.conversationHistory.map(c => (c.role || '') + '|' + String(c.text || '').slice(0, 60)));
    (items || []).forEach(it => {
      const role = it.role || 'user', text = String(it.text || '').slice(0, 1000);
      const key = role + '|' + text.slice(0, 60);
      if (text && !seen.has(key)) { db.conversationHistory.push({ role, text, at: it.at || Date.now() }); seen.add(key); }
    });
    if (db.conversationHistory.length > this._convoLimit) db.conversationHistory = db.conversationHistory.slice(-this._convoLimit);
    this._commit(db);
    return db.conversationHistory.length;
  }

  // ── Profile / user memory (Vol 6 Ch7) ─────────────────────────────
  getProfile() { return this._db().userProfile || null; }
  mergeProfile(patch = {}) {
    const db = this._db();
    db.userProfile = Object.assign({}, db.userProfile || {}, patch, { updated: Date.now() });
    this._commit(db);
    return db.userProfile;
  }

  // ── Generic namespaced KV (Vol 6 Ch18 Memory API) ─────────────────
  // Stored under db.memory[scope][key]; scope from the documented taxonomy.
  create(scope, key, value) {
    this._assertScope(scope);
    const db = this._db();
    db.memory = db.memory || {};
    db.memory[scope] = db.memory[scope] || {};
    db.memory[scope][key] = { value, v: 1, at: Date.now() };
    this._commit(db);
    return true;
  }
  read(scope, key) {
    this._assertScope(scope);
    const rec = ((this._db().memory || {})[scope] || {})[key];
    return rec ? rec.value : undefined;
  }
  update(scope, key, value) {
    this._assertScope(scope);
    const db = this._db();
    const slot = ((db.memory || {})[scope] || {})[key];
    if (!slot) return this.create(scope, key, value);
    slot.value = value; slot.v = (slot.v || 1) + 1; slot.at = Date.now();
    this._commit(db);
    return true;
  }
  remove(scope, key) {
    this._assertScope(scope);
    const db = this._db();
    if (db.memory && db.memory[scope]) { delete db.memory[scope][key]; this._commit(db); }
    return true;
  }
  /** Simple substring/keyword search across notes + conversation (semantic-ready seam). */
  search(query, opts = {}) {
    const q = String(query || '').toLowerCase().trim();
    if (!q) return [];
    const out = [];
    const conv = this.getConversation();
    conv.forEach(c => { if ((c.text || '').toLowerCase().includes(q)) out.push({ kind: 'conversation', text: c.text, at: c.at }); });
    this.getNotes().forEach(n => { const t = (n && n.text) || n; if (String(t).toLowerCase().includes(q)) out.push({ kind: 'note', text: t }); });
    return out.slice(0, opts.limit || 20);
  }

  // ── Semantic retrieval (Vol 6 Ch8 pipeline Query→Embed→Search→Rank→Filter) ──
  // Default embedder is a local, dependency-free lexical term-vector. Inject a
  // neural embedder via constructor opts.embedder for true vector search (Vol 6 Ch9).
  embed(text) {
    if (this._embedder) return this._embedder(text);
    const vec = Object.create(null);
    (String(text || '').toLowerCase().match(/[a-z0-9]+/g) || []).forEach(tok => { if (tok.length > 1) vec[tok] = (vec[tok] || 0) + 1; });
    return vec;
  }
  similarity(a, b) {
    const va = (a && typeof a === 'object' && !Array.isArray(a)) ? a : this.embed(a);
    const vb = (b && typeof b === 'object' && !Array.isArray(b)) ? b : this.embed(b);
    let dot = 0, na = 0, nb = 0;
    for (const k in va) { na += va[k] * va[k]; if (vb[k]) dot += va[k] * vb[k]; }
    for (const k in vb) nb += vb[k] * vb[k];
    return (na && nb) ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
  }
  /**
   * Rank ALL memory (conversation + notes + KV) against a query.
   * score = wRel*relevance + wRec*recency + wImp*importance (Vol 6 Ch14).
   * Returns ranked, filtered candidates (relevance > 0) — newest/most relevant first.
   */
  retrieve(query, opts = {}) {
    const qv = this.embed(query);
    if (!Object.keys(qv).length) return [];
    const now = Date.now();
    const MONTH = 1000 * 60 * 60 * 24 * 30;
    const cand = [];
    this.getConversation().forEach(c => cand.push({ kind: 'conversation', text: c.text, at: c.at || 0, importance: 0.5 }));
    this.getNotes().forEach(n => cand.push({ kind: 'note', text: (n && n.text) || n, at: (n && n.at) || 0, importance: 0.7 }));
    const mem = this._db().memory || {};
    for (const scope in mem) for (const key in mem[scope]) {
      const r = mem[scope][key];
      cand.push({ kind: scope + ':' + key, text: typeof r.value === 'string' ? r.value : JSON.stringify(r.value), at: r.at || 0, importance: 0.6 });
    }
    const wRel = opts.relevanceWeight != null ? opts.relevanceWeight : 0.7;
    const wRec = opts.recencyWeight != null ? opts.recencyWeight : 0.2;
    const wImp = opts.importanceWeight != null ? opts.importanceWeight : 0.1;
    const scored = cand.map(c => {
      const relevance = this.similarity(qv, this.embed(c.text));
      const recency = c.at ? Math.max(0, 1 - (now - c.at) / MONTH) : 0;
      return Object.assign({ score: wRel * relevance + wRec * recency + wImp * (c.importance || 0), relevance }, c);
    });
    return scored.filter(c => c.relevance > 0).sort((a, b) => b.score - a.score).slice(0, opts.limit || 10);
  }
  /** Lightweight stats for observability (Vol 6 Ch15). */
  stats() {
    const db = this._db();
    const mem = db.memory || {};
    let kv = 0; for (const s in mem) kv += Object.keys(mem[s]).length;
    return { conversation: (db.conversationHistory || []).length, notes: (db.agentNotes || []).length, kv, hasProfile: !!db.userProfile };
  }

  _assertScope(scope) { if (!VALID_SCOPES.includes(scope)) throw new Error('Invalid memory scope: ' + scope + ' (expected one of ' + VALID_SCOPES.join(', ') + ')'); }
}

module.exports = { MemoryService, VALID_SCOPES };
