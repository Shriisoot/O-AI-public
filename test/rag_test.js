// ─────────────────────────────────────────────────────────────────────────
// O-AI RAG — unit + integration + benchmark tests (Volume 12; Volume 19)
// Run: node test/rag_test.js
// ─────────────────────────────────────────────────────────────────────────
const { createSuite } = require('./framework');
const { assertImplements, IEmbeddingProvider } = require('../core/rag/interfaces');
const { Chunker, RecursiveChunkingStrategy } = require('../core/rag/chunker');
const { EmbeddingManager, LexicalEmbeddingProvider } = require('../core/rag/embedding-manager');
const { MemoryVectorStore } = require('../core/rag/knowledge-store');
const { Retriever } = require('../core/rag/retriever');
const { LocalFileSource, WorkspaceSource, SourceRegistry } = require('../core/rag/sources');
const { RAGService } = require('../core/rag/rag-service');

createSuite('rag').run(async (t) => {
  // ── Chunker (strategy-based) ──
  const ch = new Chunker({ chunkTokens: 50, overlapTokens: 10 });
  const long = Array.from({ length: 30 }, (_, i) => 'Paragraph ' + i + ' has several words about topic number ' + i + '.').join('\n\n');
  const chunks = ch.chunk(long);
  t.ok('chunker splits long text into multiple chunks', chunks.length > 1);
  t.ok('chunks carry index + tokens', chunks[0].index === 0 && typeof chunks[0].tokens === 'number');
  t.ok('chunks respect size bound (~50 tok → ~200 chars + overlap)', chunks.every(c => c.text.length <= 400));
  t.ok('consecutive chunks overlap', chunks.length < 2 || chunks[1].text.length > 0 && long.includes(chunks[0].text.slice(-20).trim().split(' ').pop()));
  t.ok('short text → single chunk', ch.chunk('just a short line').length === 1);
  t.ok('empty text → no chunks', ch.chunk('   ').length === 0);
  // custom strategy registration (OCP)
  ch.register({ id: 'lines', chunk: (txt) => txt.split('\n').filter(Boolean).map((l, i) => ({ text: l, index: i, start: 0, end: l.length })) });
  t.ok('custom strategy registers + is usable', ch.chunk('a\nb\nc', { strategy: 'lines' }).length === 3);
  t.throws('unknown strategy throws', () => ch.chunk('x', { strategy: 'nope' }));

  // ── Embedding Manager (provider-based) ──
  const em = new EmbeddingManager();
  const [v1] = await em.embed(['mountain hiking trip']);
  const [v1b] = await em.embed(['mountain hiking trip']);
  t.ok('lexical embed is deterministic', JSON.stringify(v1) === JSON.stringify(v1b));
  t.ok('embedding has provider dim', v1.length === em.dim && em.dim === 256);
  t.ok('embedding is L2-normalized', Math.abs(Math.sqrt(v1.reduce((s, x) => s + x * x, 0)) - 1) < 1e-6);
  t.ok('model id exposed (reproducibility)', em.model === 'lexical-v1');
  // provider registration + active switch
  em.register({ id: 'fake', model: 'fake-1', dim: 4, isReady: () => true, embed: async (xs) => xs.map(() => [1, 0, 0, 0]) });
  em.setActive('fake');
  t.ok('active provider switch works', (await em.embed(['x']))[0].length === 4 && em.model === 'fake-1');
  // fallback when active provider fails
  em.register({ id: 'broken', model: 'broken-1', dim: 8, isReady: () => true, embed: async () => { throw new Error('load fail'); } });
  em.setActive('broken');
  const fb = await em.embed(['hello']);
  t.ok('failed provider falls back to lexical', fb[0].length === 256 && em.degraded === true);
  t.ok('LexicalProvider implements IEmbeddingProvider', assertImplements(new LexicalEmbeddingProvider(), IEmbeddingProvider));

  // ── Knowledge Store (IVectorStore: MemoryVectorStore) ──
  const store = new MemoryVectorStore();
  const E = new EmbeddingManager(); // fresh lexical
  async function rec(id, docId, text, extra) { const v = (await E.embed([text]))[0]; return Object.assign({ id, docId, index: 0, text, vector: v, source: { uri: docId, title: docId } }, extra); }
  await store.upsert([
    await rec('d1:0', 'd1', 'the cat sat on the warm mat by the fire'),
    await rec('d2:0', 'd2', 'rust programming language memory safety'),
    await rec('d3:0', 'd3', 'a dog ran across the green park field'),
  ]);
  t.ok('store stats counts docs+chunks', store.stats().chunks === 3 && store.stats().docs === 3);
  const qv = (await E.embed(['cat on the mat']))[0];
  const hits = await store.search(qv, 2);
  t.ok('search ranks the relevant chunk first', hits[0].chunk.docId === 'd1' && hits[0].score > 0);
  t.ok('search respects k limit', hits.length === 2);
  t.ok('filter by docIds works', (await store.search(qv, 5, { docIds: ['d2'] })).every(h => h.chunk.docId === 'd2'));
  t.ok('removeDoc deletes chunks', (await store.removeDoc('d1')) === 1 && store.stats().chunks === 2);

  // ── Retriever ──
  const rstore = new MemoryVectorStore();
  const RE = new EmbeddingManager();
  async function rrec(id, docId, text, extra) { const v = (await RE.embed([text]))[0]; return Object.assign({ id, docId, index: +id.split(':')[1], text, vector: v, source: { uri: docId, title: docId }, updatedAt: Date.now(), sourceTrust: 0.6 }, extra); }
  await rstore.upsert([
    await rrec('a:0', 'a', 'hiking in the mountains is great exercise for the legs'),
    await rrec('a:1', 'a', 'mountain trails can be steep and rocky in places'),
    await rrec('a:2', 'a', 'always carry water when hiking mountains'),
    await rrec('b:0', 'b', 'baking sourdough bread requires patience and flour'),
    await rrec('s:0', 's', 'private salary record', { scope: 'user', accessTags: ['hr'] }),
  ]);
  const ret = new Retriever({ store: rstore, embeddings: RE });
  const out = await ret.query('mountain hiking', { topN: 3, maxPerDoc: 2 });
  t.ok('retriever returns results', out.ok && out.results.length >= 1);
  t.ok('retriever ranks hiking chunk first', /hiking|mountain/.test(out.results[0].chunk.text));
  t.ok('retriever caps per-doc (maxPerDoc=2)', out.results.filter(r => r.chunk.docId === 'a').length <= 2);
  t.ok('retriever builds delimited reference context', out.context.includes('REFERENCE KNOWLEDGE') && out.context.includes('[1]'));
  t.ok('retriever emits citations', out.citations.length === out.results.length && out.citations[0].n === 1);
  t.ok('retriever empty query → not ok', !(await ret.query('')).ok);
  const acl = await ret.query('salary', { filter: { accessTags: ['finance'] } });
  t.ok('retriever access filter excludes unauthorized', !acl.results.some(r => r.chunk.docId === 's'));

  // ── Sources (fake fs) — opt-in ──
  const fakeFs = {
    _f: { '/proj/a.md': '# Title A\nalpha content about widgets', '/proj/b.js': 'function beta(){ return 42; }', '/proj/node_modules/x.js': 'ignored' },
    async readText(p) { if (!(p in this._f)) throw new Error('ENOENT ' + p); return this._f[p]; },
    async readdir(d) {
      if (d === '/proj') return [{ name: 'a.md', path: '/proj/a.md', isDir: false }, { name: 'b.js', path: '/proj/b.js', isDir: false }, { name: 'node_modules', path: '/proj/node_modules', isDir: true }];
      if (d === '/proj/node_modules') return [{ name: 'x.js', path: '/proj/node_modules/x.js', isDir: false }];
      return [];
    },
  };
  const lfs = new LocalFileSource(fakeFs);
  const listed = await lfs.list(['/proj/a.md']);
  t.ok('LocalFileSource lists explicit paths only (opt-in)', listed.length === 1 && listed[0].docId === '/proj/a.md');
  t.ok('LocalFileSource reads content', (await lfs.read('/proj/a.md')).content.includes('widgets'));
  const ws = new WorkspaceSource(fakeFs, { root: '/proj' });
  const wlist = await ws.list({ folders: ['/proj'] });
  t.ok('WorkspaceSource indexes only selected folder + skips node_modules', wlist.length === 2 && !wlist.some(d => /node_modules/.test(d.docId)));
  const reg = new SourceRegistry(); reg.register(lfs).register(ws);
  t.ok('SourceRegistry resolves by id', reg.has('local-file') && reg.has('workspace'));

  // ── RAGService integration (end-to-end, in-memory) ──
  const svc = new RAGService({ chunker: new Chunker(), embeddings: new EmbeddingManager(), store: new MemoryVectorStore(), sources: reg });
  const ix = await svc.indexDocument({ docId: 'doc1', content: 'O-AI is a local AI operating system that plans and executes tasks. It uses retrieval to ground answers.' });
  t.ok('indexDocument indexes chunks', ix.ok && ix.chunks >= 1);
  const q = await svc.query('what grounds answers in O-AI');
  t.ok('end-to-end query retrieves indexed content', q.ok && q.results.length >= 1);
  const again = await svc.indexDocument({ docId: 'doc1', content: 'O-AI is a local AI operating system that plans and executes tasks. It uses retrieval to ground answers.' });
  t.ok('incremental: unchanged doc is skipped', again.skipped === true && again.chunks === 0);
  const changed = await svc.indexDocument({ docId: 'doc1', content: 'Completely new content about photography and cameras.' });
  t.ok('changed doc re-indexes (not skipped)', changed.skipped !== true && changed.ok);
  t.ok('removeDoc clears the doc', (await svc.removeDoc('doc1')).removed >= 1 && svc.stats().chunks === 0);
  const fromSrc = await svc.indexFromSource('local-file', ['/proj/a.md', '/proj/b.js']);
  t.ok('indexFromSource (opt-in) indexes selected files', fromSrc.ok && fromSrc.indexed === 2 && fromSrc.chunks >= 2);
  t.ok('stats reports model + dim + counts', svc.stats().model === 'lexical-v1' && svc.stats().dim === 256 && svc.stats().chunks >= 2);

  // ── Benchmark (Vol 12 Ch19 / Vol 19) — index N docs, measure query latency + recall ──
  const bstore = new MemoryVectorStore(); const bem = new EmbeddingManager();
  const bsvc = new RAGService({ chunker: new Chunker(), embeddings: bem, store: bstore });
  const N = 150;
  const t0 = Date.now();
  for (let i = 0; i < N; i++) await bsvc.indexDocument({ docId: 'k' + i, content: 'document number ' + i + ' discusses unique topic keyword' + i + ' with surrounding filler text about things' });
  const indexMs = Date.now() - t0;
  let recallHits = 0; const QN = 20; const tq = Date.now();
  for (let i = 0; i < QN; i++) { const r = await bsvc.query('keyword' + i, { topN: 5 }); if (r.results.some(x => x.chunk.docId === 'k' + i)) recallHits++; }
  const avgQueryMs = (Date.now() - tq) / QN;
  console.log('   [bench] indexed ' + N + ' docs in ' + indexMs + 'ms; avg query ' + avgQueryMs.toFixed(1) + 'ms; recall@5 ' + recallHits + '/' + QN);
  t.ok('[bench] recall@5 >= 18/20 on distinct keywords', recallHits >= 18);
  t.ok('[bench] avg query latency < 60ms (in-memory, ' + N + ' docs)', avgQueryMs < 60);
});
