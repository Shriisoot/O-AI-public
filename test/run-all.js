// ════════════════════════════════════════════════════════════════════
// O-AI Test Runner & Quality Gates
// Spec: Volume 19 Ch4 (Quality Gates), Ch13 (Test Automation), Ch18 (Release
// Validation). Runs every suite in isolation, aggregates RESULT lines, and
// enforces release gates. Exit 0 only if ALL gates pass → usable as a CI gate.
// Run: node test/run-all.js   (or: npm test)
// ════════════════════════════════════════════════════════════════════
'use strict';
const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

// Registered suites (Vol 19 — every subsystem under test).
const SUITES = [
  { id: 'public_auth', file: 'publication_auth_test.js', area: 'Public build: no default admin, explicit local configuration' },
  { id: 'core', file: 'core_modules_test.js', area: 'EventBus/ToolRegistry/MemoryService' },
  { id: 'planner', file: 'planner_test.js', area: 'Planner state machine + plan graph' },
  { id: 'ocode', file: 'ocode_test.js', area: 'O-Code diff/patch + repo index' },
  { id: 'security', file: 'security_test.js', area: 'Permission engine + audit log' },
  { id: 'rag', file: 'rag_test.js', area: 'RAG: chunk/embed/store/retrieve/service' },
  { id: 'agents', file: 'agents_test.js', area: 'Multi-agent: registry/scheduler/orchestrator' },
  { id: 'plugins', file: 'plugins_test.js', area: 'Plugins: manifest/registry/host/sandbox/manager' },
  { id: 'sync', file: 'sync_test.js', area: 'Cloud sync: crypto/objects/conflict/engine' },
  { id: 'sdk', file: 'sdk_test.js', area: 'Developer SDK: schema/auth/registry/openapi/client' },
  { id: 'vision', file: 'vision_test.js', area: 'Vision: pipeline/providers/OCR/docs/UI/fusion' },
  { id: 'voice', file: 'voice_test.js', area: 'Voice: VAD/STT/TTS/output/speaker/conversation' },
  { id: 'governance', file: 'governance_test.js', area: 'Governance: policy/risk/approval/consent/incident/monitor' },
  { id: 'browser', file: 'browser_test.js', area: 'Browser automation: locator/driver/nav/recovery/forms' },
  { id: 'desktop_fw', file: 'desktop_fw_test.js', area: 'Desktop automation: os/driver/sandbox/fs/process' },
  { id: 'chat', file: 'chat_test.js', area: 'Chat: lifecycle/router/context/search/service' },
  { id: 'ops', file: 'ops_test.js', area: 'Ops: metrics/logs/health/config/secrets/release' },
  { id: 'qa', file: 'qa_test.js', area: 'QA: runner/gates/coverage/security/defects/validation' },
  { id: 'production', file: 'production_test.js', area: 'Production: integration/readiness/SLO/certification/go-live' },
  { id: 'training', file: 'training_test.js', area: 'Training: intent/discovery/rank/clean/plan/orchestrator/verify/report' },
  { id: 'toolhub', file: 'toolhub_test.js', area: 'Tool ecosystem: registry/search/install/exec/MCP/VM/co-work/knowledge' },
  { id: 'memory_hub', file: 'memory_hub_test.js', area: 'Global memory: cross-module sync + persistence' },
  { id: 'studio', file: 'studio_test.js', area: 'O-AI Studio: builder/planners/blueprint/validation/package/library' },
  { id: 'selftest', file: 'selftest_test.js', area: 'Self-test runner: sequencing/timeout/honest pass-fail-skip/report' },
  { id: 'chess', file: 'chess_test.js', area: 'Chess engine: perft-correct move gen + mate-finding search' },
  { id: 'extension', file: 'extension_routing_test.js', area: 'Browser extension routing' },
  { id: 'desktop', file: 'agent_routing_test.js', area: 'Desktop agent routing + _planSane' },
  { id: 'features', file: 'feature_tasks_test.js', area: 'Feature tasks: routing/sanity/URL/path/verdict (live-extracted)' },
  { id: 'reactive', file: 'reactive_agent_test.js', area: 'Reactive agent: next-action parse + loop guards (live-extracted)' },
  { id: 'backend_fetch', file: 'backend_fetch_test.js', area: 'Backend fetchUrl: bounded redirects (live-extracted)' },
  { id: 'integrations', file: 'integrations_test.js', area: 'Integrations: Firebase sync typed-values/rules + Search Console date math' },
  { id: 'catalog', file: 'catalog_test.js', area: 'Model catalog: NVIDIA NIM ids, param parsing, high-end gate' },
  { id: 'providers', file: 'providers_test.js', area: 'Cloud providers: reasoning split, think filter, streaming, retries (live-extracted)' },
  { id: 'scheduler', file: 'scheduler_test.js', area: 'Reminders: natural-language time parsing + persistent scheduler' },
  { id: 'calls', file: 'calls_test.js', area: 'Reach me: Instagram call safety gates, injection, fallback' },
  { id: 'markdown', file: 'markdown_test.js', area: 'Chat markdown renderer: escaping, fences, tables, links, reasoning split' },
  { id: 'companion', file: 'companion_test.js', area: 'Companion: mood/state resolution, blink timing' },
  { id: 'toolcalls', file: 'toolcalls_test.js', area: 'Tool calls from models that do not use O-AI tags: translate or hide, never show the blob' },
  { id: 'call_agent', file: 'call_agent_test.js', area: 'Owner-calls-O-AI: passcode/read-back/never rules, caller check, IG permissions, primer, store guard' },
  { id: 'ui_integrity', file: 'ui_integrity_test.js', area: 'Console UI: renderer parses, ids/bridge/preload wired, settings complete, on-brand' },
];

// Quality gates — release is blocked unless every one holds.
const GATES = { requireAllPass: true, minSuites: 28, minTotalTests: 300 };

function runSuite(s) {
  const p = path.join(__dirname, s.file);
  if (!fs.existsSync(p)) return { ...s, present: false, pass: 0, fail: 0, code: -1 };
  const r = spawnSync(process.execPath, [p], { encoding: 'utf8', timeout: 120000 });
  const out = (r.stdout || '') + (r.stderr || '');
  const m = out.match(/RESULT:\s*(\d+)\s*passed,\s*(\d+)\s*failed/);
  const pass = m ? parseInt(m[1]) : 0;
  const fail = m ? parseInt(m[2]) : (r.status ? 1 : 0);
  return { ...s, present: true, pass, fail, code: r.status, parsed: !!m };
}

function main() {
  console.log('O-AI Test Runner — Volume 19 quality gates\n' + '═'.repeat(52));
  const results = SUITES.map(runSuite);
  let totalP = 0, totalF = 0;
  for (const r of results) {
    totalP += r.pass; totalF += r.fail;
    const status = !r.present ? '⨯ MISSING' : (r.fail === 0 && r.code === 0 ? '✓ pass' : '✗ FAIL');
    console.log(`${status.padEnd(10)} ${r.id.padEnd(10)} ${String(r.pass).padStart(3)}p ${String(r.fail).padStart(2)}f   ${r.area}`);
  }
  const total = totalP + totalF;
  console.log('═'.repeat(52));
  console.log(`TOTAL: ${totalP} passed, ${totalF} failed across ${results.filter(r => r.present).length} suites (${total} tests)`);

  // ── Evaluate gates ──
  const present = results.filter(r => r.present).length;
  const gateResults = [
    { name: 'all tests pass', ok: !GATES.requireAllPass || totalF === 0 },
    { name: 'all suites present', ok: present === SUITES.length },
    { name: `>= ${GATES.minSuites} suites`, ok: present >= GATES.minSuites },
    { name: `>= ${GATES.minTotalTests} tests`, ok: total >= GATES.minTotalTests },
    { name: 'no suite crashed', ok: results.every(r => !r.present || r.code === 0) },
  ];
  console.log('\nQUALITY GATES');
  gateResults.forEach(g => console.log(`  ${g.ok ? '✓' : '✗'} ${g.name}`));
  const allGatesPass = gateResults.every(g => g.ok);
  console.log('\n' + (allGatesPass ? '✅ RELEASE GATE: PASS' : '⛔ RELEASE GATE: BLOCKED'));
  process.exit(allGatesPass ? 0 : 1);
}
main();
