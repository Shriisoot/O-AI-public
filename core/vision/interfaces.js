// ════════════════════════════════════════════════════════════════════
// O-AI Vision — Interface Contracts (DIP foundation)
// Spec: Volume 10 Ch2/Ch3/Ch6/Ch17; MEP Part 5 (SOLID/DIP), Part 15 (privacy).
// The VisionService + ModelManager depend ONLY on these abstractions, so the
// offline default and a real vision/OCR/parser model are interchangeable without
// touching the pipeline (GR7, OCP) — identical to the RAG provider pattern (M7).
// ════════════════════════════════════════════════════════════════════
'use strict';

/**
 * @interface IVisionProvider — analyze a normalized image descriptor (Ch3).
 *   id: string
 *   analyze(descriptor, opts): Promise<{ caption, objects, scene, ... }>
 */
const IVisionProvider = ['id', 'analyze'];

/**
 * @interface IOcrProvider — extract structured text (Ch6).
 *   id: string
 *   ocr(descriptor, opts): Promise<{ text, blocks, lang, confidence }>
 */
const IOcrProvider = ['id', 'ocr'];

/**
 * @interface IDocumentParser — parse a document to text+structure+metadata (Ch4).
 *   id: string
 *   formats: string[]                 // e.g. ['pdf']
 *   parse(doc): Promise<{ text, structure, metadata }>
 */
const IDocumentParser = ['id', 'formats', 'parse'];

function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (typeof obj[m] !== 'function' && !(m in obj)) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = { IVisionProvider, IOcrProvider, IDocumentParser, assertImplements };
