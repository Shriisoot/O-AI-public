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

export function chat(messages, maxTokens, onToken) {
  return runExclusive(() => chatInner(messages, maxTokens, onToken));
}
async function chatInner(messages, maxTokens, onToken) {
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

  let ctx = null;
  try {
    const { LlamaChatSession } = await import('node-llama-cpp');

    // Create context — retries with smaller sizes if it fails
    ctx = await createCtxWithRetry();

    // ── Context-fit guard (prevents big-prompt crashes) ──────────────────────
    // A prompt + history larger than the model's ACTUAL context window can HARD-
    // CRASH node-llama-cpp natively (uncatchable) — which looks like the app just
    // closing. So we bound system + history + prompt to the real context size
    // before prompting. ~2.5 chars/token is a conservative estimate (code/CJK are
    // token-dense), so we stay safely under even for non-English input.
    const actualCtx = ctx.contextSize || _ctxSize || 4096;
    const outTok = Math.min(maxTokens || 768, Math.max(128, Math.floor(actualCtx * 0.45)));
    const CPT = 2.5;
    const budget = Math.max(400, Math.floor((actualCtx - outTok - 96) * CPT));
    // Keep the opening rules AND the latest additions (memory, where you are, the identity lock
    // and the brevity rule are all appended last) — drop the middle instead of the whole tail.
    const sysCap = Math.max(1200, Math.floor(budget * 0.35));
    let sysFit = String(sys || '');
    if (sysFit.length > sysCap) {
      const head = Math.floor(sysCap * 0.55), tail = Math.max(200, sysCap - head - 40);
      sysFit = sysFit.slice(0, head) + '\n…\n' + sysFit.slice(-tail);
    }
    let left = budget - sysFit.length;
    const histBudget = Math.floor(budget * 0.4);
    let hUsed = 0; const keptTurns = [];
    for (let i = priorTurns.length - 1; i >= 0; i--) {
      const c = String(priorTurns[i].content || ''); if (hUsed + c.length > histBudget) break;
      hUsed += c.length; keptTurns.unshift(priorTurns[i]);
    }
    left -= hUsed;
    let promptText = String(lastUser.content || '');
    const pMax = Math.max(200, left);
    if (promptText.length > pMax) {
      const h = Math.floor(pMax * 0.72), t = Math.max(0, pMax - h - 60);
      promptText = promptText.slice(0, h) + '\n\n…[trimmed ' + (promptText.length - pMax) + ' characters to fit the model context]…\n\n' + promptText.slice(promptText.length - t);
    }
    // node-llama-cpp v3 chat-history format so the model remembers prior turns.
    const chatHistory = [];
    for (const m of keptTurns) {
      if (m.role === 'user')      chatHistory.push({ type: 'user',  text: String(m.content || '') });
      else if (m.role === 'assistant') chatHistory.push({ type: 'model', response: [String(m.content || '')] });
    }

    const seq  = ctx.getSequence();
    const sess = new LlamaChatSession({ contextSequence: seq, systemPrompt: sysFit });
    if (chatHistory.length > 0) { try { await sess.setChatHistory(chatHistory); } catch (_) {} }

    let response = '';
    await sess.prompt(promptText, {
      maxTokens: outTok,
      // Forward each token chunk to the optional streaming callback AS it's produced
      // (used by the renderer's sentence-streaming voice pipeline so O-AI starts
      // speaking the first sentence while the model is still generating the rest),
      // while still accumulating the full response for the normal return value.
      onTextChunk: chunk => { response += chunk; if (onToken) { try { onToken(chunk); } catch (_) {} } },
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
