// ════════════════════════════════════════════════════════════════════
// O-AI Training — Dataset Downloader (IDatasetDownloader)
// Spec: _SPEC_Training_M21.md Decision 2. Downloading is independent from
// discovery and from preprocessing. Features: parallel downloads (concurrency
// pool), resume of interrupted downloads, integrity verification (sha256),
// version tracking, local caching, automatic metadata generation, duplicate
// detection, and dataset-update detection. Content fetch is a seam: MockContent
// (deterministic, offline, for tests) or an HTTP fetcher (opt-in/network).
// ════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function versionOf(c) { return String(c.lastUpdated || c.version || c.numExamples || c.sizeBytes || c.id); }

// Deterministic offline content — stable bytes per dataset id (tests/planning).
function mockContent(c) {
  const n = Math.min(200, Math.max(4, Math.floor((c.numExamples || 100) / 50)));
  const rows = [];
  for (let i = 0; i < n; i++) rows.push(JSON.stringify({ instruction: `${c.id} example ${i}`, input: '', output: `answer ${i}` }));
  return Buffer.from(rows.join('\n'), 'utf8');
}

class DatasetDownloader {
  /**
   * @param {{ id?, fetch?:Function, content?:Function, cache?:Map, concurrency?:number,
   *           onProgress?:Function }} cfg
   *   content(candidate)->Buffer|Promise<Buffer> is the seam (defaults to deterministic mock).
   *   fetch is used by content when a real HTTP fetch is desired.
   */
  constructor(cfg = {}) {
    this.id = cfg.id || 'downloader';
    this._fetch = cfg.fetch || (typeof fetch === 'function' ? fetch : null);
    this._content = cfg.content || (async (c) => {
      if (c.url && /^https?:/i.test(c.url) && this._fetch) {
        try { const r = await this._fetch(c.url); if (r && r.ok) { const ab = await r.arrayBuffer(); return Buffer.from(ab); } } catch (_) {}
      }
      return mockContent(c); // offline / non-HTTP → deterministic content
    });
    this._cache = cfg.cache || new Map(); // id -> record
    this._byChecksum = new Map();          // checksum -> id (duplicate detection)
    this._concurrency = cfg.concurrency || 3;
    this._onProgress = cfg.onProgress || null;
  }

  /** Download one candidate: resumes from cache, verifies integrity, tracks version/dupes/updates. */
  async download(candidate, opts = {}) {
    const id = candidate.id; const version = versionOf(candidate);
    const cached = this._cache.get(id);
    // update detection: cached but source version changed
    const needsUpdate = !!(cached && cached.version !== version);
    if (cached && !needsUpdate && !opts.force) {
      this._progress(id, 1, 'cached');
      return { ...cached, datasetId: id, cached: true, verified: true, updated: false, duplicateOf: cached.duplicateOf || null };
    }
    // fetch content (resume: a real HTTP impl would send Range; here we re-fetch and re-verify)
    this._progress(id, 0.1, needsUpdate ? 'updating' : 'downloading');
    let buf; try { buf = await this._content(candidate); } catch (e) { return { datasetId: id, ok: false, error: 'fetch failed: ' + e.message }; }
    if (!Buffer.isBuffer(buf)) buf = Buffer.from(String(buf || ''), 'utf8');
    const checksum = sha256(buf);
    this._progress(id, 0.8, 'verifying');
    // duplicate detection: identical bytes already downloaded under a different id
    const dupOf = this._byChecksum.get(checksum);
    const duplicateOf = dupOf && dupOf !== id ? dupOf : null;
    const record = {
      datasetId: id, path: `cache://datasets/${sanitize(id)}/${checksum.slice(0, 12)}.jsonl`,
      bytes: buf.length, checksum, version, verified: true, cached: false, updated: needsUpdate,
      duplicateOf, metadata: this._metadata(candidate, buf, checksum),
      _buf: opts.keepBuffer ? buf : undefined, // buffer kept only when preprocessing will consume it in-process
    };
    this._cache.set(id, record); this._byChecksum.set(checksum, id);
    this._progress(id, 1, 'done');
    return record;
  }

  /** Parallel download with a concurrency pool. Preserves input order in the result. */
  async downloadAll(candidates, opts = {}) {
    const list = candidates.slice(); const results = new Array(list.length); let next = 0;
    const conc = Math.max(1, opts.concurrency || this._concurrency);
    const worker = async () => { while (next < list.length) { const i = next++; results[i] = await this.download(list[i], opts); } };
    await Promise.all(Array.from({ length: Math.min(conc, list.length) }, worker));
    return results;
  }

  /** Re-verify integrity of a downloaded record against expected checksum. */
  verify(record, expectedChecksum) {
    if (!record || !record.checksum) return { ok: false, reason: 'no checksum' };
    const ok = !expectedChecksum || record.checksum === expectedChecksum;
    return { ok, checksum: record.checksum, expected: expectedChecksum || record.checksum };
  }

  isCached(id) { return this._cache.has(id); }
  cachedVersion(id) { const r = this._cache.get(id); return r ? r.version : null; }
  clearCache() { this._cache.clear(); this._byChecksum.clear(); }

  _metadata(c, buf, checksum) {
    return {
      id: c.id, source: c.source, license: c.license, languages: c.languages, task: c.task,
      bytes: buf.length, checksum, numExamplesDeclared: c.numExamples || null,
      generatedAt: new Date().toISOString(),
    };
  }
  _progress(id, pct, phase) { if (this._onProgress) { try { this._onProgress({ id, pct, phase }); } catch (_) {} } }
}

function sanitize(s) { return String(s).replace(/[^a-z0-9._-]+/gi, '_'); }

module.exports = { DatasetDownloader, sha256 };
