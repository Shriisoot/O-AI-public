// ════════════════════════════════════════════════════════════════════
// O-AI Developer SDK — Interface Contracts (DIP foundation)
// Spec: Volume 17 Ch2 ("interfaces are transport-agnostic"), Ch9, Ch11; MEP
// Part 9 (API Engineering), Part 5 (SOLID/DIP). The ApiRegistry depends ONLY on
// these abstractions — auth provider, method shape, schema — so transports
// (HTTP/IPC/WS) and auth backends (keys/OAuth) are swappable (GR7, OCP).
// ════════════════════════════════════════════════════════════════════
'use strict';

/**
 * @interface IApiMethod — a single versioned, typed, transport-agnostic method.
 *   name: string                 // resource-oriented, dotted (e.g. 'agents.run')
 *   version: string              // semver
 *   scopes?: string[]            // required auth scopes (empty = public)
 *   request?: schema             // typed request (Ch11)
 *   response?: schema            // typed response (Ch11)
 *   deprecated?: { since, sunset, replacement }
 *   handler(input, ctx): Promise<any>   // delegates to a seam; never reimplements
 */
const IApiMethod = ['name', 'version', 'handler'];

/**
 * @interface IAuthProvider — turn a credential into a principal + scopes (Ch9).
 *   authenticate(credential): { ok, principal?, scopes?, reason? }
 */
const IAuthProvider = ['authenticate'];

function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (typeof obj[m] !== 'function' && !(m in obj)) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = { IApiMethod, IAuthProvider, assertImplements };
