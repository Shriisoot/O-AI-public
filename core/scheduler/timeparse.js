// ═══════════════════════════════════════════════════════════════════════
// O-AI natural-language time parsing — "remind me at 5pm", "call me in 20
// minutes", "every weekday at 9". Pure + local-time (wall clock), so the same
// file runs in the renderer (window.OAITime) and the main process (require).
// parseIntent() decides whether a chat message is a scheduling request at all;
// it must return null for ordinary chat so normal messages are never hijacked.
// ═══════════════════════════════════════════════════════════════════════
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OAITime = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
  const WORD_NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90 };
  const DOW = { sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2, wednesday: 3, wed: 3, thursday: 4, thu: 4, thur: 4, thurs: 4, friday: 5, fri: 5, saturday: 6, sat: 6 };
  const DOW_RX = 'sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues|tue|wed|thurs|thur|thu|fri|sat';
  const PART_HOUR = { morning: 9, afternoon: 14, evening: 18, night: 21, tonight: 21 };
  const MONTHS = { january: 0, jan: 0, february: 1, feb: 1, march: 2, mar: 2, april: 3, apr: 3, may: 4, june: 5, jun: 5, july: 6, jul: 6, august: 7, aug: 7, september: 8, sep: 8, sept: 8, october: 9, oct: 9, november: 10, nov: 10, december: 11, dec: 11 };
  const MON_RX = 'january|february|march|april|may|june|july|august|september|october|november|december|sept|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec';

  function unitMs(u) {
    u = u.toLowerCase();
    if (/^(s|secs?|seconds?)$/.test(u)) return 1000;
    if (/^(m|mins?|minutes?)$/.test(u)) return MIN;
    if (/^(h|hrs?|hours?)$/.test(u)) return HOUR;
    if (/^(d|days?)$/.test(u)) return DAY;
    if (/^(w|weeks?)$/.test(u)) return 7 * DAY;
    return 0;
  }
  function amountOf(numStr, wordStr, halfStr) {
    if (halfStr) return 0.5;
    if (numStr) return Number(numStr);
    if (wordStr) return WORD_NUM[wordStr.toLowerCase().replace(/[\s-]+/g, '')] || WORD_NUM[wordStr.toLowerCase()] || 0;
    return 0;
  }
  const AMOUNT = '(?:(\\d+(?:\\.\\d+)?)|(an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|ninety)|(half\\s+an?))';
  const UNIT = '(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|[smhdw])';

  function at(date, h, m) { const d = new Date(date.getFullYear(), date.getMonth(), date.getDate(), h, m || 0, 0, 0); return d; }
  function addDays(date, n) { return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n, date.getHours(), date.getMinutes(), 0, 0); }
  function to24(h, ampm) {
    if (!ampm) return h;
    const pm = /^p/i.test(ampm);
    if (h === 12) return pm ? 12 : 0;
    return pm ? h + 12 : h;
  }
  // Bare hour with an explicit day ("tomorrow at 7"): 7-11 morning, 12 noon, 1-6 afternoon/evening.
  function bareGuess(h) { if (h >= 13) return h; if (h === 12) return 12; return h >= 7 ? h : h + 12; }

  function blank(s, i, len) { return s.slice(0, i) + ' '.repeat(len) + s.slice(i + len); }

  function parseWhen(text, now, opts) {
    opts = opts || {};
    now = now instanceof Date ? now : new Date(now == null ? Date.now() : now);
    const orig = String(text || '');
    let w = orig.toLowerCase().replace(/’/g, "'");
    let rest = orig;
    const matched = [];
    const take = (m) => { matched.push(orig.substr(m.index, m[0].length).trim()); w = blank(w, m.index, m[0].length); rest = blank(rest, m.index, m[0].length); };

    let recurrence = null, relMs = null, dayRef = null, dowRef = null, dowNext = false, part = null, clock = null, dateRef = null;

    // ── recurrence ──
    let m = new RegExp('\\bevery\\s+' + AMOUNT + '?\\s*' + UNIT + '\\b', 'i').exec(w);
    if (m && !/^(day|days)$/i.test(m[4]) || (m && m[1])) {
      const amt = (m[1] || m[2] || m[3]) ? amountOf(m[1], m[2], m[3]) : 1;
      const ms = amt * unitMs(m[4]);
      if (ms >= MIN) { recurrence = { kind: 'every', ms }; relMs = ms; take(m); }
    }
    if (!recurrence && (m = /\b(every\s*weekday|every\s+week\s*day|on\s+weekdays|weekdays)\b/i.exec(w))) { recurrence = { kind: 'weekdays' }; take(m); }
    if (!recurrence && (m = new RegExp('\\bevery\\s+(' + DOW_RX + ')\\b', 'i').exec(w))) { recurrence = { kind: 'weekly', dow: DOW[m[1].toLowerCase()] }; dowRef = recurrence.dow; take(m); }
    if (!recurrence && (m = /\b(every\s+(day|morning|afternoon|evening|night)|daily|each\s+(day|morning|evening))\b/i.exec(w))) {
      recurrence = { kind: 'daily' };
      const p = (m[2] || m[3] || '').toLowerCase(); if (PART_HOUR[p]) part = p;
      take(m);
    }

    // ── relative: "in 20 minutes", "in half an hour", "in 2h" ──
    if (!recurrence && (m = new RegExp('\\b(?:in|after)\\s+' + AMOUNT + '\\s*' + UNIT + '(?:\\s+(?:from\\s+now|later))?\\b', 'i').exec(w))) {
      const ms = amountOf(m[1], m[2], m[3]) * unitMs(m[4]);
      if (ms > 0) { relMs = ms; take(m); }
    }

    // ── day words ──
    if ((m = /\b(tomorrow|tmrw|tmr)(?:\s+(morning|afternoon|evening|night))?\b/i.exec(w))) { dayRef = 1; if (m[2]) part = m[2].toLowerCase(); take(m); }
    else if ((m = /\btonight\b/i.exec(w))) { dayRef = 0; part = 'tonight'; take(m); }
    else if ((m = /\bthis\s+(morning|afternoon|evening)\b/i.exec(w))) { dayRef = 0; part = m[1].toLowerCase(); take(m); }
    else if ((m = /\btoday\b/i.exec(w))) { dayRef = 0; take(m); }
    if (dowRef == null && (m = new RegExp('\\b(?:(next|this|on|coming)\\s+)?(' + DOW_RX + ')(?:\\s+(morning|afternoon|evening|night))?\\b', 'i').exec(w))) {
      dowRef = DOW[m[2].toLowerCase()]; dowNext = (m[1] || '').toLowerCase() === 'next';
      if (m[3]) part = m[3].toLowerCase();
      take(m);
    }
    // ── calendar dates: "October 7", "Oct 7, 2027", "7th of October", "on the 7th" ──
    if ((m = new RegExp('\\b(?:on\\s+)?(' + MON_RX + ')\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?(?![\\d:])', 'i').exec(w))) {
      dateRef = { mo: MONTHS[m[1].toLowerCase()], d: Number(m[2]), y: m[3] ? Number(m[3]) : null }; take(m);
    } else if ((m = new RegExp('\\b(?:on\\s+)?(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(' + MON_RX + ')\\b(?:,?\\s+(\\d{4}))?', 'i').exec(w))) {
      dateRef = { mo: MONTHS[m[2].toLowerCase()], d: Number(m[1]), y: m[3] ? Number(m[3]) : null }; take(m);
    } else if ((m = /\b(?:on\s+)?the\s+(\d{1,2})(?:st|nd|rd|th)\b/i.exec(w))) {
      dateRef = { mo: null, d: Number(m[1]), y: null }; take(m);
    }
    // "10/12" is 10 December in most of the world and October 12 in the US — never guess.
    if (!dateRef && /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/.test(w)) return null;
    if (dateRef && (dateRef.d < 1 || dateRef.d > 31)) return null;
    if (!part && (m = /\b(in\s+the\s+)?(morning|afternoon|evening)\b/i.exec(w)) && (m[1] || dayRef != null || dowRef != null || dateRef || recurrence)) { part = m[2].toLowerCase(); take(m); }

    // ── clock time ──
    if ((m = /\b(?:(?:at|@|by|around)\s+)?(noon|midday|midnight)\b/i.exec(w))) { clock = { h: /midnight/i.test(m[1]) ? 0 : 12, m: 0, explicit: true }; take(m); }
    else {
      const rx = /(?:^|[^\w:.])(?:(at|@|by|around|for)\s+)?(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)?(?![\w:])/gi;
      let c;
      while ((c = rx.exec(w))) {
        const hasPrefix = !!c[1], hasMin = c[3] != null, ampm = c[4];
        const h = Number(c[2]);
        if (!(hasPrefix || hasMin || ampm)) continue;              // a bare number is not a time
        // "for 5 minutes", "at 3 tabs" — an amount, not a clock time.
        if (!ampm && !hasMin && /^\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|times?|x\b|people|items?|tabs?|files?)/i.test(w.slice(c.index + c[0].length))) continue;
        if (h > 23 || (ampm && (h < 1 || h > 12))) continue;
        const lead = c[0].length - c[0].replace(/^[^\w@]+/, '').length;
        take({ index: c.index + lead, 0: c[0].slice(lead) });
        clock = { h: ampm ? to24(h, ampm) : h, m: hasMin ? Number(c[3]) : 0, explicit: !!ampm || h >= 13 || h === 0 || (hasMin && h >= 13), bare: !ampm && h <= 12 };
        break;
      }
    }

    if (relMs == null && dayRef == null && dowRef == null && !dateRef && !recurrence && !clock && !part) return null;

    // ── resolve ──
    let when;
    if (relMs != null && (!recurrence || recurrence.kind === 'every')) {
      when = new Date(now.getTime() + relMs);
    } else {
      const hourFor = (dayExplicit) => {
        if (clock) {
          if (clock.bare && !clock.explicit) {
            if (part === 'tonight' || part === 'evening' || part === 'night' || part === 'afternoon') return { h: clock.h < 12 ? clock.h + 12 : clock.h, m: clock.m };
            if (part === 'morning' || opts.preferMorning) return { h: clock.h === 12 ? 0 : clock.h, m: clock.m };
            if (dayExplicit) return { h: bareGuess(clock.h), m: clock.m };
            return null;                                          // resolve against "now" below
          }
          return { h: clock.h, m: clock.m };
        }
        if (part) return { h: PART_HOUR[part], m: 0 };
        return { h: 9, m: 0 };
      };
      if (dateRef && !recurrence) {
        const hm = hourFor(true);
        const build = (y, mo) => { const d = new Date(y, mo, dateRef.d, hm.h, hm.m, 0, 0); return d.getMonth() === ((mo % 12) + 12) % 12 ? d : null; }; // rejects Feb 30 etc.
        let cand = null;
        if (dateRef.mo == null) {                                     // "the 7th": this month, else next
          for (let k = 0; k < 13 && !cand; k++) { const c = build(now.getFullYear(), now.getMonth() + k); if (c && c.getTime() > now.getTime()) cand = c; }
        } else if (dateRef.y != null) {
          cand = build(dateRef.y, dateRef.mo);
        } else {
          cand = build(now.getFullYear(), dateRef.mo);
          if (cand && cand.getTime() <= now.getTime()) cand = build(now.getFullYear() + 1, dateRef.mo);
        }
        if (!cand) return null;
        when = cand;
      } else if (recurrence && recurrence.kind !== 'every') {
        const hm = hourFor(true);
        let cand = at(now, hm.h, hm.m);
        const ok = (d) => recurrence.kind === 'daily' || (recurrence.kind === 'weekdays' ? d.getDay() >= 1 && d.getDay() <= 5 : d.getDay() === recurrence.dow);
        for (let i = 0; i < 8 && (cand.getTime() <= now.getTime() || !ok(cand)); i++) cand = addDays(at(cand, hm.h, hm.m), 1);
        when = cand;
      } else if (dowRef != null) {
        const hm = hourFor(true);
        let delta = (dowRef - now.getDay() + 7) % 7;
        if (dowNext && delta === 0) delta = 7;
        let cand = at(addDays(now, delta), hm.h, hm.m);
        if (cand.getTime() <= now.getTime()) cand = at(addDays(now, delta + 7), hm.h, hm.m);
        when = cand;
      } else if (dayRef != null) {
        const hm = hourFor(true);
        let cand = at(addDays(now, dayRef), hm.h, hm.m);
        if (part === 'tonight' && cand.getTime() <= now.getTime()) cand = new Date(now.getTime() + HOUR);
        else if (dayRef === 0 && cand.getTime() <= now.getTime()) cand = addDays(cand, 1);
        when = cand;
      } else {
        const hm = hourFor(false);
        if (hm) {
          let cand = at(now, hm.h, hm.m);
          if (cand.getTime() <= now.getTime()) cand = addDays(cand, 1);
          when = cand;
        } else {
          // bare "at 9": 9am today → 9pm today → 9am tomorrow, whichever is first in the future
          const am = at(now, clock.h === 12 ? 12 : clock.h, clock.m), pm = at(now, clock.h === 12 ? 0 : clock.h + 12, clock.m);
          const opts = [am, clock.h === 12 ? addDays(pm, 1) : pm, addDays(am, 1)].filter(d => d.getTime() > now.getTime()).sort((a, b) => a - b);
          when = opts[0];
        }
      }
    }

    rest = rest.replace(/\s+/g, ' ').replace(/\s+([,.!?])/g, '$1').trim()
      .replace(/^(?:(?:at|in|on|by|for|around|after|from now|later)\s+)+/i, '')
      .replace(/(?:\s+(?:at|in|on|by|for|around|after|and))+\s*([,.!?]*)$/i, '$1').trim();
    return { at: when.getTime(), recurrence, matched: matched.join(' '), rest };
  }

  const CALL_RX = /\b(call|ring|phone|buzz)\s+me\b|\bgive\s+me\s+a\s+(call|ring|buzz)\b|\bwake\s+me(\s+up)?\b/i;
  const REMIND_RX = /\b(remind|reminder|alert\s+me|ping\s+me|notify\s+me|nudge\s+me|don'?t\s+let\s+me\s+forget)\b/i;
  function parseIntent(text, now) {
    const t = String(text || '');
    if (!t.trim()) return null;
    const isCall = CALL_RX.test(t), isRemind = REMIND_RX.test(t);
    if (!isCall && !isRemind) return null;
    // "Don't call me after 10", "cancel my 6pm reminder", "why didn't my reminder go off?" —
    // these are about reminders, not new ones. Leave them to the assistant (it can list/cancel).
    const lead = t.replace(/^\s*(?:hey\s+|ok(?:ay)?\s+)?(?:o-?ai|bit)?[,\s]*(?:please\s+)?/i, '');
    if (/^(?:don'?t(?!\s+let\s+me\s+forget)|do\s+not(?!\s+let\s+me\s+forget)|never|stop|no\s+more|cancel|delete|remove|clear|snooze|undo|move|change|reschedule|why|what|which|when|where|who|did|didn'?t|does|do\s+i|have\s+i|how|list|show|tell\s+me\s+(?:my|what|which|when))\b/i.test(lead)) return null;
    if (/\b(?:cancel|delete|remove|clear|snooze|reschedule)\b[^.?!]*\b(?:reminders?|calls?|alarms?)\b/i.test(t)) return null;
    if (/\?\s*$/.test(t) && !/^\s*(?:can|could|would|will)\s+you\b/i.test(lead)) return null;
    // "remind me what you said" / "remind me how to…" — a question, not a schedule.
    if (!isCall && /\bremind\s+me\s+(what|how|who|where|why|which|of\s+what)\b/i.test(t)) return null;
    const when = parseWhen(t, now, { preferMorning: /\bwake\s+me\b/i.test(t) });   // "wake me at 7" = 7 AM
    if (!when) return null;
    let task = when.rest
      .replace(/^(?:hey\s+|ok(ay)?\s+)?(?:o-?ai|bit)[,\s]+/i, '')
      .replace(/^(?:please\s+|can\s+you\s+|could\s+you\s+|would\s+you\s+|pls\s+)+/i, '')
      .replace(/\b(?:call|ring|phone|buzz)\s+me\b|\bgive\s+me\s+a\s+(?:call|ring|buzz)\b|\bwake\s+me(?:\s+up)?\b/gi, ' ')
      .replace(/\bset\s+(?:a|an)\s+(?:reminder|alarm)\b|\bdon'?t\s+let\s+me\s+forget\b|\b(?:remind|alert|ping|notify|nudge)\s+me\b|\breminder\b/gi, ' ')
      .replace(/\s+/g, ' ').trim()
      .replace(/^(?:and\s+|then\s+|to\s+remind\s+me\s+|so\s+)+/i, '')
      .replace(/^(?:to|about|that|of|for)\s+/i, '')
      .replace(/^(?:and\s+)?(?:remind\s+me\s+)?(?:to|about|that)\s+/i, '')
      .replace(/\s+(?:please|pls|thanks|thank\s+you)$/i, '')
      .replace(/[\s,.;:!?]+$/, '').replace(/^[\s,.;:!?]+/, '').trim();
    if (/^(?:and|to|about|me|it|that)$/i.test(task)) task = '';
    if (!task) task = isCall ? 'O-AI is calling you, as you asked.' : 'Your reminder';
    else task = task[0].toUpperCase() + task.slice(1);
    return { kind: isCall ? 'call' : 'remind', text: task, when };
  }

  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function clock12(d) { let h = d.getHours(); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return h + ':' + String(d.getMinutes()).padStart(2, '0') + ' ' + ap; }
  function formatWhen(ms, now) {
    now = now instanceof Date ? now : new Date(now == null ? Date.now() : now);
    const d = new Date(ms), diff = ms - now.getTime();
    if (diff >= 0 && diff < HOUR) return 'in ' + Math.max(1, Math.round(diff / MIN)) + ' min';
    const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const dayN = Math.floor((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - day0) / DAY + 0.5);
    if (dayN === 0) return 'today ' + clock12(d);
    if (dayN === 1) return 'tomorrow ' + clock12(d);
    if (dayN === -1) return 'yesterday ' + clock12(d);
    if (dayN > 1 && dayN < 7) return DAYS[d.getDay()] + ' ' + clock12(d);
    return MON[d.getMonth()] + ' ' + d.getDate() + ', ' + clock12(d);
  }
  function describeRecurrence(r) {
    if (!r) return '';
    if (r.kind === 'daily') return 'every day';
    if (r.kind === 'weekdays') return 'every weekday';
    if (r.kind === 'weekly') return 'every ' + ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][r.dow];
    if (r.kind === 'every') { const m = Math.round(r.ms / MIN); return m % 60 === 0 ? 'every ' + (m / 60 === 1 ? 'hour' : m / 60 + ' hours') : 'every ' + m + ' min'; }
    return '';
  }

  return { parseWhen, parseIntent, formatWhen, describeRecurrence, MIN, HOUR, DAY };
});
