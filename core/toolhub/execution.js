// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem — Guarded Execution (IToolRunner / IExecutionPolicy /
// IExecutionBackend). Spec: _SPEC_ToolEcosystem_M22.md Decision 2.
// The ONLY execution entry point. Pipeline: classify RISK → Permission → Governance
// → Execution Policy → select Backend → execute. High/Critical risk REQUIRE explicit
// approval and are preferentially routed into a VM. Nothing bypasses the Permission,
// Governance, Consent, or Audit systems; arbitrary code never runs unapproved.
// Backends (LocalProcess/VM/Docker/Remote/Mock) are pluggable; Mock is the default.
// ════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');
const { IExecutionPolicy, IExecutionBackend, IToolRunner, assertImplements } = require('./interfaces');

const RISK_ORDER = ['safe', 'low', 'medium', 'high', 'critical'];
function riskRank(r) { const i = RISK_ORDER.indexOf(r); return i < 0 ? 1 : i; }
function maxRisk(a, b) { return riskRank(a) >= riskRank(b) ? a : b; }

// High-risk operation signatures (matches the request's list).
const HIGH_RISK_OPS = [
  [/\b(nmap|masscan|rustscan|port ?scan|-sS|-sV)\b/i, 'network-scanning', 'high'],
  [/\b(metasploit|msfconsole|exploit|payload|reverse ?shell)\b/i, 'exploitation', 'critical'],
  [/\b(mimikatz|secretsdump|lsass|hashdump|credential)\b/i, 'credential-access', 'critical'],
  [/\b(hydra|hashcat|john|brute)\b/i, 'brute-forcing', 'high'],
  [/\b(rm -rf|del \/|format |mkfs|dd if=)\b/i, 'bulk-filesystem-change', 'critical'],
  [/\b(reg add|reg delete|regedit|registry)\b/i, 'registry-modification', 'high'],
  [/\b(apt install|pip install|npm install -g|choco install|installer|setup\.exe)\b/i, 'package-installation', 'high'],
  [/\b(sh -c|bash -c|powershell -|cmd \/c|eval )\b/i, 'arbitrary-shell', 'high'],
  [/\.(exe|msi|bin|sh|ps1)\b/i, 'downloaded-binary', 'high'],
];

// ── Execution policy ────────────────────────────────────────────────
class ExecutionPolicy {
  classify(tool = {}, invocation = {}) {
    let risk = tool.riskHint || 'low'; const ops = [];
    const cmd = `${invocation.command || ''} ${(invocation.args || []).join(' ')}`;
    for (const [rx, op, lvl] of HIGH_RISK_OPS) if (rx.test(cmd) || rx.test(tool.name || '') || (tool.capabilities || []).some(c => rx.test(c))) { ops.push(op); risk = maxRisk(risk, lvl); }
    return { risk, ops: Array.from(new Set(ops)) };
  }
  decide(tool = {}, ctx = {}) {
    const { risk, ops } = ctx.classification || this.classify(tool, ctx.invocation || {});
    let policy = tool.executionPolicy || (tool.manifest && tool.manifest.executionPolicy) || null;
    if (!policy) policy = risk === 'critical' ? 'vm-required' : risk === 'high' ? 'vm-required' : risk === 'medium' ? 'vm-preferred' : 'local';
    if (ctx.forcePolicy) policy = ctx.forcePolicy;
    const requiresApproval = policy === 'disabled' ? false : (policy === 'manual-approval' || policy === 'vm-required' || risk === 'high' || risk === 'critical');
    const preferredBackend = policy === 'disabled' ? null : policy.startsWith('vm') ? 'vm' : policy === 'container-preferred' ? 'docker' : policy === 'remote-preferred' ? 'remote' : 'local';
    return { policy, risk, ops, requiresApproval, preferredBackend, reason: `risk=${risk} policy=${policy}` };
  }
}

// ── Backends ────────────────────────────────────────────────────────
class MockExecutionBackend {
  constructor(cfg = {}) { this.id = 'mock'; this._fail = cfg.fail || false; }
  canRun() { return { ok: true }; }
  async execute(inv) { if (this._fail) return { ok: false, exitCode: 1, stdout: '', stderr: '[mock] simulated failure' }; return { ok: true, exitCode: 0, stdout: `[mock] ran: ${inv.command || ''} ${(inv.args || []).join(' ')}`.trim(), stderr: '' }; }
}
class LocalProcessBackend {
  constructor(cfg = {}) { this.id = 'local'; this._proc = cfg.processManager || null; } // M16 NodeProcessManager seam
  canRun(tool, decision) { if (decision && decision.policy === 'vm-required') return { ok: false, reasons: ['policy requires a VM'] }; if (!this._proc) return { ok: false, reasons: ['no local process backend configured'] }; return { ok: true }; }
  async execute(inv, opts = {}) { if (!this._proc) return { ok: false, exitCode: -1, stderr: 'no process manager' }; const r = await this._proc.exec(inv.command, inv.args || [], { timeoutMs: opts.timeoutMs, cwd: opts.cwd }); return { ok: r && (r.exitCode === 0 || r.ok), exitCode: r && r.exitCode != null ? r.exitCode : (r && r.ok ? 0 : 1), stdout: (r && (r.stdout || r.output)) || '', stderr: (r && r.stderr) || '' }; }
}
class VmExecutionBackend {
  constructor(cfg = {}) { this.id = 'vm'; this._vm = cfg.vmProvider || null; this._vmName = cfg.vmName || 'oai-sandbox'; }
  canRun() { if (!this._vm) return { ok: false, reasons: ['no VM provider configured'] }; const st = this._vm.status(this._vmName); if (!st || st.state !== 'running') return { ok: false, reasons: ['VM not running — start it first'] }; return { ok: true }; }
  async execute(inv, opts = {}) { const r = await this._vm.exec(this._vmName, inv.command, inv.args || [], { timeoutMs: opts.timeoutMs }); return { ok: !!(r && r.ok), exitCode: r && r.exitCode != null ? r.exitCode : (r && r.ok ? 0 : 1), stdout: (r && r.stdout) || '', stderr: (r && r.stderr) || '', vm: this._vmName }; }
}

// ── The guarded runner ──────────────────────────────────────────────
class ToolRunner {
  /** @param {{policy, backends:Array, permission?, governance?, audit?, bus?, vmProvider?}} cfg */
  constructor(cfg = {}) {
    this._policy = cfg.policy || new ExecutionPolicy();
    this._backends = new Map(); (cfg.backends || [new MockExecutionBackend()]).forEach(b => { assertImplements(b, IExecutionBackend, 'backend'); this._backends.set(b.id, b); });
    this._perm = cfg.permission || null; this._gov = cfg.governance || null; this._audit = cfg.audit || null; this._bus = cfg.bus || null;
    this._runs = new Map();
  }

  /** Run a tool invocation through the full guarded pipeline. */
  async run(tool = {}, invocation = {}, ctx = {}) {
    const runId = 'exec_' + crypto.randomBytes(4).toString('hex');
    const classification = this._policy.classify(tool, invocation);
    const decision = this._policy.decide(tool, { classification, invocation, forcePolicy: ctx.forcePolicy });
    const rec = { runId, tool: tool.id || tool.name, risk: classification.risk, ops: classification.ops, decision, status: 'pending', startedAt: Date.now() };
    this._runs.set(runId, rec); this._emit('tool:exec:classified', { runId, risk: classification.risk, policy: decision.policy });

    // 1) policy disabled → hard block
    if (decision.policy === 'disabled') return this._finish(rec, { status: 'blocked', reason: 'execution disabled by policy', runId, risk: classification.risk });

    // 2) permissions (least-privilege, from the manifest)
    const perms = (tool.manifest && tool.manifest.permissions) || tool.permissions || ['execute'];
    for (const p of perms) { if (this._perm && this._perm.check && this._perm.check(p, { tool: tool.id }).decision === 'deny') return this._finish(rec, { status: 'denied', reason: 'permission denied: ' + p, runId, risk: classification.risk }); }

    // 3) governance
    if (this._gov && this._gov.gate && this._gov.gate({ tool: 'tool_exec:' + (tool.id || tool.name), permission: 'tool:run', meta: { risk: classification.risk, ops: classification.ops } }).decision === 'deny') return this._finish(rec, { status: 'blocked', reason: 'governance denied', runId, risk: classification.risk });

    // 4) explicit approval for high/critical or approval-required policy — NEVER auto-run
    if (decision.requiresApproval && !ctx.approved) return this._finish(rec, { status: 'approval-required', runId, risk: classification.risk, ops: classification.ops, policy: decision.policy, preferredBackend: decision.preferredBackend, message: `${classification.risk.toUpperCase()} risk (${classification.ops.join(', ') || 'sensitive'}) — explicit approval required; will run in ${decision.preferredBackend === 'vm' ? 'a VM' : decision.preferredBackend}.` });

    // 5) pick a backend (prefer VM for high/critical; honor vm-required)
    const chosen = this._selectBackend(decision, tool, ctx);
    if (!chosen.backend) return this._finish(rec, { status: 'cannot-run', runId, risk: classification.risk, reason: chosen.reason, recommendation: chosen.recommendation });

    // 6) execute with timeout + retries + cancellation
    rec.backend = chosen.backend.id; rec.status = 'running'; this._emit('tool:exec:start', { runId, backend: chosen.backend.id, risk: classification.risk });
    this._audit && this._audit.record && this._audit.record({ action: 'tool.exec', meta: { tool: rec.tool, risk: classification.risk, backend: chosen.backend.id, approved: !!ctx.approved } });
    const t0 = Date.now(); const retries = ctx.retries || 0; let result, attempt = 0;
    do {
      if (rec.cancelled) return this._finish(rec, { status: 'cancelled', runId });
      try { result = await withTimeout(chosen.backend.execute(invocation, { timeoutMs: ctx.timeoutMs || 60000, cwd: ctx.cwd }), ctx.timeoutMs || 60000); }
      catch (e) { result = { ok: false, exitCode: -1, stderr: String(e.message || e) }; }
      attempt++;
    } while (result && !result.ok && attempt <= retries);

    return this._finish(rec, { status: result && result.ok ? 'completed' : 'failed', runId, backend: chosen.backend.id, risk: classification.risk, result: { stdout: result.stdout || '', stderr: result.stderr || '', exitCode: result.exitCode, vm: result.vm || null }, durationMs: Date.now() - t0, attempts: attempt });
  }

  _selectBackend(decision, tool, ctx) {
    const pref = this._backends.get(decision.preferredBackend);
    if (pref) { const ok = pref.canRun(tool, decision); if (ok.ok) return { backend: pref }; if (decision.policy === 'vm-required') return { backend: null, reason: (ok.reasons || ['VM required']).join('; '), recommendation: 'start a VM (vm.start) then retry' }; }
    // vm-preferred (not required) → fall back to local when the VM is unavailable
    const local = this._backends.get('local'); if (local) { const ok = local.canRun(tool, decision); if (ok.ok && decision.policy !== 'vm-required') return { backend: local, fallback: true }; }
    const mock = this._backends.get('mock'); if (mock && ctx.allowMock !== false) return { backend: mock, fallback: true };
    return { backend: null, reason: 'no available execution backend', recommendation: 'configure a local process backend or start a VM' };
  }
  _finish(rec, out) { rec.status = out.status; rec.finishedAt = Date.now(); rec.out = out; this._emit('tool:exec:end', { runId: rec.runId, status: out.status }); return out; }
  cancel(runId) { const r = this._runs.get(runId); if (r) { r.cancelled = true; return { ok: true, runId }; } return { ok: false, reason: 'unknown run' }; }
  status(runId) { const r = this._runs.get(runId); return r ? { runId, tool: r.tool, risk: r.risk, status: r.status, backend: r.backend || null } : null; }
  backends() { return Array.from(this._backends.keys()); }
  _emit(ev, d) { if (this._bus && this._bus.emit) { try { this._bus.emit(ev, d); } catch (_) {} } }
}

function withTimeout(promise, ms) { return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('execution timed out after ' + ms + 'ms')), ms))]); }

assertImplements(ExecutionPolicy.prototype, IExecutionPolicy, 'ExecutionPolicy');
assertImplements(ToolRunner.prototype, IToolRunner, 'ToolRunner');
module.exports = { ToolRunner, ExecutionPolicy, MockExecutionBackend, LocalProcessBackend, VmExecutionBackend, HIGH_RISK_OPS, RISK_ORDER };
