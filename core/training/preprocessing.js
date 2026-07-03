// ════════════════════════════════════════════════════════════════════
// O-AI Training — Preprocessing: Validator + Cleaner + Normalizer + Augmentor
// Spec: _SPEC_Training_M21.md §4. Pure record/metadata logic (unit-tested with
// fixtures — never production data). Preprocessing is independent from download
// and from training. Validation is governance-checked (M14) for license/toxicity/
// bias BEFORE any dataset is used. Augmentation generates synthetic/paraphrase/
// CoT/self-instruct only where legally permissible, via the M17 model seam.
// ════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');
const { IDatasetValidator, IDatasetCleaner, IDatasetNormalizer, IDatasetAugmentor, assertImplements } = require('./interfaces');

// ── Validator ───────────────────────────────────────────────────────
const NON_COMMERCIAL = /nc\b|non-?commercial/i;
const RESTRICTIVE = /gpl|agpl|proprietary|research-only|other|unknown/i;
const DEFAULT_TOXIC = [/\bkill yourself\b/i, /\bslur\b/i, /\bexploit children\b/i]; // seam: real classifier injectable
const BIAS_HINTS = [/all (?:women|men|muslims|jews|blacks|whites) are\b/i, /\b(inferior|superior) race\b/i];

class DatasetValidator {
  /** @param {{governance?, toxicityPatterns?, allowNonCommercial?, allowedLanguages?}} cfg */
  constructor(cfg = {}) {
    this._gov = cfg.governance || null; // { evaluate|gate } — M14
    this._toxic = cfg.toxicityPatterns || DEFAULT_TOXIC;
    this._allowNC = !!cfg.allowNonCommercial;
    this._langs = cfg.allowedLanguages || null;
  }
  /** Validate a candidate (+ optional sample records) → gates + flags + scores. */
  validate(candidate, sample = []) {
    const flags = [];
    const lic = String(candidate.license || 'unknown').toLowerCase();
    if (RESTRICTIVE.test(lic)) flags.push({ type: 'license', severity: lic === 'unknown' ? 'high' : 'medium', detail: `restrictive/unclear license: ${lic}` });
    if (NON_COMMERCIAL.test(lic) && !this._allowNC) flags.push({ type: 'license', severity: 'high', detail: 'non-commercial license — blocked for general training' });
    if (this._langs && (candidate.languages || []).length && !(candidate.languages).some(l => this._langs.includes(String(l).slice(0, 2)))) flags.push({ type: 'language', severity: 'low', detail: 'no requested language declared' });
    if (!candidate.numExamples && !sample.length) flags.push({ type: 'usefulness', severity: 'low', detail: 'size unknown' });
    // record-level toxicity/bias scan on the sample (seam-based)
    let toxic = 0, biased = 0, emptyRec = 0;
    for (const r of sample) {
      const text = recordText(r);
      if (!text.trim()) emptyRec++;
      if (this._toxic.some(rx => rx.test(text))) toxic++;
      if (BIAS_HINTS.some(rx => rx.test(text))) biased++;
    }
    if (toxic) flags.push({ type: 'toxicity', severity: 'high', detail: `${toxic} toxic sample record(s)` });
    if (biased) flags.push({ type: 'bias', severity: 'medium', detail: `${biased} biased sample record(s)` });
    // governance gate (M14) — advisory; recorded on the result
    let governance = { decision: 'allow' };
    if (this._gov && typeof this._gov.gate === 'function') { try { governance = this._gov.gate({ tool: 'training_dataset', permission: 'training:run', meta: { dataset: candidate.id, license: lic } }) || governance; } catch (_) {} }
    const blocking = flags.filter(f => f.severity === 'high');
    const ok = blocking.length === 0 && governance.decision !== 'deny';
    const scores = { license: RESTRICTIVE.test(lic) ? 0.3 : 0.9, safety: toxic ? 0.2 : 1, cleanliness: sample.length ? 1 - emptyRec / sample.length : 0.8 };
    return { datasetId: candidate.id, ok, flags, blocking, governance: governance.decision, scores };
  }
}

// ── Cleaner ─────────────────────────────────────────────────────────
class DatasetCleaner {
  constructor(cfg = {}) { this._minLen = cfg.minLength || 8; this._nearDup = cfg.nearDupThreshold != null ? cfg.nearDupThreshold : 0.85; this._shingle = cfg.shingle || 3; }
  /** Remove exact dupes, near-dupes, empty, spam, low-quality, bad-encoding records. */
  clean(records) {
    const removed = { duplicates: 0, nearDuplicates: 0, empty: 0, spam: 0, lowQuality: 0, encoding: 0 };
    const seen = new Set(); const shingleSets = []; const out = [];
    for (const r of records) {
      const text = recordText(r);
      if (!text.trim()) { removed.empty++; continue; }
      if (/�/.test(text)) { removed.encoding++; continue; } // replacement char ⇒ broken encoding
      if (text.trim().length < this._minLen) { removed.lowQuality++; continue; }
      if (isSpam(text)) { removed.spam++; continue; }
      const h = sha1(norm(text));
      if (seen.has(h)) { removed.duplicates++; continue; }
      const sh = shingles(norm(text), this._shingle);
      if (shingleSets.some(prev => jaccard(prev, sh) >= this._nearDup)) { removed.nearDuplicates++; continue; }
      seen.add(h); shingleSets.push(sh); out.push(r);
    }
    return { records: out, removed, kept: out.length, total: records.length };
  }
}

// ── Normalizer ──────────────────────────────────────────────────────
class DatasetNormalizer {
  /** Map heterogeneous shapes (alpaca / chat / qa / prompt-completion / text) → common rep. */
  normalize(records, opts = {}) {
    const out = []; let skipped = 0;
    for (const r of records) {
      const n = this._one(r);
      if (n && (n.output || n.instruction)) out.push({ ...n, meta: Object.assign({ source: opts.source || null }, n.meta || {}) });
      else skipped++;
    }
    return { records: out, skipped, count: out.length };
  }
  _one(r) {
    if (r == null) return null;
    if (typeof r === 'string') return { instruction: '', input: '', output: r };
    if (r.instruction != null || r.output != null) return { instruction: str(r.instruction), input: str(r.input), output: str(r.output || r.response || r.completion) };
    if (Array.isArray(r.messages)) { // chat format → last assistant turn is the target
      const msgs = r.messages; const user = [...msgs].reverse().find(m => m.role === 'user'); const asst = [...msgs].reverse().find(m => m.role === 'assistant'); const sys = msgs.find(m => m.role === 'system');
      return { instruction: str(user && user.content), input: str(sys && sys.content), output: str(asst && asst.content) };
    }
    if (r.question != null || r.answer != null) return { instruction: str(r.question), input: str(r.context), output: str(r.answer) };
    if (r.prompt != null || r.completion != null) return { instruction: str(r.prompt), input: '', output: str(r.completion) };
    if (r.text != null) return { instruction: '', input: '', output: str(r.text) };
    return null;
  }
}

// ── Augmentor ───────────────────────────────────────────────────────
class DatasetAugmentor {
  /** @param {{model?, allowSynthetic?}} cfg  model: { chat|generate } — M17 seam. */
  constructor(cfg = {}) { this._model = cfg.model || null; this._allow = cfg.allowSynthetic !== false; }
  /** Plan augmentation given intent + current data volume (license-aware, legally-permissible only). */
  plan(intent, records, opts = {}) {
    const licenses = opts.licenses || [];
    const permissible = this._allow && !licenses.some(l => /no-?deriv|nd\b/i.test(String(l)));
    const have = records.length; const target = opts.target || Math.max(have, 2000);
    const gap = Math.max(0, target - have);
    const types = [];
    if (permissible && gap > 0) {
      types.push({ type: 'paraphrase', count: Math.round(gap * 0.4), note: 'rephrase existing outputs for robustness' });
      if ((intent.taskTypes || []).includes('reasoning') || (intent.taskTypes || []).includes('code')) types.push({ type: 'cot', count: Math.round(gap * 0.3), note: 'add chain-of-thought traces' });
      types.push({ type: 'self-instruct', count: Math.round(gap * 0.3), note: 'model-generated instructions in-domain' });
    }
    return { permissible, have, target, gap, types, reason: permissible ? 'augmentation permitted' : 'blocked: license forbids derivatives or synthetic disabled' };
  }
  /** Execute a plan via the model seam. Returns synthetic records (empty if no model / not permissible). */
  async generate(plan, seed = [], opts = {}) {
    if (!plan || !plan.permissible || !this._model) return { records: [], generated: 0, note: !this._model ? 'no model seam configured' : plan.reason };
    const out = []; const model = this._model;
    for (const spec of plan.types) {
      for (let i = 0; i < Math.min(spec.count, opts.cap || 50); i++) {
        const base = seed[i % Math.max(1, seed.length)] || { instruction: 'Explain a concept.', output: '' };
        const prompt = spec.type === 'paraphrase' ? `Paraphrase the answer, keep meaning:\n${base.output}`
          : spec.type === 'cot' ? `Add step-by-step reasoning then the answer for:\n${base.instruction}`
          : `Write a new in-domain instruction and its answer (JSON {instruction,output}).`;
        let text = '';
        try { const r = await (model.chat ? model.chat([{ role: 'user', content: prompt }]) : model.generate(prompt)); text = (r && (r.content || r.text)) || String(r || ''); } catch (_) { text = ''; }
        if (text) out.push({ instruction: base.instruction, input: '', output: text, meta: { synthetic: true, kind: spec.type } });
      }
    }
    return { records: out, generated: out.length };
  }
}

// ── shared helpers ──────────────────────────────────────────────────
function recordText(r) { if (r == null) return ''; if (typeof r === 'string') return r; if (Array.isArray(r.messages)) return r.messages.map(m => str(m.content)).join(' '); return [r.instruction, r.input, r.output, r.response, r.completion, r.question, r.answer, r.prompt, r.text].map(str).join(' ').trim(); }
function str(v) { return v == null ? '' : String(v); }
function norm(t) { return String(t).toLowerCase().replace(/\s+/g, ' ').trim(); }
function sha1(s) { return crypto.createHash('sha1').update(s).digest('hex'); }
function shingles(t, k) { const words = t.split(' '); const set = new Set(); for (let i = 0; i + k <= words.length; i++) set.add(words.slice(i, i + k).join(' ')); if (!set.size) set.add(t); return set; }
function jaccard(a, b) { let inter = 0; const small = a.size < b.size ? a : b, big = a.size < b.size ? b : a; small.forEach(x => { if (big.has(x)) inter++; }); const uni = a.size + b.size - inter; return uni ? inter / uni : 0; }
function isSpam(t) { if (/(.)\1{15,}/.test(t)) return true; const urls = (t.match(/https?:\/\//g) || []).length; if (urls >= 5) return true; const words = t.split(/\s+/); const uniq = new Set(words.map(w => w.toLowerCase())); return words.length > 12 && uniq.size / words.length < 0.25; }

// contract self-checks (fail fast if a member is dropped)
assertImplements(DatasetValidator.prototype, IDatasetValidator, 'DatasetValidator');
assertImplements(DatasetCleaner.prototype, IDatasetCleaner, 'DatasetCleaner');
assertImplements(DatasetNormalizer.prototype, IDatasetNormalizer, 'DatasetNormalizer');
assertImplements(DatasetAugmentor.prototype, IDatasetAugmentor, 'DatasetAugmentor');

module.exports = { DatasetValidator, DatasetCleaner, DatasetNormalizer, DatasetAugmentor, recordText };
