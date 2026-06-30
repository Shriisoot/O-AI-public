// ════════════════════════════════════════════════════════════════════
// O-AI Governance — Interface Contracts (DIP foundation)
// Spec: Volume 16 Ch3/Ch4/Ch18; MEP Part 5 (SOLID/DIP), Part 15 (zero-trust).
// The GovernanceService depends ONLY on these abstractions — policies and monitor
// rules are pluggable without touching the engine (GR7, OCP). Governance is the
// layer ABOVE the M5 PermissionEngine/AuditLog, not a replacement.
// ════════════════════════════════════════════════════════════════════
'use strict';

/**
 * @interface IPolicy — a declarative governance rule (Ch4).
 *   id: string
 *   evaluate(ctx): { effect:'deny'|'approve'|'alert'|'allow', reason } | null   // null = no match
 */
const IPolicy = ['id', 'evaluate'];

/**
 * @interface IMonitorRule — a continuous-monitoring detector (Ch18).
 *   id: string
 *   inspect(event): { alert:string, severity, remediation? } | null
 */
const IMonitorRule = ['id', 'inspect'];

function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (typeof obj[m] !== 'function' && !(m in obj)) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = { IPolicy, IMonitorRule, assertImplements };
