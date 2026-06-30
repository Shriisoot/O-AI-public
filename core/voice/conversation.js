// ════════════════════════════════════════════════════════════════════
// O-AI Voice — Streaming Conversation (full-duplex + barge-in)
// Spec: Volume 11 Ch12 (full duplex, incremental transcription, incremental
// synthesis, user-interruption, low latency; planner receives live transcript
// updates). A session state machine: idle → listening → thinking → speaking, with
// barge-in (user speaking while O-AI talks interrupts output). Pure + testable.
// ════════════════════════════════════════════════════════════════════
'use strict';

class VoiceConversation {
  /** @param {{output?, bus?}} cfg  output = AudioOutputManager */
  constructor(cfg = {}) {
    this._out = cfg.output || null;
    this._bus = cfg.bus || null;
    this.state = 'idle';            // idle | listening | thinking | speaking
    this.live = '';
    this.turns = [];
    this.active = false;
  }
  start() { this.active = true; this.state = 'listening'; this._emit('ConversationStarted', {}); return this; }
  stop() { this.active = false; this.state = 'idle'; if (this._out) this._out.interrupt(); this._emit('ConversationStopped', {}); return this; }

  /** Renderer VAD event: user began speaking. While O-AI talks → barge-in. */
  onSpeechStart() { if (this.state === 'speaking') return this.bargeIn(); if (this.active) this.state = 'listening'; return { interrupted: [] }; }
  feedAudioEvent(ev) { if (ev && ev.type === 'speech-start') return this.onSpeechStart(); return null; }

  /** Incremental (partial) transcript — also a barge-in trigger (Ch12). */
  onPartial(text) {
    this.live = String(text || '');
    this._emit('PartialTranscript', { text: this.live });
    if (this.state === 'speaking' && this.live.trim()) this.bargeIn();
    return this;
  }
  /** Final transcript → a user turn; hand to the planner (state thinking). */
  onFinal(text) { this.live = ''; this.turns.push({ role: 'user', text: String(text || ''), ts: Date.now() }); this.state = 'thinking'; this._emit('FinalTranscript', { text: String(text || '') }); return { command: String(text || '') }; }

  /** Begin speaking a synthesized utterance. */
  speak(utterance) { this.turns.push({ role: 'assistant', uttId: utterance && utterance.id, ts: Date.now() }); this.state = 'speaking'; if (this._out) this._out.enqueue(utterance); this._emit('Speaking', { id: utterance && utterance.id }); return this; }
  onSpeakDone() { this.state = this.active ? 'listening' : 'idle'; this._emit('SpeakDone', {}); return this.state; }

  /** Stop output mid-utterance (user interruption). */
  bargeIn() { if (this.state !== 'speaking') return { interrupted: [] }; const r = this._out ? this._out.interrupt() : { interrupted: [] }; this.state = 'listening'; this._emit('BargeIn', r); return r; }

  history() { return this.turns.slice(); }
  _emit(ev, p) { if (this._bus) try { this._bus.emit(ev, p); } catch (_) {} }
}

module.exports = { VoiceConversation };
