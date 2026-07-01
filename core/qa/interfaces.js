// ════════════════════════════════════════════════════════════════════
// O-AI QA — Interface Contracts (DIP foundation)
// Spec: Volume 19 + M19 sign-off; MEP Part 5 (SOLID/DIP). The QA layer sits ABOVE
// the preserved M6 harness. Test execution, reporting, gates, coverage, and
// security scanning depend only on these abstractions, so future distributed
// runners / instrumentation coverage / external scanners plug in (GR7, OCP).
// ════════════════════════════════════════════════════════════════════
'use strict';

/** @interface ITestRunner — register + run suites. register(name,fn,opts); run(opts); history() */
const ITestRunner = ['register', 'run'];

/** @interface IQualityGate — a release gate. id; evaluate(ctx)→{pass, detail, severity?} */
const IQualityGate = ['id', 'evaluate'];

/** @interface ICoverageManager — declarative + structural coverage. declareUnit; cover; report */
const ICoverageManager = ['declareUnit', 'cover', 'report'];

/** @interface ISecurityScanner — provider-based static scan. id; scan(input)→findings[] */
const ISecurityScanner = ['id', 'scan'];

function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (typeof obj[m] !== 'function' && !(m in obj)) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = { ITestRunner, IQualityGate, ICoverageManager, ISecurityScanner, assertImplements };
