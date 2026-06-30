// ════════════════════════════════════════════════════════════════════
// O-AI Chat — Stream Session
// Spec: Volume 3 Ch4 (incremental tokens, cancellation, retry, tool event
// streaming, progress events, artifact streaming). A per-message session that
// emits incremental events over the EventBus and supports cancel + bounded retry.
// Pure coordination; the model provider supplies tokens. Testable.
// ════════════════════════════════════════════════════════════════════
'use strict';

class StreamSession {
  /** @param {{ id, bus?, maxRetries? }} cfg */
  constructor(cfg = {}) {
    this.id = cfg.id || ('stream_' + Date.now().toString(36));
    this._bus = cfg.bus || null;
    this._maxRetries = cfg.maxRetries != null ? cfg.maxRetries : 1;
    this.cancelled = false;
    this.tokens = []; this.events = [];
    this.state = 'idle'; // idle | streaming | done | cancelled | failed
  }

  cancel() { if (this.state === 'streaming' || this.state === 'idle') { this.cancelled = true; this.state = 'cancelled'; this._emit('ChatStreamCancel', {}); } return this; }
  token(t) { if (this.cancelled) return false; this.tokens.push(t); this._emit('ChatStreamToken', { token: t }); return true; }
  progress(p) { this._emit('ChatStreamProgress', p); this.events.push({ type: 'progress', p }); }
  toolEvent(e) { this._emit('ChatStreamTool', e); this.events.push({ type: 'tool', e }); }
  artifact(a) { this._emit('ChatStreamArtifact', a); this.events.push({ type: 'artifact', a }); }
  text() { return this.tokens.join(''); }

  /**
   * Drive a streaming producer with bounded retry + cancellation.
   * @param {(emit)=>Promise<{text}>} producer  receives a token emitter
   */
  async run(producer) {
    this.state = 'streaming'; this._emit('ChatStreamStart', { id: this.id });
    let lastErr = null;
    for (let attempt = 0; attempt <= this._maxRetries; attempt++) {
      if (this.cancelled) return { ok: false, cancelled: true, text: this.text() };
      try {
        const emit = (t) => this.token(t);
        const r = await producer(emit, { attempt });
        if (this.cancelled) return { ok: false, cancelled: true, text: this.text() };
        this.state = 'done'; this._emit('ChatStreamEnd', { id: this.id });
        return { ok: true, text: (r && r.text != null) ? r.text : this.text(), attempts: attempt + 1 };
      } catch (e) {
        lastErr = e; this.tokens = []; // reset partial on retry
        this._emit('ChatStreamRetry', { id: this.id, attempt, error: String(e && e.message || e) });
      }
    }
    this.state = 'failed';
    return { ok: false, error: String(lastErr && lastErr.message || lastErr), text: this.text() };
  }

  _emit(ev, p) { if (this._bus) try { this._bus.emit(ev, Object.assign({ stream: this.id }, p)); } catch (_) {} }
}

module.exports = { StreamSession };
