// engine.mjs — O-AI Engine v4 — retry loop for context creation
'use strict';

let _llama      = null;
let _model      = null;
let _loadedPath = null;
let _loading    = false;
let _llamaAvail = null;
let _ctxSize    = 4096;  // preferred context size, set at load time

// Single global lock serializing every operation that touches _model/_llama (load, chat,
// unload). Without this, a model load/switch that fires while a chat() is still generating
// will dispose the model out from under it, surfacing as a cryptic "Object is disposed" error
// instead of either queuing cleanly or failing with a clear message. Everything that touches
// _model goes through runExclusive() so only one such operation is ever in flight.
let _opQueue = Promise.resolve();
function runExclusive(fn) {
  const result = _opQueue.then(fn, fn);
  _opQueue = result.then(() => {}, () => {});
  return result;
}

async function checkLlama() {
  if (_llamaAvail !== null) return _llamaAvail;
  try { await import('node-llama-cpp'); _llamaAvail = true; }
  catch { _llamaAvail = false; }
  return _llamaAvail;
}

export function loadModel(modelPath, opts = {}) {
  return runExclusive(() => loadModelInner(modelPath, opts));
}
async function loadModelInner(modelPath, opts = {}) {
  if (_loadedPath === modelPath && _model) return { ok:true, cached:true };
  if (!await checkLlama())
    return { ok:false, error:'AI engine not installed. Click Install AI Engine in Model Manager.' };
  // Validate the NEW model file BEFORE touching the currently loaded one. Previously this
  // unloaded the working model first and only then checked whether the requested file even
  // existed — so any switch to a missing/deleted model (e.g. a stale agentModelPath) silently
  // destroyed a perfectly good already-loaded model, leaving the app saying "No model loaded"
  // even though something was working seconds earlier.
  const { existsSync } = await import('fs');
  if (!existsSync(modelPath)) {
    return { ok:false, error:'Model file not found: '+modelPath.split(/[/\\]/).pop() };
  }
  await unloadModelInner();
  _loading = true;
  _ctxSize = opts.contextSize || 4096;
  try {
    const { getLlama } = await import('node-llama-cpp');
    // Always init with gpu:'auto' — activates Vulkan if the hardware has it. gpuLayers:0 still
    // means CPU-only inference; the backend just stays dormant for that load. Initializing once
    // with gpu:false permanently blocks GPU use since _llama is only created once.
    if (!_llama) _llama = await getLlama({ gpu: 'auto', logLevel: 'warn' });
    _model = await _llama.loadModel({ modelPath, gpuLayers: opts.gpuLayers ?? 0 });
    _loadedPath = modelPath;
    _loading    = false;
    return { ok:true, modelName: modelPath.split(/[/\\]/).pop() };
  } catch(err) {
    _loading = false; _model = null;
    return { ok:false, error: err.message };
  }
}

// Try creating context with progressively smaller sizes until one works
async function createCtxWithRetry() {
  // Start at the size chosen at load time (default 4096), then fall back if OOM.
  // Small values (< 512) make the model nearly unusable — they're last-resort only.
  const base = _ctxSize || 4096;
  const sizes = base > 2048 ? [base, 2048, 1024, 512] : [base, Math.max(512, Math.floor(base/2)), 256];
  for (const size of sizes) {
    try {
      // Use ~half the CPU cores (min 2, max 6) — good quality, leaves headroom for other apps
      const cores = (await import('os')).cpus?.().length || 4;
      const optThreads = Math.max(2, Math.min(6, Math.floor(cores / 2)));
      const ctx = await _model.createContext({ contextSize: size, threads: optThreads });
      return ctx;
    } catch (err) {
      const msg = err.message || '';
      // Only retry on memory/allocation errors
      if (!/memory|alloc|kv.?cache|context|failed|vram|vulkan|cuda/i.test(msg)) throw err;
      // try next size
    }
  }
  throw new Error('All context sizes failed. Not enough RAM/VRAM. Try a smaller model (3B or less).');
}

export function chat(messages, maxTokens) {
  return runExclusive(() => chatInner(messages, maxTokens));
}
async function chatInner(messages, maxTokens) {
  if (!_model) {
    if (!await checkLlama())
      return { ok:false, error:'AI engine not installed. Open Model Manager → Install AI Engine.' };
    return { ok:false, error:'No model loaded. Open Model Manager and click Load.' };
  }

  const sys     = messages.find(m => m.role === 'system')?.content ?? 'You are O-AI, a helpful AI assistant.';
  const history = messages.filter(m => m.role !== 'system');

  // Find the last user turn — that's what we'll actually prompt with
  let lastUserIdx = -1;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role === 'user') { lastUserIdx = i; break; }
  }
  if (lastUserIdx === -1) return { ok:false, error:'No user message.' };
  const lastUser   = history[lastUserIdx];
  const priorTurns = history.slice(0, lastUserIdx);

  // Convert prior turns to node-llama-cpp v3 chat-history format so the model
  // actually remembers what was said before. Without this, every turn looks like
  // a fresh conversation — the model never sees its own previous responses.
  const chatHistory = [];
  for (const m of priorTurns) {
    if (m.role === 'user')      chatHistory.push({ type: 'user',  text: m.content });
    else if (m.role === 'assistant') chatHistory.push({ type: 'model', response: [m.content] });
  }

  let ctx = null;
  try {
    const { LlamaChatSession } = await import('node-llama-cpp');

    // Create context — retries with smaller sizes if it fails
    ctx = await createCtxWithRetry();
    const seq  = ctx.getSequence();
    const sess = new LlamaChatSession({ contextSequence: seq, systemPrompt: sys });

    // Replay prior conversation turns before the current prompt
    if (chatHistory.length > 0) {
      try { await sess.setChatHistory(chatHistory); } catch (_) {}
    }

    let response = '';
    await sess.prompt(lastUser.content, {
      maxTokens: maxTokens || 768,
      onTextChunk: chunk => { response += chunk; },
    });

    await ctx.dispose();
    return { ok:true, content: response.trim() || '…' };

  } catch(err) {
    try { await ctx?.dispose(); } catch {}
    // "disposed" here means a model load/unload ran concurrently and pulled the model out from
    // under this generation — tell the user it was a timing collision, not a dead engine.
    const msg = /disposed/i.test(err.message)
      ? 'The model was reloaded while this was generating — please send your message again.'
      : err.message;
    return { ok:false, error: msg };
  }
}

export function unloadModel() {
  return runExclusive(() => unloadModelInner());
}
async function unloadModelInner() {
  _loading = false;
  try { await _model?.dispose(); } catch {}
  _model = null; _loadedPath = null;
}

export function getStatus() {
  return { loaded:!!_model, loading:_loading, modelPath:_loadedPath, engineAvailable:_llamaAvail };
}
export async function isEngineAvailable() { return checkLlama(); }
