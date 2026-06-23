// Generates O-AI extension icons (purple neural orb) as PNGs — pure Node, no deps.
// Run: node make-icons.js   → writes icons/icon16.png, icon48.png, icon128.png
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function createOaiIconPNG(size) {
  const pixels = Buffer.alloc(size * size * 4, 0);
  const cx = size / 2, cy = size / 2, rOuter = size / 2 - 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      const d = Math.sqrt(dx * dx + dy * dy);
      const idx = (y * size + x) * 4;
      if (d <= rOuter) {
        const t = d / rOuter;
        pixels[idx]     = Math.round(196 - t * 72);
        pixels[idx + 1] = Math.round(139 - t * 81);
        pixels[idx + 2] = Math.round(253 - t * 16);
        pixels[idx + 3] = Math.min(255, Math.round((rOuter - d + 1) * 255));
      }
      const rI = rOuter * 0.55, rO2 = rOuter * 0.75;
      if (d >= rI && d <= rO2) {
        const a = Math.min(1, Math.min(d - rI, rO2 - d) * 5);
        pixels[idx]     = Math.round(pixels[idx]     + (228 - pixels[idx])     * a * 0.9);
        pixels[idx + 1] = Math.round(pixels[idx + 1] + (213 - pixels[idx + 1]) * a * 0.9);
        pixels[idx + 2] = Math.round(pixels[idx + 2] + (255 - pixels[idx + 2]) * a * 0.9);
        pixels[idx + 3] = Math.max(pixels[idx + 3], Math.round(a * 220));
      }
      if (d <= rOuter * 0.15) { pixels[idx] = 240; pixels[idx + 1] = 230; pixels[idx + 2] = 255; pixels[idx + 3] = 255; }
    }
  }
  const crcTbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); crcTbl[n] = c; }
  const crc32 = buf => { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = crcTbl[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const mkChunk = (type, data) => {
    const tb = Buffer.from(type, 'ascii'), lb = Buffer.alloc(4), cb = Buffer.alloc(4);
    lb.writeUInt32BE(data.length, 0);
    cb.writeUInt32BE(crc32(Buffer.concat([tb, data])), 0);
    return Buffer.concat([lb, tb, data, cb]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) { raw[y * (1 + size * 4)] = 0; pixels.copy(raw, y * (1 + size * 4) + 1, y * size * 4, (y + 1) * size * 4); }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    mkChunk('IHDR', ihdr),
    mkChunk('IDAT', zlib.deflateSync(raw)),
    mkChunk('IEND', Buffer.alloc(0))
  ]);
}

const dir = path.join(__dirname, 'icons');
if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
[16, 48, 128].forEach(s => { fs.writeFileSync(path.join(dir, 'icon' + s + '.png'), createOaiIconPNG(s)); console.log('wrote icons/icon' + s + '.png'); });
console.log('Done.');
