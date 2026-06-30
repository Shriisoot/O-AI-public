// ════════════════════════════════════════════════════════════════════
// O-AI Vision — Multimodal Input Pipeline
// Spec: Volume 10 Ch2 (Acquire → Decode → Normalize → Analyze → structured).
// Zero-dependency: format + dimensions are read straight from image header bytes
// (PNG/JPEG/GIF/WebP/BMP) so the pipeline works fully OFFLINE (privacy-first).
// Produces a canonical ImageDescriptor consumed by every provider.
// ════════════════════════════════════════════════════════════════════
'use strict';

function ascii(buf, a, b) { return buf.slice(a, b).toString('latin1'); }

/** Decode format + width/height from header bytes. @returns {{format,width,height}} */
function decodeImage(buf) {
  if (!buf || buf.length < 4) return { format: 'unknown', width: 0, height: 0 };
  // PNG
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { format: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // GIF
  if (buf.length >= 10 && ascii(buf, 0, 4) === 'GIF8') {
    return { format: 'gif', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  // BMP
  if (buf.length >= 26 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return { format: 'bmp', width: buf.readInt32LE(18), height: Math.abs(buf.readInt32LE(22)) };
  }
  // WebP (RIFF....WEBP)
  if (buf.length >= 30 && ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 12) === 'WEBP') {
    const chunk = ascii(buf, 12, 16);
    if (chunk === 'VP8X') return { format: 'webp', width: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)), height: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16)) };
    if (chunk === 'VP8 ') return { format: 'webp', width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') { const b0 = buf[21], b1 = buf[22], b2 = buf[23], b3 = buf[24]; return { format: 'webp', width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) }; }
    return { format: 'webp', width: 0, height: 0 };
  }
  // JPEG — scan for a Start-Of-Frame marker
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      const isSOF = (m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
      if (isSOF) return { format: 'jpeg', height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      if (m === 0xd8 || m === 0xd9 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      const seg = buf.readUInt16BE(i + 2); i += 2 + seg;
    }
    return { format: 'jpeg', width: 0, height: 0 };
  }
  return { format: 'unknown', width: 0, height: 0 };
}

function sizeClass(maxDim) { return maxDim < 64 ? 'icon' : maxDim < 256 ? 'small' : maxDim < 1024 ? 'medium' : 'large'; }

class InputPipeline {
  /** @param {{fs?:{read(path):Buffer}}} [cfg] optional fs adapter for {path} inputs */
  constructor(cfg = {}) { this._fs = cfg.fs || null; }

  /** Acquire raw bytes from many input shapes. @returns {{buffer:Buffer, source:string}} */
  acquire(input) {
    if (Buffer.isBuffer(input)) return { buffer: input, source: 'buffer' };
    if (typeof input === 'string') {
      if (input.startsWith('data:')) { const c = input.indexOf(','); return { buffer: Buffer.from(input.slice(c + 1), 'base64'), source: 'dataurl' }; }
      return { buffer: Buffer.from(input, 'base64'), source: 'base64' };
    }
    if (input && typeof input === 'object') {
      if (Buffer.isBuffer(input.buffer)) return { buffer: input.buffer, source: 'buffer' };
      if (input.dataUrl) { const c = input.dataUrl.indexOf(','); return { buffer: Buffer.from(input.dataUrl.slice(c + 1), 'base64'), source: 'dataurl' }; }
      if (input.base64) return { buffer: Buffer.from(input.base64, 'base64'), source: 'base64' };
      if (input.path) { if (!this._fs) throw new Error('input pipeline: {path} requires an fs adapter'); return { buffer: this._fs.read(input.path), source: 'file:' + input.path }; }
    }
    throw new Error('input pipeline: unsupported input');
  }

  /** Acquire → Decode → Normalize → canonical ImageDescriptor. */
  process(input) {
    const { buffer, source } = this.acquire(input);
    const d = decodeImage(buffer);
    const maxDim = Math.max(d.width || 0, d.height || 0);
    return {
      format: d.format, width: d.width, height: d.height, bytes: buffer.length, source,
      aspect: d.height ? +(d.width / d.height).toFixed(3) : 0,
      sizeClass: sizeClass(maxDim), buffer,
    };
  }
}

module.exports = { InputPipeline, decodeImage, sizeClass };
