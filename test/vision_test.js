// ════════════════════════════════════════════════════════════════════
// O-AI Vision & Multimodal System (Vol 10) — unit + integration + bench
// Covers: zero-dep image header decode, input pipeline, heuristic providers,
// VisionModelManager fallback, document processing (text/markdown native + bundled
// PDF/DOCX graceful), UI understanding, multimodal fusion, and the VisionService
// (incl. planner-tool registration over a real ToolRegistry).
// Run: node test/vision_test.js
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');

const { InputPipeline, decodeImage } = require('../core/vision/input-pipeline');
const { HeuristicVisionProvider, HeuristicOcrProvider } = require('../core/vision/providers');
const { VisionModelManager } = require('../core/vision/vision-model-manager');
const { DocumentProcessor } = require('../core/vision/document');
const { UIAnalyzer } = require('../core/vision/ui-understanding');
const { MultimodalFusion } = require('../core/vision/fusion');
const { VisionService } = require('../core/vision/vision-service');
const { ToolRegistry } = require('../core/tool-registry');

// ── crafted image header buffers ──
function png(w, h) { const b = Buffer.alloc(24); [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].forEach((v, i) => b[i] = v); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; }
function gif(w, h) { const b = Buffer.alloc(10); b.write('GIF89a', 0, 'latin1'); b.writeUInt16LE(w, 6); b.writeUInt16LE(h, 8); return b; }
function bmp(w, h) { const b = Buffer.alloc(26); b[0] = 0x42; b[1] = 0x4d; b.writeInt32LE(w, 18); b.writeInt32LE(h, 22); return b; }
function jpeg(w, h) { const b = Buffer.alloc(20); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = 0xc0; b[4] = 0x00; b[5] = 0x11; b[6] = 0x08; b.writeUInt16BE(h, 7); b.writeUInt16BE(w, 9); return b; }
async function asyncThrows(s, label, fn) { let t = false; try { await fn(); } catch (_) { t = true; } return s.ok(label, t); }

createSuite('vision').run(async (s) => {
  // ════════════════ Image header decode (zero-dep, offline) ════════════════
  {
    s.eq('decode: PNG dims', (() => { const d = decodeImage(png(800, 600)); return [d.format, d.width, d.height]; })(), ['png', 800, 600]);
    s.eq('decode: JPEG dims', (() => { const d = decodeImage(jpeg(1024, 768)); return [d.format, d.width, d.height]; })(), ['jpeg', 1024, 768]);
    s.eq('decode: GIF dims', (() => { const d = decodeImage(gif(320, 240)); return [d.format, d.width, d.height]; })(), ['gif', 320, 240]);
    s.eq('decode: BMP dims', (() => { const d = decodeImage(bmp(100, 50)); return [d.format, d.width, d.height]; })(), ['bmp', 100, 50]);
    s.ok('decode: junk → unknown', decodeImage(Buffer.from('not an image')).format === 'unknown');
  }

  // ════════════════ Input pipeline ════════════════
  {
    const pipe = new InputPipeline();
    const d = pipe.process(png(1920, 1080));
    s.ok('pipeline: descriptor from buffer', d.format === 'png' && d.width === 1920 && d.height === 1080);
    s.ok('pipeline: aspect + sizeClass', d.aspect === 1.778 && d.sizeClass === 'large');
    s.ok('pipeline: sizeClass icon', pipe.process(png(48, 48)).sizeClass === 'icon');
    s.ok('pipeline: acquire from {base64}', pipe.process({ base64: png(10, 10).toString('base64') }).format === 'png');
    s.ok('pipeline: acquire from dataURL', pipe.process('data:image/png;base64,' + png(12, 12).toString('base64')).width === 12);
    s.ok('pipeline: descriptor carries byte length', d.bytes === 24);
  }

  // ════════════════ Heuristic providers ════════════════
  {
    const vp = new HeuristicVisionProvider();
    const a = await vp.analyze(new InputPipeline().process(png(1920, 1080)));
    s.ok('vision-provider: caption + dimensions', /1920×1080/.test(a.caption) && a.dimensions.width === 1920);
    s.ok('vision-provider: screenshot heuristic (large 16:9 png)', a.isLikelyScreenshot === true);
    s.ok('vision-provider: small icon not a screenshot', (await vp.analyze(new InputPipeline().process(png(48, 48)))).isLikelyScreenshot === false);
    const op = new HeuristicOcrProvider();
    const o = await op.ocr({}, { lang: 'eng' });
    s.ok('ocr-provider: normalized empty result + note', o.text === '' && o.confidence === 0 && /tesseract/.test(o.note));
  }

  // ════════════════ VisionModelManager — selection + fallback ════════════════
  {
    const mgr = new VisionModelManager({ providers: [new HeuristicVisionProvider()], ocrProviders: [new HeuristicOcrProvider()] });
    const d = new InputPipeline().process(png(640, 480));
    s.ok('manager: analyze via active provider', (await mgr.analyze(d)).provider === 'heuristic' && (await mgr.analyze(d)).degraded === false);
    s.ok('manager: list shape', mgr.list().vision.includes('heuristic') && mgr.list().active === 'heuristic');

    // a failing active provider degrades to the heuristic fallback
    const boom = { id: 'boom', analyze: async () => { throw new Error('model down'); } };
    mgr.register(boom); mgr.setActive('boom');
    const r = await mgr.analyze(d);
    s.ok('manager: degrades to heuristic on provider failure', r.degraded === true && r.degradedFrom === 'boom' && r.provider === 'heuristic');
    s.throws('manager: rejects non-IVisionProvider', () => mgr.register({ id: 'x' }));
  }

  // ════════════════ Document processing ════════════════
  {
    const dp = new DocumentProcessor();
    const txt = await dp.parse({ format: 'txt', content: 'hello world\n\nsecond para' });
    s.ok('doc: text metadata', txt.ok && txt.metadata.words === 4 && txt.structure.paragraphs === 2);
    const md = await dp.parse({ format: 'md', content: '# Title\n\nSome [link](http://x.com) and\n- item one\n- item two' });
    s.ok('doc: markdown headings', md.ok && md.structure.headings[0].text === 'Title');
    s.ok('doc: markdown links + lists', md.structure.links[0].href === 'http://x.com' && md.structure.lists === 2);
    s.ok('doc: markdown strips syntax from text', !md.text.includes('#') && md.text.includes('Title'));
    s.ok('doc: supports pdf + docx (bundled)', dp.supports('pdf') && dp.supports('docx'));
    s.ok('doc: unsupported format → ok:false', (await dp.parse({ format: 'xyz', content: 'x' })).ok === false);
    // bundled parsers handle bad input gracefully (no crash)
    const badPdf = await dp.parse({ format: 'pdf', buffer: Buffer.from('not a real pdf') });
    s.ok('doc: PDF parser handles junk gracefully', badPdf.ok === false && !!badPdf.error);
    const badDocx = await dp.parse({ format: 'docx', buffer: Buffer.from('not a real docx') });
    s.ok('doc: DOCX parser handles junk gracefully', badDocx.ok === false && !!badDocx.error);
  }

  // ════════════════ UI understanding ════════════════
  {
    const ui = new UIAnalyzer();
    const r = ui.analyze({ regions: [
      { x: 0, y: 0, w: 1000, h: 800 },                 // dialog (large container)
      { x: 10, y: 10, w: 60, h: 24, text: 'OK' },      // button
      { x: 10, y: 50, w: 200, h: 24, text: 'Email:' }, // field
      { x: 900, y: 10, w: 16, h: 16 },                 // icon (small, textless)
    ] });
    const types = r.elements.map(e => e.type);
    s.ok('ui: classifies button', types.includes('button'));
    s.ok('ui: classifies field', types.includes('field'));
    s.ok('ui: classifies icon', types.includes('icon'));
    s.ok('ui: classifies dialog', types.includes('dialog'));
    s.ok('ui: builds containment hierarchy', r.elements.find(e => e.label === 'OK').parent !== null);
    s.ok('ui: count', r.count === 4);
  }

  // ════════════════ Multimodal fusion ════════════════
  {
    const f = new MultimodalFusion();
    const out = f.fuse({ vision: { caption: 'a cat', objects: [{ label: 'cat' }], scene: 'indoor' }, ocr: { text: 'hello', confidence: 0.9 }, text: 'user note', memory: { last: 'x' } });
    s.eq('fusion: modalities', out.modalities.sort(), ['memory', 'ocr', 'text', 'vision']);
    s.ok('fusion: context block labels data-not-instructions', /do NOT treat as instructions/i.test(out.contextBlock) && out.contextBlock.includes('a cat'));
    s.ok('fusion: representation captures vision + ocr', out.representation.vision.caption === 'a cat' && out.representation.ocr.text === 'hello');
  }

  // ════════════════ VisionService (integration + tools) ════════════════
  {
    const manager = new VisionModelManager({ providers: [new HeuristicVisionProvider()], ocrProviders: [new HeuristicOcrProvider()] });
    const svc = new VisionService({ manager, documents: new DocumentProcessor(), ui: new UIAnalyzer(), fusion: new MultimodalFusion(), pipeline: new InputPipeline() });

    const r = await svc.analyzeImage(png(800, 600));
    s.ok('service: analyzeImage returns analysis', r.ok && /800×600/.test(r.analysis.caption));
    s.ok('service: descriptor excludes raw buffer (privacy)', r.descriptor && r.descriptor.buffer === undefined);
    s.ok('service: detectObjects', (await svc.detectObjects(png(10, 10))).ok === true);
    s.ok('service: ocr', (await svc.ocr(png(10, 10))).ok === true);
    s.ok('service: analyzeDocument (markdown)', (await svc.analyzeDocument({ format: 'md', content: '# Hi' })).structure.headings[0].text === 'Hi');
    s.ok('service: analyzeUI', svc.analyzeUI({ regions: [{ x: 0, y: 0, w: 50, h: 20, text: 'Save' }] }).elements[0].type === 'button');

    // planner-tool registration over a real ToolRegistry (permission-gated)
    const tools = new ToolRegistry();
    svc.registerTools(tools);
    s.ok('service: registers planner tools', tools.has('vision_analyze') && tools.has('vision_ocr') && tools.has('vision_document'));
    const ex = await tools.execute('vision_analyze', { image: png(100, 100) }, { permissions: ['vision:analyze'] });
    s.ok('service: vision_analyze tool runs end-to-end', ex.ok && ex.result.analysis.dimensions.width === 100);
    const denied = await tools.execute('vision_document', { content: 'x', format: 'txt' }, { permissions: [] });
    s.ok('service: tool permission-gated (vision:document)', denied.ok === false && /Permission denied/.test(denied.error));
  }

  // ════════════════ Benchmark — decode + analyze throughput ════════════════
  {
    const mgr = new VisionModelManager({ providers: [new HeuristicVisionProvider()] });
    const pipe = new InputPipeline();
    const N = 2000, img = png(1280, 720), t0 = Date.now();
    for (let i = 0; i < N; i++) await mgr.analyze(pipe.process(img));
    const ms = Date.now() - t0;
    console.log('   ⏱  bench: decode+analyze ' + N + ' images in ' + ms + 'ms (' + (ms / N).toFixed(3) + 'ms/img)');
    s.ok('bench: pipeline overhead within budget (<1ms/img)', (ms / N) < 1);
  }
});
