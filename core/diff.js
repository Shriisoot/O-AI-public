// ════════════════════════════════════════════════════════════════════
// O-AI Core — Diff & Patch (patch-first editing primitive)
// Spec: Volume 4 Ch7 (Code Modification Pipeline), OCR-0003 ("Edits should be
// patch-based instead of full-file replacement whenever practical").
// Single responsibility: parse + apply SEARCH/REPLACE blocks, and render a
// line diff for review. No file I/O, no model calls. Dual-loadable (Node + renderer).
// ════════════════════════════════════════════════════════════════════
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.OAIDiff = api;
  else if (typeof globalThis !== 'undefined') globalThis.OAIDiff = api;
})(this, function () {
  'use strict';

  // Parse model output containing SEARCH/REPLACE blocks:
  //   <<<<<<< SEARCH\n ...old... \n=======\n ...new... \n>>>>>>> REPLACE
  function parseSearchReplace(text) {
    const blocks = [];
    if (!text) return blocks;
    const rx = /<{3,}\s*SEARCH\s*\n([\s\S]*?)\n={3,}\s*\n([\s\S]*?)\n>{3,}\s*REPLACE/g;
    let m;
    while ((m = rx.exec(text)) !== null) blocks.push({ search: m[1], replace: m[2] });
    return blocks;
  }

  // Apply SEARCH/REPLACE blocks to content, sequentially. Each SEARCH must match
  // EXACTLY ONCE (0 = not found, >1 = ambiguous) — otherwise that block is rejected.
  // Returns { ok, content, applied, errors }.
  function applySearchReplace(content, blocks) {
    let cur = String(content == null ? '' : content);
    const errors = []; let applied = 0;
    (blocks || []).forEach((b, i) => {
      const search = b.search == null ? '' : String(b.search);
      const replace = b.replace == null ? '' : String(b.replace);
      if (search === '') { errors.push({ block: i, error: 'empty SEARCH' }); return; }
      const count = _countOccurrences(cur, search);
      if (count === 0) { errors.push({ block: i, error: 'SEARCH not found' }); return; }
      if (count > 1) { errors.push({ block: i, error: 'SEARCH matched ' + count + ' times (not unique)' }); return; }
      cur = cur.replace(search, () => replace); // function replacer → no $-substitution surprises
      applied++;
    });
    return { ok: applied > 0 && errors.length === 0, content: cur, applied, errors };
  }

  function _countOccurrences(hay, needle) {
    if (!needle) return 0;
    let n = 0, i = 0;
    while ((i = hay.indexOf(needle, i)) !== -1) { n++; i += needle.length; }
    return n;
  }

  // Line-based unified-ish diff for REVIEW/display (LCS). Returns array of
  // { type:'context'|'add'|'del', text }.
  function lineDiff(oldStr, newStr) {
    const a = String(oldStr || '').split('\n'), b = String(newStr || '').split('\n');
    const m = a.length, n = b.length;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const out = []; let i = 0, j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) { out.push({ type: 'context', text: a[i] }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'del', text: a[i] }); i++; }
      else { out.push({ type: 'add', text: b[j] }); j++; }
    }
    while (i < m) { out.push({ type: 'del', text: a[i++] }); }
    while (j < n) { out.push({ type: 'add', text: b[j++] }); }
    return out;
  }

  // Render a lineDiff as text with +/- prefixes (for logs / preview).
  function renderDiff(oldStr, newStr) {
    return lineDiff(oldStr, newStr).map(d => (d.type === 'add' ? '+ ' : d.type === 'del' ? '- ' : '  ') + d.text).join('\n');
  }
  function diffStats(oldStr, newStr) {
    const d = lineDiff(oldStr, newStr);
    return { added: d.filter(x => x.type === 'add').length, removed: d.filter(x => x.type === 'del').length };
  }

  return { parseSearchReplace, applySearchReplace, lineDiff, renderDiff, diffStats };
});
