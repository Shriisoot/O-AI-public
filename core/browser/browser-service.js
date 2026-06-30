// ════════════════════════════════════════════════════════════════════
// O-AI Browser — Browser Service (orchestrator + planner tools)
// Spec: Volume 8 Ch1 (planner-controlled), Ch19 (Browser API: OpenPage/Click/
// Type/Select/Upload/Download/Screenshot/Evaluate). Wires driver + locator +
// session + navigation + interaction + forms + auth + recovery; permission +
// governance gated + audited. NEVER self-browses: actions need a plan step.
// ════════════════════════════════════════════════════════════════════
'use strict';

class BrowserService {
  /** @param {{driver, locator, session, navigation, interaction, forms, auth, recovery, bus?, audit?}} cfg */
  constructor(cfg = {}) {
    this._driver = cfg.driver; this._locator = cfg.locator; this._session = cfg.session;
    this._nav = cfg.navigation; this._ix = cfg.interaction; this._forms = cfg.forms; this._auth = cfg.auth;
    this._bus = cfg.bus || null; this._audit = cfg.audit || null;
    if (!this._driver || !this._nav || !this._ix) throw new Error('BrowserService requires driver, navigation, interaction');
  }

  // ── Ch19 core methods ──
  async openPage(url) { const r = await this._nav.open(url); this._tel('OpenPage', { url, ok: r.ok }); return r; }
  async click(spec) { const r = await this._ix.click(spec); this._tel('Click', { ok: r.ok !== false }); return r; }
  async type(spec, text) { const r = await this._ix.type(spec, text); this._tel('Type', { ok: r.ok !== false }); return r; }
  async select(spec, value) { return this._ix.select(spec, value); }
  async upload(spec, files) { return this._ix.upload(spec, files); }
  async scroll(opts) { return this._ix.scroll(opts); }
  async readDom(opts) { const r = await this._ix.readDom(opts); this._tel('ReadDom', {}); return r; }
  async evaluate(script) { const r = await this._ix.evaluate(script); this._tel('Evaluate', {}); return r; }
  async screenshot() { const r = await this._driver.screenshot(); this._tel('Screenshot', {}); return r; }
  async fillForm(fields, opts) { const r = this._forms ? await this._forms.fill(fields, opts) : { ok: false, error: 'forms unavailable' }; this._tel('FillForm', { ok: r.ok, blocked: r.blocked }); return r; }

  // ── sessions/profiles ──
  newSession(opts) { return this._session ? this._session.create(opts) : null; }
  profiles() { return this._auth ? this._auth.list() : []; }

  /** Planner-controlled, permission + governance gated tools (Ch1/Ch19). */
  registerTools(tools) {
    if (!tools || typeof tools.register !== 'function') return this;
    tools.register({ id: 'browser_open', name: 'Browser Open', description: 'Open a URL', permissions: ['browser:navigate'], validate: (i) => i && i.url ? true : 'url required', run: (i) => this.openPage(i.url) });
    tools.register({ id: 'browser_click', name: 'Browser Click', description: 'Click an element', permissions: ['browser:interact'], validate: (i) => i && (i.locator || i.css || i.text) ? true : 'locator required', run: (i) => this.click(i.locator || i) });
    tools.register({ id: 'browser_type', name: 'Browser Type', description: 'Type into a field', permissions: ['browser:interact'], validate: (i) => i && (i.locator || i.css) && i.text != null ? true : 'locator + text required', run: (i) => this.type(i.locator || { css: i.css }, i.text) });
    tools.register({ id: 'browser_read', name: 'Browser Read', description: 'Read the page DOM', permissions: ['browser:read'], run: () => this.readDom() });
    tools.register({ id: 'browser_form', name: 'Browser Form', description: 'Fill + submit a form (schema-validated)', permissions: ['browser:interact'], validate: (i) => i && Array.isArray(i.fields) ? true : 'fields[] required', run: (i) => this.fillForm(i.fields, i.opts || {}) });
    tools.register({ id: 'browser_evaluate', name: 'Browser Evaluate', description: 'Run a page script (high risk)', permissions: ['browser:script'], validate: (i) => i && i.script ? true : 'script required', run: (i) => this.evaluate(i.script) });
    return this;
  }

  registerApi(api) {
    if (!api || typeof api.register !== 'function') return this;
    const OBJ = { type: 'object' };
    api.register({ name: 'browser.open', version: '1.0.0', scopes: ['browser:navigate'], request: { type: 'object', required: ['url'], properties: { url: { type: 'string' } } }, response: OBJ, handler: async (i) => this.openPage(i.url) });
    api.register({ name: 'browser.read', version: '1.0.0', scopes: ['browser:read'], response: OBJ, handler: async () => this.readDom() });
    api.register({ name: 'browser.act', version: '1.0.0', scopes: ['browser:interact'], request: { type: 'object', required: ['action'], properties: { action: { type: 'string' } } }, response: OBJ,
      handler: async (i) => { if (i.action === 'click') return this.click(i.locator); if (i.action === 'type') return this.type(i.locator, i.text); if (i.action === 'select') return this.select(i.locator, i.value); return { ok: false, error: 'unknown action: ' + i.action }; } });
    return this;
  }

  _tel(method, meta) {
    if (this._bus) try { this._bus.emit('ToolFinished', Object.assign({ browser: method }, meta)); } catch (_) {}
    if (this._audit && this._audit.append) try { this._audit.append({ actor: 'browser', action: 'browser:' + method, target: method, status: 'ok', meta }); } catch (_) {}
  }
}

module.exports = { BrowserService };
