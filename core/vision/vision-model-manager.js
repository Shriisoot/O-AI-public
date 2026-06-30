// ════════════════════════════════════════════════════════════════════
// O-AI Vision — Vision Model Manager
// Spec: Volume 10 Ch17 (register/load/unload, version, hardware compat, runtime
// selection; local + remote). Mirrors RAG's EmbeddingManager: a provider registry
// with active-selection + graceful fallback to the offline heuristic (degraded
// flag), so vision NEVER hard-fails (privacy-first, offline-capable). DIP (GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IVisionProvider, IOcrProvider, assertImplements } = require('./interfaces');

class VisionModelManager {
  /** @param {{providers?, activeId?, ocrProviders?, activeOcrId?, fallbackId?, bus?}} cfg */
  constructor(cfg = {}) {
    this._vision = new Map(); this._ocr = new Map();
    this._activeVision = null; this._activeOcr = null;
    this._fallback = cfg.fallbackId || 'heuristic';
    this._bus = cfg.bus || null;
    for (const p of cfg.providers || []) this.register(p);
    for (const p of cfg.ocrProviders || []) this.registerOcr(p);
    if (cfg.activeId) this.setActive(cfg.activeId);
    if (cfg.activeOcrId) this.setActiveOcr(cfg.activeOcrId);
  }

  register(p) { assertImplements(p, IVisionProvider, 'vision provider'); this._vision.set(p.id, p); if (!this._activeVision) this._activeVision = p.id; return this; }
  registerOcr(p) { assertImplements(p, IOcrProvider, 'ocr provider'); this._ocr.set(p.id, p); if (!this._activeOcr) this._activeOcr = p.id; return this; }
  setActive(id) { if (!this._vision.has(id)) throw new Error('unknown vision provider: ' + id); this._activeVision = id; return this; }
  setActiveOcr(id) { if (!this._ocr.has(id)) throw new Error('unknown ocr provider: ' + id); this._activeOcr = id; return this; }
  unload(id) { this._vision.delete(id); if (this._activeVision === id) this._activeVision = this._vision.has(this._fallback) ? this._fallback : ([...this._vision.keys()][0] || null); return this; }

  get active() { return this._activeVision; }
  get activeOcr() { return this._activeOcr; }
  list() { return { vision: [...this._vision.keys()], ocr: [...this._ocr.keys()], active: this._activeVision, activeOcr: this._activeOcr, runtime: 'cpu' }; }

  /** Analyze with the active provider; fall back to heuristic on failure. */
  async analyze(descriptor, opts = {}) {
    const p = this._vision.get(opts.provider || this._activeVision);
    if (!p) throw new Error('no vision provider registered');
    try { const r = await p.analyze(descriptor, opts); return Object.assign({ degraded: false }, r); }
    catch (e) {
      this._emit('ErrorRaised', { source: 'vision', provider: p.id, error: e.message });
      const fb = this._vision.get(this._fallback);
      if (fb && fb.id !== p.id) { const r = await fb.analyze(descriptor, opts); return Object.assign({ degraded: true, degradedFrom: p.id }, r); }
      throw e;
    }
  }

  /** OCR with the active provider; fall back to the light default on failure. */
  async ocr(descriptor, opts = {}) {
    const p = this._ocr.get(opts.provider || this._activeOcr);
    if (!p) throw new Error('no ocr provider registered');
    try { const r = await p.ocr(descriptor, opts); return Object.assign({ degraded: false }, r); }
    catch (e) {
      this._emit('ErrorRaised', { source: 'ocr', provider: p.id, error: e.message });
      const fb = [...this._ocr.values()].find(x => x.id === 'heuristic-ocr');
      if (fb && fb.id !== p.id) { const r = await fb.ocr(descriptor, opts); return Object.assign({ degraded: true, degradedFrom: p.id }, r); }
      throw e;
    }
  }

  _emit(ev, payload) { if (this._bus) try { this._bus.emit(ev, payload); } catch (_) {} }
}

module.exports = { VisionModelManager };
