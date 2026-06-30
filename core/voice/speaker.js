// ════════════════════════════════════════════════════════════════════
// O-AI Voice — Speaker Recognition (opt-in, privacy-controlled)
// Spec: Volume 11 Ch6 (diarization, voice-profile matching, active-speaker,
// confidence; "optional and privacy-controlled"). Cosine match over voice
// embeddings (same approach as RAG/Vision similarity). Embeddings come from an
// injected recognizer seam; profiles are local + revocable. OFF by default.
// ════════════════════════════════════════════════════════════════════
'use strict';

function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return (na && nb) ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

class SpeakerRegistry {
  /** @param {{load?:Function, save?:Function, threshold?:number}} backend */
  constructor(backend = {}) {
    this._load = typeof backend.load === 'function' ? backend.load : null;
    this._save = typeof backend.save === 'function' ? backend.save : null;
    this.threshold = backend.threshold != null ? backend.threshold : 0.75;
    this._mem = {};
  }
  _profiles() { if (!this._load) return this._mem; const db = this._load() || {}; if (!db.voiceProfiles) db.voiceProfiles = {}; return db.voiceProfiles; }
  _commit(p) { if (!this._save) { this._mem = p; return; } const db = this._load() || {}; db.voiceProfiles = p; this._save(db); }

  /** Enroll/replace a voice profile (biometric → gated by audio:profile). */
  enroll(id, embedding, meta = {}) { const p = this._profiles(); p[id] = { id, embedding: embedding.slice(), label: meta.label || id, enrolledAt: Date.now() }; this._commit(p); return p[id]; }
  remove(id) { const p = this._profiles(); delete p[id]; this._commit(p); return this; }
  list() { return Object.values(this._profiles()).map(x => ({ id: x.id, label: x.label, dims: x.embedding.length, enrolledAt: x.enrolledAt })); }

  /** Best-match speaker for an embedding. @returns {{speakerId, score}} */
  identify(embedding, opts = {}) {
    const thr = opts.threshold != null ? opts.threshold : this.threshold;
    let best = { speakerId: null, score: 0 };
    for (const prof of Object.values(this._profiles())) { const score = cosine(embedding, prof.embedding); if (score > best.score) best = { speakerId: prof.id, score: +score.toFixed(4) }; }
    if (best.score < thr) return { speakerId: null, score: best.score, candidate: best.speakerId };
    return best;
  }

  /** Assign each embedded segment to a speaker (Ch6 diarization). */
  diarize(segments, opts = {}) {
    return (segments || []).map((seg, i) => { const r = this.identify(seg.embedding || [], opts); return Object.assign({ index: i }, seg, { speakerId: r.speakerId || 'unknown', score: r.score }); });
  }
}

module.exports = { SpeakerRegistry, cosine };
