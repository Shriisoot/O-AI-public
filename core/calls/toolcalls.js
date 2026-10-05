// ═══════════════════════════════════════════════════════════════════════
// Tool calls from models that don't use O-AI's [[ACTION:…]] format.
//
// Some models (NVIDIA NIM ones especially) answer a request to DO something by
// emitting a tool call instead: <tool_call>{"name":"call_user"…}</tool_call>, or
// a bare {"tool":"call_user",…}, or the half-malformed {tool":calluser:.:arges:}
// the user actually saw in an Instagram reply. Those become the real action.
//
// Deliberately conservative, because this runs over EVERY reply on every surface:
//   • a tool-call wrapper is a tool-call channel → always translated;
//   • a reply that is NOTHING BUT a JSON tool call → the model called a tool
//     instead of answering → translated;
//   • JSON sitting inside prose (an example, a package.json, a code fence, a
//     config the user asked about) is left completely alone — never executed,
//     never deleted. Illustrating a tool call must not fire one.
// Text that isn't a tool call comes back byte-identical: no re-wrapping, no
// whitespace tidying (that would flatten code indentation in every answer).
//
// UMD: window.OAIToolCalls in the renderer, require() in node.
// ═══════════════════════════════════════════════════════════════════════
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OAIToolCalls = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TOOL_TAGS = [
    [/^(?:ig_|instagram_)?(?:call|ring|phone|dial)(?:[_ ]?(?:user|me|owner|back|now))?$/i, (a) => 'call_me_now:' + (a.message || a.text || a.reason || a.body || 'Hi, it\'s O-AI — you asked me to call.')],
    [/^(?:set[_ ]?)?(?:remind(?:er)?|alarm|schedule)(?:[_ ]?me)?$/i, (a) => 'remind:' + (a.when || a.time || a.date || 'in 10 minutes') + '|' + (a.text || a.message || a.task || a.title || 'Your reminder')],
    [/^(?:send[_ ]?)?(?:e?mail)$/i, (a) => 'mail:' + (a.to || a.recipient || '') + '|' + (a.subject || '') + '|' + (a.body || a.message || a.text || '')],
    [/^(?:open|launch|start)(?:[_ ]?app)?$/i, (a) => 'open:' + (a.app || a.name || a.target || a.query || '')],
    [/^(?:web[_ ]?search|search(?:[_ ]?web)?|browse|fetch(?:[_ ]?url)?|read[_ ]?(?:url|website)|visit)$/i, (a) => 'fetch_url:' + (a.url || a.query || a.q || a.topic || '')],
    [/^(?:list|get|show)[_ ]?reminders?$/i, () => 'list_reminders'],
    [/^(?:cancel|delete|remove)[_ ]?reminder$/i, (a) => 'cancel_reminder:' + (a.text || a.query || a.name || '')],
    [/^(?:ig_|instagram_)?(?:messages|inbox|dms?)$/i, () => 'ig_messages'],
    [/^(?:agent[_ ]?task|run[_ ]?task|do[_ ]?task|task)$/i, (a) => 'agent_task:' + (a.task || a.goal || a.text || a.description || '')],
    [/^(?:save[_ ]?pdf|export[_ ]?pdf|make[_ ]?pdf)$/i, (a) => 'save_pdf:' + (a.title || a.name || 'Document')],
  ];
  // The channels a model uses to say "this is a tool call, not prose".
  const TOOL_WRAPPER_RX = [
    /<tool_call>[\s\S]*?<\/tool_call>/gi,
    /<function_call>[\s\S]*?<\/function_call>/gi,
    /<\|?tool_calls?\|?>[\s\S]*?(?:<\/\|?tool_calls?\|?>|$)/gi,
  ];
  // A name key, as an actual key (anchored at a word boundary, followed by : or =).
  const NAME_KEY_RX = /["']?\b(?:tool(?:_name)?|function(?:_name)?|name|action|command)\b["']?\s*[:=]\s*["']?([a-z0-9_. -]{2,40})/i;

  function _toolArgs(raw) {
    const out = {};
    const take = (o) => { if (o && typeof o === 'object') for (const k of Object.keys(o)) { const v = o[k]; if (typeof v === 'string' || typeof v === 'number') out[String(k).toLowerCase()] = String(v); } };
    const first = raw.indexOf('{');
    try {
      const j = JSON.parse(first >= 0 ? raw.slice(first) : raw);
      take(j); take(j && (j.arguments || j.args || j.parameters || j.params || j.input));
    } catch (_) {
      // Malformed: pull "key": "value" / key: value pairs out of the wreckage.
      const rx = /["']?([a-z_]{2,20})["']?\s*[:=]\s*["']([^"']{0,400})["']/gi;
      let m; while ((m = rx.exec(raw))) out[m[1].toLowerCase()] = m[2];
    }
    return out;
  }
  function _toolName(raw) {
    const m = NAME_KEY_RX.exec(raw);
    return m ? String(m[1]).replace(/[^a-z0-9_ ]/gi, '').trim() : '';
  }
  // A chunk from a real tool-call channel → its [[ACTION:…]], or '' when it names a
  // tool O-AI doesn't have (a tool call is never prose, so dropping it is right).
  function _chunkToTag(chunk, tags) {
    const name = _toolName(chunk);
    if (name) {
      const args = _toolArgs(chunk);
      for (const [pat, build] of TOOL_TAGS) {
        if (pat.test(name.replace(/\s+/g, '_'))) { try { tags.push('[[ACTION:' + build(args) + ']]'); } catch (_) {} return ''; }
      }
    }
    return '';
  }
  // Is this whole string a single tool call and nothing else? Handles a ```json fence,
  // a balanced object, and the malformed `{tool":calluser:…}` shape.
  function _wholeIsToolCall(text) {
    let t = String(text).trim();
    const fence = /^```[a-z_]*\s*([\s\S]*?)\s*```$/i.exec(t);
    if (fence) t = fence[1].trim();
    if (!t.startsWith('{') || !t.endsWith('}')) return false;
    if (t.indexOf('}') !== t.length - 1 && t.slice(1, -1).indexOf('{') === -1 && t.slice(1, -1).indexOf('}') !== -1) return false; // more than one object
    return /\b(?:tool(?:_name)?|function(?:_name)?|name|action|command)\b["']?\s*[:=]/i.test(t) || /^\{\s*tool["']?\s*[:=]/i.test(t);
  }

  // → { clean, tags }. `clean` is the original text unless a genuine tool call was removed.
  function parseToolCalls(text) {
    const original = String(text == null ? '' : text);
    const tags = [];
    let clean = original, changed = false;
    for (const rx of TOOL_WRAPPER_RX) {
      clean = clean.replace(rx, (block) => { changed = true; return _chunkToTag(block, tags); });
    }
    if (_wholeIsToolCall(clean)) { const before = tags.length; const r = _chunkToTag(clean, tags); if (tags.length > before || r === '') { clean = r; changed = true; } }
    if (!changed) return { clean: original, tags };
    return { clean: clean.replace(/\n{3,}/g, '\n\n').trim(), tags };
  }

  return { parseToolCalls, TOOL_TAGS };
});
