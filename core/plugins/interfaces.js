// ════════════════════════════════════════════════════════════════════
// O-AI Plugins — Interface Contracts (DIP foundation)
// Spec: Volume 14 Ch2/Ch8/Ch11/Ch13; MEP Part 5 (SOLID/DIP), Part 15 (Security).
// Every replaceable part declares a contract here; the PluginManager depends ONLY
// on these abstractions (sandbox, verifier, host) — never on a concrete impl, so
// isolation/trust can be upgraded without a rewrite (GR7, OCP).
// ════════════════════════════════════════════════════════════════════
'use strict';

/**
 * @interface IPlugin — what a plugin's entry module exposes. Only `register` is
 * required (the host calls it to wire contributions). The rest are optional
 * lifecycle hooks the manager invokes if present (Vol 14 Ch11).
 *   register(host): void            // wire tools/agents/sources/subscriptions
 *   initialize?(): Promise|void     // called after register, on enable
 *   execute?(call): Promise|any     // direct invoke (rarely needed; tools preferred)
 *   shutdown?(): Promise|void       // called on disable/uninstall
 */
const IPlugin = ['register'];

/**
 * @interface ISandbox — the isolation boundary (Vol 14 Ch8). Loads a plugin
 * giving it ONLY the host, applies resource limits, and disposes it cleanly.
 *   load(pluginModule, host, limits): Promise<instance>
 *   dispose(instance): Promise|void
 */
const ISandbox = ['load', 'dispose'];

/**
 * @interface ISignatureVerifier — trust gate before load (Vol 14 Ch13).
 *   verify(manifest, bytes?): { ok:boolean, trust:string, reason?:string }
 */
const ISignatureVerifier = ['verify'];

/**
 * @interface IPluginHost — the "official API" / gateway a plugin receives. This
 * is the ONLY surface a plugin may touch (Ch2/Ch9). Permission-filtered (Ch7).
 *   registerTool(def) / registerAgent(def) / registerSource(src)
 *   execute(toolId, input) / subscribe(eventType, handler)
 *   memory: { get(key), set(key,value) } / log(...args) / dispose()
 */
const IPluginHost = ['registerTool', 'execute', 'subscribe', 'dispose'];

function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (typeof obj[m] !== 'function' && !(m in obj)) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = { IPlugin, ISandbox, ISignatureVerifier, IPluginHost, assertImplements };
