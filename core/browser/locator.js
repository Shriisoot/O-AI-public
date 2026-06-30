// ════════════════════════════════════════════════════════════════════
// O-AI Browser — Element Locator System (fallback chain)
// Spec: Volume 8 Ch4 ("fallback strategies improve reliability"). A locator spec
// is resolved as an ORDERED chain — css → xpath → text → aria → role → custom —
// trying each until the driver finds a match, returning which strategy hit. Pure
// logic over the IBrowserDriver.find seam; robust to DOM changes.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { LOCATOR_STRATEGIES } = require('./interfaces');

class ElementLocator {
  /** Build the ordered fallback chain from a spec { css?, xpath?, text?, aria?, role?, custom? }. */
  chain(spec = {}) {
    if (typeof spec === 'string') return [{ strategy: 'css', value: spec }];           // shorthand
    if (spec.strategy && spec.value != null) return [{ strategy: spec.strategy, value: spec.value }];
    const out = [];
    for (const s of LOCATOR_STRATEGIES) if (spec[s] != null) out.push({ strategy: s, value: spec[s] });
    return out;
  }

  /** Resolve via the driver, first matching strategy wins. @returns {{handle,strategy,locator}|null} */
  async resolve(driver, spec) {
    const chain = this.chain(spec);
    if (!chain.length) throw new Error('locator: empty spec');
    for (const loc of chain) {
      let handle = null;
      try { handle = await driver.find(loc); } catch (_) { handle = null; }
      if (handle) return { handle, strategy: loc.strategy, locator: loc };
    }
    return null;
  }
}

module.exports = { ElementLocator };
