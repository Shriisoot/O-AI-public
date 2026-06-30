// ════════════════════════════════════════════════════════════════════
// O-AI Voice — Speech Recognition (STT manager + transcript normalizer)
// Spec: Volume 11 Ch3 (streaming, multi-language, punctuation restoration,
// timestamps, confidence → normalized structured transcripts). Provider-based:
// the renderer's Whisper/vosk backs DelegatingSTTProvider; MockSTTProvider for
// tests. The normalization logic lives here, in testable core (GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { ISTTProvider, assertImplements } = require('./interfaces');

// Restore basic punctuation/capitalization + attach confidence (Ch3).
const TranscriptNormalizer = {
  normalize(raw = {}) {
    let text = String(raw.text || '').trim().replace(/\s+/g, ' ');
    if (text) {
      text = text[0].toUpperCase() + text.slice(1);
      if (!raw.partial && !/[.!?]$/.test(text)) text += '.';
    }
    return {
      text,
      words: Array.isArray(raw.words) ? raw.words.map(w => ({ w: w.w || w.word || '', start: w.start || 0, end: w.end || 0, confidence: w.confidence != null ? w.confidence : (raw.confidence || 0) })) : [],
      lang: raw.lang || 'en',
      confidence: raw.confidence != null ? raw.confidence : 0,
      partial: !!raw.partial,
    };
  },
};

// Delegates to an injected transcribe fn (the renderer's real engine).
class DelegatingSTTProvider {
  constructor(opts = {}) { this.id = opts.id || 'delegating'; this._fn = opts.transcribe; if (typeof this._fn !== 'function') throw new Error('DelegatingSTTProvider requires a transcribe(audio,opts) fn'); }
  async transcribe(audio, opts) { return this._fn(audio, opts); }
}

// Deterministic mock for tests/offline.
class MockSTTProvider {
  constructor(opts = {}) { this.id = opts.id || 'mock'; this._text = opts.text || ''; this._words = opts.words || null; this._lang = opts.lang || 'en'; }
  async transcribe(audio, opts = {}) { return { text: opts.text || this._text, words: this._words, lang: this._lang, confidence: 0.92, partial: !!opts.partial }; }
}

class STTManager {
  constructor(cfg = {}) { this._providers = new Map(); this._active = null; for (const p of cfg.providers || []) this.register(p); if (cfg.activeId) this.setActive(cfg.activeId); }
  register(p) { assertImplements(p, ISTTProvider, 'stt provider'); this._providers.set(p.id, p); if (!this._active) this._active = p.id; return this; }
  setActive(id) { if (!this._providers.has(id)) throw new Error('unknown stt provider: ' + id); this._active = id; return this; }
  get active() { return this._active; }
  list() { return [...this._providers.keys()]; }

  /** Transcribe → normalized structured transcript. */
  async transcribe(audio, opts = {}) {
    const p = this._providers.get(opts.provider || this._active);
    if (!p) throw new Error('no stt provider registered');
    const raw = await p.transcribe(audio, opts);
    return Object.assign({ provider: p.id }, TranscriptNormalizer.normalize(raw));
  }
}

module.exports = { STTManager, TranscriptNormalizer, DelegatingSTTProvider, MockSTTProvider };
