// ════════════════════════════════════════════════════════════════════
// O-AI Cloud Sync — Sync Engine (the pipeline + backup/restore)
// Spec: Volume 15 Ch3/Ch6 (Scan→Detect→Delta→Encrypt→Transfer→Verify→Apply),
// Ch7 (conflicts), Ch12 (revoked devices), Ch13 (backup/restore). Offline-first,
// resumable, content-addressed, E2E-encrypted. Depends only on abstractions:
// ObjectStore, ConflictResolver, DeviceRegistry, and a { read, write } data facet.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { contentHash } = require('./crypto');
const { JsonSerializer, recordKey, splitRecordKey, computeDelta } = require('./objects');
const { vvBump, vvMerge, vvCompare } = require('./conflict');

class SyncEngine {
  /**
   * @param {{objects, resolver, device, data, state, serializer?, bus?, audit?}} cfg
   *   data:  { read(): {ns:{key:value}}, write(namespaces): void }  — the local store facet
   *   state: { load(): manifest|null, save(manifest): void }        — engine's own manifest
   */
  constructor(cfg = {}) {
    this._objects = cfg.objects;
    this._resolver = cfg.resolver;
    this._device = cfg.device;
    this._data = cfg.data;
    this._state = cfg.state || { load: () => this._mem, save: (m) => { this._mem = m; } };
    this._serializer = cfg.serializer || JsonSerializer;
    this._bus = cfg.bus || null;
    this._audit = cfg.audit || null;
    this._mem = null;
    if (!this._objects || !this._resolver || !this._device || !this._data) throw new Error('SyncEngine requires objects, resolver, device, data');
  }

  _manifest() { return this._state.load() || { version: 1, records: {} }; }
  _save(m) { this._state.save(m); }
  _flatten(local) {
    const values = {}, oids = {};
    for (const ns of Object.keys(local || {})) for (const key of Object.keys(local[ns] || {})) {
      const rk = recordKey(ns, key); values[rk] = local[ns][key]; oids[rk] = contentHash(this._serializer.serialize(local[ns][key]));
    }
    return { values, oids };
  }

  /** Pending local changes vs the last-synced manifest (no network). */
  status() {
    const { oids } = this._flatten(this._data.read());
    const m = this._manifest();
    const d = computeDelta(m.records, oids);
    return { configured: true, deviceId: this._device.selfId(), pending: { added: d.added.length, changed: d.changed.length, removed: d.removed.length }, records: Object.keys(m.records).length, devices: this._device.list().length };
  }

  // ── PUSH: upload local changes; reconcile our manifest into the remote. ──
  async push() {
    const selfId = this._device.selfId();
    this._emit('SyncStarted', { phase: 'push', deviceId: selfId });
    const local = this._data.read();
    const { values, oids } = this._flatten(local);
    const m = this._manifest();
    const d = computeDelta(m.records, oids);
    let uploaded = 0;

    for (const rk of [...d.added, ...d.changed]) {
      const { ns, key } = splitRecordKey(rk);
      const oid = await this._objects.put(values[rk]); uploaded++;
      m.records[rk] = { ns, key, objectId: oid, vv: vvBump((m.records[rk] || {}).vv, selfId), ts: Date.now(), deviceId: selfId, deleted: false };
    }
    for (const rk of d.removed) {
      const prev = m.records[rk]; const { ns, key } = splitRecordKey(rk);
      m.records[rk] = { ns, key, objectId: prev ? prev.objectId : null, vv: vvBump(prev && prev.vv, selfId), ts: Date.now(), deviceId: selfId, deleted: true };
    }
    this._save(m);

    // merge our manifest into whatever the remote currently holds
    const remote = (await this._objects.getManifest()) || { version: 1, records: {} };
    const merged = { version: 1, records: {} };
    const keys = new Set([...Object.keys(m.records), ...Object.keys(remote.records)]);
    for (const rk of keys) {
      const a = m.records[rk], b = remote.records[rk];
      if (!b) merged.records[rk] = a; else if (!a) merged.records[rk] = b;
      else { const c = vvCompare(a.vv, b.vv); merged.records[rk] = (c === 'dominated') ? b : a; }
    }
    await this._objects.putManifest(merged);
    this._emit('SyncFinished', { phase: 'push', uploaded });
    this._log('push', 'ok', { uploaded });
    return { ok: true, uploaded, records: Object.keys(merged.records).length };
  }

  // ── PULL: reconcile the remote manifest into local (apply + conflicts). ──
  async pull() {
    const selfId = this._device.selfId();
    this._emit('SyncStarted', { phase: 'pull', deviceId: selfId });
    const remote = await this._objects.getManifest();
    if (!remote) { this._emit('SyncFinished', { phase: 'pull', applied: 0 }); return { ok: true, applied: 0, conflicts: 0, pending: 0 }; }

    const m = this._manifest();
    const local = this._data.read();
    const { values: localValues } = this._flatten(local);
    let applied = 0, conflicts = 0, pending = 0;

    for (const rk of Object.keys(remote.records)) {
      const rEntry = remote.records[rk];
      if (this._device.isRevoked(rEntry.deviceId)) continue;          // Ch12: reject revoked-device writes
      const lEntry = m.records[rk];
      const cmp = lEntry ? vvCompare(lEntry.vv, rEntry.vv) : 'dominated';
      if (cmp === 'dominates' || cmp === 'eq') continue;              // local already current

      const { ns, key } = splitRecordKey(rk);
      if (cmp === 'dominated') {
        await this._apply(local, ns, key, rEntry); m.records[rk] = Object.assign({}, rEntry); applied++;
      } else { // concurrent → conflict (Ch7)
        const lVal = localValues[rk];
        const rVal = rEntry.deleted ? undefined : await this._objects.get(rEntry.objectId);
        const res = this._resolver.resolve(
          { value: lVal, vv: lEntry.vv, ts: lEntry.ts, deviceId: lEntry.deviceId, deleted: lEntry.deleted },
          { value: rVal, vv: rEntry.vv, ts: rEntry.ts, deviceId: rEntry.deviceId, deleted: rEntry.deleted });
        conflicts++;
        this._emit('SyncConflict', { record: rk, rationale: res.rationale });
        this._log('conflict', res.needsUser ? 'pending' : 'ok', { record: rk, rationale: res.rationale });
        if (res.needsUser) { pending++; continue; }                  // keep local; await user
        const chosen = res.chosen;
        const mergedVV = vvMerge(lEntry.vv, rEntry.vv);
        if (chosen.deleted) { this._delete(local, ns, key); m.records[rk] = { ns, key, objectId: null, vv: mergedVV, ts: Math.max(lEntry.ts || 0, rEntry.ts || 0), deviceId: chosen.deviceId, deleted: true }; }
        else { const oid = await this._objects.put(chosen.value); this._set(local, ns, key, chosen.value); m.records[rk] = { ns, key, objectId: oid, vv: mergedVV, ts: Math.max(lEntry.ts || 0, rEntry.ts || 0), deviceId: chosen.deviceId, deleted: false }; }
        applied++;
      }
    }
    this._data.write(local);
    this._save(m);
    this._emit('SyncFinished', { phase: 'pull', applied, conflicts });
    this._log('pull', 'ok', { applied, conflicts, pending });
    return { ok: true, applied, conflicts, pending };
  }

  /** Pull then push — the usual two-way reconcile. */
  async sync() { const a = await this.pull(); const b = await this.push(); return { ok: true, pull: a, push: b }; }

  // ── Backup & recovery (Ch13) — content-addressed → snapshot = pinned manifest. ──
  async snapshot(label) {
    const id = (label ? label + '-' : '') + Date.now().toString(36);
    await this._objects.putManifest(this._manifest(), 'snapshots/' + id);
    this._log('snapshot', 'ok', { id });
    return { ok: true, id };
  }
  async restore(id) {
    const snap = await this._objects.getManifest('snapshots/' + id);
    if (!snap) throw new Error('snapshot not found: ' + id);
    const local = {};
    for (const rk of Object.keys(snap.records)) {
      const e = snap.records[rk]; if (e.deleted) continue;
      const { ns, key } = splitRecordKey(rk);
      this._set(local, ns, key, await this._objects.get(e.objectId));
    }
    this._data.write(local);
    this._save(JSON.parse(JSON.stringify(snap)));
    this._log('restore', 'ok', { id, records: Object.keys(snap.records).length });
    return { ok: true, id, restored: Object.keys(snap.records).length };
  }

  // ── helpers ──
  _set(local, ns, key, value) { (local[ns] = local[ns] || {})[key] = value; }
  _delete(local, ns, key) { if (local[ns]) delete local[ns][key]; }
  async _apply(local, ns, key, rEntry) { if (rEntry.deleted) this._delete(local, ns, key); else this._set(local, ns, key, await this._objects.get(rEntry.objectId)); }
  _emit(ev, payload) { if (this._bus) try { this._bus.emit(ev, payload); } catch (_) {} }
  _log(action, status, meta) { if (this._audit && typeof this._audit.append === 'function') try { this._audit.append({ actor: 'sync', action: 'sync:' + action, target: this._device.selfId(), status, meta }); } catch (_) {} }
}

module.exports = { SyncEngine };
