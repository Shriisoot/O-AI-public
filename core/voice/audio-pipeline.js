// ════════════════════════════════════════════════════════════════════
// O-AI Voice — Audio Input Pipeline (NoiseGate → VAD → segments)
// Spec: Volume 11 Ch2 (Microphone → Noise Reduction → Voice Activity Detection →
// Speech Recognition). Pure DSP on PCM frames (Float32/Int16 arrays) — fully
// testable in Node with synthetic audio, no mic/native deps. Streaming + batch.
// ════════════════════════════════════════════════════════════════════
'use strict';

/** Root-mean-square energy of a frame (array/typed-array of samples). */
function rms(frame) {
  if (!frame || !frame.length) return 0;
  let s = 0; for (let i = 0; i < frame.length; i++) s += frame[i] * frame[i];
  return Math.sqrt(s / frame.length);
}

// Attenuate frames whose energy is below the noise floor (Ch2 noise reduction).
class NoiseGate {
  constructor({ floor = 0.02 } = {}) { this.floor = floor; }
  process(frame) { return rms(frame) < this.floor ? frame.map(() => 0) : frame; }
}

// Energy-based Voice Activity Detection with a hangover tail (Ch2).
class VAD {
  constructor({ threshold = 0.1, hangoverFrames = 3 } = {}) {
    this.threshold = threshold; this.maxHangover = hangoverFrames;
    this.speaking = false; this.hangover = 0;
  }
  reset() { this.speaking = false; this.hangover = 0; return this; }
  /** @returns {{ speech:boolean, event:'start'|'end'|null, rms:number }} */
  feed(frame) {
    const r = rms(frame);
    let event = null;
    if (r >= this.threshold) {
      if (!this.speaking) { this.speaking = true; event = 'start'; }
      this.hangover = this.maxHangover;
    } else if (this.speaking) {
      if (this.hangover > 0) this.hangover--;
      if (this.hangover <= 0) { this.speaking = false; event = 'end'; }
    }
    return { speech: this.speaking, event, rms: r };
  }
}

class AudioInputPipeline {
  /** @param {{vad?:VAD, gate?:NoiseGate, sampleRate?:number, frameSize?:number}} cfg */
  constructor(cfg = {}) {
    this.gate = cfg.gate || new NoiseGate();
    this.vad = cfg.vad || new VAD();
    this.sampleRate = cfg.sampleRate || 16000;
    this.frameSize = cfg.frameSize || 512;
  }

  /**
   * Process a sequence of frames → speech segments + events (batch).
   * @returns {{ segments:[{frames, start, end, samples, durationMs}], events }}
   */
  process(frames) {
    const segments = [], events = [];
    let cur = null;
    for (let i = 0; i < frames.length; i++) {
      const gated = this.gate.process(frames[i]);
      const v = this.vad.feed(gated);
      if (v.event === 'start') { cur = { frames: [], start: i }; events.push({ type: 'speech-start', frame: i }); }
      if (v.speech && cur) cur.frames.push(gated);
      if (v.event === 'end' && cur) { cur.end = i; events.push({ type: 'speech-end', frame: i }); segments.push(this._finish(cur)); cur = null; }
    }
    if (cur) { cur.end = frames.length - 1; segments.push(this._finish(cur)); }
    this.vad.reset();
    return { segments, events };
  }
  _finish(seg) {
    const samples = seg.frames.reduce((n, f) => n + f.length, 0);
    return { frames: seg.frames, start: seg.start, end: seg.end, samples, durationMs: Math.round((samples / this.sampleRate) * 1000) };
  }
}

module.exports = { AudioInputPipeline, VAD, NoiseGate, rms };
