// ════════════════════════════════════════════════════════════════════
// O-AI Vision — Providers (image analysis + OCR)
// Spec: Volume 10 Ch3 (Image Analysis), Ch6 (OCR), Ch17 (local + remote). The
// zero-dep Heuristic providers are ALWAYS available (offline, privacy-first); the
// real-model providers are LAZY seams that degrade to heuristic on failure —
// identical to RAG's bge-small + lexical-fallback (M7). No hardcoded model (GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';

// ── Image analysis ──────────────────────────────────────────────────
// Offline default: structured facts derivable from the decoded descriptor.
class HeuristicVisionProvider {
  constructor() { this.id = 'heuristic'; this.kind = 'vision'; }
  async analyze(d, opts = {}) {
    const ar = d.aspect || 0;
    const isLikelyScreenshot = d.format === 'png' && d.sizeClass === 'large' && ar >= 1.2 && ar <= 2.4;
    return {
      provider: this.id,
      caption: (d.format || 'unknown').toUpperCase() + ' image ' + d.width + '×' + d.height,
      dimensions: { width: d.width, height: d.height }, aspect: ar, sizeClass: d.sizeClass,
      scene: d.sizeClass + ' ' + (d.format || 'unknown'),
      objects: [], // no detector offline
      isLikelyScreenshot,
      confidence: d.width && d.height ? 0.5 : 0.1,
    };
  }
}

// Real model seam: @xenova/transformers image-to-text / object-detection.
// Lazy-loaded; any failure throws so the manager falls back to heuristic.
class XenovaVisionProvider {
  constructor(opts = {}) { this.id = 'xenova'; this.kind = 'vision'; this._model = opts.model || 'Xenova/vit-gpt2-image-captioning'; this._pipe = null; }
  async _ensure() {
    if (this._pipe) return this._pipe;
    const { pipeline, RawImage } = require('@xenova/transformers'); // throws if unavailable
    this._RawImage = RawImage;
    this._pipe = await pipeline('image-to-text', this._model);
    return this._pipe;
  }
  async analyze(d) {
    const pipe = await this._ensure();
    const img = await this._RawImage.fromBlob(new Blob([d.buffer]));
    const out = await pipe(img);
    const caption = Array.isArray(out) ? (out[0] && out[0].generated_text) : (out && out.generated_text);
    return { provider: this.id, caption: caption || '', dimensions: { width: d.width, height: d.height }, objects: [], scene: 'model', confidence: 0.8 };
  }
}

// ── OCR ─────────────────────────────────────────────────────────────
// Light default — returns a normalized empty result (no engine active).
class HeuristicOcrProvider {
  constructor() { this.id = 'heuristic-ocr'; this.kind = 'ocr'; }
  async ocr(d, opts = {}) {
    return { provider: this.id, text: '', blocks: [], lang: opts.lang || 'eng', confidence: 0, note: 'no OCR engine active — install tesseract.js or register an IOcrProvider' };
  }
}

// Real OCR seam: tesseract.js (pluggable, NOT bundled in V1). Lazy; degrades.
class TesseractOcrProvider {
  constructor(opts = {}) { this.id = 'tesseract'; this.kind = 'ocr'; this._lang = opts.lang || 'eng'; }
  async ocr(d, opts = {}) {
    const Tesseract = require('tesseract.js'); // throws if not installed
    const { data } = await Tesseract.recognize(d.buffer, opts.lang || this._lang);
    return {
      provider: this.id, text: data.text || '', lang: opts.lang || this._lang,
      confidence: (data.confidence || 0) / 100,
      blocks: (data.words || []).map(w => ({ text: w.text, bbox: w.bbox, confidence: (w.confidence || 0) / 100 })),
    };
  }
}

module.exports = { HeuristicVisionProvider, XenovaVisionProvider, HeuristicOcrProvider, TesseractOcrProvider };
