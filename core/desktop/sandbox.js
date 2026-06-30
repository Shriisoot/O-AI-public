// ════════════════════════════════════════════════════════════════════
// O-AI Desktop — Workspace Sandbox (ISandbox)
// Spec: Volume 9 Ch13 + M16 sign-off: a per-task workspace with a STRICT path-jail
// (reject any access outside approved boundaries), directory-traversal + symlink-
// escape prevention, configurable allow/deny lists, resource limits (files/depth/
// bytes/exec-time), and automatic cleanup (configurable retention). Behind the
// ISandbox interface so OS-native sandboxes/containers replace it later (GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';
const path = require('path');

class WorkspaceSandbox {
  /**
   * @param {{ root, fs?, allow?:string[], deny?:string[], maxFiles?, maxDepth?,
   *           maxBytes?, execTimeoutMs?, retentionMs? }} cfg
   *   fs = injected adapter ({ realpathSync?, rmSync?, statSync? }) for symlink
   *        resolution + cleanup; omitted in pure-logic tests.
   */
  constructor(cfg = {}) {
    if (!cfg.root) throw new Error('WorkspaceSandbox requires a root');
    this.root = path.resolve(cfg.root);
    this._fs = cfg.fs || null;
    this._allow = cfg.allow || [];
    this._deny = cfg.deny || [];
    this._limits = { maxFiles: cfg.maxFiles || 1000, maxDepth: cfg.maxDepth || 12, maxBytes: cfg.maxBytes || 50 * 1024 * 1024, execTimeoutMs: cfg.execTimeoutMs || 30000 };
    this._retentionMs = cfg.retentionMs || 0;
  }

  limits() { return Object.assign({}, this._limits); }

  /** Is `p` inside the workspace root (lexically)? */
  within(p) {
    const abs = path.resolve(this.root, p);
    const rel = path.relative(this.root, abs);
    return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
  }

  /**
   * Resolve a path to a jailed absolute path or THROW. Blocks traversal, deny-list
   * hits, and (best-effort) symlink escape via realpath of the nearest existing
   * ancestor. `opts.authorized` (granted by Permission+Governance) allows escape.
   */
  resolve(p, opts = {}) {
    const abs = path.resolve(this.root, String(p));
    const rel = path.relative(this.root, abs).replace(/\\/g, '/');
    // deny-list (always enforced)
    for (const d of this._deny) if (new RegExp(d).test(rel) || new RegExp(d).test(abs)) throw new Error('path-jail: denied by policy: ' + p);
    // allow-list (if set, must match)
    if (this._allow.length && !this._allow.some(a => new RegExp(a).test(rel))) throw new Error('path-jail: not in allow-list: ' + p);
    // boundary (unless explicitly authorized outside the workspace)
    if (!this.within(abs) && !opts.authorized) throw new Error('path-jail: outside workspace boundary: ' + p);
    // symlink-escape: the real path of the nearest existing ancestor must stay inside
    if (this._fs && typeof this._fs.realpathSync === 'function' && !opts.authorized) {
      const real = this._realAncestor(abs);
      if (real && !this._isInsideReal(real)) throw new Error('path-jail: symlink escape: ' + p);
    }
    return abs;
  }
  _realAncestor(abs) {
    let cur = abs;
    for (let i = 0; i < 64; i++) {
      try { return this._fs.realpathSync(cur); } catch (_) { const parent = path.dirname(cur); if (parent === cur) return null; cur = parent; }
    }
    return null;
  }
  _isInsideReal(real) { const root = (() => { try { return this._fs.realpathSync(this.root); } catch (_) { return this.root; } })(); const rel = path.relative(root, real); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); }

  /** Enforce file-count / byte limits (called by the file system facade). */
  checkLimits({ files, bytes } = {}) {
    if (files != null && files > this._limits.maxFiles) throw new Error('sandbox: max files exceeded (' + this._limits.maxFiles + ')');
    if (bytes != null && bytes > this._limits.maxBytes) throw new Error('sandbox: max bytes exceeded (' + this._limits.maxBytes + ')');
    return true;
  }

  /** Auto-cleanup the workspace (honors retention). @returns {{cleaned:boolean}} */
  cleanup(opts = {}) {
    if (this._retentionMs && !opts.force) return { cleaned: false, retained: true };
    if (this._fs && typeof this._fs.rmSync === 'function') { try { this._fs.rmSync(this.root, { recursive: true, force: true }); return { cleaned: true }; } catch (e) { return { cleaned: false, error: e.message }; } }
    return { cleaned: false, reason: 'no fs adapter' };
  }
}

module.exports = { WorkspaceSandbox };
