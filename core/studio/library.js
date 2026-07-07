// ════════════════════════════════════════════════════════════════════
// O-AI Studio — AI Library. Spec: Fable Part 5.
// Every created AI is a versioned software project: create/import/export/clone/
// version/compare/template. Feels like GitHub + VSCode + Docker Desktop for AI.
// Persistence is an injected seam so it survives restarts.
// ════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');
const I = require('./interfaces');
const { assertImplements } = I;

function id(prefix) { return prefix + '_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex'); }

// Built-in templates (Fable Part 5). Each is a seed description + tags.
const TEMPLATES = [
  { id: 'coding-assistant', name: 'Coding Assistant', description: 'An AI that writes, debugs, refactors and tests software.', tags: ['programming'] },
  { id: 'cybersecurity-assistant', name: 'Cybersecurity Assistant', description: 'An ethical cybersecurity assistant for OSINT, analysis and defensive automation.', tags: ['cybersecurity'] },
  { id: 'research-assistant', name: 'Research Assistant', description: 'An AI that searches, reads, summarizes and cites sources.', tags: ['research'] },
  { id: 'teacher', name: 'AI Teacher', description: 'An AI that explains concepts, builds curricula and quizzes.', tags: ['education'] },
  { id: 'writer', name: 'AI Writer', description: 'An AI writing assistant for drafting and editing content.', tags: ['writing'] },
  { id: 'desktop-automation', name: 'Desktop Automation', description: 'An AI that automates desktop apps and workflows.', tags: ['automation'] },
  { id: 'business-assistant', name: 'Business Assistant', description: 'An AI that understands company documents and answers internal questions.', tags: ['business'] },
];

class AITemplateManager {
  constructor(cfg = {}) { this._extra = cfg.templates || []; }
  list() { return [...TEMPLATES, ...this._extra]; }
  apply(templateId) { const t = this.list().find(x => x.id === templateId); return t ? { description: t.description, name: t.name, tags: t.tags } : null; }
  save(ai) { const t = { id: id('tpl'), name: ai.name + ' Template', description: ai.blueprint && ai.blueprint.description, tags: (ai.blueprint && ai.blueprint.capabilities || []).slice(0, 3), from: ai.id }; this._extra.push(t); return t; }
}

class AIVersionControl {
  constructor() { this._history = new Map(); } // aiId -> [versions]
  commit(aiId, snapshot, meta = {}) { const list = this._history.get(aiId) || []; const v = { version: (list.length + 1), at: new Date().toISOString(), author: meta.author || 'user', buildId: meta.buildId || null, changed: meta.changed || [], reason: meta.reason || 'update', snapshot: JSON.parse(JSON.stringify(snapshot || {})) }; list.push(v); this._history.set(aiId, list); return { version: v.version }; }
  history(aiId) { return (this._history.get(aiId) || []).map(v => ({ version: v.version, at: v.at, author: v.author, reason: v.reason, changed: v.changed, buildId: v.buildId })); }
  restore(aiId, version) { const v = (this._history.get(aiId) || []).find(x => x.version === version); return v ? JSON.parse(JSON.stringify(v.snapshot)) : null; }
  diff(aiId, a, b) { const list = this._history.get(aiId) || []; const va = list.find(x => x.version === a), vb = list.find(x => x.version === b); if (!va || !vb) return { ok: false }; const changed = []; const A = va.snapshot || {}, B = vb.snapshot || {}; for (const k of new Set([...Object.keys(A), ...Object.keys(B)])) { if (JSON.stringify(A[k]) !== JSON.stringify(B[k])) changed.push(k); } return { ok: true, from: a, to: b, changed }; }
  _seed(aiId, list) { this._history.set(aiId, list || []); }
}

class AIBuildHistory {
  constructor() { this._builds = []; }
  record(entry) { const e = { buildId: entry.buildId || id('build'), aiId: entry.aiId, at: new Date().toISOString(), durationMs: entry.durationMs || 0, warnings: entry.warnings || [], errors: entry.errors || [], packageSize: entry.packageSize || 0, qualityScore: entry.qualityScore, certification: entry.certification }; this._builds.push(e); return e; }
  list(aiId) { return aiId ? this._builds.filter(b => b.aiId === aiId) : this._builds.slice(); }
}

class AIMarketplace {
  constructor() { this._items = []; }
  async publish(pkg, meta = {}) { const item = { id: id('mkt'), name: pkg.manifest && pkg.manifest.name, version: pkg.manifest && pkg.manifest.version, author: meta.author || 'user', license: (pkg.manifest && pkg.manifest.license) || 'user-owned', hash: pkg.integrityHash, at: new Date().toISOString(), verified: false }; this._items.push(item); return { ok: true, listing: item, note: 'marketplace architecture only — publishing is local/stubbed for now' }; }
  async search(query) { const q = String(query || '').toLowerCase(); return this._items.filter(i => (i.name || '').toLowerCase().includes(q)); }
}

class AILibrary {
  /** @param {{ load?, save?, versionControl?, buildHistory?, audit?, bus? }} cfg */
  constructor(cfg = {}) {
    this._load = cfg.load || null; this._save = cfg.save || null; this._audit = cfg.audit || null; this._bus = cfg.bus || null;
    this.versions = cfg.versionControl || new AIVersionControl();
    this.builds = cfg.buildHistory || new AIBuildHistory();
    this.templates = cfg.templateManager || new AITemplateManager();
    this.marketplace = cfg.marketplace || new AIMarketplace();
    this._ais = new Map();
    this._hydrate();
  }
  _hydrate() { if (!this._load) return; try { const db = this._load() || {}; for (const a of (db.studioAIs || [])) this._ais.set(a.id, a); for (const a of (db.studioAIs || [])) if (a._versions) this.versions._seed(a.id, a._versions); } catch (_) {} }
  _persist() { if (!this._save || !this._load) return; try { const db = this._load() || {}; db.studioAIs = Array.from(this._ais.values()); this._save(db); } catch (_) {} }

  /** Register a completed AI (package + validation) as a library project. */
  create(pkg, validation, opts = {}) {
    const aiId = opts.id || id('ai');
    const ai = {
      id: aiId, name: pkg.manifest.name, description: pkg.manifest.description, version: pkg.manifest.version,
      capabilities: pkg.blueprint.capabilities, certification: validation && validation.certification,
      qualityScore: validation && validation.quality && validation.quality.overall,
      tags: opts.tags || (pkg.blueprint.capabilities || []).slice(0, 3), folder: opts.folder || 'default',
      favorite: false, pinned: false, archived: false,
      package: pkg, validation: validation ? summarizeValidation(validation) : null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), _versions: [],
    };
    this._ais.set(aiId, ai);
    this.versions.commit(aiId, { blueprint: pkg.blueprint, manifest: pkg.manifest }, { reason: 'initial build', buildId: pkg.metadata && pkg.metadata.buildId, changed: ['all'] });
    ai._versions = this.versions.history(aiId);
    this.builds.record({ aiId, buildId: pkg.metadata && pkg.metadata.buildId, qualityScore: ai.qualityScore, certification: ai.certification, packageSize: JSON.stringify(pkg).length });
    this._persist(); this._emit('studio:ai:created', { id: aiId, name: ai.name }); this._log('studio.create', { id: aiId, name: ai.name });
    return ai;
  }
  get(aiId) { return this._ais.get(aiId) || null; }
  list(filter = {}) { let all = Array.from(this._ais.values()); if (filter.folder) all = all.filter(a => a.folder === filter.folder); if (filter.tag) all = all.filter(a => (a.tags || []).includes(filter.tag)); if (filter.archived != null) all = all.filter(a => !!a.archived === filter.archived); if (filter.query) { const q = filter.query.toLowerCase(); all = all.filter(a => (a.name + ' ' + a.description).toLowerCase().includes(q)); } return all.map(summarizeAI); }
  remove(aiId) { const had = this._ais.delete(aiId); if (had) { this._persist(); this._emit('studio:ai:removed', { id: aiId }); } return { ok: had }; }
  update(aiId, patch = {}, meta = {}) { const a = this._ais.get(aiId); if (!a) return { ok: false, error: 'unknown ai' }; Object.assign(a, patch, { updatedAt: new Date().toISOString() }); if (patch.package || patch.blueprint) { this.versions.commit(aiId, { blueprint: (patch.package && patch.package.blueprint) || patch.blueprint, manifest: patch.package && patch.package.manifest }, { reason: meta.reason || 'update', changed: meta.changed || Object.keys(patch) }); a._versions = this.versions.history(aiId); } this._persist(); return { ok: true }; }
  duplicate(aiId) { const a = this._ais.get(aiId); if (!a) return null; const copy = JSON.parse(JSON.stringify(a)); copy.id = id('ai'); copy.name = a.name + ' (copy)'; copy.createdAt = new Date().toISOString(); copy._versions = []; this._ais.set(copy.id, copy); this.versions.commit(copy.id, { blueprint: copy.package && copy.package.blueprint }, { reason: 'cloned from ' + aiId }); this._persist(); return summarizeAI(copy); }
  favorite(aiId, on = true) { const a = this._ais.get(aiId); if (a) { a.favorite = !!on; this._persist(); } return { ok: !!a }; }
  archive(aiId, on = true) { const a = this._ais.get(aiId); if (a) { a.archived = !!on; this._persist(); } return { ok: !!a }; }
  export(aiId) { const a = this._ais.get(aiId); return a ? a.package : null; }
  import(pkg, opts = {}) { const pm = new (require('./packaging').AIPackageManager)(); const v = pm.verify(pkg); if (!v.ok) return { ok: false, error: 'package integrity check failed', integrity: v }; const ai = this.create(pkg, null, { tags: opts.tags, folder: opts.folder }); return { ok: true, ai: summarizeAI(ai), integrity: v }; }
  stats() { const all = Array.from(this._ais.values()); return { count: all.length, folders: uniq(all.map(a => a.folder)), builds: this.builds.list().length, templates: this.templates.list().length }; }
  _emit(ev, d) { if (this._bus && this._bus.emit) { try { this._bus.emit(ev, d); } catch (_) {} } }
  _log(a, m) { if (this._audit && this._audit.record) { try { this._audit.record({ action: a, meta: m }); } catch (_) {} } }
}

function summarizeAI(a) { return { id: a.id, name: a.name, description: a.description, version: a.version, capabilities: a.capabilities, certification: a.certification, qualityScore: a.qualityScore, tags: a.tags, folder: a.folder, favorite: a.favorite, pinned: a.pinned, archived: a.archived, createdAt: a.createdAt, updatedAt: a.updatedAt, versions: (a._versions || []).length }; }
function summarizeValidation(v) { return { certification: v.certification, quality: v.quality && v.quality.overall, productionReady: v.productionReady, weaknesses: v.quality && v.quality.weaknesses }; }
function uniq(a) { return Array.from(new Set((a || []).filter(Boolean))); }

assertImplements(AILibrary.prototype, I.IAILibrary, 'AILibrary');
assertImplements(AIVersionControl.prototype, I.IAIVersionControl, 'AIVersionControl');
assertImplements(AIBuildHistory.prototype, I.IAIBuildHistory, 'AIBuildHistory');
assertImplements(AITemplateManager.prototype, I.IAITemplateManager, 'AITemplateManager');
assertImplements(AIMarketplace.prototype, I.IAIMarketplace, 'AIMarketplace');
module.exports = { AILibrary, AIVersionControl, AIBuildHistory, AITemplateManager, AIMarketplace, TEMPLATES };
