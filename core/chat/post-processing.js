// ════════════════════════════════════════════════════════════════════
// O-AI Chat — Response Post-Processing
// Spec: Volume 3 Ch12 (markdown rendering, code formatting, citation attachment,
// artifact extraction, tool result parsing, error highlighting). Pure transforms
// over the model's raw text → a structured, render-ready response. Testable.
// ════════════════════════════════════════════════════════════════════
'use strict';

const FENCE = /```([\w+-]*)\n([\s\S]*?)```/g;

class ResponsePostProcessor {
  /** @param {{ text, citations?, toolResults? }} input → structured response */
  process(input = {}) {
    const raw = String(input.text || '');
    const artifacts = [];
    let i = 0, m;
    FENCE.lastIndex = 0;
    while ((m = FENCE.exec(raw))) {
      const lang = (m[1] || '').trim() || 'text';
      artifacts.push({ id: 'artf_' + (i++), type: lang === 'text' ? 'text' : 'code', lang, content: m[2].replace(/\n$/, '') });
    }
    // citations (from RAG retrieval) attached as structured refs
    const citations = (input.citations || []).map((c, j) => ({ id: 'cite_' + j, ref: c.uri || c.title || c.docId || String(c), title: c.title || null }));
    // tool results parsed into a normalized shape
    const toolResults = (input.toolResults || []).map(t => ({ tool: t.tool || t.id, ok: t.ok !== false, summary: typeof t.result === 'string' ? t.result.slice(0, 200) : (t.error || 'ok') }));
    // error highlighting
    const errors = [];
    for (const line of raw.split(/\n/)) if (/^\s*(error|exception|failed|traceback)\b/i.test(line)) errors.push(line.trim());

    return {
      ok: true,
      markdown: raw,
      hasCode: artifacts.some(a => a.type === 'code'),
      artifacts, citations, toolResults, errors,
      plainText: raw.replace(FENCE, (mm, l, body) => '[' + (l || 'code') + ' block]').replace(/[*_`#>]/g, '').trim(),
    };
  }
}

module.exports = { ResponsePostProcessor };
