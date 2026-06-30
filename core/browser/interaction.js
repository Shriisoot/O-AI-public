// ════════════════════════════════════════════════════════════════════
// O-AI Browser — Page Interaction API
// Spec: Volume 8 Ch3 (click/type/scroll/select/upload/download/read DOM/execute
// scripts). Each action resolves the locator (fallback chain) then delegates to
// the driver, wrapped in the Ch16 RetryRecovery ladder. Observable + bounded.
// `evaluate` (arbitrary script) is the high-risk path (browser:script).
// ════════════════════════════════════════════════════════════════════
'use strict';

class PageInteraction {
  /** @param {{driver, locator, recovery, bus?}} cfg */
  constructor(cfg = {}) {
    this._driver = cfg.driver; this._locator = cfg.locator; this._recovery = cfg.recovery; this._bus = cfg.bus || null;
    if (!this._driver || !this._locator) throw new Error('PageInteraction requires driver + locator');
  }

  // Resolve the locator then run the driver op — re-running re-resolves (retry-locator).
  async _act(label, spec, fn) {
    const run = async () => {
      const found = await this._locator.resolve(this._driver, spec);
      if (!found) throw new Error('element not found: ' + JSON.stringify(spec));
      const r = await fn(found.locator, found.strategy);
      return Object.assign({ strategy: found.strategy }, r);
    };
    const out = this._recovery ? await this._recovery.run(run, { label, refresh: () => this._driver.refresh && this._driver.refresh() }) : { ok: true, result: await run() };
    this._emit('BrowserAction', { action: label });
    return this._recovery ? Object.assign({ ok: true }, out.result, { steps: out.steps }) : out.result;
  }

  click(spec) { return this._act('click', spec, (loc) => this._driver.click(loc)); }
  type(spec, text) { return this._act('type', spec, (loc) => this._driver.type(loc, text)); }
  select(spec, value) { return this._act('select', spec, (loc) => this._driver.select(loc, value)); }
  upload(spec, files) { return this._act('upload', spec, (loc) => this._driver.upload(loc, files)); }
  async scroll(opts) { const r = await this._driver.scroll(opts || {}); this._emit('BrowserAction', { action: 'scroll' }); return r; }
  async readDom(opts) { const r = await this._driver.readDom(opts || {}); this._emit('BrowserAction', { action: 'readDom' }); return r; }
  async evaluate(script) { const r = await this._driver.evaluate(script); this._emit('BrowserAction', { action: 'evaluate' }); return { ok: true, result: r }; }

  _emit(ev, p) { if (this._bus) try { this._bus.emit(ev, p); } catch (_) {} }
}

module.exports = { PageInteraction };
