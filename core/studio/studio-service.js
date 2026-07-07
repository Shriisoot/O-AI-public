// ════════════════════════════════════════════════════════════════════
// O-AI Studio — StudioService (facade + API). Spec: Fable Part 3/5/8.
// One surface for: analyze / plan / blueprint / build (the AI Creation Wizard),
// the AI Library (list/get/remove/export/import/duplicate/favorite/archive/
// templates/versions), and personalization (profile/consent/privacy/suggestions).
// build is permission + governance gated.
// ════════════════════════════════════════════════════════════════════
'use strict';

class StudioService {
  constructor(cfg = {}) {
    this.builder = cfg.builder; this.library = cfg.library; this.personalization = cfg.personalization || null;
    this._perm = cfg.permission || null; this._gov = cfg.governance || null; this._audit = cfg.audit || null; this._bus = cfg.bus || null;
    if (!this.builder || !this.library) throw new Error('StudioService requires builder + library');
  }

  // ── Creation wizard ──
  analyze(description) { return this.builder.analyze(String(description || '')); }
  plan(description) { return this.builder.plan(String(description || '')); }
  blueprint(description, opts) { return this.builder.blueprint(String(description || ''), opts || {}); }
  async build(blueprint, opts = {}) { const g = this._gate('studio:build', { name: blueprint && blueprint.name }); if (!g.ok) return { ok: false, error: g.reason }; return this.builder.build(blueprint, opts); }
  async createAI(description, opts = {}) { const g = this._gate('studio:build', {}); if (!g.ok) return { ok: false, error: g.reason }; return this.builder.createAI(String(description || ''), opts); }

  // ── Library ──
  list(filter) { return this.library.list(filter || {}); }
  get(id) { return this.library.get(id); }
  remove(id) { const g = this._gate('studio:build', { op: 'remove' }); if (!g.ok) return { ok: false, error: g.reason }; return this.library.remove(id); }
  duplicate(id) { return this.library.duplicate(id); }
  favorite(id, on) { return this.library.favorite(id, on); }
  archive(id, on) { return this.library.archive(id, on); }
  export(id) { return this.library.export(id); }
  import(pkg, opts) { const g = this._gate('studio:build', { op: 'import' }); if (!g.ok) return { ok: false, error: g.reason }; return this.library.import(pkg, opts || {}); }
  versions(id) { return this.library.versions.history(id); }
  restore(id, version) { return this.library.versions.restore(id, version); }
  diff(id, a, b) { return this.library.versions.diff(id, a, b); }
  builds(id) { return this.library.builds.list(id); }
  templates() { return this.library.templates.list(); }
  applyTemplate(tid) { return this.library.templates.apply(tid); }
  async publish(id, meta) { const g = this._gate('studio:deploy', { op: 'publish' }); if (!g.ok) return { ok: false, error: g.reason }; const pkg = this.library.export(id); if (!pkg) return { ok: false, error: 'unknown ai' }; return this.library.marketplace.publish(pkg, meta || {}); }
  stats() { return this.library.stats(); }

  // ── Personalization ──
  getProfile() { return this.personalization ? this.personalization.profileFor() : null; }
  setProfile(patch) { return this.personalization ? this.personalization.profile.set(patch) : null; }
  grantConsent(purpose, explanation) { return this.personalization ? this.personalization.consent.grant(purpose, explanation) : { ok: false }; }
  revokeConsent(purpose) { return this.personalization ? this.personalization.consent.revoke(purpose) : { ok: false }; }
  privacy() { return this.personalization ? this.personalization.privacy.snapshot() : null; }
  suggestions() { return this.personalization ? this.personalization.suggest() : []; }

  _gate(perm, meta) {
    if (this._perm && typeof this._perm.check === 'function') { try { if (this._perm.check(perm, meta || {}).decision === 'deny') return { ok: false, reason: 'permission denied: ' + perm }; } catch (_) {} }
    if (this._gov && typeof this._gov.gate === 'function') { try { if (this._gov.gate({ tool: 'studio', permission: perm, meta }).decision === 'deny') return { ok: false, reason: 'governance denied' }; } catch (_) {} }
    return { ok: true };
  }

  registerApi(api) {
    if (!api || typeof api.register !== 'function') return this;
    const OBJ = { type: 'object' };
    api.register({ name: 'studio.analyze', version: '1.0.0', scopes: ['studio:read'], response: OBJ, handler: async (i) => this.analyze((i && i.description) || '') });
    api.register({ name: 'studio.plan', version: '1.0.0', scopes: ['studio:read'], response: OBJ, handler: async (i) => this.plan((i && i.description) || '') });
    api.register({ name: 'studio.blueprint', version: '1.0.0', scopes: ['studio:read'], response: OBJ, handler: async (i) => this.blueprint((i && i.description) || '', (i && i.opts) || {}) });
    api.register({ name: 'studio.build', version: '1.0.0', scopes: ['studio:build'], response: OBJ, handler: async (i) => this.build(i && i.blueprint, (i && i.opts) || {}) });
    api.register({ name: 'studio.create', version: '1.0.0', scopes: ['studio:build'], response: OBJ, handler: async (i) => this.createAI((i && i.description) || '', (i && i.opts) || {}) });
    api.register({ name: 'studio.list', version: '1.0.0', scopes: ['studio:read'], response: OBJ, handler: async (i) => ({ ais: this.list((i && i.filter) || {}) }) });
    api.register({ name: 'studio.get', version: '1.0.0', scopes: ['studio:read'], response: OBJ, handler: async (i) => this.get(i && i.id) });
    api.register({ name: 'studio.templates', version: '1.0.0', scopes: ['studio:read'], response: OBJ, handler: async () => ({ templates: this.templates() }) });
    api.register({ name: 'studio.remove', version: '1.0.0', scopes: ['studio:build'], response: OBJ, handler: async (i) => this.remove(i && i.id) });
    api.register({ name: 'studio.export', version: '1.0.0', scopes: ['studio:read'], response: OBJ, handler: async (i) => this.export(i && i.id) });
    api.register({ name: 'studio.stats', version: '1.0.0', scopes: ['studio:read'], response: OBJ, handler: async () => this.stats() });
    return this;
  }
}

module.exports = { StudioService };
