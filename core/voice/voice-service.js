// ════════════════════════════════════════════════════════════════════
// O-AI Voice — Voice Service (orchestrator + planner tools)
// Spec: Volume 11 Ch8 (planner-controlled), Ch18 (Voice API: StartListening/
// StopListening/Transcribe/Speak/InterruptSpeech/DetectSpeaker). Ties the
// pipeline + STT + TTS + output + speaker + command + conversation, permission-
// gated + audited. NEVER self-listens: capture is permission-gated + explicit.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { VoiceConversation } = require('./conversation');

class VoiceService {
  /** @param {{pipeline, stt, tts, output, speaker, command, bus?, audit?}} cfg */
  constructor(cfg = {}) {
    this._pipe = cfg.pipeline; this._stt = cfg.stt; this._tts = cfg.tts;
    this._out = cfg.output; this._speaker = cfg.speaker; this._command = cfg.command;
    this._bus = cfg.bus || null; this._audit = cfg.audit || null;
    this._session = null;
    if (!this._stt || !this._tts || !this._out) throw new Error('VoiceService requires stt, tts and output');
  }

  // ── Ch18 core methods ──
  async transcribe(audio, opts = {}) { const t = await this._stt.transcribe(audio, opts); this._tel('Transcribe', { lang: t.lang, confidence: t.confidence, partial: t.partial }); return Object.assign({ ok: true }, t); }
  async speak(text, opts = {}) { const utt = await this._tts.synthesize(text, opts); this._out.enqueue(utt); this._tel('Speak', { id: utt.id, lang: utt.lang, segments: utt.segments.length }); return { ok: true, utterance: utt }; }
  interrupt() { const r = this._out.interrupt(); this._tel('InterruptSpeech', r); return Object.assign({ ok: true }, r); }
  detectSpeaker(embedding, opts = {}) { if (!this._speaker) throw new Error('speaker recognition unavailable'); const r = this._speaker.identify(embedding, opts); this._tel('DetectSpeaker', { speakerId: r.speakerId, score: r.score }); return Object.assign({ ok: true }, r); }
  enrollSpeaker(id, embedding, meta) { if (!this._speaker) throw new Error('speaker recognition unavailable'); const p = this._speaker.enroll(id, embedding, meta); this._tel('EnrollSpeaker', { id }); return { ok: true, id: p.id }; }

  // ── streaming session (Ch12) ──
  startListening(opts = {}) { this._session = new VoiceConversation({ output: this._out, bus: this._bus }); this._session.start(); this._tel('StartListening', {}); return { ok: true, state: this._session.state }; }
  stopListening() { if (this._session) this._session.stop(); const s = this._session ? this._session.state : 'idle'; this._tel('StopListening', {}); return { ok: true, state: s }; }
  session() { return this._session; }

  // ── input pipeline + command (batch) ──
  processAudio(frames) { if (!this._pipe) throw new Error('audio pipeline unavailable'); return this._pipe.process(frames); }
  handleCommand(transcript) { if (!this._command) throw new Error('command framework unavailable'); return this._command.handle(transcript); }

  /** Planner-controlled, permission-gated tools (Ch8/Ch9). */
  registerTools(tools) {
    if (!tools || typeof tools.register !== 'function') return this;
    tools.register({ id: 'voice_speak', name: 'Voice Speak', description: 'Synthesize + queue spoken output', permissions: ['audio:speaker'],
      validate: (i) => i && i.text ? true : 'text required', run: (i) => this.speak(i.text, i.opts || {}) });
    tools.register({ id: 'voice_transcribe', name: 'Voice Transcribe', description: 'Transcribe captured audio', permissions: ['audio:microphone'],
      validate: (i) => i && (i.audio != null || i.text != null) ? true : 'audio required', run: (i) => this.transcribe(i.audio, i.opts || {}) });
    return this;
  }

  _tel(method, meta) {
    if (this._bus) try { this._bus.emit('ToolFinished', Object.assign({ voice: method }, meta)); } catch (_) {}
    if (this._audit && typeof this._audit.append === 'function') try { this._audit.append({ actor: 'voice', action: 'voice:' + method, target: method, status: 'ok', meta }); } catch (_) {}
  }
}

module.exports = { VoiceService };
