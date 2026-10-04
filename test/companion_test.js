// Companion pure helpers (src/ui/companion.js). Run: node test/companion_test.js
'use strict';
const { createSuite } = require('./framework');

createSuite('companion').run(async (s) => {
  const hadDoc = typeof document !== 'undefined';
  const C = require('../src/ui/companion');
  s.ok('requiring in node touches no DOM', !hadDoc && typeof document === 'undefined');
  s.ok('node build exposes only pure helpers (no mount)', typeof C.mount === 'undefined' && typeof C.normalizeMood === 'function');

  const N = C.normalizeMood;
  [['happy', 'happy'], ['sad', 'sad'], ['thinking', 'thinking'], ['excited', 'excited'], ['idle', 'idle'],
   ['error', 'error'], ['success', 'success'], ['love', 'happy'], ['confused', 'thinking'], ['concerned', 'sad'],
   ['enthusiastic', 'excited'], ['warm', 'happy'], ['calm', 'idle'], ['neutral', 'idle'], ['  HAPPY ', 'happy']]
    .forEach(([i, o]) => s.eq('normalizeMood ' + JSON.stringify(i), N(i), o));
  s.eq('unknown mood → null', N('angry-ish'), null);
  s.eq('null mood → null', N(null), null);

  const V = C.resolveVisual;
  s.eq('mood overrides state', V('speaking', 'happy'), 'happy');
  s.eq('no mood → state', V('listening', null), 'listening');
  s.eq('idle mood → state', V('speaking', 'idle'), 'speaking');
  s.eq('thinking mood → thinking visual', V('idle', 'thinking'), 'thinking');
  s.eq('unknown state → idle', V('dancing', null), 'idle');
  s.ok('all base states listed', ['idle', 'listening', 'thinking', 'speaking', 'sleeping', 'offline'].every(x => C.STATES.includes(x)));

  s.eq('blink delay min', C.nextBlinkDelay(0), 3000);
  s.eq('blink delay max', C.nextBlinkDelay(1), 7000);
  s.ok('blink delay clamps', C.nextBlinkDelay(5) === 7000 && C.nextBlinkDelay(-3) === 3000);
  let inRange = true; for (let k = 0; k < 200; k++) { const d = C.nextBlinkDelay(); if (d < 3000 || d > 7000) inRange = false; }
  s.ok('random blink delays always in [3s,7s]', inRange);
});
