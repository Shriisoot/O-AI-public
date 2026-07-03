// ════════════════════════════════════════════════════════════════════
// O-AI Training — Dataset Discovery Providers (IDatasetProvider) + registry
// Spec: _SPEC_Training_M21.md Decision 2. Discovery is provider-based and fully
// interchangeable: MockDatasetProvider (deterministic, tests/offline planning),
// HuggingFaceProvider (production, opt-in/network), LocalDatasetProvider
// (user-supplied). The pipeline is NEVER coupled to a source — future providers
// (Kaggle/GitHub/arXiv/CommonCrawl/…) register behind the same interface without
// touching business logic. Discovery is kept independent from downloading.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IDatasetProvider, assertImplements } = require('./interfaces');

// Common candidate shape every provider must emit (so ranking/validation are source-agnostic).
function candidate(src, o) {
  return {
    id: o.id, source: src, name: o.name || o.id, description: o.description || '',
    task: o.task || null, languages: o.languages || [], license: o.license || 'unknown',
    sizeBytes: +o.sizeBytes || 0, numExamples: +o.numExamples || 0, modality: o.modality || 'text',
    lastUpdated: o.lastUpdated || null, downloads: +o.downloads || 0, likes: +o.likes || 0,
    url: o.url || null, files: o.files || [], quality: o.quality || {},
  };
}

// ── MockDatasetProvider — deterministic candidates for tests + offline planning ──
class MockDatasetProvider {
  constructor(cfg = {}) { this.id = cfg.id || 'mock'; this._catalog = cfg.catalog || null; }
  describe() { return { id: this.id, name: 'Mock Dataset Provider', online: false, note: 'deterministic — testing/offline planning only' }; }
  async search(intent) {
    if (this._catalog) return this._catalog.map(c => candidate(this.id, c));
    // Synthesize one plausible candidate per capability domain — stable + offline.
    const domains = Array.from(new Set((intent.capabilities || []).map(c => c.domain)));
    const out = [];
    for (const d of domains.length ? domains : ['general']) {
      for (let i = 1; i <= 2; i++) {
        out.push(candidate(this.id, {
          id: `mock/${d}-set-${i}`, name: `${cap(d)} Dataset ${i}`,
          description: `Instruction/response pairs for ${d} tasks (mock).`,
          task: d === 'programming' ? 'text-generation' : 'question-answering',
          languages: intent.languages || ['en'], license: i === 1 ? 'apache-2.0' : 'mit',
          sizeBytes: 5_000_000 * i, numExamples: 8000 * i, modality: 'text',
          lastUpdated: '2026-01-0' + i + 'T00:00:00Z', downloads: 12000 / i, likes: 300 / i,
          url: `mock://${d}-set-${i}`, files: [`${d}-set-${i}.jsonl`],
          quality: { documented: true, hasSplits: true },
        }));
      }
    }
    return out;
  }
}

// ── HuggingFaceProvider — real discovery via the HF datasets API (opt-in) ──
// `fetchImpl` is a seam (default: global fetch on Node 18+). Never bundles keys;
// public search needs none. Gracefully returns [] if network/fetch is unavailable.
class HuggingFaceProvider {
  constructor(cfg = {}) {
    this.id = cfg.id || 'huggingface';
    this._fetch = cfg.fetch || (typeof fetch === 'function' ? fetch : null);
    this._base = cfg.baseUrl || 'https://huggingface.co';
    this._limit = cfg.limit || 20;
  }
  describe() { return { id: this.id, name: 'Hugging Face Datasets', online: true, base: this._base }; }
  async search(intent) {
    if (!this._fetch) return []; // no network runtime → honest empty, planning falls back to other providers
    const q = encodeURIComponent((intent.domains || []).concat(intent.taskTypes || []).slice(0, 3).join(' ') || intent.prompt || '');
    const url = `${this._base}/api/datasets?search=${q}&limit=${this._limit}&full=true&sort=downloads`;
    let list;
    try { const r = await this._fetch(url); if (!r || !r.ok) return []; list = await r.json(); }
    catch (_) { return []; }
    if (!Array.isArray(list)) return [];
    return list.map(d => candidate(this.id, {
      id: d.id || d._id, name: d.id, description: (d.cardData && d.cardData.pretty_name) || (d.description || ''),
      task: firstTag(d, 'task_categories:') || firstTag(d, 'task_ids:'),
      languages: allTags(d, 'language:'), license: firstTag(d, 'license:') || 'unknown',
      sizeBytes: sizeFromTag(d), numExamples: 0, modality: firstTag(d, 'modality:') || 'text',
      lastUpdated: d.lastModified || null, downloads: d.downloads || 0, likes: d.likes || 0,
      url: `${this._base}/datasets/${d.id}`, files: [],
      quality: { documented: !!d.cardData, gated: !!d.gated, tags: d.tags || [] },
    }));
  }
  async describeDataset(id) {
    if (!this._fetch) return null;
    try { const r = await this._fetch(`${this._base}/api/datasets/${id}`); return r && r.ok ? await r.json() : null; } catch (_) { return null; }
  }
}

// ── LocalDatasetProvider — user-supplied datasets already on disk ──
class LocalDatasetProvider {
  constructor(cfg = {}) { this.id = cfg.id || 'local'; this._entries = cfg.datasets || []; } // [{id,path,task,license,numExamples,...}]
  describe() { return { id: this.id, name: 'Local / User-Supplied Datasets', online: false }; }
  register(entry) { this._entries.push(entry); return this; }
  async search(intent) {
    return this._entries.map(e => candidate(this.id, {
      id: e.id || e.path, name: e.name || e.id || e.path, description: e.description || 'User-supplied dataset',
      task: e.task || null, languages: e.languages || (intent && intent.languages) || ['en'], license: e.license || 'user-owned',
      sizeBytes: e.sizeBytes || 0, numExamples: e.numExamples || 0, modality: e.modality || 'text',
      lastUpdated: e.lastUpdated || null, downloads: 0, likes: 0, url: e.path, files: e.files || [e.path],
      quality: { userSupplied: true },
    }));
  }
}

// ── Registry — aggregate enabled providers; advanced filtering; source-agnostic ──
class DatasetProviderRegistry {
  constructor() { this._providers = new Map(); }
  register(p) { assertImplements(p, IDatasetProvider, 'dataset provider'); this._providers.set(p.id, p); return this; }
  get(id) { return this._providers.get(id); }
  list() { return Array.from(this._providers.keys()); }

  /** Discover across providers, then apply advanced filters. `sources` limits which providers run. */
  async discover(intent, opts = {}) {
    const ids = opts.sources && opts.sources.length ? opts.sources : this.list();
    const batches = await Promise.all(ids.map(async id => {
      const p = this._providers.get(id); if (!p) return [];
      try { return await p.search(intent) || []; } catch (_) { return []; }
    }));
    let all = batches.flat();
    // de-duplicate identical dataset ids across providers (prefer higher downloads)
    const byId = new Map();
    for (const c of all) { const prev = byId.get(c.id); if (!prev || c.downloads > prev.downloads) byId.set(c.id, c); }
    all = Array.from(byId.values());
    return this.filter(all, opts.filters || {});
  }

  /** Advanced filtering: task/language/license/size/modality/updated/popularity/downloads/quality. */
  filter(candidates, f = {}) {
    return candidates.filter(c => {
      if (f.task && c.task && !String(c.task).includes(f.task)) return false;
      if (f.language && !(c.languages || []).some(l => String(l).startsWith(f.language))) return false;
      if (f.licenses && f.licenses.length && !f.licenses.includes(c.license)) return false;
      if (f.excludeLicenses && f.excludeLicenses.includes(c.license)) return false;
      if (f.maxSizeBytes && c.sizeBytes && c.sizeBytes > f.maxSizeBytes) return false;
      if (f.minExamples && c.numExamples && c.numExamples < f.minExamples) return false;
      if (f.modality && c.modality !== f.modality) return false;
      if (f.updatedAfter && c.lastUpdated && new Date(c.lastUpdated) < new Date(f.updatedAfter)) return false;
      if (f.minDownloads && c.downloads < f.minDownloads) return false;
      if (f.minLikes && c.likes < f.minLikes) return false;
      return true;
    });
  }
}

function cap(s) { return String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1); }
function firstTag(d, prefix) { const t = (d.tags || []).find(x => String(x).startsWith(prefix)); return t ? t.slice(prefix.length) : null; }
function allTags(d, prefix) { return (d.tags || []).filter(x => String(x).startsWith(prefix)).map(x => x.slice(prefix.length)); }
function sizeFromTag(d) { const t = firstTag(d, 'size_categories:'); if (!t) return 0; const m = String(t).match(/(\d+)([KMB])/i); if (!m) return 0; const mult = { K: 1e3, M: 1e6, B: 1e9 }[m[2].toUpperCase()] || 1; return (+m[1]) * mult * 100; }

module.exports = { DatasetProviderRegistry, MockDatasetProvider, HuggingFaceProvider, LocalDatasetProvider, candidate };
