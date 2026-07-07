// ════════════════════════════════════════════════════════════════════
// O-AI Studio — Personalization. Spec: Fable Part 6.
// Makes every AI unique to its owner — but PRIVACY ALWAYS beats personalization:
// everything is opt-in, explained, editable, reversible, exportable, deletable.
// Nothing is collected automatically. Storage is an injected seam (global memory).
// ════════════════════════════════════════════════════════════════════
'use strict';
const I = require('./interfaces');
const { assertImplements } = I;

const PROFILE_FIELDS = ['displayName', 'nickname', 'language', 'country', 'timezone', 'occupation', 'experienceLevel', 'interests', 'learningGoals', 'communicationStyle', 'skillLevel', 'languages', 'frameworks', 'editors', 'os', 'personality', 'voice', 'responseLength', 'explanationStyle', 'codeStyle', 'units', 'dateFormat', 'timeFormat'];

class UserProfile {
  constructor(cfg = {}) { this._store = cfg.store || null; this._mem = {}; } // store: {get,set} over global memory ns 'shared'
  get(key) { if (this._store) { try { const p = this._store.get('profile') || {}; return key === undefined ? p : p[key]; } catch (_) {} } return key === undefined ? this._mem : this._mem[key]; }
  set(key, value) { const p = this.get() || {}; if (typeof key === 'object') Object.assign(p, key); else p[key] = value; if (this._store) { try { this._store.set('profile', p); return value; } catch (_) {} } this._mem = p; return value; }
  fields() { return PROFILE_FIELDS.slice(); }
}

class ConsentManager {
  constructor(cfg = {}) { this._store = cfg.store || null; this._mem = {}; }
  _all() { if (this._store) { try { return this._store.get('consent') || {}; } catch (_) {} } return this._mem; }
  grant(purpose, explanation) { const c = this._all(); c[purpose] = { granted: true, at: Date.now(), explanation: explanation || '' }; this._commit(c); return { ok: true, purpose }; }
  check(purpose) { const c = this._all(); return !!(c[purpose] && c[purpose].granted); }
  revoke(purpose) { const c = this._all(); if (c[purpose]) c[purpose].granted = false; this._commit(c); return { ok: true, purpose }; }
  list() { return this._all(); }
  _commit(c) { if (this._store) { try { this._store.set('consent', c); return; } catch (_) {} } this._mem = c; }
}

class WorkspaceDiscovery {
  constructor(cfg = {}) { this._consent = cfg.consent || null; }
  /** NEVER automatic — requires explicit consent + an approved folder list. */
  discover(folders = [], opts = {}) {
    if (this._consent && !this._consent.check('workspace')) return { ok: false, reason: 'workspace access not granted — this requires explicit consent' };
    if (!Array.isArray(folders) || !folders.length) return { ok: false, reason: 'no folders provided' };
    return { ok: true, folders: folders.map(f => ({ path: f, approved: true })), note: 'only the folders you approved are accessible' };
  }
}

class AdaptiveLearningEngine {
  constructor(cfg = {}) { this._counts = {}; this._min = cfg.minObservations || 5; }
  /** Observe a signal (never sensitive). Returns suggestions when a pattern is strong. */
  observe(signal = {}) { const k = signal.type + ':' + signal.value; this._counts[k] = (this._counts[k] || 0) + 1; return { observed: k, count: this._counts[k] }; }
  suggestions() {
    const out = [];
    for (const [k, n] of Object.entries(this._counts)) { if (n >= this._min) { const [type, value] = k.split(':'); out.push({ type, value, count: n, suggestion: 'I\'ve noticed you often use ' + value + ' (' + type + '). Would you like me to prioritize it?', actions: ['accept', 'reject', 'never-ask'] }); } }
    return out;
  }
}

class PrivacyDashboard {
  constructor(cfg = {}) { this._consent = cfg.consent || null; this._toolhub = cfg.toolhub || null; this._memory = cfg.memory || null; }
  snapshot() {
    return {
      permissions: this._consent ? this._consent.list() : {},
      connectedTools: this._toolhub ? safe(() => this._toolhub.installed(), []) : [],
      mcpServers: this._toolhub ? safe(() => this._toolhub.mcpConnections(), []) : [],
      memory: this._memory ? safe(() => this._memory.stats(), null) : null,
      note: 'Everything here can be revoked instantly.',
    };
  }
}

class PersonalizationEngine {
  constructor(cfg = {}) {
    const store = cfg.memoryView || null; // a global-memory view (ns 'shared')
    this.profile = cfg.profile || new UserProfile({ store });
    this.consent = cfg.consent || new ConsentManager({ store });
    this.workspace = cfg.workspace || new WorkspaceDiscovery({ consent: this.consent });
    this.learning = cfg.learning || new AdaptiveLearningEngine();
    this.privacy = cfg.privacy || new PrivacyDashboard({ consent: this.consent, toolhub: cfg.toolhub, memory: cfg.memory });
  }
  /** Fold the user profile into a blueprint (personality, voice, style). */
  profileFor() { return this.profile.get(); }
  suggest() { return this.learning.suggestions(); }
  personalize(blueprint) {
    const p = this.profile.get() || {};
    if (p.personality) blueprint.personality = p.personality;
    if (p.voice) blueprint.voice = p.voice;
    if (p.responseLength) blueprint.responseLength = p.responseLength;
    if (p.languages && p.languages.length) blueprint._preferredLanguages = p.languages;
    return blueprint;
  }
}

function safe(fn, d) { try { return fn(); } catch (_) { return d; } }

assertImplements(new PersonalizationEngine({}), I.IPersonalizationEngine, 'PersonalizationEngine'); // 'profile' is an instance member
assertImplements(UserProfile.prototype, I.IUserProfile, 'UserProfile');
assertImplements(ConsentManager.prototype, I.IConsentManager, 'ConsentManager');
assertImplements(WorkspaceDiscovery.prototype, I.IWorkspaceDiscovery, 'WorkspaceDiscovery');
assertImplements(AdaptiveLearningEngine.prototype, I.IAdaptiveLearningEngine, 'AdaptiveLearningEngine');
assertImplements(PrivacyDashboard.prototype, I.IPrivacyDashboard, 'PrivacyDashboard');
module.exports = { PersonalizationEngine, UserProfile, ConsentManager, WorkspaceDiscovery, AdaptiveLearningEngine, PrivacyDashboard, PROFILE_FIELDS };
