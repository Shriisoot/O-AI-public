// ════════════════════════════════════════════════════════════════════
// O-AI Core — Repository Index & Symbol Map
// Spec: Volume 4 Ch2 (Repository Indexing), Ch6 (Symbol Graph). Builds a
// navigable map of a project: project type, files, and extracted symbols
// (functions/classes/etc.) so the planner/O-Code can reason before editing.
// Pure (operates on supplied {path,content} list — no file I/O). Dual-loadable.
// ════════════════════════════════════════════════════════════════════
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.OAIRepoIndex = api;
  else if (typeof globalThis !== 'undefined') globalThis.OAIRepoIndex = api;
})(this, function () {
  'use strict';

  const IGNORE = /(^|\/)(node_modules|\.git|dist|build|out|\.next|coverage|vendor|__pycache__|\.venv)(\/|$)/i;
  const EXT_LANG = {
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
    ts: 'typescript', tsx: 'typescript', py: 'python', rs: 'rust', go: 'go',
    java: 'java', rb: 'ruby', php: 'php', c: 'c', h: 'c', cpp: 'cpp', cs: 'csharp',
    html: 'html', css: 'css', json: 'json', md: 'markdown', sh: 'shell',
  };
  // Symbol patterns per language → { kind, regex with capture group 1 = name }.
  const SYMBOLS = {
    javascript: [
      { kind: 'class', re: /\bclass\s+([A-Za-z_$][\w$]*)/g },
      { kind: 'function', re: /\bfunction\s+([A-Za-z_$][\w$]*)/g },
      { kind: 'function', re: /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function|\([^)]*\)\s*=>)/g },
      { kind: 'method', re: /^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm },
    ],
    typescript: [
      { kind: 'class', re: /\bclass\s+([A-Za-z_$][\w$]*)/g },
      { kind: 'interface', re: /\binterface\s+([A-Za-z_$][\w$]*)/g },
      { kind: 'function', re: /\bfunction\s+([A-Za-z_$][\w$]*)/g },
      { kind: 'type', re: /\btype\s+([A-Za-z_$][\w$]*)\s*=/g },
    ],
    python: [
      { kind: 'class', re: /^\s*class\s+([A-Za-z_]\w*)/gm },
      { kind: 'function', re: /^\s*def\s+([A-Za-z_]\w*)/gm },
    ],
    rust: [
      { kind: 'struct', re: /\bstruct\s+([A-Za-z_]\w*)/g },
      { kind: 'fn', re: /\bfn\s+([A-Za-z_]\w*)/g },
      { kind: 'trait', re: /\btrait\s+([A-Za-z_]\w*)/g },
    ],
    go: [{ kind: 'func', re: /\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/g }, { kind: 'type', re: /\btype\s+([A-Za-z_]\w*)\s+(?:struct|interface)/g }],
    java: [{ kind: 'class', re: /\bclass\s+([A-Za-z_]\w*)/g }, { kind: 'method', re: /\b(?:public|private|protected|static|\s)+[\w<>\[\]]+\s+([a-z]\w*)\s*\([^)]*\)\s*\{/g }],
    csharp: [{ kind: 'class', re: /\bclass\s+([A-Za-z_]\w*)/g }, { kind: 'method', re: /\b(?:public|private|protected|internal|static|\s)+[\w<>\[\]]+\s+([A-Za-z_]\w*)\s*\([^)]*\)\s*\{/g }],
  };
  // Files that signal the project type.
  const PROJECT_SIGNALS = [
    { file: 'package.json', type: 'node' }, { file: 'Cargo.toml', type: 'rust' },
    { file: 'go.mod', type: 'go' }, { file: 'requirements.txt', type: 'python' },
    { file: 'pyproject.toml', type: 'python' }, { file: 'pom.xml', type: 'java-maven' },
    { file: 'build.gradle', type: 'java-gradle' }, { file: '*.csproj', type: 'dotnet' },
    { file: 'index.html', type: 'web' },
  ];

  function detectLanguage(path) {
    const ext = String(path || '').split('.').pop().toLowerCase();
    return EXT_LANG[ext] || 'unknown';
  }
  function baseName(path) { return String(path || '').split(/[\\/]/).pop(); }

  function extractSymbols(content, lang) {
    const pats = SYMBOLS[lang];
    if (!pats || !content) return [];
    const found = []; const seen = new Set();
    for (const p of pats) {
      const re = new RegExp(p.re.source, p.re.flags);
      let m;
      while ((m = re.exec(content)) !== null) {
        const name = m[1];
        if (!name || /^(if|for|while|switch|catch|return|function|class)$/.test(name)) continue;
        const key = p.kind + ':' + name;
        if (seen.has(key)) continue; seen.add(key);
        found.push({ name, kind: p.kind });
        if (found.length > 200) return found;
      }
    }
    return found;
  }

  function indexRepo(files, opts = {}) {
    const list = (files || []).filter(f => f && f.path && !IGNORE.test(f.path));
    // project type
    let projectType = 'unknown';
    for (const sig of PROJECT_SIGNALS) {
      const match = sig.file.startsWith('*.')
        ? list.some(f => baseName(f.path).endsWith(sig.file.slice(1)))
        : list.some(f => baseName(f.path) === sig.file);
      if (match) { projectType = sig.type; break; }
    }
    const outFiles = []; const allSymbols = [];
    for (const f of list) {
      const lang = detectLanguage(f.path);
      const symbols = extractSymbols(f.content || '', lang);
      outFiles.push({ path: f.path, lang, symbols, lines: (f.content || '').split('\n').length });
      symbols.forEach(s => allSymbols.push({ name: s.name, kind: s.kind, file: f.path }));
    }
    return {
      projectType,
      fileCount: outFiles.length,
      languages: [...new Set(outFiles.map(f => f.lang).filter(l => l !== 'unknown'))],
      files: outFiles,
      symbols: allSymbols.slice(0, opts.maxSymbols || 1000),
      symbolCount: allSymbols.length,
    };
  }

  return { indexRepo, detectLanguage, extractSymbols, IGNORE };
});
