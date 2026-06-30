// ════════════════════════════════════════════════════════════════════
// O-AI Desktop — File System Automation
// Spec: Volume 9 Ch6 + M16 sign-off. NodeFileSystem implements IFileSystem over an
// injected fs/promises adapter (read/write/copy/move/delete/list/mkdir/exists/stat
// /search/watch). FileSystemAutomation is the GUARDED facade: every op is
// path-jailed (ISandbox), permission+governance checked (injected guard), audited,
// and resource-limited. Higher levels depend on the interface, never raw Node.
// ════════════════════════════════════════════════════════════════════
'use strict';
const path = require('path');
const { IFileSystem, assertImplements } = require('./interfaces');

// Default IFileSystem over a fs/promises-like adapter (swappable for SSH/cloud/…).
class NodeFileSystem {
  constructor(cfg = {}) { this._fs = cfg.fsp; if (!this._fs) throw new Error('NodeFileSystem requires a fsp adapter'); this.id = cfg.id || 'node-fs'; }
  async read(p) { return this._fs.readFile(p, 'utf8'); }
  async write(p, data) { return this._fs.writeFile(p, String(data)); }
  async copy(src, dst) { return this._fs.copyFile(src, dst); }
  async move(src, dst) { return this._fs.rename(src, dst); }
  async delete(p) { return this._fs.unlink ? this._fs.unlink(p) : this._fs.rm(p); }
  async list(dir) { return this._fs.readdir(dir); }
  async mkdir(dir) { return this._fs.mkdir(dir, { recursive: true }); }
  async exists(p) { try { await this._fs.stat(p); return true; } catch (_) { return false; } }
  async stat(p) { return this._fs.stat(p); }
  /** Recursive search by filename pattern (substring or RegExp). Bounded. */
  async search(dir, pattern, opts = {}) {
    const max = opts.maxResults || 500, maxDepth = opts.maxDepth || 8;
    const re = pattern instanceof RegExp ? pattern : new RegExp(String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const out = [];
    const walk = async (d, depth) => {
      if (depth > maxDepth || out.length >= max) return;
      let names = []; try { names = await this._fs.readdir(d); } catch (_) { return; }
      for (const name of names) {
        if (out.length >= max) return;
        const full = path.join(d, name);
        let st; try { st = await this._fs.stat(full); } catch (_) { continue; }
        if (st && st.isDirectory && st.isDirectory()) await walk(full, depth + 1);
        else if (re.test(name)) out.push(full);
      }
    };
    await walk(dir, 0);
    return out;
  }
  watch(p, cb) { if (typeof this._fs.watch === 'function') return this._fs.watch(p, cb); return { close() {} }; }
}

class FileSystemAutomation {
  /** @param {{fs:IFileSystem, sandbox, guard?, audit?}} cfg  guard(ctx)→{allow,reason} */
  constructor(cfg = {}) {
    this._fs = cfg.fs; this._sandbox = cfg.sandbox; this._guard = typeof cfg.guard === 'function' ? cfg.guard : null; this._audit = cfg.audit || null;
    assertImplements(this._fs, IFileSystem, 'file system');
    if (!this._sandbox) throw new Error('FileSystemAutomation requires a sandbox');
  }

  // jail (path-jail) + gate (permission+governance) before any op.
  async _gate(op, p, risk, opts = {}) {
    const resolved = this._sandbox.resolve(p, { authorized: !!opts.authorized });
    if (this._guard) { const g = await this._guard({ op, permission: 'desktop:file', risk, path: resolved }); if (g && g.allow === false) { this._log(op, resolved, 'denied'); throw new Error('file op denied: ' + (g.reason || risk)); } }
    return resolved;
  }
  _log(op, target, status, meta) { if (this._audit && this._audit.append) try { this._audit.append({ actor: 'desktop', action: 'desktop:file:' + op, target, status, meta }); } catch (_) {} }

  async read(p, opts) { const r = await this._gate('read', p, 'low', opts); const data = await this._fs.read(r); this._log('read', r, 'ok'); return { ok: true, path: r, content: data }; }
  async write(p, data, opts) { const r = await this._gate('write', p, 'high', opts); this._sandbox.checkLimits({ bytes: Buffer.byteLength(String(data)) }); await this._fs.write(r, data); this._log('write', r, 'ok', { bytes: Buffer.byteLength(String(data)) }); return { ok: true, path: r }; }
  async copy(src, dst, opts) { const a = await this._gate('copy', src, 'medium', opts); const b = await this._gate('copy', dst, 'high', opts); await this._fs.copy(a, b); this._log('copy', b, 'ok'); return { ok: true, from: a, to: b }; }
  async move(src, dst, opts) { const a = await this._gate('move', src, 'high', opts); const b = await this._gate('move', dst, 'high', opts); await this._fs.move(a, b); this._log('move', b, 'ok'); return { ok: true, from: a, to: b }; }
  async delete(p, opts) { const r = await this._gate('delete', p, 'high', opts); await this._fs.delete(r); this._log('delete', r, 'ok'); return { ok: true, path: r }; }
  async list(dir, opts) { const r = await this._gate('list', dir, 'low', opts); const items = await this._fs.list(r); this._log('list', r, 'ok'); return { ok: true, path: r, items }; }
  async mkdir(dir, opts) { const r = await this._gate('mkdir', dir, 'medium', opts); await this._fs.mkdir(r); this._log('mkdir', r, 'ok'); return { ok: true, path: r }; }
  async search(dir, pattern, opts) { const r = await this._gate('search', dir, 'low', opts); const limits = this._sandbox.limits(); const results = await this._fs.search(r, pattern, { maxDepth: limits.maxDepth, maxResults: limits.maxFiles }); this._log('search', r, 'ok', { hits: results.length }); return { ok: true, results }; }
  async watch(p, cb, opts) { const r = await this._gate('watch', p, 'low', opts); const handle = this._fs.watch(r, cb); this._log('watch', r, 'ok'); return handle; }
  async exists(p, opts) { const r = await this._gate('exists', p, 'low', opts); return { ok: true, exists: await this._fs.exists(r) }; }
}

module.exports = { NodeFileSystem, FileSystemAutomation };
