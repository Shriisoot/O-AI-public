// ════════════════════════════════════════════════════════════════════
// O-AI Core — Permission Engine
// Spec: Volume 16 Ch7 (Permission Engine), Volume 2 Ch23 (Permission
// Framework: File System / Browser / Terminal / Network / Process Control;
// user approval for high-risk; persistent + revocable profiles), Volume 7 Ch9
// (Read/Write/Execute/Network/Administrator). MEP Part 15 (zero-trust).
//
// Single responsibility: decide allow / deny / needs-approval for a permission,
// using explicit per-call grants, a persistent revocable profile, and a risk
// model. No execution, no I/O beyond an injected store adapter. Dual-loadable.
// ════════════════════════════════════════════════════════════════════
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.OAIPermissions = api;
  else if (typeof globalThis !== 'undefined') globalThis.OAIPermissions = api;
})(this, function () {
  'use strict';

  // Risk tiers (Vol 2 Ch23 categories). low = auto-allow; medium/high = need a
  // grant or explicit approval before proceeding.
  const RISK = {
    'read': 'low', 'filesystem:read': 'low', 'memory:read': 'low', 'browser:read': 'low',
    'network': 'medium', 'browser': 'medium', 'clipboard': 'medium',
    'rag:read': 'low', 'rag:index': 'medium', 'rag:web': 'high',
    'plugin:manage': 'medium', 'plugin:load': 'high',
    'cloud:read': 'low', 'cloud:write': 'medium', 'cloud:sync': 'high', 'cloud:share': 'high', 'cloud:admin': 'high', 'cloud:device': 'high',
    'api:read': 'low', 'api:admin': 'high',
    'vision:document': 'low', 'vision:analyze': 'medium', 'vision:screen': 'high', 'vision:camera': 'high',
    'audio:speaker': 'low', 'audio:microphone': 'high', 'audio:background': 'high', 'audio:profile': 'high',
    'governance:read': 'low', 'governance:admin': 'high',
    'browser:navigate': 'medium', 'browser:interact': 'medium', 'browser:download': 'high', 'browser:script': 'high', 'browser:auth': 'high',
    'desktop:read': 'low', 'desktop:window': 'medium', 'desktop:file': 'medium', 'desktop:input': 'high', 'desktop:process': 'high', 'desktop:system': 'high',
    'chat:read': 'low', 'chat:write': 'low',
    'ops:read': 'low', 'ops:admin': 'high', 'ops:secrets': 'high',
    'qa:read': 'low', 'qa:admin': 'high',
    'prod:read': 'low', 'prod:certify': 'high',
    'training:read': 'low', 'training:run': 'high',
    'tool:read': 'low', 'tool:install': 'high', 'tool:run': 'high',
    'studio:read': 'low', 'studio:build': 'medium', 'studio:deploy': 'high',
    'mcp:connect': 'high', 'vm:control': 'high', 'cowork:run': 'high', 'knowledge:refresh': 'medium',
    'filesystem:write': 'high', 'terminal': 'high', 'execute': 'high',
    'process': 'high', 'admin': 'high', 'administrator': 'high', 'system': 'high',
  };
  const DECISION = { ALLOW: 'allow', DENY: 'deny', APPROVE: 'approve' };

  class PermissionEngine {
    /** @param {{load?:Function, save?:Function}} [backend] persistent profile (store.permissions) */
    constructor(backend = {}) {
      this._load = typeof backend.load === 'function' ? backend.load : null;
      this._save = typeof backend.save === 'function' ? backend.save : null;
      // in-memory fallback when no backend
      this._mem = { granted: [], revoked: [] };
    }
    _profile() {
      if (!this._load) return this._mem;
      const db = this._load() || {};
      if (!db.permissions) db.permissions = { granted: [], revoked: [] };
      return db.permissions;
    }
    _commit(profile) {
      if (!this._save) { this._mem = profile; return; }
      const db = this._load() || {}; db.permissions = profile; this._save(db);
    }
    risk(permission) { return RISK[permission] || 'medium'; }

    isGranted(permission) { return this._profile().granted.includes(permission); }
    isRevoked(permission) { return this._profile().revoked.includes(permission); }

    grant(permission) {
      const p = this._profile();
      if (!p.granted.includes(permission)) p.granted.push(permission);
      p.revoked = p.revoked.filter(x => x !== permission);
      this._commit(p); return true;
    }
    revoke(permission) {
      const p = this._profile();
      if (!p.revoked.includes(permission)) p.revoked.push(permission);
      p.granted = p.granted.filter(x => x !== permission);
      this._commit(p); return true;
    }
    list() { const p = this._profile(); return { granted: p.granted.slice(), revoked: p.revoked.slice() }; }

    /**
     * Decide on a single permission for a given context.
     * ctx: { trusted?:bool, permissions?:string[] } — trusted local callers and
     * explicit per-call grants always pass (preserves existing internal flows).
     * @returns {{decision:string, reason:string, risk:string}}
     */
    check(permission, ctx = {}) {
      const risk = this.risk(permission);
      if (this.isRevoked(permission)) return { decision: DECISION.DENY, reason: 'permission revoked by user', risk };
      if (ctx.trusted === true) return { decision: DECISION.ALLOW, reason: 'trusted caller', risk };
      if (Array.isArray(ctx.permissions) && ctx.permissions.includes(permission)) return { decision: DECISION.ALLOW, reason: 'granted for this call', risk };
      if (this.isGranted(permission)) return { decision: DECISION.ALLOW, reason: 'granted in profile', risk };
      if (risk === 'low') return { decision: DECISION.ALLOW, reason: 'low-risk default', risk };
      return { decision: DECISION.APPROVE, reason: risk + '-risk permission needs approval', risk };
    }

    /** Check a set of permissions; returns the first non-allow, else allow. */
    checkAll(permissions, ctx = {}) {
      for (const p of (permissions || [])) {
        const d = this.check(p, ctx);
        if (d.decision !== DECISION.ALLOW) return Object.assign({ permission: p }, d);
      }
      return { decision: DECISION.ALLOW, reason: 'all permitted' };
    }
  }

  return { PermissionEngine, RISK, DECISION };
});
