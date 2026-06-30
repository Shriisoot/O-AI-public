// ════════════════════════════════════════════════════════════════════
// O-AI Desktop — OS Abstraction Layer
// Spec: Volume 9 Ch2 (abstract platform APIs; normalize file/process/window ops;
// Windows/Linux/macOS). Pure, cross-OS normalization — platform detection, path
// normalization, hotkey normalization (Ctrl↔Cmd on macOS). Platform is injectable
// for deterministic tests.
// ════════════════════════════════════════════════════════════════════
'use strict';
const path = require('path');

function detectPlatform(p) {
  p = p || process.platform;
  if (p === 'win32') return 'windows';
  if (p === 'darwin') return 'macos';
  return 'linux';
}

class OsAbstraction {
  constructor(cfg = {}) { this.platform = cfg.platform ? detectPlatform(cfg.platform) : detectPlatform(); this._raw = cfg.platform || process.platform; }

  isWindows() { return this.platform === 'windows'; }
  isMac() { return this.platform === 'macos'; }
  sep() { return this.platform === 'windows' ? '\\' : '/'; }

  /** Normalize a path for the platform (collapses ./.., unifies separators). */
  normalizePath(p) { const n = path.normalize(String(p || '')); return this.platform === 'windows' ? n.replace(/\//g, '\\') : n.replace(/\\/g, '/'); }

  /** Normalize a hotkey combo → canonical lowercase keys; Ctrl→Meta on macOS. */
  normalizeHotkey(combo) {
    const keys = (Array.isArray(combo) ? combo : String(combo).split('+')).map(k => k.trim().toLowerCase()).filter(Boolean);
    return keys.map(k => {
      if (this.isMac() && (k === 'ctrl' || k === 'control')) return 'meta';
      if (k === 'cmd' || k === 'command' || k === 'win' || k === 'super') return 'meta';
      if (k === 'control') return 'ctrl';
      if (k === 'option') return 'alt';
      if (k === 'esc') return 'escape';
      return k;
    });
  }
}

module.exports = { OsAbstraction, detectPlatform };
