// ════════════════════════════════════════════════════════════════════
// O-AI Vision — Document Processing
// Spec: Volume 10 Ch4 (PDF/DOCX/Markdown/text/images-with-text → text+structure
// +metadata). Text + Markdown are parsed natively (zero-dep); PDF (pdf-parse) and
// DOCX (mammoth) are bundled providers (sign-off D3). Each parser implements
// IDocumentParser and registers by format → new formats plug in without changes.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IDocumentParser, assertImplements } = require('./interfaces');

function metaOf(text) {
  const t = String(text || '');
  const lines = t ? t.split(/\r?\n/) : [];
  const words = t.trim() ? t.trim().split(/\s+/).length : 0;
  return { chars: t.length, words, lines: lines.length };
}

const TextParser = {
  id: 'text', formats: ['txt', 'text'],
  async parse(doc) { const text = String(doc.content || ''); return { text, structure: { paragraphs: text.split(/\n{2,}/).filter(Boolean).length }, metadata: metaOf(text) }; },
};

const MarkdownParser = {
  id: 'markdown', formats: ['md', 'markdown'],
  async parse(doc) {
    const raw = String(doc.content || '');
    const headings = [], lists = [], links = [];
    for (const line of raw.split(/\r?\n/)) {
      const h = line.match(/^(#{1,6})\s+(.*)$/); if (h) headings.push({ level: h[1].length, text: h[2].trim() });
      if (/^\s*([-*+]|\d+\.)\s+/.test(line)) lists.push(line.trim());
    }
    let m; const linkRe = /\[([^\]]+)\]\(([^)]+)\)/g;
    while ((m = linkRe.exec(raw))) links.push({ text: m[1], href: m[2] });
    const text = raw.replace(/^#{1,6}\s+/gm, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    return { text, structure: { headings, lists: lists.length, links }, metadata: metaOf(raw) };
  },
};

// Bundled: real PDF text extraction via pdf-parse (lazy require; graceful).
const PdfParser = {
  id: 'pdf', formats: ['pdf'],
  async parse(doc) {
    try {
      const pdf = require('pdf-parse');
      const buf = Buffer.isBuffer(doc.buffer) ? doc.buffer : Buffer.from(doc.base64 || '', 'base64');
      const data = await pdf(buf);
      return { text: data.text || '', structure: { pages: data.numpages || 0 }, metadata: Object.assign(metaOf(data.text), { pages: data.numpages || 0, info: data.info || null }) };
    } catch (e) { return { text: '', structure: { pages: 0 }, metadata: metaOf(''), error: String(e && e.message || e) }; }
  },
};

// Bundled: real DOCX text extraction via mammoth (lazy require; graceful).
const DocxParser = {
  id: 'docx', formats: ['docx'],
  async parse(doc) {
    try {
      const mammoth = require('mammoth');
      const buffer = Buffer.isBuffer(doc.buffer) ? doc.buffer : Buffer.from(doc.base64 || '', 'base64');
      const { value } = await mammoth.extractRawText({ buffer });
      return { text: value || '', structure: { paragraphs: (value || '').split(/\n{2,}/).filter(Boolean).length }, metadata: metaOf(value) };
    } catch (e) { return { text: '', structure: {}, metadata: metaOf(''), error: String(e && e.message || e) }; }
  },
};

class DocumentProcessor {
  constructor() { this._byFormat = new Map(); for (const p of [TextParser, MarkdownParser, PdfParser, DocxParser]) this.register(p); }
  register(parser) { assertImplements(parser, IDocumentParser, 'document parser'); for (const f of parser.formats) this._byFormat.set(f.toLowerCase(), parser); return this; }
  supports(format) { return this._byFormat.has(String(format || '').toLowerCase()); }
  formats() { return [...this._byFormat.keys()]; }

  /** @param {{format, content?, buffer?, base64?, name?}} doc */
  async parse(doc) {
    const fmt = String((doc && doc.format) || (doc && doc.name && doc.name.split('.').pop()) || '').toLowerCase();
    const parser = this._byFormat.get(fmt);
    if (!parser) return { ok: false, error: 'unsupported document format: ' + (fmt || '(none)'), supported: this.formats() };
    const r = await parser.parse(doc);
    return Object.assign({ ok: !r.error, format: fmt, parser: parser.id }, r);
  }
}

module.exports = { DocumentProcessor, TextParser, MarkdownParser, PdfParser, DocxParser };
