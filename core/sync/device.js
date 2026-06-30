// ════════════════════════════════════════════════════════════════════
// O-AI Cloud Sync — Device Management
// Spec: Volume 15 Ch12 (Device Management). A unique, persisted local Device ID
// + a registry of known devices with trust/revoke. A revoked device's writes are
// rejected on apply (Ch9/Ch12). Persists via an injected { load, save } adapter.
// ════════════════════════════════════════════════════════════════════
'use strict';
const crypto = require('crypto');

class DeviceRegistry {
  /** @param {{load?:Function, save?:Function}} backend  persists { self, devices, prefs } */
  constructor(backend = {}) {
    this._load = typeof backend.load === 'function' ? backend.load : null;
    this._save = typeof backend.save === 'function' ? backend.save : null;
    this._mem = { self: null, devices: {}, prefs: {} };
  }
  _state() {
    if (!this._load) return this._mem;
    const db = this._load() || {};
    if (!db.sync) db.sync = { self: null, devices: {}, prefs: {} };
    return db.sync;
  }
  _commit(s) { if (!this._save) { this._mem = s; return; } const db = this._load() || {}; db.sync = s; this._save(db); }

  /** Get-or-create this device's stable id (Ch12 "unique Device ID"). */
  selfId() {
    const s = this._state();
    if (!s.self) { s.self = 'dev-' + crypto.randomBytes(8).toString('hex'); s.devices[s.self] = { id: s.self, trusted: true, registeredAt: Date.now(), self: true }; this._commit(s); }
    return s.self;
  }
  register(id, meta = {}) {
    const s = this._state();
    if (!s.devices[id]) s.devices[id] = { id, trusted: meta.trusted !== false, registeredAt: Date.now() };
    Object.assign(s.devices[id], meta, { id });
    this._commit(s); return s.devices[id];
  }
  trust(id) { const s = this._state(); if (s.devices[id]) { s.devices[id].trusted = true; this._commit(s); } return this; }
  revoke(id) { const s = this._state(); if (s.devices[id]) { s.devices[id].trusted = false; s.devices[id].revokedAt = Date.now(); this._commit(s); } return this; }
  isRevoked(id) { const d = this._state().devices[id]; return !!(d && d.trusted === false); }
  list() { return Object.values(this._state().devices); }

  setPref(key, value) { const s = this._state(); s.prefs[key] = value; this._commit(s); return this; }
  getPref(key, dflt) { const v = this._state().prefs[key]; return v === undefined ? dflt : v; }
}

module.exports = { DeviceRegistry };
