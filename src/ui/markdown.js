// ═══════════════════════════════════════════════════════════════════════
// O-AI chat markdown — safe, fast, streaming-friendly.
// ESCAPE FIRST, then format: model output (which may echo text from web pages)
// is HTML-escaped before any markdown is applied, so it can never inject markup
// into a window that has the full IPC bridge. Links are limited to http(s)/mailto.
// An unclosed ``` during streaming renders as an open code block, never broken
// layout. UMD: window.OAIMarkdown in the renderer, module.exports in node tests.
// ═══════════════════════════════════════════════════════════════════════
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OAIMarkdown = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function escape(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  const SAFE_URL = /^(https?:\/\/|mailto:)/i;
  const A = (href, text) => '<a href="' + href + '" target="_blank" rel="noopener noreferrer">' + text + '</a>';

  // Inline formatting over ALREADY-ESCAPED text. Code spans and links are swapped for
  // placeholders first so their contents are never re-formatted.
  function inline(esc) {
    const codes = [], links = [];
    let s = esc.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
    // One level of balanced parens in the URL: Wikipedia's Foo_(bar), and javascript:alert(1)
    // must be seen whole to be rejected whole.
    s = s.replace(/\[([^\]\n]{1,300})\]\(((?:[^()\s]|\([^()\s]{0,200}\)){1,2000})\)/g, (_, text, url) => {
      if (!SAFE_URL.test(url)) return text;                 // javascript:, data:, … → plain text
      links.push(A(url, text)); return '\u0001' + (links.length - 1) + '\u0001';
    });
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<\u0000\u0001]+[^\s<.,;:!?)\]\u0000\u0001])/g, (_, pre, url) => {
      links.push(A(url, url)); return pre + '\u0001' + (links.length - 1) + '\u0001';
    });
    s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>').replace(/__(?=\S)([\s\S]*?\S)__/g, '<strong>$1</strong>');
    s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
    // Italic only when the marker sits at a word boundary — "2*3*4" and snake_case stay as-is.
    s = s.replace(/(^|[\s(>])\*(?=\S)([^*\n]*?\S)\*(?=[\s).,;:!?<]|$)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[\s(>])_(?=\S)([^_\n]*?\S)_(?=[\s).,;:!?<]|$)/g, '$1<em>$2</em>');
    s = s.replace(/\u0001(\d+)\u0001/g, (_, i) => links[+i] || '');
    s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => '<code>' + (codes[+i] || '') + '</code>');
    return s;
  }
  const fmt = (raw) => inline(escape(raw));

  function codeBlock(code, lang) {
    const l = escape(String(lang || '').toLowerCase()).slice(0, 24);
    return '<div class="md-code"><div class="md-code-hd"><span class="md-lang">' + (l || 'code') + '</span>'
      + '<button class="md-copy" type="button" data-md-copy>Copy</button></div>'
      + '<pre><code' + (l ? ' class="lang-' + l + '"' : '') + '>' + escape(code) + '</code></pre></div>';
  }

  const LIST_RX = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
  function parseList(lines, start) {
    const first = LIST_RX.exec(lines[start]);
    const base = first[1].length, ordered = /\d/.test(first[2]);
    const startNum = ordered ? parseInt(first[2], 10) : 1;
    const items = [];
    let i = start;
    while (i < lines.length) {
      const l = lines[i], m = LIST_RX.exec(l);
      if (m && m[1].length < base - 1) break;                  // shallower: belongs to the parent list
      if (m && Math.abs(m[1].length - base) <= 1 && /\d/.test(m[2]) === ordered) { items.push({ text: m[3], sub: [] }); i++; continue; }
      if (m && m[1].length > base + 1 && items.length) { const r = parseList(lines, i); items[items.length - 1].sub.push(r.html); i = r.next; continue; }
      if (/^\s*$/.test(l)) { const nx = lines[i + 1]; if (nx != null && LIST_RX.test(nx) && LIST_RX.exec(nx)[1].length >= base) { i++; continue; } break; }
      if (/^\s+\S/.test(l) && items.length) { items[items.length - 1].text += '\n' + l.trim(); i++; continue; }
      break;
    }
    const tag = ordered ? 'ol' : 'ul';
    const html = '<' + tag + (ordered && startNum !== 1 ? ' start="' + startNum + '"' : '') + '>'
      + items.map(it => '<li>' + fmt(it.text).replace(/\n/g, '<br>') + it.sub.join('') + '</li>').join('') + '</' + tag + '>';
    return { html, next: i };
  }

  function splitRow(r) { let s = r.trim(); if (s.startsWith('|')) s = s.slice(1); if (s.endsWith('|')) s = s.slice(0, -1); return s.split('|').map(c => c.trim()); }
  const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;

  function render(text) {
    const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').replace(/[\u0000\u0001]/g, '').split('\n');
    const out = [];
    let para = [];
    const flush = () => { if (para.length) { out.push('<p>' + para.map(fmt).join('<br>') + '</p>'); para = []; } };
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const fm = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/.exec(line);
      if (fm) {
        flush();
        const close = new RegExp('^\\s{0,3}' + fm[1][0] + '{' + fm[1].length + ',}\\s*$');
        const buf = [];
        i++;
        while (i < lines.length && !close.test(lines[i])) { buf.push(lines[i]); i++; }
        i++;                                                   // closing fence (or end of a still-streaming block)
        out.push(codeBlock(buf.join('\n'), fm[2]));
        continue;
      }
      if (/^\s*$/.test(line)) { flush(); i++; continue; }
      const hm = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (hm) { flush(); const lv = Math.min(5, hm[1].length + 2); out.push('<h' + lv + '>' + fmt(hm[2]) + '</h' + lv + '>'); i++; continue; }
      if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); out.push('<hr>'); i++; continue; }
      if (/^\s{0,3}>/.test(line)) {
        flush();
        const buf = [];
        while (i < lines.length && /^\s{0,3}>/.test(lines[i])) { buf.push(lines[i].replace(/^\s{0,3}>\s?/, '')); i++; }
        out.push('<blockquote>' + render(buf.join('\n')) + '</blockquote>');
        continue;
      }
      if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
        flush();
        const head = splitRow(line);
        const al = splitRow(lines[i + 1]).map(c => /^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : /^:-+/.test(c) ? 'left' : '');
        const st = (k) => al[k] ? ' style="text-align:' + al[k] + '"' : '';
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) { rows.push(splitRow(lines[i])); i++; }
        out.push('<div class="md-table"><table><thead><tr>' + head.map((h, k) => '<th' + st(k) + '>' + fmt(h) + '</th>').join('')
          + '</tr></thead><tbody>' + rows.map(r => '<tr>' + head.map((_, k) => '<td' + st(k) + '>' + fmt(r[k] || '') + '</td>').join('') + '</tr>').join('')
          + '</tbody></table></div>');
        continue;
      }
      if (LIST_RX.test(line) && !/^\s{0,3}\*\*/.test(line)) { flush(); const r = parseList(lines, i); out.push(r.html); i = r.next; continue; }
      para.push(line);
      i++;
    }
    flush();
    return out.join('');
  }

  // Reasoning models' <think> blocks: closed, orphan-closed, or still open mid-stream.
  function splitReasoning(text) {
    let s = String(text == null ? '' : text), thinking = '', open = false;
    const add = (t) => { t = String(t || '').trim(); if (t) thinking += (thinking ? '\n\n' : '') + t; };
    s = s.replace(/<(think|thinking)>([\s\S]*?)<\/\1>/gi, (_, _t, inner) => { add(inner); return ''; });
    const lower = s.toLowerCase(), closeAt = Math.max(lower.lastIndexOf('</think>'), lower.lastIndexOf('</thinking>'));
    if (closeAt >= 0) { add(s.slice(0, closeAt)); s = s.slice(s.indexOf('>', closeAt) + 1); }
    const openAt = s.search(/<(think|thinking)>/i);
    if (openAt >= 0) { add(s.slice(openAt).replace(/<(think|thinking)>/i, '')); s = s.slice(0, openAt); open = true; }
    return { thinking, answer: s.replace(/^\s+/, ''), open };
  }

  function stripForSpeech(text) {
    return splitReasoning(text).answer
      .replace(/```[\s\S]*?(```|$)/g, ' (code shown on screen) ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, 'the link')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s*>\s?/gm, '')
      .replace(/^\s*([-*+]|\d+[.)])\s+/gm, '')
      .replace(/^\s*\|?\s*:?-{2,}.*$/gm, '')
      .replace(/\|/g, ', ')
      .replace(/\*\*|__|~~|\*/g, '')
      .replace(/\s+/g, ' ').trim();
  }

  function bindCopy(container) {
    if (!container || container.__mdCopyBound) return;
    container.__mdCopyBound = true;
    container.addEventListener('click', function (e) {
      const btn = e.target && e.target.closest ? e.target.closest('[data-md-copy]') : null;
      if (!btn || !container.contains(btn)) return;
      const box = btn.closest('.md-code'), code = box && box.querySelector('code');
      if (!code) return;
      const txt = code.textContent;
      const done = () => { btn.textContent = 'Copied'; btn.classList.add('ok'); setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('ok'); }, 1400); };
      const fallback = () => {
        try { const ta = document.createElement('textarea'); ta.value = txt; ta.style.cssText = 'position:fixed;opacity:0;left:-9999px'; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); done(); } catch (_) {}
      };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, fallback);
      else fallback();
    });
  }

  return { render, splitReasoning, stripForSpeech, bindCopy, escape };
});
