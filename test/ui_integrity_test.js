// Renderer integrity for the Console UI rebuild: the renderer parses, every element the UI glue
// touches exists, every bridge call it makes is exposed by preload, every Settings tab has a pane,
// and the new layer stays on-brand (no blue/violet). Run: node test/ui_integrity_test.js
'use strict';
const fs = require('fs'), path = require('path');
const { createSuite } = require('./framework');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

createSuite('ui_integrity').run(async (s) => {
  const html = read('src/index.html'), glue = read('src/ui/app-ui.js'), css = read('src/ui/app.css'), preload = read('preload.js');

  // 1. Every inline script parses.
  const rx = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi; let m, n = 0, bad = [];
  while ((m = rx.exec(html))) { n++; try { new Function(m[1]); } catch (e) { bad.push(e.message); } }
  s.ok('renderer inline scripts parse (' + n + ')', n > 0 && bad.length === 0);

  // 2. UI layer is loaded, in order, after the renderer.
  const order = ['/src/ui/tokens.css', '/src/ui/app.css', '/core/models/catalog.js', '/core/scheduler/timeparse.js', '/src/ui/markdown.js', '/src/ui/companion.js', '/src/ui/app-ui.js'];
  const pos = order.map(f => html.indexOf(f));
  s.ok('tokens/app css + ui scripts are all referenced', pos.every(p => p > 0));
  s.ok('ui scripts load in dependency order', pos.slice(2).every((p, i, a) => i === 0 || p > a[i - 1]));
  s.ok('glue loads after the renderer closure', html.lastIndexOf('window.OAIApp') < html.indexOf('/src/ui/app-ui.js'));
  ['tokens.css', 'app.css', 'app-ui.js', 'markdown.js', 'companion.js'].forEach(f => s.ok(f + ' exists', fs.existsSync(path.join(ROOT, 'src/ui', f))));
  s.ok('no remote font CDN (local-first, CSP font-src self)', !/fonts\.googleapis|fonts\.gstatic/.test(html) && /font-src 'self'/.test(html));

  // 3. Every element id the glue reads exists in the markup (companion-slot is created at runtime).
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(x => x[1]));
  const used = [...new Set([...glue.matchAll(/\$\('([a-z0-9-]+)'\)/gi)].map(x => x[1]))].filter(i => i !== 'companion-slot');
  const missing = used.filter(i => !ids.has(i));
  s.ok('every element app-ui.js touches exists (' + used.length + ')', missing.length === 0, missing.join(', '));

  // 4. Every window.oai method the glue calls is exposed by preload.
  const calls = [...new Set([...glue.matchAll(/\bOAI\.([a-zA-Z]+)\s*\(/g)].map(x => x[1]))];
  const exposed = new Set([...preload.matchAll(/^\s*([a-zA-Z]+)\s*:/gm)].map(x => x[1]));
  const gaps = calls.filter(c => !exposed.has(c));
  s.ok('every bridge call in app-ui.js exists in preload (' + calls.length + ')', gaps.length === 0, gaps.join(', '));

  // 5. Bridge members the glue relies on are actually exported by the renderer.
  const bridge = (html.match(/window\.OAIApp\s*=\s*\{([\s\S]*?)\n\};/) || [])[1] || '';
  ['DATA', 'navTo', 'notify', 'addMsg', 'speak', 'setNetwork', 'setBrainFlags', 'focusComposer', 'quickNewChat', 'updateChatHdr', 'cursorSay', 'save']
    .forEach(k => s.ok('OAIApp exports ' + k, new RegExp('\\b' + k + '\\b').test(bridge)));

  // 6. Settings: every tab has a pane, every pane has a tab.
  const tabs = [...html.matchAll(/class="stab[^"]*" data-pane="([^"]+)"/g)].map(x => x[1]);
  const panes = [...html.matchAll(/class="spane[^"]*" id="([^"]+)"/g)].map(x => x[1]);
  s.ok('settings tabs ↔ panes match (' + tabs.length + ')', tabs.length >= 8 && tabs.every(t => panes.includes(t)) && panes.every(p => tabs.includes(p)));
  s.ok('Brain settings carry the provider controls', ['prov-active', 'prov-sel', 'prov-key', 'prov-model', 'prov-chips', 'prov-test', 'prov-save'].every(i => ids.has(i)));
  s.ok('Reach me settings are complete', ['tog-reach', 'reach-handle', 'reach-link-btn', 'reach-test-btn', 'reach-quiet-start', 'reach-quiet-end', 'tog-reach-away'].every(i => ids.has(i)));
  s.ok('retired controls are gone (accent colour, system voice, boot sequence)', !ids.has('accent-col') && !ids.has('voice-sel') && !ids.has('jarvis-test-btn'));
  s.ok('JARVIS HUD markup is gone', !ids.has('jarvis-hud') && !ids.has('jarvis-boot'));

  // 7. Behaviour fixes that must not regress.
  s.ok('initSettings runs after the store loads (inside launchUI)', /function launchUI\(\)\{\s*if\(!window\.__oaiSettingsInit\)/.test(html));
  s.ok('clap activation is opt-in', !/clapActivation!==false/.test(html));
  s.ok('O-Code file names are escaped', /esc\(e\.name\)/.test(html));
  s.ok('stored O-AI replies render through the escaping markdown renderer', /addMsg\('ai',renderAiHtml\(m\.content\)/.test(html));
  s.ok('sendMsg ends every early return through _endTurn', (html.match(/_endTurn\(/g) || []).length >= 4);   // reminder, command, tool, auto-agent exits
  s.ok('plain-text teaching key is scrubbed from the store', /delete DATA\.aitKey/.test(html));

  // 8. App ↔ extension sync: one brain, one reminder list, one look.
  const main = read('main.js'), sp = read('chrome-extension/sidepanel.js'), spCss = read('chrome-extension/sidepanel.css');
  const chatRoute = (main.match(/url === '\/chat' \|\| url === '\/plan'[\s\S]*?\n    \}/) || [''])[0];
  s.ok('bridge /chat answers with the app\'s active brain (llmChat), not only a local GGUF', /llmChat\(/.test(chatRoute) && !/e\.chat\(/.test(chatRoute));
  s.ok('bridge /status reports the active brain', /url === '\/status'[\s\S]{0,400}_activeBrain\(\)/.test(main));
  s.ok('bridge exposes /remind and /reminders on the shared scheduler', /url === '\/remind'/.test(main) && /url === '\/reminders'/.test(main));
  s.ok('extension routes reminders to the app scheduler', /\/remind'/.test(sp));
  s.ok('extension shows the synced brain from /status', /j\.brain/.test(sp));
  s.ok('extension panel uses the Console palette (no emerald)', !/#34d399|52,211,153/.test(spCss) && /--signal:\s*#ff5a1f/.test(spCss));
  s.ok('extension bundles the brand fonts', ['bricolage-grotesque-latin.woff2', 'jetbrains-mono-latin.woff2'].every(f => fs.existsSync(path.join(ROOT, 'chrome-extension/fonts', f))));

  // 9. Brand: the new layer has no blue / violet / cyan.
  const off = /#(?:3b82f6|60a5fa|6366f1|818cf8|8b5cf6|a78bfa|06b6d4|22d3ee|0ea5e9)\b|rgba\(\s*(?:99,\s*102,\s*241|59,\s*130,\s*246|139,\s*92,\s*246)/i;
  s.ok('app.css is on-brand (no blue/violet/cyan)', !off.test(css));
  s.ok('app-ui.js is on-brand (no blue/violet/cyan)', !off.test(glue));
  s.ok('reduced motion is honoured', /prefers-reduced-motion/.test(read('src/ui/tokens.css')) && /body\.reduced-motion/.test(read('src/ui/tokens.css')));
});
