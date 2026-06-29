// ════════════════════════════════════════════════════════════════════
// O-AI Test Framework — shared assertion harness
// Spec: Volume 19 Ch3 (Test Framework), Ch6 (Unit Testing). Dependency-free,
// node-runnable. Existing suites predate this and use inline ok(); NEW suites
// should use createSuite() for a consistent contract + machine-readable RESULT.
// ════════════════════════════════════════════════════════════════════
'use strict';

function createSuite(name) {
  let pass = 0, fail = 0; const failures = [];
  const api = {
    name,
    ok(label, cond) {
      if (cond) { pass++; console.log('✓ ' + label); }
      else { fail++; failures.push(label); console.log('✗ ' + label); }
      return !!cond;
    },
    eq(label, actual, expected) {
      const c = JSON.stringify(actual) === JSON.stringify(expected);
      if (!c) console.log('   ↳ expected ' + JSON.stringify(expected) + ' but got ' + JSON.stringify(actual));
      return api.ok(label, c);
    },
    throws(label, fn) {
      let threw = false; try { fn(); } catch (e) { threw = true; }
      return api.ok(label, threw);
    },
    counts() { return { pass, fail, failures }; },
    report() {
      console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
      return fail === 0;
    },
    // Run an (async) body, then report + exit with the right code.
    async run(body) {
      try { await body(api); }
      catch (e) { fail++; console.log('✗ FATAL ' + (e && e.message)); }
      const ok = api.report();
      process.exit(ok ? 0 : 1);
    },
  };
  return api;
}

module.exports = { createSuite };
