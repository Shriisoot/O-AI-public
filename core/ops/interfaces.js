// ════════════════════════════════════════════════════════════════════
// O-AI Operations — Interface Contracts (DIP foundation)
// Spec: Volume 18 + M18 sign-off; MEP Part 5 (SOLID/DIP), Part 15 (Security).
// Operational services are independent of business logic; every subsystem exposes
// status via a common interface, and providers (secrets backends, update sources)
// are pluggable without touching higher-level ops logic (GR7, OCP).
// ════════════════════════════════════════════════════════════════════
'use strict';

/**
 * @interface IOperationsManager — the desktop operations facade.
 *   health(): Promise<{status, services}> ; metrics(): object ; diagnostics(): object ; status(): object
 */
const IOperationsManager = ['health', 'metrics', 'diagnostics', 'status'];

/** @interface IStatusProvider — common subsystem status (Ch10). status()→{status, detail?} */
const IStatusProvider = ['status'];

/**
 * @interface ISecretProvider — a secrets backend (keychain / encrypted vault / HSM…).
 *   get(name): Promise<value|null> ; set(name, value, meta?): Promise ; delete(name): Promise ; list(): Promise<meta[]>
 */
const ISecretProvider = ['get', 'set', 'delete', 'list'];

/**
 * @interface IReleaseManager — version + channel + rollback (Ch7).
 *   currentVersion(); channel(); update(opts); rollback()
 */
const IReleaseManager = ['currentVersion', 'channel', 'update', 'rollback'];

/**
 * @interface IUpdateProvider — where updates come from (GitHub/custom/offline…).
 *   check(channel): Promise<{available, version?, manifest?, checksum?}> ; download(version): Promise<{bytes}> ; verify(bytes, manifest): {ok}
 */
const IUpdateProvider = ['check', 'download', 'verify'];

function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (typeof obj[m] !== 'function' && !(m in obj)) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = { IOperationsManager, IStatusProvider, ISecretProvider, IReleaseManager, IUpdateProvider, assertImplements };
