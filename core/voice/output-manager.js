// ════════════════════════════════════════════════════════════════════
// O-AI Voice — Audio Output Manager (queue + barge-in state machine)
// Spec: Volume 11 Ch7 (queue playback, stream, interrupt, route to device,
// volume normalization). Pure state machine over utterances — the renderer does
// the actual playback and calls next()/interrupt(). Testable in Node.
// ════════════════════════════════════════════════════════════════════
'use strict';

class AudioOutputManager {
  constructor(cfg = {}) {
    this._bus = cfg.bus || null;
    this.state = 'idle';            // idle | speaking | interrupted
    this.queue = [];
    this.current = null;
    this.device = cfg.device || 'default';
    this.volume = cfg.volume != null ? cfg.volume : 1;
  }

  /** Enqueue an utterance; auto-starts if idle. @returns {{position, started}} */
  enqueue(utterance) {
    if (!utterance || !utterance.id) throw new Error('enqueue requires an utterance with an id');
    this.queue.push(utterance);
    const started = this._maybeStart();
    return { position: this.queue.indexOf(utterance) + (this.current === utterance ? 0 : 1), started };
  }
  _maybeStart() {
    if (this.state === 'idle' && this.queue.length) { this.current = this.queue.shift(); this.state = 'speaking'; this._emit('SpeechStarted', { id: this.current.id }); return true; }
    return false;
  }
  /** Renderer signals the current utterance finished → advance. */
  next() {
    if (this.current) this._emit('SpeechFinished', { id: this.current.id });
    this.current = null;
    if (this.queue.length) { this.current = this.queue.shift(); this.state = 'speaking'; this._emit('SpeechStarted', { id: this.current.id }); }
    else this.state = 'idle';
    return { state: this.state, current: this.current ? this.current.id : null };
  }
  /** Barge-in: stop current + clear the queue (Ch7/Ch12 user interruption). */
  interrupt() {
    const stopped = [this.current, ...this.queue].filter(Boolean).map(u => u.id);
    this.current = null; this.queue = []; this.state = stopped.length ? 'interrupted' : this.state;
    if (stopped.length) this._emit('SpeechInterrupted', { stopped });
    this.state = 'idle';
    return { interrupted: stopped };
  }
  route(device) { this.device = device; return this; }
  setVolume(v) { this.volume = Math.max(0, Math.min(1, v)); return this; }
  pending() { return this.queue.map(u => u.id); }
  isSpeaking() { return this.state === 'speaking'; }

  _emit(ev, payload) { if (this._bus) try { this._bus.emit(ev, payload); } catch (_) {} }
}

module.exports = { AudioOutputManager };
