// ════════════════════════════════════════════════════════════════════
// O-AI Desktop — Drivers (IDesktopDriver implementations)
// Spec: Volume 9 Ch3/Ch4 + the seam contract. MockDesktopDriver = in-memory
// windows + an input log (tests + offline). DelegatingDesktopDriver wraps the
// existing computer-use / "Take Over PC" integration via an injected send(). A
// native robotjs/nut.js driver implements the same interface later (GR7).
// ════════════════════════════════════════════════════════════════════
'use strict';

class MockDesktopDriver {
  /** @param {{windows?, screen?}} opts */
  constructor(opts = {}) {
    this.id = 'mock';
    this._windows = (opts.windows || []).map((w, i) => Object.assign({ id: w.id || 'win' + i, title: '', app: '', x: 0, y: 0, w: 800, h: 600, focused: false, state: 'normal' }, w));
    this._screen = opts.screen || { width: 1920, height: 1080 };
    this.input = []; // every input action logged here
  }
  async listWindows() { return this._windows.map(w => ({ id: w.id, title: w.title, app: w.app, bounds: { x: w.x, y: w.y, w: w.w, h: w.h }, focused: w.focused, state: w.state })); }
  _win(id) { const w = this._windows.find(x => x.id === id); if (!w) throw new Error('unknown window: ' + id); return w; }
  async focusWindow(id) { this._windows.forEach(w => { w.focused = false; }); this._win(id).focused = true; return { ok: true, id }; }
  async moveWindow(id, x, y) { const w = this._win(id); w.x = x; w.y = y; return { ok: true }; }
  async resizeWindow(id, width, height) { const w = this._win(id); w.w = width; w.h = height; return { ok: true }; }
  async minimize(id) { this._win(id).state = 'minimized'; return { ok: true }; }
  async maximize(id) { this._win(id).state = 'maximized'; return { ok: true }; }
  async metadata(id) { const w = this._win(id); return { id: w.id, title: w.title, app: w.app, bounds: { x: w.x, y: w.y, w: w.w, h: w.h }, state: w.state, focused: w.focused }; }

  async move(x, y) { this.input.push({ op: 'move', x, y }); return { ok: true }; }
  async click(opts = {}) { this.input.push({ op: 'click', x: opts.x, y: opts.y, button: opts.button || 'left' }); return { ok: true }; }
  async doubleClick(opts = {}) { this.input.push({ op: 'doubleClick', x: opts.x, y: opts.y }); return { ok: true }; }
  async drag(from, to) { this.input.push({ op: 'drag', from, to }); return { ok: true }; }
  async type(text) { this.input.push({ op: 'type', text }); return { ok: true }; }
  async hotkey(keys) { this.input.push({ op: 'hotkey', keys }); return { ok: true }; }
  async captureScreen() { return { ref: 'mock-desktop-screenshot', screen: this._screen }; }
}

class DelegatingDesktopDriver {
  constructor(opts = {}) { this.id = opts.id || 'computer-use'; this._send = opts.send; if (typeof this._send !== 'function') throw new Error('DelegatingDesktopDriver requires a send(action,args) fn'); }
  async listWindows() { return this._send('listWindows', {}); }
  async focusWindow(id) { return this._send('focusWindow', { id }); }
  async moveWindow(id, x, y) { return this._send('moveWindow', { id, x, y }); }
  async resizeWindow(id, w, h) { return this._send('resizeWindow', { id, w, h }); }
  async minimize(id) { return this._send('minimize', { id }); }
  async maximize(id) { return this._send('maximize', { id }); }
  async metadata(id) { return this._send('metadata', { id }); }
  async move(x, y) { return this._send('move', { x, y }); }
  async click(opts) { return this._send('click', opts || {}); }
  async doubleClick(opts) { return this._send('doubleClick', opts || {}); }
  async drag(from, to) { return this._send('drag', { from, to }); }
  async type(text) { return this._send('type', { text }); }
  async hotkey(keys) { return this._send('hotkey', { keys }); }
  async captureScreen() { return this._send('captureScreen', {}); }
}

module.exports = { MockDesktopDriver, DelegatingDesktopDriver };
