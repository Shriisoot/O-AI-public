// ════════════════════════════════════════════════════════════════════
// O-AI Cloud Sync — Transports (ISyncTransport implementations)
// Spec: Volume 15 Ch2 (Object Storage), Ch6 (resumable transfer), Ch11. V1 ships
// LocalFolderTransport (the default — encrypt-to-a-folder you choose, zero
// servers/accounts, local-first) + MemoryTransport (tests). Future S3/WebDAV/HTTP
// implement the SAME interface and drop in with no engine change (GR7, OCP).
// Transports see ONLY encrypted, content-addressed blobs (zero-knowledge).
// ════════════════════════════════════════════════════════════════════
'use strict';

// key (e.g. "obj/<hash>", "manifest", "snapshots/<ts>") → safe flat filename.
function safeName(key) { return String(key).replace(/[^A-Za-z0-9._-]/g, '__'); }

// ── Default: a local folder (a Dropbox/OneDrive/network/USB path). Takes an
//    injected fs adapter so it is unit-testable with a fake filesystem. ──
class LocalFolderTransport {
  /** @param {{readText,writeText,exists,readdir,remove,mkdirp}} fsAdapter @param {{root:string}} opts */
  constructor(fsAdapter, opts = {}) {
    this.id = 'local-folder';
    this._fs = fsAdapter;
    this._root = opts.root || '';
    if (!this._fs) throw new Error('LocalFolderTransport requires an fs adapter');
  }
  _path(key) { return (this._root ? this._root.replace(/[\\/]+$/, '') + '/' : '') + safeName(key); }
  async put(key, blob) { if (this._fs.mkdirp) await this._fs.mkdirp(this._root); await this._fs.writeText(this._path(key), String(blob)); }
  async get(key) { return (await this._fs.exists(this._path(key))) ? this._fs.readText(this._path(key)) : null; }
  async has(key) { return this._fs.exists(this._path(key)); }
  async remove(key) { if (await this._fs.exists(this._path(key))) await this._fs.remove(this._path(key)); }
  async list(prefix) {
    let names = []; try { names = await this._fs.readdir(this._root); } catch (_) { return []; }
    const want = prefix ? safeName(prefix) : '';
    // map back the sanitized names; we only need the original keys we wrote, so
    // callers use known prefixes ("obj/", "snapshots/") — match on the sanitized form.
    return names.filter(n => !want || n.indexOf(want) === 0);
  }
}

// ── In-memory transport — used by tests and as a transient cache. ──
class MemoryTransport {
  constructor() { this.id = 'memory'; this._m = new Map(); }
  async put(key, blob) { this._m.set(key, String(blob)); }
  async get(key) { return this._m.has(key) ? this._m.get(key) : null; }
  async has(key) { return this._m.has(key); }
  async remove(key) { this._m.delete(key); }
  async list(prefix) { return [...this._m.keys()].filter(k => !prefix || k.indexOf(prefix) === 0); }
}

module.exports = { LocalFolderTransport, MemoryTransport, safeName };
