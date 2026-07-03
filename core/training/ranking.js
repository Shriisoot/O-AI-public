// ════════════════════════════════════════════════════════════════════
// O-AI Training — DatasetRanker
// Spec: _SPEC_Training_M21.md §4. Deterministic, CONFIGURABLE weighted scoring
// over dataset metadata: quality, coverage (vs requested domains/tasks),
// freshness, trust (community popularity), license compatibility, training
// usefulness → an overall score. Then recommends the best dataset COMBINATION
// (greedy capability coverage), not a single dataset. No source coupling.
// ════════════════════════════════════════════════════════════════════
'use strict';

const DEFAULT_WEIGHTS = { quality: 0.2, coverage: 0.25, freshness: 0.1, trust: 0.15, license: 0.15, training: 0.15 };
// License → compatibility score (configurable). Permissive high; non-commercial flagged lower.
const DEFAULT_LICENSE = {
  'apache-2.0': 1, 'mit': 1, 'bsd': 1, 'bsd-3-clause': 1, 'cc0-1.0': 1, 'cc-by-4.0': 0.9, 'cc-by-sa-4.0': 0.8,
  'openrail': 0.85, 'user-owned': 1, 'cc-by-nc-4.0': 0.4, 'cc-by-nc': 0.4, 'gpl-3.0': 0.6, 'unknown': 0.3, 'other': 0.3,
};

class DatasetRanker {
  constructor(cfg = {}) {
    this._w = Object.assign({}, DEFAULT_WEIGHTS, cfg.weights || {});
    this._license = Object.assign({}, DEFAULT_LICENSE, cfg.licenseScores || {});
    this._now = cfg.now ? new Date(cfg.now) : new Date('2026-07-03T00:00:00Z');
  }

  /** Score + sort candidates for an intent. Returns [{ ...candidate, scores, rank }]. */
  rank(candidates, intent) {
    const domainKeys = keywordSet(intent);
    const scored = candidates.map(c => {
      const scores = {
        quality: this._quality(c),
        coverage: this._coverage(c, domainKeys),
        freshness: this._freshness(c),
        trust: this._trust(c),
        license: this._license[String(c.license).toLowerCase()] != null ? this._license[String(c.license).toLowerCase()] : 0.3,
        training: this._training(c),
      };
      scores.overall = round(Object.keys(this._w).reduce((s, k) => s + (scores[k] || 0) * this._w[k], 0));
      return { ...c, scores };
    });
    scored.sort((a, b) => b.scores.overall - a.scores.overall);
    scored.forEach((c, i) => { c.rank = i + 1; });
    return scored;
  }

  /** Recommend the best COMBINATION: greedily add datasets that cover uncovered capabilities. */
  recommendCombination(ranked, intent, opts = {}) {
    const maxN = opts.maxDatasets || 4;
    const needed = new Set((intent.capabilities || []).map(c => c.domain)); // cover every domain
    if (needed.size === 0) needed.add('general');
    const chosen = []; const covered = new Set();
    // 1) greedy: highest-scoring dataset that covers a still-uncovered domain
    for (const c of ranked) {
      if (chosen.length >= maxN) break;
      const doms = datasetDomains(c);
      const adds = doms.filter(d => needed.has(d) && !covered.has(d));
      if (adds.length) { chosen.push(c); adds.forEach(d => covered.add(d)); }
    }
    // 2) backfill with the best remaining until we hit a sensible floor (>=2 or all)
    for (const c of ranked) {
      if (chosen.length >= Math.min(maxN, Math.max(2, needed.size))) break;
      if (!chosen.includes(c)) chosen.push(c);
    }
    const coveragePct = needed.size ? round(covered.size / needed.size) : 1;
    return {
      datasets: chosen,
      coveredDomains: Array.from(covered), missingDomains: Array.from(needed).filter(d => !covered.has(d)),
      coveragePct, rationale: `Selected ${chosen.length} dataset(s) covering ${covered.size}/${needed.size} capability domains.`,
    };
  }

  _quality(c) { const q = c.quality || {}; let s = 0.4; if (q.documented) s += 0.25; if (q.hasSplits) s += 0.15; if (q.userSupplied) s += 0.2; if (q.gated) s -= 0.1; return clamp(s); }
  _coverage(c, keys) { const hay = (String(c.task) + ' ' + c.name + ' ' + c.description + ' ' + (c.quality && c.quality.tags || []).join(' ')).toLowerCase(); if (!keys.size) return 0.5; let hit = 0; keys.forEach(k => { if (hay.includes(k)) hit++; }); return clamp(hit / keys.size); }
  _freshness(c) { if (!c.lastUpdated) return 0.4; const days = (this._now - new Date(c.lastUpdated)) / 86400000; if (isNaN(days)) return 0.4; return clamp(1 - days / 1095); } // ~3yr horizon
  _trust(c) { return clamp((Math.log10((c.downloads || 0) + 1) / 6) * 0.7 + (Math.log10((c.likes || 0) + 1) / 4) * 0.3); }
  _training(c) { let s = 0.3; if (c.numExamples >= 1000) s += 0.3; if (c.numExamples >= 50000) s += 0.2; if ((c.languages || []).length) s += 0.1; if (c.modality === 'text') s += 0.1; return clamp(s); }
}

function keywordSet(intent) {
  const s = new Set();
  (intent.domains || []).forEach(d => s.add(String(d).toLowerCase()));
  (intent.taskTypes || []).forEach(t => s.add(String(t).toLowerCase()));
  (intent.capabilities || []).forEach(c => { s.add(String(c.domain).toLowerCase()); String(c.name).toLowerCase().split(/\s+/).forEach(w => w.length > 3 && s.add(w)); });
  return s;
}
// Infer which capability domains a dataset serves (for combination coverage).
function datasetDomains(c) {
  const hay = (String(c.task) + ' ' + c.name + ' ' + c.description + ' ' + (c.id || '')).toLowerCase();
  const out = [];
  if (/code|program|python|text-generation|software/.test(hay)) out.push('programming');
  if (/secur|threat|log|vuln|malware|network/.test(hay)) out.push('security');
  if (/math|reason|logic/.test(hay)) out.push('general');
  if (/instruct|chat|qa|question|general|conversation/.test(hay)) out.push('general');
  return out.length ? Array.from(new Set(out)) : ['general'];
}
function clamp(n) { return Math.max(0, Math.min(1, round(n))); }
function round(n) { return Math.round((+n || 0) * 1000) / 1000; }

module.exports = { DatasetRanker, DEFAULT_WEIGHTS, datasetDomains };
