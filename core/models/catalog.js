// ═══════════════════════════════════════════════════════════════════════
// O-AI model catalog + capability gate.
// One source of truth, shared by main.js (require), the renderer
// (<script src="/core/models/catalog.js"> → window.OAIModels) and tests.
// NVIDIA ids below come from NVIDIA NIM's live catalog
// (GET https://integrate.api.nvidia.com/v1/models, Oct 2026) — never invent ids.
// isHighEnd() decides who may unlock "frontier-only" features (e.g. letting
// O-AI phone the owner): it must be a genuinely capable model, not merely big.
// ═══════════════════════════════════════════════════════════════════════
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OAIModels = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const M = (id, name, vendor, params, active, tier, reasoning, note) => ({ id, name, vendor, params, active, tier, reasoning, note: note || '' });
  const NVIDIA_MODELS = [
    M('nvidia/nemotron-3-ultra-550b-a55b', 'Nemotron 3 Ultra 550B', 'NVIDIA', 550, 55, 'frontier', true, 'NVIDIA flagship MoE'),
    M('moonshotai/kimi-k3', 'Kimi K3', 'Moonshot', null, null, 'frontier', false, 'Moonshot flagship'),
    M('moonshotai/kimi-k2.6', 'Kimi K2.6', 'Moonshot', null, null, 'frontier', false, 'Kimi K2 family MoE'),
    M('z-ai/glm-5.3', 'GLM 5.3', 'Z.ai', null, null, 'frontier', false, 'Z.ai flagship'),
    M('nvidia/llama-3.1-nemotron-ultra-253b-v1', 'Nemotron Ultra 253B', 'NVIDIA', 253, null, 'frontier', true, 'Dense, strong reasoning'),
    M('nvidia/nemotron-4-340b-instruct', 'Nemotron 4 340B', 'NVIDIA', 340, null, 'large', false),
    M('ai21labs/jamba-1.5-large-instruct', 'Jamba 1.5 Large', 'AI21', 398, 94, 'large', false),
    M('deepseek-ai/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 'DeepSeek', null, null, 'large', true),
    M('mistralai/mistral-large-2-instruct', 'Mistral Large 2', 'Mistral', 123, null, 'large', false),
    M('nvidia/nemotron-3-super-120b-a12b', 'Nemotron 3 Super 120B', 'NVIDIA', 120, 12, 'large', true),
    M('writer/palmyra-creative-122b', 'Palmyra Creative 122B', 'Writer', 122, null, 'large', false, 'Creative writing'),
    M('nvidia/llama-3.1-nemotron-70b-instruct', 'Nemotron 70B', 'NVIDIA', 70, null, 'large', false),
    M('meta/llama-3.2-90b-vision-instruct', 'Llama 3.2 90B Vision', 'Meta', 90, null, 'large', false, 'Vision'),
    M('nvidia/nemotron-3.5-lightning-30b-a3b', 'Nemotron 3.5 Lightning', 'NVIDIA', 30, 3, 'fast', false),
    M('nvidia/nemotron-nano-3-30b-a3b', 'Nemotron Nano 3', 'NVIDIA', 30, 3, 'fast', true),
    M('openai/gpt-oss-20b', 'gpt-oss 20B', 'OpenAI', 20, null, 'fast', true),
    M('z-ai/glm-5.3-flash', 'GLM 5.3 Flash', 'Z.ai', null, null, 'fast', false),
    M('google/gemma-4-31b-it', 'Gemma 4 31B', 'Google', 31, null, 'fast', false),
    M('nv-mistralai/mistral-nemo-12b-instruct', 'Mistral NeMo 12B', 'Mistral', 12, null, 'fast', false),
  ];
  const NVIDIA_DEFAULT_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';
  const BY_ID = new Map(NVIDIA_MODELS.map(m => [m.id, m]));

  // Non-chat endpoints in NVIDIA's /v1/models (it carries no capability metadata).
  const NON_CHAT_RX = /embed|rerank|retriever|reward|guard|safety|topic-control|parse|nvclip|\bclip\b|deplot|kosmos|fuyu|vila|neva|detector|calibration|translate|diffusion|cosmos-reason/i;
  function isChatModelId(id) { return !NON_CHAT_RX.test(String(id || '')); }

  const PROVIDER_LABEL = { anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Google', openrouter: 'OpenRouter', groq: 'Groq', deepseek: 'DeepSeek', nvidia: 'NVIDIA', xai: 'xAI', remote: 'Remote', local: 'Local' };

  // Total params in billions encoded in an id or GGUF filename. The size token must
  // start after a separator, so MoE active suffixes ("-a55b") and version numbers
  // glued to a name ("qwen2.5", "kimi-k2.6") never match.
  function parseParamsB(id) {
    const s = String(id || '').toLowerCase();
    const moe = s.match(/(?:^|[^a-z0-9.])(\d+)x(\d+(?:\.\d+)?)b(?![a-z0-9])/);
    if (moe) return Number(moe[1]) * Number(moe[2]);
    const m = s.match(/(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)b(?![a-z0-9])/);
    const n = m ? Number(m[1]) : 0;
    return n > 0 ? n : null;
  }

  function _flagship(provider, model) {
    const m = String(model || '').toLowerCase();
    switch (provider) {
      case 'anthropic':
        if (/haiku/.test(m)) return false;
        return /claude-3[-.][5-9]-(sonnet|opus)/.test(m)       // 3.5 / 3.7 naming
          || /claude-(sonnet|opus)-[4-9]/.test(m)               // claude-sonnet-4-5, claude-opus-5
          || /claude-[4-9][-.\d]*-(sonnet|opus)/.test(m);       // claude-4-opus style
      case 'openai':
        if (/-mini|-nano/.test(m)) return false;
        return /^(gpt-5|gpt-4\.1|o3|o4|gpt-4o)(\b|-|$)/.test(m) || /^chatgpt-4o/.test(m);
      case 'gemini':
        return /-pro\b|-pro-|-pro$/.test(m);
      case 'deepseek':
        return /^deepseek-(chat|reasoner)$/.test(m);
      case 'xai':
        return /^grok-[4-9]/.test(m);
      default:
        return false;
    }
  }

  function isHighEnd(provider, modelId) {
    const p = String(provider || '').toLowerCase();
    const id = String(modelId || '');
    if (p === 'nvidia') {
      const m = BY_ID.get(id);
      if (m) return m.tier === 'frontier';
      return (parseParamsB(id) || 0) >= 250;
    }
    if (p === 'openrouter') {
      const slash = id.indexOf('/');
      if (slash > 0) {
        const vendor = id.slice(0, slash).toLowerCase(), rest = id.slice(slash + 1);
        const map = { anthropic: 'anthropic', openai: 'openai', google: 'gemini', deepseek: 'deepseek', 'x-ai': 'xai', xai: 'xai' };
        if (map[vendor] && _flagship(map[vendor], rest)) return true;
        if (BY_ID.has(id)) return BY_ID.get(id).tier === 'frontier';
      }
      return (parseParamsB(id) || 0) >= 250;
    }
    if (['anthropic', 'openai', 'gemini', 'deepseek', 'xai'].includes(p)) return _flagship(p, id);
    return (parseParamsB(id) || 0) >= 250;           // groq / remote / local / unknown
  }

  function tierOf(provider, modelId) {
    const p = String(provider || '').toLowerCase();
    if (p === 'nvidia' && BY_ID.has(modelId)) return BY_ID.get(modelId).tier;
    if (isHighEnd(p, modelId)) return 'frontier';
    if (p === 'local') return 'local';
    const b = parseParamsB(modelId);
    if (b != null) return b >= 60 ? 'large' : 'fast';
    return 'cloud';
  }

  function _prettyName(id) {
    const base = String(id || '').split(/[\\/]/).pop().replace(/\.gguf$/i, '')
      .replace(/[-_.]?(q\d(_k)?(_[msl])?|f16|f32|bf16|instruct|chat|it|latest)$/gi, '')
      .replace(/[-_]+/g, ' ').trim();
    return base ? base.replace(/\b([a-z])/g, (c) => c.toUpperCase()) : 'Model';
  }

  function describe(provider, modelId) {
    const p = String(provider || '').toLowerCase();
    const known = p === 'nvidia' || p === 'openrouter' ? BY_ID.get(modelId) : null;
    const params = known ? known.params : parseParamsB(modelId);
    return {
      label: known ? known.name : _prettyName(modelId),
      providerLabel: PROVIDER_LABEL[p] || (p ? p[0].toUpperCase() + p.slice(1) : 'Model'),
      tier: tierOf(p, modelId),
      params,
      highEnd: isHighEnd(p, modelId),
      reasoning: known ? known.reasoning : /reason|think|r1\b|-r1-|qwq|nemotron-3|gpt-oss/i.test(String(modelId || '')),
    };
  }

  return { NVIDIA_MODELS, NVIDIA_DEFAULT_MODEL, NON_CHAT_RX, isChatModelId, parseParamsB, isHighEnd, tierOf, describe, PROVIDER_LABEL };
});
