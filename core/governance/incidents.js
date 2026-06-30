// ════════════════════════════════════════════════════════════════════
// O-AI Governance — Incident Management
// Spec: Volume 16 Ch9 (Detect → Analyze → Contain → Recover → Review; every
// incident gets a unique id + audit records). A lifecycle state machine with
// audited transitions, used by the monitor (Ch18) and reported via the API (Ch17).
// ════════════════════════════════════════════════════════════════════
'use strict';

const STAGES = ['detected', 'analyzing', 'contained', 'recovered', 'reviewed'];
let _seq = 0;
function incidentId() { _seq = (_seq + 1) % 1e9; return 'inc_' + Date.now().toString(36) + '-' + _seq.toString(36); }

class IncidentManager {
  /** @param {{audit?, bus?}} cfg */
  constructor(cfg = {}) { this._audit = cfg.audit || null; this._bus = cfg.bus || null; this._items = new Map(); }

  /** Open an incident (stage = detected). @returns the record. */
  report(type, detail = {}, severity = 'medium') {
    const id = incidentId();
    const rec = { id, type, severity, stage: 'detected', detail, createdAt: Date.now(), history: [{ stage: 'detected', at: Date.now() }] };
    this._items.set(id, rec);
    this._emit('IncidentReported', { id, type, severity });
    this._log('incident:detected', id, { type, severity });
    return rec;
  }
  /** Advance the lifecycle (forward-only). */
  advance(id, stage, note) {
    if (!STAGES.includes(stage)) throw new Error('invalid stage: ' + stage);
    const rec = this._items.get(id); if (!rec) throw new Error('unknown incident: ' + id);
    if (STAGES.indexOf(stage) <= STAGES.indexOf(rec.stage)) throw new Error('cannot move ' + rec.stage + ' → ' + stage + ' (forward-only)');
    rec.stage = stage; rec.history.push({ stage, at: Date.now(), note });
    this._emit('IncidentUpdated', { id, stage });
    this._log('incident:' + stage, id, { note });
    return rec;
  }
  get(id) { return this._items.get(id) || null; }
  list(filter = {}) { return [...this._items.values()].filter(r => (!filter.stage || r.stage === filter.stage) && (!filter.type || r.type === filter.type) && (!filter.severity || r.severity === filter.severity)); }
  open() { return this.list().filter(r => r.stage !== 'reviewed'); }

  _emit(ev, p) { if (this._bus) try { this._bus.emit(ev, p); } catch (_) {} }
  _log(action, id, meta) { if (this._audit && this._audit.append) try { this._audit.append({ actor: 'governance', action, target: id, status: 'ok', meta }); } catch (_) {} }
}

module.exports = { IncidentManager, STAGES };
