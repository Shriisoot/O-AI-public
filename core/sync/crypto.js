// ════════════════════════════════════════════════════════════════════
// O-AI Cloud Sync — Crypto (on-device E2E) + content hashing
// Spec: Volume 15 Ch14 (End-to-end encryption, tamper detection), Ch3/Ch6
// (Encrypt step). AES-256-GCM with a key derived on-device from a user passphrase
// (scrypt). The passphrase NEVER leaves the device and is NEVER handled by the
// assistant — the app prompts the user. NoopCrypto is for tests/plaintext flows.
// ════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');

/** SHA-256 hex of a string — used for content-addressed object ids + verify. */
function contentHash(str) { return crypto.createHash('sha256').update(String(str), 'utf8').digest('hex'); }

/** Derive a 32-byte AES key from a passphrase + salt (scrypt). */
function deriveKey(passphrase, salt) {
  if (!passphrase) throw new Error('crypto: passphrase required');
  const s = Buffer.isBuffer(salt) ? salt : Buffer.from(String(salt || ''), 'hex');
  return crypto.scryptSync(String(passphrase), s, 32);
}
function newSaltHex() { return crypto.randomBytes(16).toString('hex'); }

// ── AES-256-GCM. Blob envelope = JSON { v, iv, tag, ct } with base64 fields. ──
class AesGcmCrypto {
  /** @param {{ key?:Buffer, passphrase?:string, salt?:string }} cfg */
  constructor(cfg = {}) {
    this.id = 'aes-256-gcm';
    this._key = cfg.key || (cfg.passphrase ? deriveKey(cfg.passphrase, cfg.salt) : null);
    if (!this._key || this._key.length !== 32) throw new Error('AesGcmCrypto requires a 32-byte key or a passphrase+salt');
  }
  async encrypt(plaintext) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this._key, iv);
    const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: tag.toString('base64'), ct: ct.toString('base64') });
  }
  async decrypt(blob) {
    let env; try { env = JSON.parse(blob); } catch (_) { throw new Error('crypto: malformed blob'); }
    const decipher = crypto.createDecipheriv('aes-256-gcm', this._key, Buffer.from(env.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(env.tag, 'base64'));
    // .final() throws if the auth tag fails → tamper detection (Ch14).
    return Buffer.concat([decipher.update(Buffer.from(env.ct, 'base64')), decipher.final()]).toString('utf8');
  }
}

// ── Passthrough (no encryption) — tests + the "transport is already private"
//    case. Still goes through the same interface so the engine is unaware. ──
class NoopCrypto {
  constructor() { this.id = 'noop'; }
  async encrypt(plaintext) { return 'noop:' + String(plaintext); }
  async decrypt(blob) { if (typeof blob !== 'string' || blob.slice(0, 5) !== 'noop:') throw new Error('crypto: not a noop blob'); return blob.slice(5); }
}

module.exports = { AesGcmCrypto, NoopCrypto, contentHash, deriveKey, newSaltHex };
