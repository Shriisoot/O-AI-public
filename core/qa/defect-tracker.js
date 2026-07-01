// ════════════════════════════════════════════════════════════════════
// O-AI QA — Defect Tracker
// Spec: Volume 19 Ch14 (Detect → Reproduce → Prioritize → Fix → Verify → Close;
// every defect gets a unique tracking identifier). A forward-only lifecycle with
// severity prioritization + audit. Mirrors the M14 incident pattern for defects.
// ════════════════════════════════════════════════════════════════════
'use strict';

const STAGES = ['detected', 'reproduced', 'prioritized', 'fixed', 'verified', 'closed'];
const SEVERITY = ['low', 'medium', 'high', 'critical'];
let _seq = 0;
function defectId() { _seq = (_seq + 1) % 1e9; return 'def_' + Date.now().toString(36) + '-' + _seq.toString(36); }

class DefectTracker {
  constructor(cfg = {}) { this._audit = cfg.audit || null; this._bus = cfg.bus || null; this._items = new Map(); }

  report(title, meta = {}) {
    const id = defectId();
    const rec = { id, title: String(title || 'defect'), severity: SEVERITY.includes(meta.severity) ? meta.severity : 'medium', stage: 'detected', detail: meta.detail || {}, area: meta.area || null, createdAt: Date.now(), history: [{ stage: 'detected', at: Date.now() }] };
    this._items.set(id, rec);
    this._emit('DefectReported', { id, severity: rec.severity });
    this._log('defect:detected', id, { severity: rec.severity, title: rec.title });
    return rec;
  }
  advance(id, stage, note) {
    if (!STAGES.includes(stage)) throw new Error('invalid stage: ' + stage);
    const rec = this._items.get(id); if (!rec) throw new Error('unknown defect: ' + id);
    if (STAGES.indexOf(stage) <= STAGES.indexOf(rec.stage)) throw new Error('cannot move ' + rec.stage + ' → ' + stage + ' (forward-only)');
    rec.stage = stage; rec.history.push({ stage, at: Date.now(), note });
    this._log('defect:' + stage, id, { note });
    return rec;
  }
  get(id) { return this._items.get(id) || null; }
  list(filter = {}) { return [...this._items.values()].filter(r => (!filter.stage || r.stage === filter.stage) && (!filter.severity || r.severity === filter.severity) && (!filter.area || r.area === filter.area)); }
  open() { return this.list().filter(r => r.stage !== 'closed'); }
  /** Prioritized: highest severity, oldest first (Ch14). */
  prioritized() { return this.open().sort((a, b) => SEVERITY.indexOf(b.severity) - SEVERITY.indexOf(a.severity) || a.createdAt - b.createdAt); }

  _emit(ev, p) { if (this._bus) try { this._bus.emit(ev, p); } catch (_) {} }
  _log(action, id, meta) { if (this._audit && this._audit.append) try { this._audit.append({ actor: 'qa', action, target: id, status: 'ok', meta }); } catch (_) {} }
}

module.exports = { DefectTracker, STAGES, SEVERITY };
