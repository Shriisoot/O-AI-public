// ═══════════════════════════════════════════════════════════════════════
// Tool calls from models that don't use O-AI's [[ACTION:…]] format.
// Pure + dependency-free: the main process (call + Instagram replies) and the
// renderer (app chat) both run this, so a raw tool blob never reaches the user
// on any surface. UMD: window.OAIToolCalls in the renderer, require() in node.
// ═══════════════════════════════════════════════════════════════════════
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OAIToolCalls = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ── Models that "call tools" their own way ──────────────────────────────────────────────────
  // O-AI's format is [[ACTION:name:args]]. Plenty of models (NVIDIA NIM ones especially) instead
  // emit a JSON tool call — <tool_call>{"name":"call_user"…}</tool_call>, a ```json fence, or a
  // half-malformed {tool":calluser:.:arges:}. That blob used to be sent to the user verbatim.
  // Now: translate the ones we recognise into real actions, drop the rest, keep the prose.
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
    [/^(?:save[_ ]?pdf|export[_ ]?pdf|make[_ ]?pdf)$/i, (a) => 'save_pdf:' + (a.title || a.name || 'Document') + '|' + (a.text || a.content || a.body || '')],
  ];
  const TOOL_WRAPPER_RX = [
    /<tool_call>[\s\S]*?<\/tool_call>/gi,
    /<function_call>[\s\S]*?<\/function_call>/gi,
    /<\|?tool_calls?\|?>[\s\S]*?(?:<\/\|?tool_calls?\|?>|$)/gi,
    /```(?:json|tool_code|tool)?\s*\{[\s\S]*?\}\s*```/gi,
  ];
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
    const m = /["']?(?:tool(?:_name)?|name|function|action|command)["']?\s*[:=]\s*["']?([a-z0-9_. -]{2,40})/i.exec(raw);
    return m ? String(m[1]).replace(/[^a-z0-9_ ]/gi, '').trim() : '';
  }
  // A chunk the model meant as a tool call → the matching [[ACTION:…]], or '' if we don't have
  // that tool. Anything that isn't a tool call comes back unchanged.
  function _toolChunkToTag(chunk, tags) {
    if (!/\btool|function|name|action|command\b/i.test(chunk)) return chunk;
    const name = _toolName(chunk);
    if (!name) return /\btool\b/i.test(chunk) ? '' : chunk;
    const args = _toolArgs(chunk);
    for (const [pat, build] of TOOL_TAGS) {
      if (pat.test(name.replace(/\s+/g, '_'))) { try { tags.push('[[ACTION:' + build(args) + ']]'); } catch (_) {} return ''; }
    }
    return '';
  }
  // Walks the text replacing brace-balanced {...} objects (nested args included). A `{` whose
  // braces never balance still gets handled up to the next `}` — that's the malformed case.
  function _replaceObjects(text, visit) {
    let out = '', i = 0;
    while (i < text.length) {
      if (text[i] !== '{') { out += text[i]; i++; continue; }
      let depth = 0, j = i, inStr = false, esc = false, quote = '', end = -1;
      for (; j < text.length; j++) {
        const c = text[j];
        if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === quote) inStr = false; continue; }
        if (c === '"' || c === "'") { inStr = true; quote = c; continue; }
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) { end = j + 1; break; } }
      }
      if (end < 0) { const nx = text.indexOf('}', i + 1); end = nx < 0 ? -1 : nx + 1; }
      if (end < 0) { out += text[i]; i++; continue; }
      out += visit(text.slice(i, end));
      i = end;
    }
    return out;
  }
  // → { clean, tags } — prose with the blobs removed, plus any [[ACTION:…]] they meant.
  function parseToolCalls(text) {
    let clean = String(text == null ? '' : text);
    const tags = [];
    for (const rx of TOOL_WRAPPER_RX) clean = clean.replace(rx, (block) => _toolChunkToTag(block, tags) === block ? block : '');
    clean = _replaceObjects(clean, (chunk) => _toolChunkToTag(chunk, tags));
    clean = clean.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    return { clean, tags };
  }
  return { parseToolCalls, TOOL_TAGS };
});
