// ═══════════════════════════════════════════════════════════════════════
// O-AI desktop — UI glue for the Console redesign.
// Wires the new shared modules (companion, markdown, model catalog, time parser) and the
// main-process features (brain status, reminders, Reach me) into the existing renderer.
// The renderer's own code lives in one big closure in index.html; it hands this file a
// small bridge, window.OAIApp, with live getters for DATA and the functions we need.
// Everything here is defensive: a missing element or IPC never throws into the app.
// ═══════════════════════════════════════════════════════════════════════
(function () {
  'use strict';
  var OAI = window.oai || window.OAI || null;
  var App = function () { return window.OAIApp || null; };
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function data() { var a = App(); return (a && a.DATA) || {}; }
  function save() { var a = App(); if (a && a.save) a.save(); }
  function notify(m, c) { var a = App(); if (a && a.notify) a.notify(m, c); }
  function safe(fn) { try { return fn(); } catch (e) { try { console.warn('[O-AI ui]', e && e.message || e); } catch (_) {} } }

  var UI = window.OAIUI = window.OAIUI || {};
  var storeReady = false;   // true after launchUI() has loaded DATA (the 'oai:ready' event)

  // ── Companion ────────────────────────────────────────────────────────
  var buddy = null, sleepTimer = null;
  function companionName() { var n = String(data().companionName || '').trim(); return n || 'Bit'; }
  function companionOn() { return data().companionVisible !== false; }
  function mountCompanion() {
    if (buddy || !window.OAICompanion || !OAICompanion.mount) return;
    var wrap = $('inp-wrap'); if (!wrap) return;
    var slot = $('companion-slot');
    if (!slot) { slot = document.createElement('div'); slot.id = 'companion-slot'; wrap.insertBefore(slot, wrap.firstChild); }
    buddy = OAICompanion.mount(slot, { name: companionName(), onClick: onBuddyClick });
    buddy.setVisible(companionOn());
  }
  function onBuddyClick(b) {
    var a = App();
    var parts = [];
    var brain = window.__oaiBrainLabel;
    parts.push(brain ? 'Thinking with ' + brain + '.' : 'No brain loaded yet — pick one in Models or Settings → Brain.');
    var next = nextReminder();
    if (next) parts.push('Next: ' + next.text + ' — ' + (next.whenLabel || 'soon') + '.');
    else parts.push('No reminders. Try "remind me at 6 to…"');
    b.say(parts.join(' '), 5200);
    if (a && a.focusComposer && !a.sending) safe(function () { var i = $('msg-inp'); if (i) i.focus(); });
  }
  // The renderer calls these globals from many places (old pet API) — route them to the companion.
  window.setPetMood = function (mood, ms) {
    var c = window.OAICompanion && OAICompanion.current; if (!c) return;
    if (!mood || mood === 'idle') { c.setMood('idle'); return; }
    c.setMood(mood, ms);
    wake();
  };
  window.petSay = function (text, ms) { var c = window.OAICompanion && OAICompanion.current; if (c) c.say(text, ms); };
  // Drifts to sleep after 4 idle minutes; any activity wakes it.
  function wake() {
    var c = window.OAICompanion && OAICompanion.current;
    if (c && c.getState() === 'sleeping') c.setState('idle');
    clearTimeout(sleepTimer);
    sleepTimer = setTimeout(function () {
      var cc = window.OAICompanion && OAICompanion.current;
      if (cc && cc.getState() === 'idle') cc.setState('sleeping');
    }, 4 * 60 * 1000);
  }
  ['keydown', 'pointerdown'].forEach(function (ev) { document.addEventListener(ev, wake, { passive: true, capture: true }); });

  function wireCompanionSettings() {
    var t = $('tog-companion'), n = $('companion-name');
    if (t) {
      t.classList.toggle('on', companionOn());
      t.addEventListener('click', function () {
        t.classList.toggle('on'); var on = t.classList.contains('on');
        data().companionVisible = on; save();
        if (buddy) buddy.setVisible(on);
        if (on && buddy) { buddy.setMood('happy', 1800); buddy.say('Back again.', 1800); }
      });
    }
    if (n) {
      n.value = String(data().companionName || '');
      n.addEventListener('change', function () {
        var v = n.value.replace(/[^\p{L}\p{N} '\-]/gu, '').trim().slice(0, 16);
        n.value = v; data().companionName = v; save();
        if (buddy) { buddy.setName(v || 'Bit'); buddy.say('Call me ' + (v || 'Bit') + '.', 2200); }
      });
    }
  }

  // ── Brain badge (titlebar) + composer hint ──────────────────────────
  var lastBrain = null;
  function brainShort(b) {
    if (!b) return 'Starting…';
    if (b.kind === 'none') return 'No model';
    var label = b.label || b.model || 'Model';
    if (b.kind === 'local') return label + ' · on this PC';
    if (b.kind === 'remote') return 'Remote worker';
    return label;
  }
  function paintBrain(b) {
    lastBrain = b || lastBrain;
    b = lastBrain; if (!b) return;
    var a = App();
    if (a && a.setBrainFlags) a.setBrainFlags(b.kind === 'cloud', b.kind === 'remote');
    window.__oaiBrainLabel = b.kind === 'none' ? '' : (b.label || '');
    window.__oaiBrainKind = b.kind || '';
    var badge = $('brain-badge'), lbl = $('brain-label'), tier = $('brain-tier');
    if (badge) {
      badge.classList.remove('local', 'cloud', 'remote', 'none', 'frontier');
      badge.classList.add(b.kind || 'none');
      if (b.highEnd) badge.classList.add('frontier');
      badge.title = b.kind === 'none' ? 'No brain yet — click to choose one'
        : (b.kind === 'local' ? 'Answering on this PC' : 'Answering via ' + (b.providerLabel || b.provider || 'cloud')) + (b.highEnd ? ' · frontier model' : '') + ' — click to change';
    }
    if (lbl) lbl.textContent = brainShort(b);
    if (tier) tier.textContent = b.highEnd ? 'Frontier' : '';
    // Reflect main's network gate in the chip — but never before the store has loaded.
    if (typeof b.network === 'boolean' && a && a.setNetwork && storeReady) safe(function () { a.setNetwork(b.network, { fromMain: true }); });
    paintBrainHint();
    if (a && a.updateActiveAiHeader) safe(a.updateActiveAiHeader);
    if (a && a.curProjId && a.updateChatHdr) safe(function () { a.updateChatHdr(); });
    var c = window.OAICompanion && OAICompanion.current;
    if (c) { var st = c.getState(); if (b.kind === 'none' && st === 'idle') c.setState('offline'); else if (b.kind !== 'none' && st === 'offline') c.setState('idle'); }
    paintReachGate();
  }
  function paintBrainHint() {
    var mh = $('model-hint'); if (!mh || !lastBrain) return;
    var b = lastBrain;
    mh.textContent = b.kind === 'none' ? 'No brain yet — choose one in Models or Settings → Brain' : brainShort(b) + (b.kind === 'cloud' ? ' · cloud' : '');
  }
  UI.paintBrainHint = paintBrainHint;
  function refreshBrain() { if (OAI && OAI.brainStatus) OAI.brainStatus().then(paintBrain).catch(function () {}); }

  // ── Library collapse (sidebar) ──────────────────────────────────────
  function wireNavMore() {
    var box = $('nav-more'), btn = $('nav-more-toggle'); if (!box || !btn) return;
    var open = false; try { open = localStorage.getItem('oai.navMore') === '1'; } catch (_) {}
    // Never hide the view the user is on.
    if (box.querySelector('.ni.act')) open = true;
    box.classList.toggle('open', open); btn.setAttribute('aria-expanded', String(open));
    btn.addEventListener('click', function () {
      var o = !box.classList.contains('open');
      box.classList.toggle('open', o); btn.setAttribute('aria-expanded', String(o));
      try { localStorage.setItem('oai.navMore', o ? '1' : '0'); } catch (_) {}
    });
  }

  // ── Reminders ───────────────────────────────────────────────────────
  var jobs = [];
  function nextReminder() { return jobs.filter(function (j) { return j && j.at; }).sort(function (a, b) { return a.at - b.at; })[0] || null; }
  function paintReminders(list) {
    if (Array.isArray(list)) jobs = list;
    var cnt = $('rem-count');
    if (cnt) { cnt.textContent = jobs.length > 9 ? '9+' : String(jobs.length || ''); cnt.classList.toggle('has', jobs.length > 0); }
    var box = $('rem-list'); if (!box) return;
    if (!jobs.length) {
      box.innerHTML = '<div class="rem-empty">Nothing scheduled.<br>Tell O-AI “remind me at 6 to leave”, or “call me in 20 minutes”.</div>';
      return;
    }
    var bell = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M8 2.2a4 4 0 0 0-4 4v2.4L2.8 11h10.4L12 8.6V6.2a4 4 0 0 0-4-4Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
    var phone = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M5.6 2.6 4 2.5c-.8 0-1.5.7-1.4 1.5.4 4.8 4.6 9 9.4 9.4.8.1 1.5-.6 1.5-1.4l-.1-1.6-2.6-.9-1.2 1.2a7 7 0 0 1-3.3-3.3l1.2-1.2-.9-2.6Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></svg>';
    box.innerHTML = jobs.slice().sort(function (a, b) { return a.at - b.at; }).map(function (j) {
      return '<div class="rem-item' + (j.kind === 'call' ? ' call' : '') + '" data-id="' + esc(j.id) + '">'
        + '<div class="rem-ico">' + (j.kind === 'call' ? phone : bell) + '</div>'
        + '<div class="rem-body"><div class="rem-text">' + esc(j.text || 'Reminder') + '</div>'
        + '<div class="rem-when">' + esc(j.whenLabel || '') + (j.repeat ? ' · ' + esc(j.repeat) : '') + (j.kind === 'call' ? ' · call' : '') + '</div></div>'
        + '<button class="rem-x" type="button" title="Snooze 10 min" data-act="snooze">⏱</button>'
        + '<button class="rem-x" type="button" title="Cancel" data-act="cancel">✕</button></div>';
    }).join('');
  }
  function refreshReminders() { if (OAI && OAI.scheduleList) OAI.scheduleList().then(function (r) { if (r && r.ok) paintReminders(r.jobs || []); }).catch(function () {}); }
  function wireReminders() {
    var btn = $('rem-btn'), pop = $('rem-pop'), list = $('rem-list');
    if (btn && pop) {
      btn.addEventListener('click', function (e) { e.stopPropagation(); var o = !pop.classList.contains('open'); pop.classList.toggle('open', o); if (o) refreshReminders(); });
      document.addEventListener('click', function (e) { if (pop.classList.contains('open') && !pop.contains(e.target) && e.target !== btn) pop.classList.remove('open'); });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape') pop.classList.remove('open'); });
    }
    if (list) list.addEventListener('click', function (e) {
      var b = e.target.closest('.rem-x'); if (!b) return;
      var row = b.closest('.rem-item'); var id = row && row.dataset.id; if (!id || !OAI) return;
      if (b.dataset.act === 'cancel' && OAI.scheduleCancel) OAI.scheduleCancel(id).then(refreshReminders).catch(function () {});
      if (b.dataset.act === 'snooze' && OAI.scheduleSnooze) OAI.scheduleSnooze(id, 10 * 60000).then(function () { refreshReminders(); notify('Snoozed 10 minutes.'); }).catch(function () {});
    });
    if (OAI && OAI.onScheduleChanged) OAI.onScheduleChanged(function (d) { paintReminders((d && d.jobs) || []); });
    if (OAI && OAI.onReminderFired) OAI.onReminderFired(onReminderFired);
    if (OAI && OAI.onReachResult) OAI.onReachResult(onReachResult);
    refreshReminders();
  }
  function onReminderFired(d) {
    var j = (d && d.job) || {}; var a = App();
    var text = j.text || 'Your reminder';
    var line = (j.kind === 'call' ? '📞 ' : '⏰ ') + text + (j.missed ? ' (this was due while O-AI was closed)' : '');
    safe(function () { if (a && a.addMsg) a.addMsg('ai', '<strong>' + esc(j.kind === 'call' ? 'Call' : 'Reminder') + '</strong> — ' + esc(text) + (j.missed ? ' <em>(missed while O-AI was closed)</em>' : '')); });
    notify(line);
    var c = window.OAICompanion && OAICompanion.current;
    if (c) { c.setMood('excited', 3200); c.say(text, 6000); }
    safe(function () { if (a && a.cursorSay) a.cursorSay((j.kind === 'call' ? 'Calling you: ' : 'Reminder: ') + text, 7000); });
    // Speak it — the whole point of a reminder is that you notice it.
    if (!j.missed && data().ttsKokoro !== false && a && a.speak) safe(function () { a.speak('Reminder. ' + text); });
  }
  function onReachResult(d) {
    var r = (d && d.result) || {};
    if (r.method === 'answered') { var c = window.OAICompanion && OAICompanion.current; if (c) { c.setState('speaking'); c.say('On a call with you.', 4000); } notify(r.outgoing ? 'You picked up — O-AI is on the call.' : 'O-AI answered your call.'); return; }
    if (r.method === 'call-ended') { var c2 = window.OAICompanion && OAICompanion.current; if (c2) c2.setState('idle'); return; }
    if (r.ok) notify(r.method === 'call' ? 'Called you on Instagram.' : 'Sent you a message on Instagram.');
    else if (r.detail) notify('Couldn’t reach you on Instagram — ' + r.detail + '.', 'var(--warn)');
  }

  // "remind me at 6 to…", "call me in 20 minutes", "wake me up at 7", plus /remind and /call.
  UI.handleScheduleIntent = async function (txt) {
    if (!OAI || !OAI.scheduleAdd || !window.OAITime) return null;
    var t = String(txt || '').trim();
    if (/^\/reminders?$/i.test(t)) {
      var r0 = await OAI.scheduleList().catch(function () { return null; });
      var js = (r0 && r0.jobs) || [];
      if (!js.length) return { handled: true, text: 'You have no reminders.', html: 'You have no reminders scheduled. Try <em>“remind me at 6 to call mom”</em>.' };
      var lines = js.slice().sort(function (a, b) { return a.at - b.at; }).map(function (j) { return '• ' + j.text + ' — ' + (j.whenLabel || '') + (j.repeat ? ' (' + j.repeat + ')' : '') + (j.kind === 'call' ? ' · call' : ''); });
      return { handled: true, text: 'Your reminders:\n' + lines.join('\n'), html: 'Your reminders:<br>' + lines.map(esc).join('<br>') };
    }
    var slash = t.match(/^\/(remind|call)\s+(.+)$/i);
    if (slash) t = (slash[1].toLowerCase() === 'call' ? 'call me ' : 'remind me ') + slash[2];
    var intent = OAITime.parseIntent(t, new Date());
    if (!intent || !intent.when) return null;
    var res = await OAI.scheduleAdd({ kind: intent.kind, text: intent.text, at: intent.when.at, recurrence: intent.when.recurrence || null, source: 'chat' }).catch(function (e) { return { ok: false, error: e.message }; });
    if (!res || !res.ok) {
      var why = (res && res.error) || 'unknown error';
      return { handled: true, ok: false, text: 'I couldn’t set that: ' + why, html: 'I couldn’t set that reminder — ' + esc(why) + '.' };
    }
    var job = res.job || {};
    var when = job.whenLabel || OAITime.formatWhen(intent.when.at);
    var rep = job.repeat ? ' (' + job.repeat + ')' : '';
    var c = window.OAICompanion && OAICompanion.current; if (c) c.setMood('success', 2400);
    if (intent.kind === 'call') {
      var rc = OAI.reachGet ? await OAI.reachGet().catch(function () { return null; }) : null;
      var ready = rc && rc.enabled && rc.linked && rc.ownerHandle;
      var note = ready ? ' I’ll call you on Instagram (@' + rc.ownerHandle + ').'
        : ' I’ll alert you here — to get a real call, set up <a href="#" data-oai-open="st-reach">Reach me</a>' + (rc && !rc.eligible ? ' (it needs a frontier brain)' : '') + '.';
      return { handled: true, text: 'Call set for ' + when + rep + ': ' + intent.text + '.' + (ready ? ' I’ll call you on Instagram.' : ''),
        html: 'Call set for <strong>' + esc(when) + '</strong>' + esc(rep) + ' — ' + esc(intent.text) + '.' + note };
    }
    return { handled: true, text: 'Reminder set for ' + when + rep + ': ' + intent.text + '.',
      html: 'Reminder set for <strong>' + esc(when) + '</strong>' + esc(rep) + ' — ' + esc(intent.text) + '.' };
  };

  // ── Settings helpers ────────────────────────────────────────────────
  function openSettings(pane) {
    var a = App(); if (a && a.navTo) a.navTo('v-settings');
    var tab = document.querySelector('.stab[data-pane="' + pane + '"]'); if (tab) tab.click();
  }
  UI.openSettings = openSettings;
  document.addEventListener('click', function (e) {
    var l = e.target.closest && e.target.closest('[data-oai-open]');
    if (l) { e.preventDefault(); openSettings(l.getAttribute('data-oai-open')); }
  });

  // ── Reach me ────────────────────────────────────────────────────────
  var reachState = null;
  function paintReachGate() {
    var gate = $('reach-gate'); if (!gate) return;
    var eligible = reachState ? !!reachState.eligible : !!(lastBrain && lastBrain.highEnd);
    gate.style.display = eligible ? 'none' : '';
    var d = $('reach-gate-desc');
    if (d && lastBrain && !eligible) d.innerHTML = 'Calling you is a big responsibility, so it only turns on when a very capable model is answering — NVIDIA Nemotron 3 Ultra 550B, Kimi K3, Claude Sonnet or Opus, GPT-5. Right now: <b>' + esc(lastBrain.label || 'no model') + '</b>. Pick one in <a href="#" data-oai-open="st-brain">Brain</a>.';
    var t = $('tog-reach'); if (t) t.style.opacity = eligible ? '' : '.45';
  }
  async function refreshReach() {
    if (!OAI || !OAI.reachGet) return;
    var r = await OAI.reachGet().catch(function () { return null; }); if (!r || !r.ok) return;
    reachState = r;
    var set = function (id, fn) { var el = $(id); if (el) fn(el); };
    set('tog-reach', function (el) { el.classList.toggle('on', !!r.enabled); });
    set('tog-reach-away', function (el) { el.classList.toggle('on', r.awayCall !== false); });
    set('reach-handle', function (el) { if (document.activeElement !== el) el.value = r.ownerHandle ? '@' + r.ownerHandle : ''; });
    set('reach-away-min', function (el) { el.value = r.awayMinutes || 10; });
    set('reach-quiet-start', function (el) { el.value = pad(r.quietStart || '23:00'); });
    set('reach-quiet-end', function (el) { el.value = pad(r.quietEnd || '07:00'); });
    set('reach-link-status', function (el) {
      el.innerHTML = r.linked ? '<span class="status-line ok">● Linked</span> — O-AI calls from this account. Its password never touches O-AI.'
        : 'Not linked. O-AI calls from a spare account you sign into yourself — O-AI never sees its password.';
    });
    set('reach-link-btn', function (el) { el.textContent = r.linked ? 'Sign in again…' : 'Sign in…'; });
    set('reach-unlink-btn', function (el) { el.style.display = r.linked ? '' : 'none'; });
    set('reach-status', function (el) {
      if (r.lastCall) el.textContent = 'Last call attempt: ' + new Date(r.lastCall).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) + '.';
    });
    set('tog-reach-answer', function (el) { el.classList.toggle('on', !!r.answerCalls); });
    set('tog-reach-dm', function (el) { el.classList.toggle('on', !!r.replyDms); });
    set('tog-reach-dm-named', function (el) { el.classList.toggle('on', r.replyDmsOnlyWhenNamed !== false); });
    set('reach-owner-name', function (el) { if (document.activeElement !== el) el.value = r.ownerName || ''; });
    set('reach-pass-desc', function (el) {
      if (r.passLocked) { el.innerHTML = '<span class="status-line err">● Locked</span> — too many wrong passcodes on calls today. Set the passcode again here to unlock.'; return; }
      el.innerHTML = r.hasPasscode ? '<span class="status-line ok">● Passcode set</span> — say it on the call before O-AI does anything on your PC. Enter a new one to change it, or clear it to make calls chat-only.'
        : '4–8 digits you say on the call before O-AI does anything on your PC. Without one, calls are chat-only. Stored only as a hash.';
    });
    set('reach-answer-status', function (el) {
      if (!r.answerCalls) return;
      el.innerHTML = r.listening ? '<span class="status-line ok">● Listening</span> — call the spare account from <b>@' + esc(r.ownerHandle || 'you') + '</b> and O-AI picks up.'
        : (!r.linked ? '<span class="status-line warn">● Waiting</span> — sign in to the spare account above.' : (!r.enabled ? '<span class="status-line warn">● Waiting</span> — turn on "Let O-AI call me" above.' : '<span class="status-line warn">● Starting…</span>'));
    });
    paintReachGate();
  }
  function pad(t) { var m = String(t).match(/^(\d{1,2}):(\d{2})$/); return m ? ('0' + m[1]).slice(-2) + ':' + m[2] : t; }
  function reachStatus(msg, cls) { var el = $('reach-status'); if (el) { el.innerHTML = '<span class="status-line ' + (cls || '') + '">' + esc(msg) + '</span>'; } }
  async function saveReach(extra) {
    if (!OAI || !OAI.reachSet) return null;
    var patch = Object.assign({
      ownerHandle: ($('reach-handle') || {}).value || '',
      awayCall: !!($('tog-reach-away') && $('tog-reach-away').classList.contains('on')),
      awayMinutes: Number(($('reach-away-min') || {}).value) || 10,
      quietStart: ($('reach-quiet-start') || {}).value || '23:00',
      quietEnd: ($('reach-quiet-end') || {}).value || '07:00',
    }, extra || {});
    var r = await OAI.reachSet(patch).catch(function (e) { return { ok: false, error: e.message }; });
    if (!r || !r.ok) { reachStatus((r && r.error) || 'Could not save.', 'err'); notify((r && r.error) || 'Could not save Reach me.', 'var(--red-c)'); }
    await refreshReach();
    return r;
  }
  function wireReach() {
    var t = $('tog-reach');
    if (t) t.addEventListener('click', async function () {
      var want = !t.classList.contains('on');
      if (want && !(($('reach-handle') || {}).value || '').trim()) { reachStatus('Add your Instagram username first.', 'warn'); var h = $('reach-handle'); if (h) h.focus(); return; }
      var r = await saveReach({ enabled: want });
      if (r && r.ok) { notify(want ? 'Reach me is on — O-AI can call you.' : 'Reach me is off.'); if (want && reachState && !reachState.linked) reachStatus('Now sign in to your spare Instagram account.', 'warn'); }
    });
    var ta = $('tog-reach-away'); if (ta) ta.addEventListener('click', function () { ta.classList.toggle('on'); saveReach(); });
    ['reach-handle', 'reach-away-min', 'reach-quiet-start', 'reach-quiet-end'].forEach(function (id) { var el = $(id); if (el) el.addEventListener('change', function () { saveReach(); }); });
    var sv = $('reach-save-btn'); if (sv) sv.addEventListener('click', async function () { var r = await saveReach(); if (r && r.ok) reachStatus('Saved.', 'ok'); });
    var lk = $('reach-link-btn');
    if (lk) lk.addEventListener('click', async function () {
      if (!OAI || !OAI.reachLink) return;
      reachStatus('A window opened — sign in to your spare Instagram account there, then close it.');
      var r = await OAI.reachLink().catch(function (e) { return { ok: false, error: e.message }; });
      if (r && r.ok === false && r.error) reachStatus(r.error, 'err');
      refreshReach();
    });
    var ul = $('reach-unlink-btn');
    if (ul) ul.addEventListener('click', async function () {
      if (!confirm('Unlink the spare Instagram account? O-AI will sign it out on this PC.')) return;
      await (OAI.reachUnlink ? OAI.reachUnlink() : Promise.resolve()).catch(function () {});
      reachStatus('Unlinked.', ''); refreshReach();
    });
    var tc = $('reach-test-btn');
    if (tc) tc.addEventListener('click', async function () {
      if (!OAI || !OAI.reachTest) return;
      await saveReach();
      reachStatus('Calling you…');
      tc.disabled = true;
      var r = await OAI.reachTest().catch(function (e) { return { ok: false, detail: e.message }; });
      tc.disabled = false;
      if (r && r.ok) reachStatus(r.method === 'call' ? 'Call placed — pick up on Instagram.' : 'Couldn’t start a call, so O-AI sent you a message instead.', 'ok');
      else reachStatus((r && r.detail) || 'The call didn’t go through.', 'err');
      refreshReach();
    });
    var ta2 = $('tog-reach-answer');
    if (ta2) ta2.addEventListener('click', async function () {
      var want = !ta2.classList.contains('on');
      if (want && !(($('reach-handle') || {}).value || '').trim()) { reachStatus('Add your Instagram username first.', 'warn'); return; }
      var r = await saveReach({ answerCalls: want });
      if (r && r.ok) notify(want ? 'O-AI will answer when you call the spare account.' : 'O-AI won’t answer calls.');
    });
    var td = $('tog-reach-dm');
    if (td) td.addEventListener('click', async function () {
      var want = !td.classList.contains('on');
      if (want && !(($('reach-handle') || {}).value || '').trim()) { reachStatus('Add your Instagram username first.', 'warn'); return; }
      var r = await saveReach({ replyDms: want });
      if (r && r.ok) notify(want ? 'O-AI will answer your Instagram messages.' : 'O-AI won’t answer messages.');
    });
    var tdn = $('tog-reach-dm-named');
    if (tdn) tdn.addEventListener('click', function () { tdn.classList.toggle('on'); saveReach({ replyDmsOnlyWhenNamed: tdn.classList.contains('on') }); });
    var on2 = $('reach-owner-name'); if (on2) on2.addEventListener('change', function () { saveReach({ ownerName: on2.value }); });
    var ps = $('reach-pass-save');
    if (ps) ps.addEventListener('click', async function () {
      var inp = $('reach-passcode'); var v = String((inp && inp.value) || '').replace(/\s+/g, '');
      if (v && !/^\d{4,8}$/.test(v)) { reachStatus('The passcode must be 4 to 8 digits.', 'warn'); return; }
      var r = await saveReach({ callPasscode: v });
      if (inp) inp.value = '';
      if (r && r.ok) notify(v ? 'Call passcode set.' : 'Call passcode cleared — calls are chat-only.');
    });
    var gb = $('reach-goto-brain'); if (gb) gb.addEventListener('click', function (e) { e.preventDefault(); openSettings('st-brain'); });
    var tab = document.querySelector('.stab[data-pane="st-reach"]'); if (tab) tab.addEventListener('click', refreshReach);
  }

  // ── Brain settings: NVIDIA curated picker + live status ─────────────
  var curated = null;
  async function loadCurated() {
    if (curated || !OAI || !OAI.providersGet) return curated;
    var cfg = await OAI.providersGet().catch(function () { return null; });
    var nv = cfg && cfg.providers && cfg.providers.find(function (p) { return p.id === 'nvidia'; });
    curated = (nv && nv.curated) || (window.OAIModels && OAIModels.NVIDIA_MODELS) || [];
    return curated;
  }
  async function paintChips() {
    var sel = $('prov-sel'), box = $('prov-chips'), mi = $('prov-model'); if (!sel || !box) return;
    if (sel.value !== 'nvidia') { box.style.display = 'none'; return; }
    var list = await loadCurated(); if (!list || !list.length) { box.style.display = 'none'; return; }
    var cur = (mi && (mi.value || mi.placeholder)) || '';
    box.style.display = '';
    box.innerHTML = list.map(function (m) {
      var id = m.id || m; var tier = m.tier || '';
      return '<button type="button" class="model-chip' + (id === cur ? ' sel' : '') + '" data-id="' + esc(id) + '" title="' + esc((m.vendor ? m.vendor + ' · ' : '') + (m.note || id)) + '">' + esc(m.name || m.label || id)
        + (tier ? '<span class="mc-tier' + (tier === 'frontier' ? ' frontier' : '') + '">' + esc(tier) + '</span>' : '') + '</button>';
    }).join('');
  }
  function wireBrainSettings() {
    var sel = $('prov-sel'), box = $('prov-chips'), mi = $('prov-model');
    if (sel) sel.addEventListener('change', function () { setTimeout(paintChips, 0); });
    if (box) box.addEventListener('click', function (e) {
      var b = e.target.closest('.model-chip'); if (!b || !mi) return;
      mi.value = b.dataset.id;
      box.querySelectorAll('.model-chip').forEach(function (x) { x.classList.toggle('sel', x === b); });
    });
    var tab = document.querySelector('.stab[data-pane="st-brain"]'); if (tab) tab.addEventListener('click', function () { setTimeout(paintChips, 0); });
    setTimeout(paintChips, 600);
    var badge = $('brain-badge'); if (badge) badge.addEventListener('click', function () { openSettings('st-brain'); });
  }

  // ── Palette: arrow keys + Enter, and the actions only this layer knows ──
  UI.palAction = function (a) {
    if (a === 'remind') { var ap = App(); if (ap && ap.focusComposer) ap.focusComposer('Remind me '); }
    else if (a === 'brain') openSettings('st-brain');
    else if (a === 'reach') openSettings('st-reach');
  };
  function wirePaletteKeys() {
    var inp = $('pal-inp'), list = $('pal-list'); if (!inp || !list) return;
    inp.addEventListener('keydown', function (e) {
      var items = Array.prototype.slice.call(list.querySelectorAll('.pal-item')); if (!items.length) return;
      var i = items.findIndex(function (x) { return x.classList.contains('sel'); });
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        var n = e.key === 'ArrowDown' ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1);
        items.forEach(function (x, k) { x.classList.toggle('sel', k === n); });
        items[n].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') { e.preventDefault(); (items[i] || items[0]).click(); }
    });
    list.addEventListener('mousemove', function (e) {
      var b = e.target.closest('.pal-item'); if (!b || b.classList.contains('sel')) return;
      list.querySelectorAll('.pal-item.sel').forEach(function (x) { x.classList.remove('sel'); }); b.classList.add('sel');
    });
  }

  // ── Composer: send button reflects whether there's anything to send ──
  function wireComposer() {
    var mi = $('msg-inp'), send = $('send-btn'); if (!mi || !send) return;
    var paint = function () { send.classList.toggle('idle', !mi.value.trim()); };
    mi.addEventListener('input', paint); paint();
    send.setAttribute('aria-label', 'Send'); var at = $('attach-btn'); if (at) at.setAttribute('aria-label', 'Attach a file');
    var vb = $('voice-btn'); if (vb) vb.setAttribute('aria-label', 'Voice chat');
    // sendMsg clears the box programmatically (no input event) — repaint after a send.
    send.addEventListener('click', function () { setTimeout(paint, 0); });
    mi.addEventListener('keydown', function (e) { if (e.key === 'Enter') setTimeout(paint, 0); });
  }

  // ── Boot ─────────────────────────────────────────────────────────────
  function onDomReady() {
    safe(mountCompanion);
    safe(wireNavMore);
    safe(wireReminders);
    safe(wireReach);
    safe(wireBrainSettings);
    safe(wirePaletteKeys);
    safe(wireComposer);
    if (OAI && OAI.onBrainChanged) OAI.onBrainChanged(paintBrain);
    // Instagram runs in O-AI's own hidden browser; this is how you see what a call is doing.
    if (OAI && OAI.onReachProgress) OAI.onReachProgress(function (p) {
      if (!p || !p.detail) return;
      var el = $('reach-status'); if (el) el.innerHTML = '<span class="status-line' + (p.stage === 'ringing' || p.stage === 'speaking' ? ' ok' : '') + '">' + esc(p.detail) + '</span>';
      if (p.stage === 'ringing' || p.stage === 'speaking') notify(p.detail);
      var c = window.OAICompanion && OAICompanion.current;
      if (c) { c.setState(p.stage === 'speaking' ? 'speaking' : 'thinking'); if (p.stage === 'ringing') c.say(p.detail, 5000); }
    });
    // Ctrl+Shift+Space from anywhere → window comes forward with the composer focused.
    if (OAI && OAI.onQuickAsk) OAI.onQuickAsk(function () {
      var a = App(); if (a && a.focusComposer) a.focusComposer();
      var c = window.OAICompanion && OAICompanion.current; if (c) { c.setState('listening'); setTimeout(function () { if (c.getState() === 'listening') c.setState('idle'); }, 2400); }
    });
    refreshBrain();
    wake();
    // Markdown code-block "Copy" buttons anywhere in the transcript.
    safe(function () { var m = $('messages'); if (m && window.OAIMarkdown && OAIMarkdown.bindCopy) OAIMarkdown.bindCopy(m); });
  }
  // Fired by launchUI() once the store is loaded (DATA is real from here on).
  window.addEventListener('oai:ready', function () {
    storeReady = true;
    safe(function () { if (buddy) { buddy.setName(companionName()); buddy.setVisible(companionOn()); } });
    safe(wireCompanionSettings);
    refreshBrain(); refreshReminders(); refreshReach();
  }, { once: true });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onDomReady);
  else onDomReady();
})();
