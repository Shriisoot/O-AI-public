// ════════════════════════════════════════════════════════════════════
// O-AI RAG — Knowledge Sources (IKnowledgeSource implementations)
// Spec: Volume 12 Ch3 (Data Ingestion), Ch8 (Knowledge Sources). Single
// responsibility: enumerate + read source documents. V1 = local files +
// workspace ONLY (opt-in). Future sources (web, browser, GitHub, cloud, DB,
// API) implement IKnowledgeSource and register — RAG core unchanged (GR7, OCP).
//
// All sources take an injected fs adapter:
//   { readText(path)→Promise<string>, stat(path)→Promise<{size}>,
//     readdir(dir)→Promise<Array<{name,path,isDir}>> }
// so they are unit-testable with a fake filesystem (no real I/O in tests).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IKnowledgeSource, assertImplements } = require('./interfaces');

const TEXT_EXT = /\.(txt|md|markdown|js|mjs|cjs|jsx|ts|tsx|py|rs|go|java|rb|php|c|h|cpp|cs|html|css|json|yaml|yml|sh|sql|xml)$/i;
const IGNORE_DIR = /^(node_modules|\.git|dist|build|out|\.next|coverage|__pycache__|\.venv|vendor)$/i;
const base = p => String(p || '').split(/[\\/]/).pop();

class LocalFileSource {
  constructor(fsAdapter) { this.id = 'local-file'; this.type = 'file'; this._fs = fsAdapter; }
  /** selector: string[] of file paths, or { paths:string[] }. Opt-in only. */
  async list(selector) {
    const paths = Array.isArray(selector) ? selector : (selector && selector.paths) || [];
    return paths.map(p => ({ docId: p, uri: p, title: base(p) }));
  }
  async read(docId) { return { docId, uri: docId, title: base(docId), content: await this._fs.readText(docId) }; }
}

class WorkspaceSource {
  constructor(fsAdapter, opts = {}) { this.id = 'workspace'; this.type = 'workspace'; this._fs = fsAdapter; this._root = opts.root || ''; this._maxFiles = opts.maxFiles || 500; this._maxDepth = opts.maxDepth || 6; }
  /**
   * selector: { folders:string[] } — the explicitly-chosen folders to index.
   * NEVER walks the whole workspace; only the opt-in folders the user selected.
   */
  async list(selector) {
    const folders = (selector && selector.folders) || [];
    const out = [];
    for (const f of folders) { await this._walk(f, 0, out); if (out.length >= this._maxFiles) break; }
    return out.slice(0, this._maxFiles).map(p => ({ docId: p, uri: p, title: base(p) }));
  }
  async _walk(dir, depth, out) {
    if (depth > this._maxDepth || out.length >= this._maxFiles) return;
    let entries; try { entries = await this._fs.readdir(dir); } catch (_) { return; }
    for (const e of entries) {
      if (e.isDir) { if (!IGNORE_DIR.test(e.name)) await this._walk(e.path, depth + 1, out); }
      else if (TEXT_EXT.test(e.name)) out.push(e.path);
      if (out.length >= this._maxFiles) return;
    }
  }
  async read(docId) { return { docId, uri: docId, title: base(docId), content: await this._fs.readText(docId) }; }
}

// Registry so the RAG service resolves sources by id without hardcoding them.
class SourceRegistry {
  constructor() { this._sources = new Map(); }
  register(src) { assertImplements(src, IKnowledgeSource, 'knowledge source'); this._sources.set(src.id, src); return this; }
  get(id) { return this._sources.get(id) || null; }
  has(id) { return this._sources.has(id); }
  /** Remove a source (used for plugin hot-disable, M9). No-op if absent. */
  unregister(id) { return this._sources.delete(id); }
  list() { return [...this._sources.values()].map(s => ({ id: s.id, type: s.type })); }
}

module.exports = { LocalFileSource, WorkspaceSource, SourceRegistry, TEXT_EXT };
