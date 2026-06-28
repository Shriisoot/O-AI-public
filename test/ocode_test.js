// ─────────────────────────────────────────────────────────────────────────
// O-AI O-Code core — unit tests (Volume 4: diff/patch + repo index)
// Run: node test/ocode_test.js
// ─────────────────────────────────────────────────────────────────────────
const D = require('../core/diff');
const R = require('../core/repo-index');

let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; console.log('✓ ' + name); } else { fail++; console.log('✗ ' + name); } }

// ── diff: parse SEARCH/REPLACE ──
const blocks = D.parseSearchReplace([
  '<<<<<<< SEARCH', 'const a = 1;', '=======', 'const a = 2;', '>>>>>>> REPLACE',
  'some prose',
  '<<<<<<< SEARCH', 'foo()', '=======', 'bar()', '>>>>>>> REPLACE',
].join('\n'));
ok('parse finds two blocks', blocks.length === 2);
ok('parse captures search/replace', blocks[0].search === 'const a = 1;' && blocks[0].replace === 'const a = 2;');

// ── diff: apply ──
let r = D.applySearchReplace('const a = 1;\nfoo();\n', [{ search: 'const a = 1;', replace: 'const a = 2;' }, { search: 'foo();', replace: 'bar();' }]);
ok('apply both blocks ok', r.ok && r.applied === 2 && r.content === 'const a = 2;\nbar();\n');
r = D.applySearchReplace('x=1', [{ search: 'nothere', replace: 'y' }]);
ok('apply: search not found → error, not applied', !r.ok && r.errors[0].error === 'SEARCH not found' && r.content === 'x=1');
r = D.applySearchReplace('a a a', [{ search: 'a', replace: 'b' }]);
ok('apply: ambiguous search rejected', !r.ok && /not unique/.test(r.errors[0].error));
r = D.applySearchReplace('keep $1 dollars', [{ search: '$1', replace: 'TWO' }]);
ok('apply: no $-substitution surprises', r.content === 'keep TWO dollars');
r = D.applySearchReplace('text', [{ search: '', replace: 'x' }]);
ok('apply: empty search rejected', !r.ok && /empty/.test(r.errors[0].error));

// ── diff: lineDiff / stats ──
const ld = D.lineDiff('a\nb\nc', 'a\nB\nc');
ok('lineDiff marks one del + one add', ld.filter(x => x.type === 'del').length === 1 && ld.filter(x => x.type === 'add').length === 1);
ok('lineDiff keeps context', ld.filter(x => x.type === 'context').length === 2);
const st = D.diffStats('a\nb', 'a\nb\nc');
ok('diffStats counts added', st.added === 1 && st.removed === 0);

// ── repo-index ──
const idx = R.indexRepo([
  { path: 'package.json', content: '{"name":"x"}' },
  { path: 'src/app.js', content: 'function start(){}\nclass Engine{}\nconst run = () => {};' },
  { path: 'src/util.py', content: 'def helper():\n    pass\nclass Tool:\n    pass' },
  { path: 'node_modules/lib/index.js', content: 'function ignored(){}' },
]);
ok('detects node project', idx.projectType === 'node');
ok('ignores node_modules', !idx.files.some(f => /node_modules/.test(f.path)));
ok('indexes real files', idx.fileCount === 3);
ok('extracts js symbols', idx.files.find(f => f.path === 'src/app.js').symbols.some(s => s.name === 'start' && s.kind === 'function'));
ok('extracts js class', idx.symbols.some(s => s.name === 'Engine' && s.kind === 'class'));
ok('extracts arrow function', idx.symbols.some(s => s.name === 'run'));
ok('extracts python def + class', idx.symbols.some(s => s.name === 'helper') && idx.symbols.some(s => s.name === 'Tool' && s.kind === 'class'));
ok('reports languages', idx.languages.includes('javascript') && idx.languages.includes('python'));
ok('detectLanguage by ext', R.detectLanguage('a.ts') === 'typescript' && R.detectLanguage('a.rs') === 'rust');

console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
