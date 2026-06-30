// ════════════════════════════════════════════════════════════════════
// O-AI Cloud Sync — Interface Contracts (DIP foundation)
// Spec: Volume 15 Ch2/Ch3/Ch6/Ch7/Ch14; MEP Part 5 (SOLID/DIP), local-first.
// The SyncEngine depends ONLY on these abstractions — the "cloud" is whatever
// ISyncTransport you inject, crypto is whatever ICryptoProvider you inject — so
// a local folder today and S3/WebDAV tomorrow need no engine change (GR7, OCP).
// ════════════════════════════════════════════════════════════════════
'use strict';

/**
 * @interface ISyncTransport — a zero-knowledge blob store. Sees only encrypted,
 * content-addressed objects. Idempotent put → resumable sync (Vol 15 Ch6).
 *   put(key, blob): Promise<void>     // store (overwrite ok; put-if-absent for objects)
 *   get(key): Promise<blob|null>
 *   has(key): Promise<boolean>
 *   list(prefix?): Promise<string[]>
 *   remove(key): Promise<void>
 */
const ISyncTransport = ['put', 'get', 'has', 'list', 'remove'];

/**
 * @interface ICryptoProvider — on-device E2E encryption (Vol 15 Ch14). Plaintext
 * never leaves the device; the transport only handles ciphertext.
 *   encrypt(plaintext:string): Promise<string>   // returns an opaque blob string
 *   decrypt(blob:string): Promise<string>         // throws on tamper (auth tag)
 */
const ICryptoProvider = ['encrypt', 'decrypt'];

/**
 * @interface IConflictStrategy — resolve a concurrent edit (Vol 15 Ch7).
 *   id: string
 *   resolve(local, remote, ctx): { chosen, rationale, needsUser? }
 */
const IConflictStrategy = ['id', 'resolve'];

/**
 * @interface ISerializer — record ↔ bytes. Default = JSON.
 *   serialize(value): string ; deserialize(string): value
 */
const ISerializer = ['serialize', 'deserialize'];

function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (typeof obj[m] !== 'function' && !(m in obj)) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = { ISyncTransport, ICryptoProvider, IConflictStrategy, ISerializer, assertImplements };
