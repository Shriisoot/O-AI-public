// ════════════════════════════════════════════════════════════════════
// O-AI Desktop — Window Manager
// Spec: Volume 9 Ch3 (enumerate, focus, resize, move, minimize, maximize, capture
// metadata). Workspace-aware coordination over the IDesktopDriver seam; emits
// observable events. Includes a simple find-by-title/app helper (Ch18 FindWindow).
// ════════════════════════════════════════════════════════════════════
'use strict';

class WindowManager {
  constructor(cfg = {}) { this._driver = cfg.driver; this._bus = cfg.bus || null; if (!this._driver) throw new Error('WindowManager requires a driver'); }

  async list() { const w = await this._driver.listWindows(); this._emit('DesktopWindows', { count: w.length }); return w; }
  /** FindWindow (Ch18): match by title/app substring (case-insensitive). */
  async find(query) {
    const q = String(query || '').toLowerCase();
    const windows = await this._driver.listWindows();
    return windows.filter(w => (w.title || '').toLowerCase().includes(q) || (w.app || '').toLowerCase().includes(q));
  }
  async focus(id) { const r = await this._driver.focusWindow(id); this._emit('DesktopWindowFocus', { id }); return r; }
  async move(id, x, y) { return this._driver.moveWindow(id, x, y); }
  async resize(id, w, h) { return this._driver.resizeWindow(id, w, h); }
  async minimize(id) { return this._driver.minimize(id); }
  async maximize(id) { return this._driver.maximize(id); }
  async metadata(id) { return this._driver.metadata(id); }

  _emit(ev, p) { if (this._bus) try { this._bus.emit(ev, p); } catch (_) {} }
}

module.exports = { WindowManager };
