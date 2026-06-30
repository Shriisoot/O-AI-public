// ════════════════════════════════════════════════════════════════════
// O-AI Browser — Form Automation
// Spec: Volume 8 Ch7 (fill text fields, select options, upload files, submit,
// validate results; "all inputs are schema validated before submission"). Reuses
// the M11 schema validator. NEVER fills credential/payment fields (escalates to
// the user — prohibited-action boundary).
// ════════════════════════════════════════════════════════════════════
'use strict';
const { validate } = require('../sdk/schema');

const CREDENTIAL_FIELD = /pass(word|wd)?|cvv|cvc|card.?number|ssn|secret|otp|mfa|pin\b/i;

class FormAutomation {
  /** @param {{interaction}} cfg */
  constructor(cfg = {}) { this._ix = cfg.interaction; if (!this._ix) throw new Error('FormAutomation requires a PageInteraction'); }

  /**
   * Fill + (optionally) submit a form. Inputs are schema-validated FIRST (Ch7).
   * @param {Array<{name?, locator, value, type?}>} fields
   * @param {{schema?, submit?}} opts  schema validates a { name: value } map
   * @returns {{ ok, filled, validation?, blocked? }}
   */
  async fill(fields = [], opts = {}) {
    // safety: refuse credential/payment fields (prohibited-action boundary).
    const blocked = fields.filter(f => CREDENTIAL_FIELD.test(f.name || '') || f.sensitive);
    if (blocked.length) return { ok: false, blocked: blocked.map(f => f.name || '(field)'), error: 'credential/payment fields must be entered by the user' };

    // schema validation BEFORE any input (Ch7).
    if (opts.schema) {
      const map = {}; for (const f of fields) if (f.name) map[f.name] = f.value;
      const v = validate(map, opts.schema);
      if (!v.ok) return { ok: false, validation: v.errors, error: 'form input schema validation failed' };
    }

    let filled = 0;
    for (const f of fields) {
      if (f.type === 'select') await this._ix.select(f.locator, f.value);
      else if (f.type === 'upload') await this._ix.upload(f.locator, f.value);
      else await this._ix.type(f.locator, f.value);
      filled++;
    }
    let submitted = false;
    if (opts.submit) { await this._ix.click(opts.submit); submitted = true; }
    return { ok: true, filled, submitted };
  }

  async validateResult(predicate) { let ok = false; try { ok = await predicate(); } catch (_) { ok = false; } return { ok }; }
}

module.exports = { FormAutomation, CREDENTIAL_FIELD };
