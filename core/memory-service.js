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

  _assertScope(scope) { if (!VALID_SCOPES.includes(scope)) throw new Error('Invalid memory scope: ' + scope + ' (expected one of ' + VALID_SCOPES.join(', ') + ')'); }
}

module.exports = { MemoryService, VALID_SCOPES };
