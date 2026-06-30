// ════════════════════════════════════════════════════════════════════
// O-AI Desktop — Input Controller
// Spec: Volume 9 Ch4 (mouse movement, click, double-click, drag, keyboard input,
// hotkeys; "all actions are logged through the Event Bus"). High-risk
// (desktop:input): every action emits an observable EventBus event + audits.
// Hotkeys are normalized per-OS via the OsAbstraction layer.
// ════════════════════════════════════════════════════════════════════
'use strict';

class InputController {
  constructor(cfg = {}) { this._driver = cfg.driver; this._os = cfg.os || null; this._bus = cfg.bus || null; this._audit = cfg.audit || null; if (!this._driver) throw new Error('InputController requires a driver'); }

  async move(x, y) { return this._do('move', { x, y }, () => this._driver.move(x, y)); }
  async click(opts = {}) { return this._do('click', opts, () => this._driver.click(opts)); }
  async doubleClick(opts = {}) { return this._do('doubleClick', opts, () => this._driver.doubleClick(opts)); }
  async drag(from, to) { return this._do('drag', { from, to }, () => this._driver.drag(from, to)); }
  async type(text) { return this._do('type', { len: String(text).length }, () => this._driver.type(text)); }
  async hotkey(combo) { const keys = this._os ? this._os.normalizeHotkey(combo) : (Array.isArray(combo) ? combo : String(combo).split('+')); return this._do('hotkey', { keys }, () => this._driver.hotkey(keys)); }

  async _do(action, meta, fn) {
    this._emit('DesktopInput', Object.assign({ action }, meta));     // Ch4 observable
    const r = await fn();
    if (this._audit && this._audit.append) try { this._audit.append({ actor: 'desktop', action: 'desktop:input:' + action, target: 'input', status: 'ok', meta }); } catch (_) {}
    return Object.assign({ ok: true }, r);
  }
  _emit(ev, p) { if (this._bus) try { this._bus.emit(ev, p); } catch (_) {} }
}

module.exports = { InputController };
