import type { ModelConfigItem, ModelCostConfig, ModelInfo, ThinkingLevelMap } from "./api";
import { PI_LEVELS } from "./modelThinking";
import { tr } from "./i18n";

export type ProviderCategory = "vendor" | "relay" | "local";

export interface SuggestedModelSpec {
  id: string;
  name?: string;
  reasoning?: boolean;
  vision?: boolean;
  contextWindow?: number;
  maxTokens?: number;
}

export interface ProviderPreset {
  id: string;
  name: string;
  category: ProviderCategory;
  description: string;
  recommendedSite?: string;
  baseUrl: string;
  api: string;
  apiKeyPlaceholder?: string;
  envVarHint?: string;
  /** 属于 pi 内置官方供应商：不填 baseUrl / models 时也能只靠 auth.json 直接工作 */
  builtinVendor?: boolean;
  /** 本地推理引擎：通常无需密钥，保存时自动补占位 apiKey 避免 pi 拒载 */
  localNoKey?: boolean;
  localPlaceholderKey?: string;
  suggestedModels?: SuggestedModelSpec[];
}

export const API_PROTOCOLS: Array<{ id: string; label: string; short: string; hint: string }> = [
  { id: "openai-completions", label: "OpenAI 兼容 (Chat)", short: "OpenAI Chat", hint: "最通用的 /chat/completions 接口" },
  { id: "openai-responses", label: "OpenAI Responses", short: "Responses", hint: "OpenAI 新版 /responses 协议" },
  { id: "anthropic-messages", label: "Anthropic Messages", short: "Anthropic", hint: "Claude 原生 /v1/messages 协议" },
  { id: "google-generative-ai", label: "Google Gemini", short: "Gemini", hint: "Google AI Studio / Gemini 原生协议" },
];

export const PROVIDER_CATEGORIES: Array<{ id: ProviderCategory; label: string; desc: string }> = [
  { id: "vendor", label: "官方厂商", desc: "直连模型厂商官方 API" },
  { id: "relay", label: "聚合与中转", desc: "多模型网关、API 聚合与自定义兼容站" },
  { id: "local", label: "本地引擎", desc: "运行在本机或局域网的推理服务" },
];

export const TOKEN_DANCE: ProviderPreset = {
  id: "tokendance",
  name: "TokenDance",
  category: "relay",
  description: "词元跳动 · 浏览器授权、模型同步与充值",
  baseUrl: "https://tokendance.space/gateway/v1",
  api: "openai-completions",
};

const MAOMAO_SITE = "https://api.caoayu.eu.org";

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "maomao-api",
    name: "猫猫API",
    category: "relay",
    description: "作者自营 · OpenAI 兼容中转站",
    recommendedSite: MAOMAO_SITE,
    baseUrl: MAOMAO_SITE + "/v1",
    api: "openai-completions",
  },
  TOKEN_DANCE,
  // 官方厂商
  {
    id: "openai",
    name: "OpenAI",
    category: "vendor",
    description: "GPT-5、GPT-4.1、o3 / o4-mini 官方接口",
    baseUrl: "https://api.openai.com/v1",
    api: "openai-responses",
    apiKeyPlaceholder: "sk-proj-...",
    envVarHint: "OPENAI_API_KEY",
    builtinVendor: true,
    suggestedModels: [
      { id: "gpt-5.4", name: "GPT-5.4", reasoning: true, vision: true, contextWindow: 400_000, maxTokens: 128_000 },
      { id: "gpt-5", name: "GPT-5", reasoning: true, vision: true, contextWindow: 400_000, maxTokens: 128_000 },
      { id: "gpt-4.1", name: "GPT-4.1", reasoning: false, vision: true, contextWindow: 1_047_576, maxTokens: 32_768 },
      { id: "o4-mini", name: "o4-mini", reasoning: true, vision: true, contextWindow: 200_000, maxTokens: 100_000 },
    ],
  },
  {
    id: "anthropic",
    name: "Anthropic",
    category: "vendor",
    description: "Claude Opus / Sonnet / Haiku 官方接口",
    baseUrl: "https://api.anthropic.com",
    api: "anthropic-messages",
    apiKeyPlaceholder: "sk-ant-...",
    envVarHint: "ANTHROPIC_API_KEY",
    builtinVendor: true,
    suggestedModels: [
      { id: "claude-opus-4-6", name: "Claude Opus 4.6", reasoning: true, vision: true, contextWindow: 200_000, maxTokens: 32_000 },
      { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", reasoning: true, vision: true, contextWindow: 200_000, maxTokens: 64_000 },
      { id: "claude-haiku-4-5", name: "Claude Haiku 4.5", reasoning: true, vision: true, contextWindow: 200_000, maxTokens: 16_000 },
    ],
  },
  {
    id: "google",
    name: "Google Gemini",
    category: "vendor",
    description: "Gemini 2.5 / 3 Pro 与 Flash 官方接口",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    api: "google-generative-ai",
    apiKeyPlaceholder: "AIza...",
    envVarHint: "GEMINI_API_KEY",
    builtinVendor: true,
    suggestedModels: [
      { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", reasoning: true, vision: true, contextWindow: 1_048_576, maxTokens: 65_536 },
      { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", reasoning: true, vision: true, contextWindow: 1_048_576, maxTokens: 65_536 },
    ],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    category: "vendor",
    description: "DeepSeek Chat 与 Reasoner 推理模型",
    baseUrl: "https://api.deepseek.com/v1",
    api: "openai-completions",
    apiKeyPlaceholder: "sk-...",
    envVarHint: "DEEPSEEK_API_KEY",
    suggestedModels: [
      { id: "deepseek-chat", name: "DeepSeek Chat", reasoning: false, vision: false, contextWindow: 128_000, maxTokens: 8_192 },
      { id: "deepseek-reasoner", name: "DeepSeek Reasoner", reasoning: true, vision: false, contextWindow: 128_000, maxTokens: 64_000 },
    ],
  },
  {
    id: "kimi",
    name: "Kimi (Moonshot)",
    category: "vendor",
    description: "Moonshot Kimi K2 / K2.5 长上下文模型",
    baseUrl: "https://api.moonshot.cn/v1",
    api: "openai-completions",
    apiKeyPlaceholder: "sk-...",
    envVarHint: "MOONSHOT_API_KEY",
    suggestedModels: [
      { id: "kimi-k2.5", name: "Kimi K2.5", reasoning: true, vision: true, contextWindow: 262_144, maxTokens: 32_768 },
      { id: "kimi-k2-0905-preview", name: "Kimi K2", reasoning: false, vision: false, contextWindow: 262_144, maxTokens: 16_384 },
    ],
  },
  {
    id: "qwen",
    name: "通义千问 (DashScope)",
    category: "vendor",
    description: "阿里云百炼 Qwen3 / QwQ / Coder 系列",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    api: "openai-completions",
    apiKeyPlaceholder: "sk-...",
    envVarHint: "DASHSCOPE_API_KEY",
    suggestedModels: [
      { id: "qwen3-coder-plus", name: "Qwen3 Coder Plus", reasoning: false, vision: false, contextWindow: 1_000_000, maxTokens: 65_536 },
      { id: "qwen3-max", name: "Qwen3 Max", reasoning: true, vision: false, contextWindow: 262_144, maxTokens: 32_768 },
      { id: "qwq-plus", name: "QwQ Plus", reasoning: true, vision: false, contextWindow: 131_072, maxTokens: 16_384 },
    ],
  },
  {
    id: "zhipu",
    name: "智谱清言 (GLM)",
    category: "vendor",
    description: "智谱开放平台 GLM-4.5 / GLM-4V 系列",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    api: "openai-completions",
    apiKeyPlaceholder: "...",
    envVarHint: "ZHIPU_API_KEY",
    suggestedModels: [
      { id: "glm-4.5", name: "GLM-4.5", reasoning: true, vision: false, contextWindow: 128_000, maxTokens: 16_384 },
      { id: "glm-4.5-air", name: "GLM-4.5 Air", reasoning: true, vision: false, contextWindow: 128_000, maxTokens: 16_384 },
    ],
  },
  {
    id: "minimax",
    name: "MiniMax",
    category: "vendor",
    description: "MiniMax M1 / M2.5 编程与长上下文模型",
    baseUrl: "https://api.minimax.chat/v1",
    api: "openai-completions",
    apiKeyPlaceholder: "...",
    envVarHint: "MINIMAX_API_KEY",
    suggestedModels: [
      { id: "MiniMax-M2.5", name: "MiniMax M2.5", reasoning: true, vision: false, contextWindow: 204_800, maxTokens: 32_768 },
    ],
  },
  {
    id: "xai",
    name: "xAI (Grok)",
    category: "vendor",
    description: "Grok 3 / Grok 4 推理与高速响应",
    baseUrl: "https://api.x.ai/v1",
    api: "openai-completions",
    apiKeyPlaceholder: "xai-...",
    envVarHint: "XAI_API_KEY",
    builtinVendor: true,
    suggestedModels: [
      { id: "grok-4", name: "Grok 4", reasoning: true, vision: true, contextWindow: 256_000, maxTokens: 32_768 },
      { id: "grok-3", name: "Grok 3", reasoning: false, vision: false, contextWindow: 131_072, maxTokens: 16_384 },
    ],
  },
  {
    id: "mistral",
    name: "Mistral",
    category: "vendor",
    description: "Mistral Large / Codestral 官方接口",
    baseUrl: "https://api.mistral.ai/v1",
    api: "openai-completions",
    apiKeyPlaceholder: "...",
    envVarHint: "MISTRAL_API_KEY",
    builtinVendor: true,
    suggestedModels: [
      { id: "mistral-large-latest", name: "Mistral Large", reasoning: false, vision: false, contextWindow: 128_000, maxTokens: 16_384 },
      { id: "codestral-latest", name: "Codestral", reasoning: false, vision: false, contextWindow: 256_000, maxTokens: 16_384 },
    ],
  },

  // 聚合与中转
  {
    id: "openrouter",
    name: "OpenRouter",
    category: "relay",
    description: "一个 Key 访问全球主流开源与闭源模型",
    baseUrl: "https://openrouter.ai/api/v1",
    api: "openai-completions",
    apiKeyPlaceholder: "sk-or-v1-...",
    envVarHint: "OPENROUTER_API_KEY",
    builtinVendor: true,
    suggestedModels: [
      { id: "anthropic/claude-sonnet-4.6", name: "Claude Sonnet 4.6", reasoning: true, vision: true, contextWindow: 200_000, maxTokens: 64_000 },
      { id: "openai/gpt-5", name: "GPT-5", reasoning: true, vision: true, contextWindow: 400_000, maxTokens: 128_000 },
      { id: "google/gemini-2.5-pro", name: "Gemini 2.5 Pro", reasoning: true, vision: true, contextWindow: 1_048_576, maxTokens: 65_536 },
    ],
  },
  {
    id: "siliconflow",
    name: "硅基流动 (SiliconFlow)",
    category: "relay",
    description: "国内高速托管 DeepSeek / Qwen 开源模型",
    baseUrl: "https://api.siliconflow.cn/v1",
    api: "openai-completions",
    apiKeyPlaceholder: "sk-...",
    envVarHint: "SILICONFLOW_API_KEY",
    suggestedModels: [
      { id: "deepseek-ai/DeepSeek-V3", name: "DeepSeek V3", reasoning: false, vision: false, contextWindow: 128_000, maxTokens: 8_192 },
      { id: "deepseek-ai/DeepSeek-R1", name: "DeepSeek R1", reasoning: true, vision: false, contextWindow: 128_000, maxTokens: 32_768 },
    ],
  },
  {
    id: "aihubmix",
    name: "AiHubMix",
    category: "relay",
    description: "多厂商 OpenAI / Claude / Gemini 中转站",
    baseUrl: "https://aihubmix.com/v1",
    api: "openai-completions",
    apiKeyPlaceholder: "sk-...",
    envVarHint: "AIHUBMIX_API_KEY",
  },
  {
    id: "custom",
    name: "自定义 OpenAI 兼容",
    category: "relay",
    description: "自建网关、NewAPI、OneAPI 或企业代理",
    baseUrl: "https://",
    api: "openai-completions",
    apiKeyPlaceholder: "sk-...",
  },

  // 本地引擎
  {
    id: "ollama",
    name: "Ollama",
    category: "local",
    description: "本机运行开源模型（默认 11434，免密钥）",
    baseUrl: "http://127.0.0.1:11434/v1",
    api: "openai-completions",
    localNoKey: true,
    localPlaceholderKey: "ollama",
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    category: "local",
    description: "桌面端本地推理服务（默认 1234，免密钥）",
    baseUrl: "http://127.0.0.1:1234/v1",
    api: "openai-completions",
    localNoKey: true,
    localPlaceholderKey: "lm-studio",
  },
  {
    id: "vllm",
    name: "vLLM / SGLang",
    category: "local",
    description: "高性能本地/内网 OpenAI 兼容推理引擎",
    baseUrl: "http://127.0.0.1:8000/v1",
    api: "openai-completions",
    localNoKey: true,
    localPlaceholderKey: "vllm",
  },
];

export function findProviderPreset(id: string): ProviderPreset | undefined {
  const key = id.trim().toLowerCase();
  if (!key) return undefined;
  return PROVIDER_PRESETS.find((p) => p.id.toLowerCase() === key);
}

export function providerDisplayName(id: string): string {
  const preset = findProviderPreset(id);
  return preset ? tr(preset.name) : id;
}

export function apiProtocolShort(api: string): string {
  const found = API_PROTOCOLS.find((p) => p.id === api);
  if (found) return found.short;
  return api ? api : tr("自动");
}

export function formatTokensCompact(value?: number | null): string {
  if (!value || !Number.isFinite(value) || value <= 0) return "";
  if (value >= 1_000_000) {
    const m = value / 1_000_000;
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (value >= 1_000) {
    const k = Math.round(value / 1_000);
    return `${k}K`;
  }
  return String(value);
}

export function suggestedSpecToModel(spec: SuggestedModelSpec): ModelConfigItem {
  return {
    id: spec.id,
    name: spec.name ?? "",
    type: "chat",
    api: "",
    reasoning: Boolean(spec.reasoning),
    input: spec.vision ? ["text", "image"] : ["text"],
    contextWindow: spec.contextWindow ?? null,
    maxTokens: spec.maxTokens ?? null,
    cost: null,
  };
}

/** 根据模型 ID 启发式推断常见能力（仅用于新发现或手动新增模型的初始值，用户随时可覆盖） */
export function inferModelCapabilities(modelId: string): {
  reasoning: boolean;
  vision: boolean;
  suggestedName: string;
} {
  const raw = modelId.trim();
  const tail = raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1) : raw;
  const lower = tail.toLowerCase();

  const reasoning =
    /(^|[-_/.])(o1|o3|o4)([-_.]|$)/.test(lower) ||
    lower.includes("reasoner") ||
    lower.includes("thinking") ||
    /^deepseek-v4(?:[.-]|$)/.test(lower) ||
    lower.includes("deepseek-r1") ||
    lower.includes("qwq") ||
    lower.includes("claude-3-7") ||
    lower.includes("claude-3.7") ||
    /claude-(opus|sonnet|haiku)-4/.test(lower) ||
    /claude-4/.test(lower) ||
    /gemini-(2\.5|3)/.test(lower) ||
    /^gpt-5/.test(lower) ||
    lower.includes("kimi-k2.5") ||
    lower.includes("grok-4") ||
    lower.includes("glm-4.5") ||
    lower.includes("qwen3");

  const vision =
    /^deepseek-v4\.1-flash(?:-\d{4,8})?$/.test(lower) ||
    /^gpt-(4o|4\.1|4\.5|5)/.test(lower) ||
    /(^|[-_/.])(o3|o4)([-_.]|$)/.test(lower) ||
    lower.includes("claude-3") ||
    lower.includes("claude-4") ||
    /claude-(opus|sonnet|haiku)-4/.test(lower) ||
    lower.includes("gemini") ||
    lower.includes("vision") ||
    lower.includes("-vl") ||
    lower.includes("4v") ||
    lower.includes("pixtral") ||
    lower.includes("llava") ||
    lower.includes("kimi-k2.5") ||
    lower.includes("grok-4");

  return { reasoning, vision, suggestedName: "" };
}

function positiveInt(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val) && val > 0) return Math.round(val);
  if (typeof val === "string" && /^\d+$/.test(val.trim())) {
    const n = Number(val.trim());
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

function plausibleContextWindow(n: number | null): number | null {
  if (n == null || n < 512 || n > 10_000_000) return null;
  return n;
}

function plausibleMaxTokens(n: number | null, cw: number | null): number | null {
  if (n == null || n < 64 || n > 2_000_000) return null;
  if (cw != null && n > cw) return null;
  return n;
}

function firstPositive(...vals: unknown[]): number | null {
  for (const v of vals) {
    const n = positiveInt(v);
    if (n != null) return n;
  }
  return null;
}

function modelKey(id: string) {
  return id.toLowerCase().split("/").pop() ?? "";
}

function family(id: string) {
  return modelKey(id).replace(/-(?:\d{4}|\d{8}|\d{4}-\d{2}-\d{2})$/, "");
}

export function capacityReferences(id: string, references: ModelInfo[]) {
  const key = family(id);
  return references.filter((ref) => family(ref.id) === key && (ref.contextWindow || ref.maxTokens));
}

const presetById = new Map<string, SuggestedModelSpec>();
for (const provider of PROVIDER_PRESETS) {
  for (const preset of provider.suggestedModels ?? []) {
    const id = modelKey(preset.id);
    if (!presetById.has(id)) presetById.set(id, preset);
  }
}

export function completeModel(model: ModelConfigItem, provider: string, references: ModelInfo[]): ModelConfigItem {
  const key = family(model.id);
  return completeFromFamily(model, provider, references.filter((ref) => family(ref.id) === key));
}

function completeFromFamily(model: ModelConfigItem, provider: string, candidates: ModelInfo[]): ModelConfigItem {
  if (model.type !== "chat") return model;
  const id = modelKey(model.id);
  const exact = candidates.find((ref) => ref.provider === provider && ref.id === model.id);
  const matched = candidates.filter((ref) => modelKey(ref.id) === id);
  const preset = presetById.get(id);
  const inferred = inferModelCapabilities(model.id);
  const flash = /^deepseek-v4\.1-flash(?:-\d{4,8})?$/.test(id);
  const same = matched.length ? matched : candidates;
  const consensus = <T>(values: (T | null | undefined)[]) => {
    const known = values.filter((v): v is T => v != null);
    return known.every((v) => JSON.stringify(v) === JSON.stringify(known[0])) ? known[0] : undefined;
  };
  const mapping = model.thinkingLevelMap ?? exact?.thinkingLevelMap ?? consensus(same.map((m) => m.thinkingLevelMap)) ??
    (flash ? { off: "none", minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: "max" } : undefined);
  const reasoning = model.reasoning ?? (model.thinkingLevelMap ? true : exact?.reasoning ?? consensus(same.map((m) => m.reasoning)) ?? preset?.reasoning ?? inferred.reasoning);
  const vision = exact?.supportsImages ?? consensus(same.map((m) => m.supportsImages)) ?? preset?.vision ?? inferred.vision;
  // 容量只取同 ID；日期变体留给用户选。费率还必须匹配供应商。
  const contextWindow = model.contextWindow ?? exact?.contextWindow ?? consensus(matched.map((m) => m.contextWindow)) ?? preset?.contextWindow ?? null;
  const output = exact?.maxTokens ?? consensus(matched.map((m) => m.maxTokens)) ?? preset?.maxTokens;
  return {
    ...model, reasoning,
    ...(reasoning && mapping ? { thinkingLevelMap: mapping } : {}),
    input: model.input.length ? model.input : vision ? ["text", "image"] : ["text"],
    contextWindow,
    maxTokens: model.maxTokens ?? (output && (!contextWindow || output <= contextWindow) ? output : null),
    cost: model.cost ?? exact?.cost ?? null,
  };
}

function parseMapping(value: unknown): ThinkingLevelMap | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const map: ThinkingLevelMap = {};
  for (const [key, v] of Object.entries(value)) {
    if (PI_LEVELS.includes(key) && (typeof v === "string" || v === null)) map[key] = v;
  }
  return Object.keys(map).length ? map : undefined;
}

function parseCost(value: unknown): ModelCostConfig | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  const rate = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
  const rates = ({ input, output, cacheRead, cacheWrite }: Record<string, unknown>) =>
    rate(input) && rate(output) && rate(cacheRead) && rate(cacheWrite) ? { input, output, cacheRead, cacheWrite } : null;
  const base = rates(obj);
  if (!base) return null;
  const cost: ModelCostConfig = { ...base };
  if (rate(obj.imageOutput)) cost.imageOutput = obj.imageOutput;
  if (Array.isArray(obj.tiers)) {
    const seen = new Set<number>();
    cost.tiers = [];
    for (const tier of obj.tiers) {
      const prices = tier && rates(tier);
      const above = tier?.inputTokensAbove;
      if (!prices || !Number.isSafeInteger(above) || above <= 0 || seen.has(above)) return null;
      seen.add(above);
      cost.tiers.push({ ...prices, inputTokensAbove: above });
    }
  }
  return cost;
}

/** 解析供应商 `/models`（含 OpenAI / Anthropic / Gemini / Ollama `/api/tags`）返回体 */
export function parseModelsEndpointResponse(body: unknown, apiType?: string, provider = "", references: ModelInfo[] = []): ModelConfigItem[] {
  const rec = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  const rawList: unknown[] = Array.isArray(rec?.data)
    ? (rec!.data as unknown[])
    : Array.isArray(rec?.models)
      ? (rec!.models as unknown[])
      : Array.isArray(body)
        ? body
        : [];

  const seen = new Set<string>();
  const out: ModelConfigItem[] = [];
  const byFamily = new Map<string, ModelInfo[]>();
  for (const ref of references) {
    const key = family(ref.id);
    const group = byFamily.get(key);
    if (group) group.push(ref);
    else byFamily.set(key, [ref]);
  }

  for (const item of rawList) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const rawId =
      typeof obj.id === "string" && obj.id.trim()
        ? obj.id.trim()
        : typeof obj.name === "string" && obj.name.trim()
          ? obj.name.trim()
          : typeof obj.model === "string" && obj.model.trim()
            ? obj.model.trim()
            : "";
    if (!rawId) continue;

    const id = apiType === "google-generative-ai" ? rawId.replace(/^models\//, "") : rawId;
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const rawName =
      typeof obj.displayName === "string" && obj.displayName.trim()
        ? obj.displayName.trim()
        : typeof obj.display_name === "string" && obj.display_name.trim()
          ? obj.display_name.trim()
          : typeof obj.name === "string" && obj.name.trim() && obj.name.trim() !== rawId
            ? obj.name.trim().replace(/^models\//, "")
            : "";
    const name = rawName === id ? "" : rawName;

    const cw = plausibleContextWindow(
      firstPositive(obj.context_window, obj.context_length, obj.inputTokenLimit, obj.input_token_limit, obj.contextWindow),
    );
    const top = obj.top_provider;
    const mt = plausibleMaxTokens(
      firstPositive(
        obj.max_output_tokens,
        obj.max_completion_tokens,
        obj.maxCompletionTokens,
        obj.max_tokens,
        obj.outputTokenLimit,
        obj.output_token_limit,
        obj.maxOutputTokens,
        obj.maxTokens,
        top && typeof top === "object" && "max_completion_tokens" in top ? top.max_completion_tokens : undefined,
      ),
      cw,
    );

    // 网关可能只通过支持的参数和输入模态声明能力；未声明不等于禁用。
    const params = obj.supported_parameters;
    const reasoning = typeof obj.reasoning === "boolean" ? obj.reasoning
      : typeof obj.supports_reasoning === "boolean" ? obj.supports_reasoning
      : Array.isArray(params) && params.some(p => p === "reasoning" || p === "reasoning_effort") ? true : undefined;
    const arch = obj.architecture;
    const modalities = arch && typeof arch === "object" && "input_modalities" in arch ? arch.input_modalities : undefined;
    let input: Array<"text" | "image"> = [];
    for (const values of [obj.input, obj.input_modalities, modalities]) {
      if (!Array.isArray(values)) continue;
      input = values.filter((x): x is "text" | "image" => x === "text" || x === "image");
      if (input.length) break;
    }

    out.push(completeFromFamily({
      id,
      name,
      type: "chat",
      thinkingLevelMap: reasoning === false ? undefined : parseMapping(obj.thinkingLevelMap ?? obj.thinking_level_map),
      api: "",
      reasoning,
      input,
      contextWindow: cw,
      maxTokens: mt,
      cost: parseCost(obj.cost),
    }, provider, byFamily.get(family(id)) ?? []));
  }

  out.sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id, undefined, { sensitivity: "base" }));
  return out;
}

/** 合并远端新选模型到已有列表：保留已有模型的自定义展示名、能力、容量与价格覆盖 */
export function mergeFetchedModels(existing: ModelConfigItem[], selected: ModelConfigItem[]): ModelConfigItem[] {
  const byId = new Map(existing.map((m, index) => [m.id, index]));
  const result = [...existing];
  for (const inc of selected) {
    const idx = byId.get(inc.id);
    if (idx === undefined) {
      byId.set(inc.id, result.length);
      result.push(inc);
      continue;
    }
    const prev = result[idx];
    result[idx] = {
      ...prev,
      name: prev.name || inc.name,
      reasoning: prev.reasoning ?? inc.reasoning,
      input: prev.input.length ? prev.input : inc.input,
      thinkingLevelMap: prev.thinkingLevelMap ?? inc.thinkingLevelMap,
      cost: prev.cost ?? inc.cost,
      contextWindow: prev.contextWindow ?? inc.contextWindow ?? null,
      maxTokens: prev.maxTokens ?? inc.maxTokens ?? null,
    };
  }
  return result;
}

export interface FetchRemoteModelsInput {
  provider?: string;
  references?: ModelInfo[];
  baseUrl: string;
  api?: string;
  apiKey?: string;
  apiKeyMode?: "key" | "env" | string;
  headers?: Record<string, string>;
}

export interface FetchRemoteModelsResult {
  models: ModelConfigItem[];
  suggestedBaseUrl?: string;
  endpoint: string;
}

function trimTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function buildModelsCandidates(baseUrl: string, api: string): Array<{ url: string; suggestedBaseUrl?: string }> {
  const base = trimTrailingSlash(baseUrl);
  if (!base) return [];
  if (api === "google-generative-ai") {
    if (/\/v1beta$|\/v1$/i.test(base)) {
      return [{ url: `${base}/models` }];
    }
    return [
      { url: `${base}/v1beta/models`, suggestedBaseUrl: `${base}/v1beta` },
      { url: `${base}/models` },
    ];
  }
  if (api === "anthropic-messages") {
    if (/\/v1$/i.test(base)) {
      return [{ url: `${base}/models` }];
    }
    return [
      { url: `${base}/v1/models` },
      { url: `${base}/models` },
    ];
  }
  if (/\/v\d+([a-z0-9_-]*)?$/i.test(base) || /\/models$/i.test(base)) {
    const clean = base.replace(/\/models$/i, "");
    const out: Array<{ url: string; suggestedBaseUrl?: string }> = [{ url: `${clean}/models` }];
    // Ollama 兼容兜底：/v1/models 失败时尝试 /api/tags
    if (/11434\/v1$/i.test(clean)) {
      out.push({ url: clean.replace(/\/v1$/i, "/api/tags") });
    }
    return out;
  }
  const out: Array<{ url: string; suggestedBaseUrl?: string }> = [
    { url: `${base}/v1/models`, suggestedBaseUrl: `${base}/v1` },
    { url: `${base}/models` },
  ];
  if (/11434$/i.test(base)) {
    out.push({ url: `${base}/api/tags`, suggestedBaseUrl: `${base}/v1` });
  }
  return out;
}

/** 通过桌面网络策略从供应商 `/models` 拉取可用模型列表（支持 OpenAI / Anthropic / Gemini / Ollama） */
export async function fetchProviderRemoteModels(
  input: FetchRemoteModelsInput,
  get: import("./network").NetworkApi["models"],
): Promise<FetchRemoteModelsResult> {
  const base = trimTrailingSlash(input.baseUrl);
  if (!base || !/^https?:\/\//i.test(base)) {
    throw new Error(tr("请先填写有效的接口地址（需以 http:// 或 https:// 开头）"));
  }
  const api = (input.api ?? "").trim();
  const rawKey = input.apiKeyMode === "env" ? "" : (input.apiKey ?? "").trim();
  const candidates = buildModelsCandidates(base, api);
  if (candidates.length === 0) {
    throw new Error(tr("无法构造模型列表接口地址"));
  }

  let lastError = tr("拉取模型列表失败");

  for (const candidate of candidates) {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(input.headers ?? {}),
    };
    let url = candidate.url;

    if (rawKey) {
      if (api === "anthropic-messages") {
        if (!headers["x-api-key"] && !headers["X-Api-Key"]) headers["x-api-key"] = rawKey;
        if (!headers["anthropic-version"]) headers["anthropic-version"] = "2023-06-01";
      } else if (api === "google-generative-ai") {
        const sep = url.includes("?") ? "&" : "?";
        url = `${url}${sep}key=${encodeURIComponent(rawKey)}`;
      } else if (!headers["Authorization"] && !headers["authorization"]) {
        headers["Authorization"] = `Bearer ${rawKey}`;
      }
    } else if (api === "anthropic-messages" && !headers["anthropic-version"]) {
      headers["anthropic-version"] = "2023-06-01";
    }

    let authenticationFailure = false;
    try {
      const res = await get(url, headers, input.provider);
      if (res.status < 200 || res.status >= 300) {
        const detail = res.text.trim().slice(0, 140);
        if (res.status === 401 || res.status === 403) {
          authenticationFailure = true;
          throw new Error(tr("鉴权失败（HTTP %{status}），请检查 API Key 是否正确%{detail}", { status: res.status, detail: detail ? `: ${detail}` : "" }));
        }
        lastError = tr("接口返回 HTTP %{status}%{detail}", { status: res.status, detail: detail ? `: ${detail}` : "" });
        continue;
      }
      const json = JSON.parse(res.text);
      const models = parseModelsEndpointResponse(json, api, input.provider, input.references);
      if (models.length === 0) {
        lastError = tr("接口连接成功，但未返回任何模型条目");
        continue;
      }
      return {
        models,
        suggestedBaseUrl: candidate.suggestedBaseUrl,
        endpoint: candidate.url,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (authenticationFailure) throw err;
      lastError = msg;
    }
  }

  throw new Error(lastError);
}
