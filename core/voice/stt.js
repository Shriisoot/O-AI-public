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

// ── Anti-hallucination speech gate (Hazel §2: "speech-vs-noise gating is the single most
// important correctness feature"). Whisper — especially the tiny models — invents text on
// silence/noise: bracketed non-speech tags, YouTube-caption artifacts ("thanks for watching"),
// a phrase looped many times, or one word echoed. This catches those AFTER decoding, a
// model-agnostic net needing no access to the decoder's internal probabilities. Everything is
// matched loosely / length-bounded so a real short command ("open notepad") is never dropped.
// Deliberately conservative: only phrases that are unambiguous YouTube-caption artifacts (never
// a real command to an assistant) plus the two canonical Whisper silence-hallucinations
// ("thank you", "bye bye"). Bare "okay" / "bye" / "the end" were removed on purpose — those ARE
// things a user says, and a FALSE drop ("user talks, nothing happens") is the worst failure mode.
const HALLUCINATION_PHRASES = [
  'thanks for watching', 'thank you for watching', 'thanks for listening', 'please subscribe',
  'like and subscribe', 'subscribe to my channel', 'see you next time', 'see you in the next video',
  "you're watching", 'bye bye', 'thank you', 'thank you.', 'thank you so much',
];
function _stripPunct(s) { return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim(); }
// 0 → every word unique; approaches 1 → highly repetitive (the classic Whisper hallucination).
function transcriptRepetitionRatio(text) {
  const words = _stripPunct(text).split(' ').filter(Boolean);
  if (words.length < 4) return 0;
  return 1 - (new Set(words).size / words.length);
}
const SpeechGate = {
  phrases: HALLUCINATION_PHRASES,
  // → { drop:true, reason } to discard silently, or { drop:false, text } to keep.
  check(text) {
    const t = String(text || '').trim();
    if (!t) return { drop: true, reason: 'empty' };
    // Bracketed non-speech tags Whisper emits on silence/noise/music: [BLANK_AUDIO], (silence), [MUSIC]…
    if (/^[\[(][a-z0-9 _'-]+[\])][.!?]*$/i.test(t)) return { drop: true, reason: 'nonspeech-tag' };
    const low = _stripPunct(t);
    if (!low) return { drop: true, reason: 'empty' };
    // Known caption-artifact phrases — but ONLY when they are essentially the whole utterance, so
    // "thanks for watching, now open notepad" (a real command) survives.
    if (low.length <= 24) {
      for (const p of HALLUCINATION_PHRASES) { if (low === _stripPunct(p)) return { drop: true, reason: 'artifact' }; }
    }
    const words = low.split(' ').filter(Boolean);
    // A single token repeated (e.g. "you you you you") — pure noise artifact.
    if (words.length >= 4 && new Set(words).size === 1) return { drop: true, reason: 'single-token-loop' };
    // A phrase looped many times — the classic hallucination signature.
    if (words.length >= 6 && transcriptRepetitionRatio(t) > 0.6) return { drop: true, reason: 'repetition' };
    return { drop: false, text: t };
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

module.exports = { STTManager, TranscriptNormalizer, DelegatingSTTProvider, MockSTTProvider, SpeechGate, transcriptRepetitionRatio };
