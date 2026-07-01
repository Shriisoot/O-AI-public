// ════════════════════════════════════════════════════════════════════
// O-AI Production — Interface Contracts (DIP foundation)
// Spec: Volume 20 (FINAL) — the capstone that certifies the whole platform. The
// ProductionReadinessService depends only on abstractions: subsystems expose a
// status/health interface (M10 common requirement); the certifier + go-live driver
// are pluggable. No new product primitives — pure integration + certification.
// ════════════════════════════════════════════════════════════════════
'use strict';

/** @interface IProductionService — certify + status + go-live (Ch16/Ch4). */
const IProductionService = ['certify', 'status', 'goLive'];

/** @interface ISubsystem — the common status contract every subsystem exposes (Ch2). */
const ISubsystem = ['status'];

function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (typeof obj[m] !== 'function' && !(m in obj)) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = { IProductionService, ISubsystem, assertImplements };
