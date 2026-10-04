// O-AI model catalog + high-end gate (core/models/catalog.js). Run: node test/catalog_test.js
'use strict';
const { createSuite } = require('./framework');
const C = require('../core/models/catalog');

createSuite('catalog').run(async (s) => {
  // ── parseParamsB: sizes from ids / filenames, never fooled by versions ──
  const P = [
    ['nvidia/nemotron-3-ultra-550b-a55b', 550], ['meta/llama-3.1-405b-instruct', 405],
    ['nvidia/nemotron-4-340b-instruct', 340], ['nvidia/llama-3.1-nemotron-ultra-253b-v1', 253],
    ['Qwen2.5-7B-Instruct-Q4_K_M.gguf', 7], ['mistralai/mixtral-8x22b-v0.1', 176],
    ['deepseek-coder-6.7b-instruct', 6.7], ['qwen2.5-1.5b', 1.5], ['meta/llama-3.2-11b-vision-instruct', 11],
    ['meta/llama2-70b', 70], ['openai/gpt-oss-20b', 20], ['google/gemma-4-31b-it', 31],
    ['qwen3-235b-a22b', 235], ['ibm/granite-3.0-3b-a800m-instruct', 3], ['nvidia/nemotron-3-super-120b-a12b', 120],
    ['phi-3.5-moe', null], ['gpt-4o', null], ['moonshotai/kimi-k2.6', null], ['claude-sonnet-4-5', null],
    ['llama-3.1', null], ['gemma-4', null], ['', null], [null, null], ['z-ai/glm-5.3', null],
    ['Llama-3.3-70B-Instruct-Q4_K_M.gguf', 70], ['writer/palmyra-creative-122b', 122],
  ];
  for (const [id, want] of P) s.eq('parseParamsB ' + JSON.stringify(id), C.parseParamsB(id), want);

  // ── isHighEnd: frontier-capable only ──
  s.ok('nvidia 550B ultra is high-end', C.isHighEnd('nvidia', 'nvidia/nemotron-3-ultra-550b-a55b'));
  s.ok('nvidia kimi-k3 (frontier tier, no size) is high-end', C.isHighEnd('nvidia', 'moonshotai/kimi-k3'));
  s.ok('nvidia 253B ultra is high-end', C.isHighEnd('nvidia', 'nvidia/llama-3.1-nemotron-ultra-253b-v1'));
  s.ok('nvidia 340B (large tier, older) is NOT high-end', !C.isHighEnd('nvidia', 'nvidia/nemotron-4-340b-instruct'));
  s.ok('nvidia 70B is NOT high-end', !C.isHighEnd('nvidia', 'nvidia/llama-3.1-nemotron-70b-instruct'));
  s.ok('nvidia unknown 400b id falls back to size', C.isHighEnd('nvidia', 'someone/new-model-400b'));
  s.ok('nvidia unknown small id is not', !C.isHighEnd('nvidia', 'someone/new-model-8b'));
  s.ok('claude-3-5-sonnet-latest high-end', C.isHighEnd('anthropic', 'claude-3-5-sonnet-latest'));
  s.ok('claude-sonnet-4-5 high-end', C.isHighEnd('anthropic', 'claude-sonnet-4-5'));
  s.ok('claude-opus-4-1 high-end', C.isHighEnd('anthropic', 'claude-opus-4-1'));
  s.ok('claude-3-7-sonnet high-end', C.isHighEnd('anthropic', 'claude-3-7-sonnet-20250219'));
  s.ok('claude haiku is NOT', !C.isHighEnd('anthropic', 'claude-3-5-haiku-latest'));
  s.ok('claude-3-opus (gen 3) is NOT', !C.isHighEnd('anthropic', 'claude-3-opus-20240229'));
  s.ok('gpt-5 high-end', C.isHighEnd('openai', 'gpt-5'));
  s.ok('gpt-4o high-end', C.isHighEnd('openai', 'gpt-4o'));
  s.ok('gpt-4.1 high-end', C.isHighEnd('openai', 'gpt-4.1'));
  s.ok('o3 high-end', C.isHighEnd('openai', 'o3'));
  s.ok('gpt-4o-mini is NOT', !C.isHighEnd('openai', 'gpt-4o-mini'));
  s.ok('o4-mini is NOT', !C.isHighEnd('openai', 'o4-mini'));
  s.ok('gpt-4.1-nano is NOT', !C.isHighEnd('openai', 'gpt-4.1-nano'));
  s.ok('gemini-2.5-pro high-end', C.isHighEnd('gemini', 'gemini-2.5-pro'));
  s.ok('gemini-2.0-flash is NOT', !C.isHighEnd('gemini', 'gemini-2.0-flash'));
  s.ok('deepseek-chat high-end', C.isHighEnd('deepseek', 'deepseek-chat'));
  s.ok('deepseek-coder is NOT', !C.isHighEnd('deepseek', 'deepseek-coder'));
  s.ok('grok-4 high-end', C.isHighEnd('xai', 'grok-4'));
  s.ok('openrouter anthropic/claude-3.5-sonnet high-end', C.isHighEnd('openrouter', 'anthropic/claude-3.5-sonnet'));
  s.ok('openrouter openai/gpt-4o-mini NOT', !C.isHighEnd('openrouter', 'openai/gpt-4o-mini'));
  s.ok('openrouter meta 405b high-end by size', C.isHighEnd('openrouter', 'meta-llama/llama-3.1-405b-instruct'));
  s.ok('groq llama 70b NOT', !C.isHighEnd('groq', 'llama-3.3-70b-versatile'));
  s.ok('local 7B gguf NOT', !C.isHighEnd('local', 'E:/models/Qwen2.5-7B-Instruct-Q4_K_M.gguf'));
  s.ok('unknown provider NOT', !C.isHighEnd('banana', 'gpt-5'));
  s.ok('empty model NOT', !C.isHighEnd('openai', ''));

  // ── describe / tierOf ──
  const d = C.describe('nvidia', 'nvidia/nemotron-3-ultra-550b-a55b');
  s.eq('describe label', d.label, 'Nemotron 3 Ultra 550B');
  s.eq('describe provider', d.providerLabel, 'NVIDIA');
  s.eq('describe tier', d.tier, 'frontier');
  s.eq('describe params', d.params, 550);
  s.ok('describe highEnd + reasoning', d.highEnd && d.reasoning);
  const l = C.describe('local', 'E:/models/Qwen2.5-7B-Instruct-Q4_K_M.gguf');
  s.eq('local tier', l.tier, 'local');
  s.ok('local label is readable', /qwen/i.test(l.label) && !/gguf|q4/i.test(l.label));
  s.eq('local params', l.params, 7);
  s.eq('anthropic tier', C.tierOf('anthropic', 'claude-sonnet-4-5'), 'frontier');
  s.eq('groq 8b tier fast', C.tierOf('groq', 'llama-3.1-8b-instant'), 'fast');
  s.eq('gpt-4o-mini tier cloud', C.tierOf('openai', 'gpt-4o-mini'), 'cloud');

  // ── catalog integrity ──
  const ids = C.NVIDIA_MODELS.map(m => m.id);
  s.eq('ids unique', new Set(ids).size, ids.length);
  s.ok('every entry well-formed', C.NVIDIA_MODELS.every(m => m.id && m.name && m.vendor && ['frontier', 'large', 'fast'].includes(m.tier) && typeof m.reasoning === 'boolean'));
  s.ok('default model is in catalog and frontier', C.NVIDIA_MODELS.some(m => m.id === C.NVIDIA_DEFAULT_MODEL && m.tier === 'frontier'));
  s.ok('chat filter drops embed/guard/reward', !C.isChatModelId('nvidia/embed-qa-4') && !C.isChatModelId('meta/llama-guard-4-12b') && !C.isChatModelId('nvidia/nemotron-4-340b-reward'));
  s.ok('chat filter keeps chat models', ids.every(C.isChatModelId));
});
