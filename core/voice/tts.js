// ════════════════════════════════════════════════════════════════════
// O-AI Voice — Text-to-Speech (model-agnostic, Ch4)
// Spec: Volume 11 Ch4 (natural voices, adjustable speed, multi-language,
// streaming, interruptible; "audio generation is model-agnostic"). The default
// UtterancePlanner produces a prosody-segmented utterance the renderer plays;
// DelegatingTTSProvider wraps the renderer's real neural TTS. DIP (GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { ITTSProvider, assertImplements } = require('./interfaces');

let _uid = 0;
function utteranceId() { _uid = (_uid + 1) % 1e9; return 'utt-' + Date.now().toString(36) + '-' + _uid.toString(36); }
function splitSentences(text) { return String(text || '').match(/[^.!?]+[.!?]*/g) || (text ? [String(text)] : []); }

// Default model-agnostic provider: plan an utterance the renderer can speak.
class UtterancePlanner {
  constructor() { this.id = 'planner'; }
  async synthesize(text, opts = {}) {
    const segments = splitSentences(text).map((s, i) => ({ index: i, text: s.trim(), spoken: false }));
    return { id: utteranceId(), text: String(text || ''), segments, voice: opts.voice || 'default', speed: opts.speed != null ? opts.speed : 1, lang: opts.lang || 'en', interruptible: opts.interruptible !== false };
  }
}

// Delegates to an injected synthesize fn (the renderer's real TTS).
class DelegatingTTSProvider {
  constructor(opts = {}) { this.id = opts.id || 'delegating'; this._fn = opts.synthesize; if (typeof this._fn !== 'function') throw new Error('DelegatingTTSProvider requires a synthesize(text,opts) fn'); }
  async synthesize(text, opts) { const r = await this._fn(text, opts); return Object.assign({ id: utteranceId(), text, segments: [], voice: 'default', speed: 1, lang: 'en' }, r); }
}

// Kokoro neural TTS (offline, natural, CPU-friendly). `synth(text,{voice})` →
// { wav:<base64>, sampleRate } is the seam (main runs kokoro-js / transformers.js).
const KOKORO_VOICES = ['af_heart', 'af_bella', 'af_nicole', 'af_sarah', 'af_sky', 'am_adam', 'am_michael', 'am_onyx', 'bf_emma', 'bf_isabella', 'bm_george', 'bm_lewis'];
class KokoroTTSProvider {
  constructor(opts = {}) {
    this.id = opts.id || 'kokoro'; this._synth = opts.synth; this._defaultVoice = opts.voice || 'af_heart';
    if (typeof this._synth !== 'function') throw new Error('KokoroTTSProvider requires a synth(text,opts) fn');
  }
  voices() { return KOKORO_VOICES.slice(); }
  async synthesize(text, opts = {}) {
    const voice = KOKORO_VOICES.includes(opts.voice) ? opts.voice : this._defaultVoice;
    const r = await this._synth(String(text || ''), { voice });
    const audio = r && (r.wav || r.audio) || null;
    return { id: utteranceId(), text: String(text || ''), voice, format: (r && r.format) || 'wav', audio, sampleRate: (r && r.sampleRate) || 24000, segments: [], speed: opts.speed != null ? opts.speed : 1, lang: opts.lang || 'en', interruptible: opts.interruptible !== false, ok: !!audio };
  }
}

class TTSManager {
  constructor(cfg = {}) { this._providers = new Map(); this._active = null; for (const p of cfg.providers || []) this.register(p); if (cfg.activeId) this.setActive(cfg.activeId); }
  register(p) { assertImplements(p, ITTSProvider, 'tts provider'); this._providers.set(p.id, p); if (!this._active) this._active = p.id; return this; }
  setActive(id) { if (!this._providers.has(id)) throw new Error('unknown tts provider: ' + id); this._active = id; return this; }
  get active() { return this._active; }
  list() { return [...this._providers.keys()]; }
  async synthesize(text, opts = {}) {
    const p = this._providers.get(opts.provider || this._active);
    if (!p) throw new Error('no tts provider registered');
    return Object.assign({ provider: p.id }, await p.synthesize(text, opts));
  }
}

module.exports = { TTSManager, UtterancePlanner, DelegatingTTSProvider, KokoroTTSProvider, KOKORO_VOICES, splitSentences };
