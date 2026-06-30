// ════════════════════════════════════════════════════════════════════
// O-AI Chat — Conversation Manager
// Spec: Volume 3 Ch5 (create / branch / rename / archive / search / export;
// stable conversation IDs, workspace linkage, metadata indexing). Manages
// conversations independently of execution. Persists via an injected {load,save}.
// ════════════════════════════════════════════════════════════════════
'use strict';

let _c = 0;
const convId = () => 'conv_' + Date.now().toString(36) + '-' + (_c++).toString(36);

class ConversationManager {
  constructor(backend = {}) { this._load = typeof backend.load === 'function' ? backend.load : null; this._save = typeof backend.save === 'function' ? backend.save : null; this._mem = {}; }
  _store() { if (!this._load) return this._mem; const db = this._load() || {}; if (!db.conversations) db.conversations = {}; return db.conversations; }
  _commit(s) { if (!this._save) { this._mem = s; return; } const db = this._load() || {}; db.conversations = s; this._save(db); }

  create(opts = {}) {
    const s = this._store(); const id = convId();
    s[id] = { id, title: opts.title || 'New conversation', workspace: opts.workspace || 'default', project: opts.project || null, tags: opts.tags || [], archived: false, messages: [], createdAt: Date.now(), updatedAt: Date.now(), meta: opts.meta || {} };
    this._commit(s); return s[id];
  }
  get(id) { return this._store()[id] || null; }
  append(id, message) { const s = this._store(); const c = s[id]; if (!c) throw new Error('unknown conversation: ' + id); c.messages.push(Object.assign({ ts: Date.now() }, message)); c.updatedAt = Date.now(); this._commit(s); return c; }
  rename(id, title) { const s = this._store(); if (s[id]) { s[id].title = title; s[id].updatedAt = Date.now(); this._commit(s); } return s[id] || null; }
  archive(id, archived = true) { const s = this._store(); if (s[id]) { s[id].archived = archived; this._commit(s); } return s[id] || null; }
  tag(id, tags) { const s = this._store(); if (s[id]) { s[id].tags = Array.from(new Set([...(s[id].tags || []), ...tags])); this._commit(s); } return s[id] || null; }

  /** Branch: copy a conversation up to (and including) a message index (Ch5). */
  branch(id, atIndex, opts = {}) {
    const src = this.get(id); if (!src) throw new Error('unknown conversation: ' + id);
    const s = this._store(); const nid = convId();
    const cut = atIndex == null ? src.messages.length : atIndex + 1;
    s[nid] = { id: nid, title: opts.title || (src.title + ' (branch)'), workspace: src.workspace, project: src.project, tags: src.tags.slice(), archived: false, messages: src.messages.slice(0, cut).map(m => Object.assign({}, m)), branchedFrom: id, branchPoint: cut, createdAt: Date.now(), updatedAt: Date.now(), meta: {} };
    this._commit(s); return s[nid];
  }

  list(filter = {}) {
    return Object.values(this._store()).filter(c =>
      (filter.includeArchived || !c.archived) &&
      (!filter.workspace || c.workspace === filter.workspace) &&
      (!filter.project || c.project === filter.project) &&
      (!filter.tag || (c.tags || []).includes(filter.tag)))
      .map(c => ({ id: c.id, title: c.title, workspace: c.workspace, project: c.project, tags: c.tags, archived: c.archived, messages: c.messages.length, updatedAt: c.updatedAt }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Export a conversation (Ch5) as json or markdown. */
  export(id, format = 'json') {
    const c = this.get(id); if (!c) return null;
    if (format === 'markdown') { const md = ['# ' + c.title, ''].concat(c.messages.map(m => '**' + (m.role || 'user') + ':** ' + (m.text || ''))); return { format: 'markdown', content: md.join('\n\n') }; }
    return { format: 'json', content: JSON.stringify(c) };
  }
}

module.exports = { ConversationManager };
