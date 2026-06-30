// ════════════════════════════════════════════════════════════════════
// O-AI Vision — Vision Service (orchestrator + planner tools)
// Spec: Volume 10 Ch1 (planner-controlled), Ch18 (Vision API). Orchestrates the
// pipeline → manager → documents → UI → fusion, permission-gated + audited. NEVER
// self-drives: exposed as ToolRegistry tools (vision_analyze/ocr/document) the
// planner invokes. Raw image bytes never leave the service (privacy-first, Ch14).
// ════════════════════════════════════════════════════════════════════
'use strict';

function publicDescriptor(d) { return { format: d.format, width: d.width, height: d.height, bytes: d.bytes, source: d.source, aspect: d.aspect, sizeClass: d.sizeClass }; }

class VisionService {
  /** @param {{manager, documents, ui, fusion, pipeline, bus?, audit?}} cfg */
  constructor(cfg = {}) {
    this._mgr = cfg.manager; this._docs = cfg.documents; this._ui = cfg.ui; this._fusion = cfg.fusion; this._pipe = cfg.pipeline;
    this._bus = cfg.bus || null; this._audit = cfg.audit || null;
    if (!this._mgr || !this._pipe) throw new Error('VisionService requires a manager and a pipeline');
  }

  async analyzeImage(input, opts = {}) {
    const d = this._pipe.process(input);
    const analysis = await this._mgr.analyze(d, opts);
    this._tel('AnalyzeImage', { format: d.format, provider: analysis.provider, degraded: analysis.degraded });
    return { ok: true, analysis, descriptor: publicDescriptor(d) };
  }
  async detectObjects(input, opts = {}) {
    const r = await this.analyzeImage(input, opts);
    return { ok: true, objects: r.analysis.objects || [], provider: r.analysis.provider, degraded: r.analysis.degraded };
  }
  async ocr(input, opts = {}) {
    const d = this._pipe.process(input);
    const r = await this._mgr.ocr(d, opts);
    this._tel('OCR', { format: d.format, provider: r.provider, confidence: r.confidence, degraded: r.degraded });
    return Object.assign({ ok: true, descriptor: publicDescriptor(d) }, r);
  }
  async analyzeDocument(doc) {
    if (!this._docs) throw new Error('document processor unavailable');
    const r = await this._docs.parse(doc);
    this._tel('AnalyzeDocument', { format: r.format, parser: r.parser, ok: r.ok });
    return r;
  }
  analyzeUI(input = {}) {
    if (!this._ui) throw new Error('UI analyzer unavailable');
    let descriptor = null;
    if (input.image) descriptor = publicDescriptor(this._pipe.process(input.image));
    const r = this._ui.analyze({ descriptor, regions: input.regions, ocr: input.ocr });
    this._tel('AnalyzeUI', { count: r.count });
    return Object.assign({ ok: true, descriptor }, r);
  }
  fuse(inputs) { if (!this._fusion) throw new Error('fusion unavailable'); return this._fusion.fuse(inputs); }

  /** Register planner-controlled, permission-gated tools (Ch1/Ch9). */
  registerTools(tools) {
    if (!tools || typeof tools.register !== 'function') return this;
    tools.register({ id: 'vision_analyze', name: 'Vision Analyze', description: 'Analyze an image → structured objects', permissions: ['vision:analyze'],
      validate: (i) => i && (i.image || i.base64 || i.dataUrl || i.path) ? true : 'image input required',
      run: (i) => this.analyzeImage(i.image || i, i.opts || {}) });
    tools.register({ id: 'vision_ocr', name: 'Vision OCR', description: 'Extract text from an image', permissions: ['vision:analyze'],
      validate: (i) => i && (i.image || i.base64 || i.dataUrl || i.path) ? true : 'image input required',
      run: (i) => this.ocr(i.image || i, i.opts || {}) });
    tools.register({ id: 'vision_document', name: 'Vision Document', description: 'Parse a document → text + structure', permissions: ['vision:document'],
      validate: (i) => i && (i.content || i.buffer || i.base64) ? true : 'document content required',
      run: (i) => this.analyzeDocument(i) });
    return this;
  }

  _tel(method, meta) {
    if (this._bus) try { this._bus.emit('ToolFinished', Object.assign({ vision: method }, meta)); } catch (_) {}
    if (this._audit && typeof this._audit.append === 'function') try { this._audit.append({ actor: 'vision', action: 'vision:' + method, target: method, status: 'ok', meta }); } catch (_) {}
  }
}

module.exports = { VisionService, publicDescriptor };
