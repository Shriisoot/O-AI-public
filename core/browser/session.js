// ════════════════════════════════════════════════════════════════════
// O-AI Browser — Session Manager
// Spec: Volume 8 Ch2 (launch, restore sessions, manage tabs, manage profiles,
// isolate workspaces). Pure state: tracks sessions/tabs/profiles + workspace
// isolation; the driver performs the real launch. Persists via {load, save}.
// ════════════════════════════════════════════════════════════════════
'use strict';

let _s = 0, _t = 0;
const sid = () => 'sess_' + (Date.now().toString(36)) + '-' + (_s++).toString(36);
const tid = () => 'tab_' + (Date.now().toString(36)) + '-' + (_t++).toString(36);

class BrowserSessionManager {
  constructor(backend = {}) { this._load = typeof backend.load === 'function' ? backend.load : null; this._save = typeof backend.save === 'function' ? backend.save : null; this._sessions = new Map(); }

  /** Create a session bound to a profile (workspace isolation by profile). */
  create(opts = {}) {
    const id = sid();
    const rec = { id, profile: opts.profile || 'default', workspace: opts.workspace || id, tabs: [], activeTab: null, createdAt: Date.now() };
    this._sessions.set(id, rec);
    this._persist();
    return rec;
  }
  get(id) { return this._sessions.get(id) || null; }
  list() { return [...this._sessions.values()].map(s => ({ id: s.id, profile: s.profile, workspace: s.workspace, tabs: s.tabs.length, activeTab: s.activeTab })); }
  close(id) { const ok = this._sessions.delete(id); this._persist(); return ok; }

  newTab(sessionId, url) { const s = this._must(sessionId); const tab = { id: tid(), url: url || 'about:blank', openedAt: Date.now() }; s.tabs.push(tab); s.activeTab = tab.id; this._persist(); return tab; }
  closeTab(sessionId, tabId) { const s = this._must(sessionId); s.tabs = s.tabs.filter(t => t.id !== tabId); if (s.activeTab === tabId) s.activeTab = s.tabs.length ? s.tabs[s.tabs.length - 1].id : null; this._persist(); return s; }
  tabs(sessionId) { return this._must(sessionId).tabs.slice(); }
  activeTab(sessionId) { const s = this._must(sessionId); return s.tabs.find(t => t.id === s.activeTab) || null; }
  setActiveTab(sessionId, tabId) { const s = this._must(sessionId); if (s.tabs.some(t => t.id === tabId)) s.activeTab = tabId; this._persist(); return s; }

  /** Restore sessions from a persisted snapshot (Ch2). */
  restore(snapshot) { for (const s of (snapshot || [])) this._sessions.set(s.id, s); return this; }
  snapshot() { return [...this._sessions.values()]; }

  _must(id) { const s = this._sessions.get(id); if (!s) throw new Error('unknown session: ' + id); return s; }
  _persist() { if (!this._save) return; try { const db = this._load() || {}; db.browserSessions = this.snapshot(); this._save(db); } catch (_) {} }
}

module.exports = { BrowserSessionManager };
