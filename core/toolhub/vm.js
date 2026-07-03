// ════════════════════════════════════════════════════════════════════
// O-AI Tool Ecosystem — Virtual Machine Providers (IVirtualMachineProvider)
// Spec: _SPEC_ToolEcosystem_M22.md Decision 2 (VM Integration). Isolated execution
// environments for dangerous/untrusted tools. MockVM is a deterministic in-memory
// VM (tests/planning); VirtualBoxProvider drives real VMs via `VBoxManage` through
// an injected exec seam (M16 process manager) — only where VirtualBox is installed.
// Future providers (VMware/Hyper-V/QEMU/KVM/Cloud) plug into the same interface.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { IVirtualMachineProvider, assertImplements } = require('./interfaces');

// ── MockVM — deterministic, offline, safe (tests + planning) ────────
class MockVirtualMachineProvider {
  constructor(cfg = {}) { this.id = cfg.id || 'mock-vm'; this._vms = new Map(); (cfg.vms || ['oai-sandbox']).forEach(n => this._vms.set(n, { name: n, state: 'stopped', snapshots: [], files: [] })); }
  describe() { return { id: this.id, name: 'Mock VM (in-memory)', real: false, vms: Array.from(this._vms.keys()) }; }
  _vm(n) { if (!this._vms.has(n)) this._vms.set(n, { name: n, state: 'stopped', snapshots: [], files: [] }); return this._vms.get(n); }
  async start(name) { const v = this._vm(name); v.state = 'running'; return { ok: true, name, state: 'running' }; }
  async stop(name) { const v = this._vm(name); v.state = 'stopped'; return { ok: true, name, state: 'stopped' }; }
  async pause(name) { const v = this._vm(name); v.state = 'paused'; return { ok: true, name, state: 'paused' }; }
  async snapshot(name, snap) { const v = this._vm(name); const id = snap || 'snap-' + (v.snapshots.length + 1); v.snapshots.push(id); return { ok: true, name, snapshot: id }; }
  async restore(name, snap) { const v = this._vm(name); const ok = v.snapshots.includes(snap) || v.snapshots.length > 0; return { ok, name, restored: snap || v.snapshots[v.snapshots.length - 1] || null }; }
  async exec(name, command, args = []) { const v = this._vm(name); if (v.state !== 'running') return { ok: false, exitCode: -1, stderr: 'VM not running' }; return { ok: true, exitCode: 0, stdout: `[vm:${name}] ${command} ${args.join(' ')}`.trim(), stderr: '' }; }
  async transfer(name, src, dst, dir = 'to') { const v = this._vm(name); v.files.push({ src, dst, dir }); return { ok: true, name, src, dst, direction: dir }; }
  async screenshot(name) { return { ok: true, name, path: `vm://${name}/screenshot-${Date.now()}.png` }; }
  status(name) { const v = this._vms.get(name); return v ? { name, state: v.state, snapshots: v.snapshots.slice() } : { name, state: 'absent', snapshots: [] }; }
}

// ── VirtualBoxProvider — real VMs via VBoxManage (opt-in) ───────────
class VirtualBoxProvider {
  /** @param {{exec:Function}} cfg exec(cmd,args)->{ok,exitCode,stdout,stderr} (M16 process seam). */
  constructor(cfg = {}) { this.id = 'virtualbox'; this._exec = cfg.exec || null; this._bin = cfg.bin || 'VBoxManage'; }
  describe() { return { id: this.id, name: 'Oracle VirtualBox', real: true, available: !!this._exec }; }
  async _vbox(args) { if (!this._exec) return { ok: false, exitCode: -1, stderr: 'VirtualBox not available (no exec seam) — install VirtualBox + configure a process backend' }; try { const r = await this._exec(this._bin, args); return { ok: !!(r && (r.exitCode === 0 || r.ok)), exitCode: r && r.exitCode != null ? r.exitCode : 0, stdout: (r && r.stdout) || '', stderr: (r && r.stderr) || '' }; } catch (e) { return { ok: false, exitCode: -1, stderr: e.message }; } }
  async start(name, opts = {}) { return this._vbox(['startvm', name, '--type', opts.headless ? 'headless' : 'gui']); }
  async stop(name) { return this._vbox(['controlvm', name, 'poweroff']); }
  async pause(name) { return this._vbox(['controlvm', name, 'pause']); }
  async snapshot(name, snap) { return this._vbox(['snapshot', name, 'take', snap || 'oai-' + Date.now()]); }
  async restore(name, snap) { return this._vbox(['snapshot', name, snap ? 'restore' : 'restorecurrent', ...(snap ? [snap] : [])]); }
  async exec(name, command, args = [], opts = {}) { const gc = ['guestcontrol', name, 'run', '--exe', command, ...(opts.username ? ['--username', opts.username] : []), '--', command, ...args]; return this._vbox(gc); }
  async transfer(name, src, dst, dir = 'to') { return this._vbox(['guestcontrol', name, dir === 'from' ? 'copyfrom' : 'copyto', src, dst]); }
  async screenshot(name) { const path = `oai-vm-${name}-${Date.now()}.png`; const r = await this._vbox(['controlvm', name, 'screenshotpng', path]); return { ...r, path: r.ok ? path : null }; }
  async status(name) { const r = await this._vbox(['showvminfo', name, '--machinereadable']); const m = /VMState="([^"]+)"/.exec(r.stdout || ''); return { name, state: m ? m[1] : (r.ok ? 'unknown' : 'absent'), raw: r.ok }; }
}

// ── Provider registry ───────────────────────────────────────────────
class VmProviderRegistry {
  constructor() { this._providers = new Map(); this._default = null; }
  register(p, opts = {}) { assertImplements(p, IVirtualMachineProvider, 'vm provider'); this._providers.set(p.id, p); if (opts.default || !this._default) this._default = p.id; return this; }
  get(id) { return this._providers.get(id || this._default); }
  default() { return this._providers.get(this._default); }
  list() { return Array.from(this._providers.values()).map(p => p.describe()); }
}

// status() is sync on MockVM but async on VBox — the contract only requires the member.
// self-check against instances ('id' is an instance field, not on the prototype).
[MockVirtualMachineProvider, VirtualBoxProvider].forEach(C => assertImplements(new C(), IVirtualMachineProvider, C.name));
module.exports = { MockVirtualMachineProvider, VirtualBoxProvider, VmProviderRegistry };
