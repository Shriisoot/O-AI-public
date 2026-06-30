// ════════════════════════════════════════════════════════════════════
// O-AI Browser — Interface Contracts (DIP foundation)
// Spec: Volume 8 Ch3/Ch4/Ch19; MEP Part 5 (SOLID/DIP), Part 15 (safe automation).
// The framework logic (locators, sessions, recovery, validation) depends ONLY on
// IBrowserDriver — the real actions run in the Chrome extension / a real driver,
// swappable without touching the logic (GR7, OCP). Mirrors Vision/Voice seams.
// ════════════════════════════════════════════════════════════════════
'use strict';

/**
 * @interface IBrowserDriver — performs the real browser actions on the active tab.
 *   id: string
 *   find(locator): Promise<handle|null>          // locator = { strategy, value }
 *   click(locator): Promise<any>
 *   type(locator, text): Promise<any>
 *   select(locator, value): Promise<any>
 *   scroll(opts): Promise<any>
 *   upload(locator, files): Promise<any>
 *   readDom(opts?): Promise<{ url, title, elements }>
 *   evaluate(script): Promise<any>               // arbitrary script → browser:script
 *   navigate(url): Promise<{ url, status, redirected }>
 *   screenshot(): Promise<{ ref|data }>
 *   refresh(): Promise<any>
 *   url(): string
 */
const IBrowserDriver = ['id', 'find', 'click', 'type', 'navigate', 'readDom'];

/**
 * @interface ILocatorStrategy — name a way to find an element (Ch4).
 *   strategy: string                              // css | xpath | text | aria | role | custom
 */
const LOCATOR_STRATEGIES = ['css', 'xpath', 'text', 'aria', 'role', 'custom'];

function assertImplements(obj, contract, label) {
  label = label || 'component';
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) throw new TypeError(label + ' must implement ' + JSON.stringify(contract));
  for (const m of contract) if (typeof obj[m] !== 'function' && !(m in obj)) throw new TypeError(label + ' is missing required member "' + m + '"');
  return true;
}

module.exports = { IBrowserDriver, LOCATOR_STRATEGIES, assertImplements };
