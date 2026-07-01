// ════════════════════════════════════════════════════════════════════
// O-AI Production — System Integrator
// Spec: Volume 20 Ch2 (integrated components Planner/Memory/Agents/Tools/APIs/
// Security/Deployment; "all interfaces undergo compatibility verification"). Each
// subsystem registers its declared interface + a live instance + a health probe;
// verify() confirms present + interface-compatible + healthy. Pure + testable.
// ════════════════════════════════════════════════════════════════════
'use strict';

class SystemIntegrator {
  constructor() { this._subsystems = new Map(); }

  /** @param spec { interface:string[], instance, health:()=>({status})|status-string } */
  register(name, spec = {}) { this._subsystems.set(name, { name, interface: spec.interface || [], instance: spec.instance || null, health: spec.health || null, critical: spec.critical !== false }); return this; }
  list() { return [...this._subsystems.keys()]; }

  /** Verify every subsystem is present, interface-compatible, and healthy. */
  async verify() {
    const subsystems = [];
    for (const s of this._subsystems.values()) {
      const present = !!s.instance || typeof s.health === 'function';
      let compatible = true; const missingMethods = [];
      if (s.instance && s.interface.length) for (const m of s.interface) if (typeof s.instance[m] !== 'function') { compatible = false; missingMethods.push(m); }
      let health = 'unknown';
      if (typeof s.health === 'function') { try { const r = await s.health(); health = (r && r.status) || (r === true ? 'healthy' : String(r)); } catch (e) { health = 'unhealthy'; } }
      else if (present) health = 'healthy';
      subsystems.push({ name: s.name, present, compatible, missingMethods, health, critical: s.critical });
    }
    const missing = subsystems.filter(s => s.critical && !s.present).map(s => s.name);
    const incompatible = subsystems.filter(s => !s.compatible).map(s => s.name);
    const unhealthy = subsystems.filter(s => s.critical && s.health === 'unhealthy').map(s => s.name);
    const ok = missing.length === 0 && incompatible.length === 0 && unhealthy.length === 0;
    return { ok, subsystems, missing, incompatible, unhealthy, count: subsystems.length };
  }
}

module.exports = { SystemIntegrator };
