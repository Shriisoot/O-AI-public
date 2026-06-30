// ════════════════════════════════════════════════════════════════════
// O-AI Desktop — Desktop Service (orchestrator + planner tools)
// Spec: Volume 9 Ch1 (planner-controlled), Ch18 (FindWindow/FocusWindow/Click/
// Type/CaptureScreen/LaunchProcess/KillProcess). Wires OS layer + window + input +
// files + processes + sandbox + recovery; permission + governance gated + audited.
// NEVER self-controls: actions need a plan step. Screen recognition → M12 Vision.
// ════════════════════════════════════════════════════════════════════
'use strict';

class DesktopService {
  /** @param {{driver, os, window, input, files, processes, sandbox, recovery, vision?, bus?, audit?}} cfg */
  constructor(cfg = {}) {
    this._driver = cfg.driver; this._os = cfg.os; this._win = cfg.window; this._in = cfg.input;
    this._files = cfg.files; this._proc = cfg.processes; this._sandbox = cfg.sandbox; this._recovery = cfg.recovery;
    this._vision = cfg.vision || null; this._bus = cfg.bus || null; this._audit = cfg.audit || null;
    if (!this._driver || !this._win || !this._in) throw new Error('DesktopService requires driver, window, input');
  }

  // ── Ch18 core methods ──
  async findWindow(query) { const r = await this._win.find(query); this._tel('FindWindow', { hits: r.length }); return { ok: true, windows: r }; }
  async focusWindow(id) { const r = await this._win.focus(id); this._tel('FocusWindow', { id }); return r; }
  async click(opts) { const r = this._recovery ? await this._recovery.run(() => this._in.click(opts), { label: 'click' }) : await this._in.click(opts); this._tel('Click', {}); return this._recovery ? r.result : r; }
  async type(text) { const r = await this._in.type(text); this._tel('Type', { len: String(text).length }); return r; }
  async captureScreen(opts = {}) { const shot = await this._driver.captureScreen(); this._tel('CaptureScreen', {}); if (opts.analyze && this._vision) { try { return { ok: true, screenshot: shot, analysis: await this._vision.analyzeImage(shot.data || shot.ref, {}) }; } catch (_) {} } return { ok: true, screenshot: shot }; }
  async launchProcess(cmd, args, opts) { const r = await this._proc.start(cmd, args, opts); this._tel('LaunchProcess', { cmd, ok: r.ok }); return r; }
  async killProcess(pid) { const r = await this._proc.stop(pid); this._tel('KillProcess', { pid }); return r; }

  // window/input/file/process facets
  window() { return this._win; }
  input() { return this._in; }
  files() { return this._files; }
  processes() { return this._proc; }

  /** Planner-controlled, permission + governance gated tools (Ch1/Ch18). */
  registerTools(tools) {
    if (!tools || typeof tools.register !== 'function') return this;
    tools.register({ id: 'desktop_window', name: 'Desktop Window', description: 'Find/focus/move windows', permissions: ['desktop:window'], validate: (i) => i && i.op ? true : 'op required',
      run: (i) => i.op === 'find' ? this.findWindow(i.query) : i.op === 'focus' ? this.focusWindow(i.id) : i.op === 'move' ? this._win.move(i.id, i.x, i.y) : i.op === 'list' ? this._win.list().then(w => ({ ok: true, windows: w })) : { ok: false, error: 'unknown op' } });
    tools.register({ id: 'desktop_click', name: 'Desktop Click', description: 'Mouse click', permissions: ['desktop:input'], run: (i) => this.click(i || {}) });
    tools.register({ id: 'desktop_type', name: 'Desktop Type', description: 'Keyboard input', permissions: ['desktop:input'], validate: (i) => i && i.text != null ? true : 'text required', run: (i) => this.type(i.text) });
    tools.register({ id: 'desktop_screenshot', name: 'Desktop Screenshot', description: 'Capture the screen', permissions: ['desktop:read'], run: (i) => this.captureScreen(i || {}) });
    if (this._files) tools.register({ id: 'desktop_file', name: 'Desktop File', description: 'File operations (jailed + audited)', permissions: ['desktop:file'], validate: (i) => i && i.op && i.path ? true : 'op + path required',
      run: (i) => i.op === 'read' ? this._files.read(i.path) : i.op === 'write' ? this._files.write(i.path, i.data) : i.op === 'list' ? this._files.list(i.path) : i.op === 'delete' ? this._files.delete(i.path) : i.op === 'search' ? this._files.search(i.path, i.pattern) : i.op === 'mkdir' ? this._files.mkdir(i.path) : { ok: false, error: 'unknown op' } });
    if (this._proc) tools.register({ id: 'desktop_process', name: 'Desktop Process', description: 'Process control (audited)', permissions: ['desktop:process'], validate: (i) => i && i.op ? true : 'op required',
      run: (i) => i.op === 'start' ? this.launchProcess(i.cmd, i.args || [], i.opts || {}) : i.op === 'stop' ? this.killProcess(i.pid) : i.op === 'status' ? this._proc.status(i.pid) : i.op === 'output' ? this._proc.output(i.pid) : i.op === 'list' ? { ok: true, processes: this._proc.list() } : { ok: false, error: 'unknown op' } });
    return this;
  }

  registerApi(api) {
    if (!api || typeof api.register !== 'function') return this;
    const OBJ = { type: 'object' };
    api.register({ name: 'desktop.window', version: '1.0.0', scopes: ['desktop:window'], request: { type: 'object', required: ['op'], properties: { op: { type: 'string' } } }, response: OBJ, handler: async (i) => i.op === 'find' ? this.findWindow(i.query) : i.op === 'focus' ? this.focusWindow(i.id) : { ok: false, error: 'unknown op' } });
    api.register({ name: 'desktop.input', version: '1.0.0', scopes: ['desktop:input'], request: { type: 'object', required: ['action'], properties: { action: { type: 'string' } } }, response: OBJ, handler: async (i) => i.action === 'click' ? this.click(i) : i.action === 'type' ? this.type(i.text) : { ok: false, error: 'unknown action' } });
    api.register({ name: 'desktop.file', version: '1.0.0', scopes: ['desktop:file'], request: { type: 'object', required: ['op', 'path'], properties: { op: { type: 'string' }, path: { type: 'string' } } }, response: OBJ, handler: async (i) => this._files ? (i.op === 'read' ? this._files.read(i.path) : i.op === 'write' ? this._files.write(i.path, i.data) : i.op === 'list' ? this._files.list(i.path) : { ok: false, error: 'unknown op' }) : { ok: false, error: 'files unavailable' } });
    api.register({ name: 'desktop.process', version: '1.0.0', scopes: ['desktop:process'], request: { type: 'object', required: ['op'], properties: { op: { type: 'string' } } }, response: OBJ, handler: async (i) => this._proc ? (i.op === 'start' ? this.launchProcess(i.cmd, i.args || [], i.opts || {}) : i.op === 'stop' ? this.killProcess(i.pid) : i.op === 'list' ? { ok: true, processes: this._proc.list() } : { ok: false, error: 'unknown op' }) : { ok: false, error: 'processes unavailable' } });
    return this;
  }

  _tel(method, meta) {
    if (this._bus) try { this._bus.emit('ToolFinished', Object.assign({ desktop: method }, meta)); } catch (_) {}
    if (this._audit && this._audit.append) try { this._audit.append({ actor: 'desktop', action: 'desktop:' + method, target: method, status: 'ok', meta }); } catch (_) {}
  }
}

module.exports = { DesktopService };
