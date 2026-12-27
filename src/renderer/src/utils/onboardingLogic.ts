import type { TranslationKey } from "../i18n";
import { isValidProviderName } from "../../../shared/providerName";
import type { FetchedModel, PiRuntimeInstallProgressEvent } from "../../../shared/types";
import type { AuthFile, ModelsFile, ProviderConfig } from "../config/configTypes";
import type { PiOneClickStep } from "./piOneClickInstall";

/** 引导 4 步下标：0=欢迎体检, 1=运行环境, 2=配置模型, 3=准备就绪。 */
export type OnboardingStep = 0 | 1 | 2 | 3;

/** 第 3 步配置模型的 4 种接入方式（顺序按用户确认：TokenDance → 官方 API → 官方登录 → API 中转站）。 */
export type OnboardingProviderTab = "tokendance" | "official" | "oauth" | "relay";

export type OnboardingOfficialPreset = {
	id: string;
	name: string;
	subKey: TranslationKey;
	placeholder: string;
	docsUrl: string;
	/** 官方内置名支持经 pi-to-dsh 迁移同步到 DSH 后端。 */
	dshMigratable?: boolean;
};

/**
 * 常用官方直连 API 预设（provider id 严格对齐 pi 内置 catalog 与 AuthTab PRESET_PROVIDERS）。
 * 写入 auth.json 后 pi 即刻解锁该供应商内置的全部模型，无需手填 models.json。
 */
export const ONBOARDING_OFFICIAL_PRESETS: readonly OnboardingOfficialPreset[] = [
	{
		id: "deepseek",
		name: "DeepSeek",
		subKey: "onboarding.provider.official.sub.deepseek",
		placeholder: "sk-...",
		docsUrl: "https://platform.deepseek.com/api_keys",
		dshMigratable: true,
	},
	{
		id: "openai",
		name: "OpenAI",
		subKey: "onboarding.provider.official.sub.openai",
		placeholder: "sk-proj-...",
		docsUrl: "https://platform.openai.com/api-keys",
		dshMigratable: true,
	},
	{
		id: "anthropic",
		name: "Anthropic",
		subKey: "onboarding.provider.official.sub.anthropic",
		placeholder: "sk-ant-...",
		docsUrl: "https://console.anthropic.com/",
		dshMigratable: true,
	},
	{
		id: "google",
		name: "Google Gemini",
		subKey: "onboarding.provider.official.sub.google",
		placeholder: "AIza...",
		docsUrl: "https://aistudio.google.com/apikey",
		dshMigratable: true,
	},
	{
		id: "openrouter",
		name: "OpenRouter",
		subKey: "onboarding.provider.official.sub.openrouter",
		placeholder: "sk-or-...",
		docsUrl: "https://openrouter.ai/keys",
		dshMigratable: true,
	},
	{
		id: "kimi-coding",
		name: "Kimi For Coding",
		subKey: "onboarding.provider.official.sub.kimi",
		placeholder: "sk-...",
		docsUrl: "https://www.kimi.com/coding",
	},
	{
		id: "minimax-cn",
		name: "MiniMax (CN)",
		subKey: "onboarding.provider.official.sub.minimax",
		placeholder: "eyJ...",
		docsUrl: "https://platform.minimaxi.com/",
		dshMigratable: true,
	},
	{
		id: "zai-coding-cn",
		name: "智谱 Z.AI (CN)",
		subKey: "onboarding.provider.official.sub.zai",
		placeholder: "sk-...",
		docsUrl: "https://open.bigmodel.cn/",
	},
];

export type OnboardingLaunchInput = {
	piInstalled: boolean;
	dshInstalled: boolean;
	configuredProviders: readonly string[];
	/** 历史标记或本地已完成标记（老用户为 true 时自动静默跳过）。 */
	alreadyCompleted: boolean;
	/** 命令面板或设置手动打开时忽略跳过逻辑。 */
	manual?: boolean;
	requestedStep?: OnboardingStep;
};

export type OnboardingLaunchPlan = {
	shouldOpen: boolean;
	initialStep: OnboardingStep;
	envReady: boolean;
	providerReady: boolean;
	recommendedEngine: "pi" | "dsh";
};

/**
 * 启动预检决策：
 * - 手动重开 → 总是打开，落到 requestedStep（默认 0）；
 * - 已完成过引导 → 不自动弹出；
 * - 首次启动但本机已装好引擎且已配好至少 1 个模型供应商（老用户迁移/新机器同步）→ 跳过不打扰；
 * - 已有引擎但还没配模型 → 直接落到第 3 步（配置模型，用户仍可点回前两步）；
 * - 缺运行环境 → 从第 1 步（欢迎与体检）开始。
 */
export function resolveOnboardingLaunchPlan(input: OnboardingLaunchInput): OnboardingLaunchPlan {
	const envReady = input.piInstalled || input.dshInstalled;
	const providerReady = input.configuredProviders.length > 0;
	const recommendedEngine: "pi" | "dsh" = !input.piInstalled && input.dshInstalled ? "dsh" : "pi";

	if (input.manual) {
		return {
			shouldOpen: true,
			initialStep: input.requestedStep ?? 0,
			envReady,
			providerReady,
			recommendedEngine,
		};
	}

	if (input.alreadyCompleted) {
		return { shouldOpen: false, initialStep: 0, envReady, providerReady, recommendedEngine };
	}

	if (envReady && providerReady) {
		return { shouldOpen: false, initialStep: 0, envReady, providerReady, recommendedEngine };
	}

	return {
		shouldOpen: true,
		initialStep: envReady ? 2 : 0,
		envReady,
		providerReady,
		recommendedEngine,
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** 把 getAuth() 的 parsed 原始对象转为 AuthFile，同时原样保留每条目的全部未知字段。 */
export function coerceAuthFile(value: unknown): AuthFile {
	const out: AuthFile = {};
	if (!isRecord(value)) return out;
	for (const [provider, entry] of Object.entries(value)) {
		if (!isRecord(entry)) continue;
		const normalized: AuthFile[string] = {};
		for (const [key, field] of Object.entries(entry)) normalized[key] = field;
		if (typeof entry.type === "string") normalized.type = entry.type;
		if (typeof entry.key === "string") normalized.key = entry.key;
		out[provider] = normalized;
	}
	return out;
}

/** 取 models.json parsed 中已有的 provider 名称列表（只读，不修改原始数据）。 */
export function listModelProviderNames(value: unknown): string[] {
	if (!isRecord(value) || !isRecord(value.providers)) return [];
	return Object.keys(value.providers);
}

/**
 * 将新 provider 合并进 models.json 的原始 parsed 对象：
 * 保留顶层全部字段与其余 provider 的原始内容（含 compat/headers/modelOverrides 等未知字段），
 * 只新增或覆盖本次配置的 provider。
 */
export function mergeModelProviderIntoRaw(existingRaw: unknown, providerName: string, config: ProviderConfig): Record<string, unknown> {
	const base: Record<string, unknown> = isRecord(existingRaw) ? { ...existingRaw } : {};
	const providers: Record<string, unknown> = isRecord(base.providers) ? { ...base.providers } : {};
	const name = providerName.trim();
	if (!name) return { ...base, providers };
	providers[name] = config;
	return { ...base, providers };
}

/** 统计当前已生效的供应商名称（合并 auth.json 非空凭据与 models.json 中含模型的供应商）。 */
export function listConfiguredProviderNames(auth: Record<string, unknown> | null | undefined, models: { providers?: Record<string, unknown> } | null | undefined): string[] {
	const names = new Set<string>();
	if (isRecord(auth)) {
		for (const [provider, entry] of Object.entries(auth)) {
			if (!isRecord(entry)) continue;
			const hasKey = typeof entry.key === "string" && entry.key.trim().length > 0;
			const hasOAuth = entry.type === "oauth" || typeof entry.access === "string" || typeof entry.refresh === "string";
			if (hasKey || hasOAuth) names.add(provider);
		}
	}
	if (isRecord(models) && isRecord(models.providers)) {
		for (const [provider, cfg] of Object.entries(models.providers)) {
			if (!isRecord(cfg)) continue;
			const hasModels = Array.isArray(cfg.models) && cfg.models.length > 0;
			const hasKey = typeof cfg.apiKey === "string" && cfg.apiKey.trim().length > 0;
			const hasBaseUrl = typeof cfg.baseUrl === "string" && cfg.baseUrl.trim().length > 0;
			if (hasModels || (hasKey && hasBaseUrl)) names.add(provider);
		}
	}
	return Array.from(names);
}

/** 将底层 Node/npm/Pi 进度合成新手友好的 0–100% 单一进度与 3 个阶段（隐藏 Node/npm 术语）。 */
export type OnboardingInstallProgressView = {
	percent: number;
	/** 0=未开始, 1=准备运行环境, 2=安装 Pi 引擎, 3=校验就绪, 4=全部完成 */
	phase: 0 | 1 | 2 | 3 | 4;
	bytesText?: string;
};

export function formatBytesCompact(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
	const mb = bytes / (1024 * 1024);
	return mb >= 10 ? `${mb.toFixed(1)} MB` : `${mb.toFixed(2)} MB`;
}

export function computeOnboardingInstallProgress(input: { installing: boolean; installed: boolean; activeStep: PiOneClickStep | null; completedSteps: readonly PiOneClickStep[]; liveEvent: PiRuntimeInstallProgressEvent | null }): OnboardingInstallProgressView {
	if (input.installed) {
		return { percent: 100, phase: 4 };
	}
	if (!input.installing) {
		return { percent: 0, phase: 0 };
	}

	const ev = input.liveEvent;
	if (input.activeStep === "recheck") {
		return { percent: 95, phase: 3 };
	}
	if (input.activeStep === "pi") {
		const pct = ev?.scope === "pi" && typeof ev.percent === "number" ? Math.max(70, Math.min(92, Math.round(ev.percent))) : 78;
		return { percent: pct, phase: 2 };
	}
	if (input.activeStep === "npm") {
		return { percent: 66, phase: 1 };
	}

	// activeStep === "node" 或刚启动
	if (ev?.scope === "node") {
		if (ev.stage === "download") {
			const ratio = typeof ev.receivedBytes === "number" && typeof ev.totalBytes === "number" && ev.totalBytes > 0 ? Math.max(0, Math.min(1, ev.receivedBytes / ev.totalBytes)) : typeof ev.percent === "number" ? Math.max(0, Math.min(1, ev.percent / 100)) : 0;
			const percent = Math.round(8 + ratio * 44);
			const bytesText = typeof ev.receivedBytes === "number" && ev.receivedBytes > 0 ? (typeof ev.totalBytes === "number" && ev.totalBytes > 0 ? `${formatBytesCompact(ev.receivedBytes)} / ${formatBytesCompact(ev.totalBytes)}` : formatBytesCompact(ev.receivedBytes)) : undefined;
			return { percent, phase: 1, bytesText };
		}
		if (ev.stage === "verify") return { percent: 55, phase: 1 };
		if (ev.stage === "extract") return { percent: 60, phase: 1 };
		if (ev.stage === "probe") return { percent: 64, phase: 1 };
	}

	if (input.completedSteps.includes("pi")) return { percent: 94, phase: 3 };
	if (input.completedSteps.includes("npm")) return { percent: 72, phase: 2 };
	if (input.completedSteps.includes("node")) return { percent: 65, phase: 1 };
	return { percent: 10, phase: 1 };
}

/** 安全合并官方 API Key 到 auth.json（保留其他全部供应商凭据，不覆盖已有配置）。 */
export function mergeAuthKeyEntry(existing: AuthFile | null | undefined, providerId: string, apiKey: string): AuthFile {
	const base: AuthFile = existing && typeof existing === "object" ? { ...existing } : {};
	const key = apiKey.trim();
	const id = providerId.trim();
	if (!id || !key) return base;
	base[id] = { type: "api_key", key };
	return base;
}

/** 安全合并供应商配置到 models.json（保留其他全部供应商，不覆盖已有配置）。 */
export function mergeModelProviderEntry(existing: ModelsFile | null | undefined, providerName: string, config: ProviderConfig): ModelsFile {
	const providers = existing?.providers && typeof existing.providers === "object" ? { ...existing.providers } : {};
	const name = providerName.trim();
	if (!name) return { providers };
	providers[name] = config;
	return { providers };
}

const GENERIC_SUBDOMAINS = new Set(["api", "gateway", "proxy", "relay", "openai", "v1", "llm", "ai", "www", "chat", "open"]);

/**
 * 从中转站 Base URL 推导合法且不与现有冲突的 provider 名称。
 * 示例：https://api.my-relay.dev/v1 → "my-relay"；冲突时追加 "-2"、"-3"。
 */
export function deriveRelayProviderName(baseUrl: string, existingNames: readonly string[]): string {
	const trimmed = baseUrl.trim();
	let candidate = "custom-relay";
	if (trimmed) {
		try {
			const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
			const labels = parsed.hostname
				.toLowerCase()
				.split(".")
				.filter((part) => part.length > 0 && !/^\d+$/.test(part));
			// 剥掉末尾常见 TLD，从剩余部分挑最具辨识度的一段
			const body = labels.length >= 2 ? labels.slice(0, -1) : labels;
			const meaningful = body.find((part) => !GENERIC_SUBDOMAINS.has(part)) ?? body[body.length - 1];
			if (meaningful) {
				const sanitized = meaningful.replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
				if (sanitized && isValidProviderName(sanitized)) candidate = sanitized;
			}
		} catch {
			// URL 不合法时走默认回退名
		}
	}

	const taken = new Set(existingNames.map((n) => n.toLowerCase()));
	if (!taken.has(candidate.toLowerCase())) return candidate;
	for (let i = 2; i < 100; i += 1) {
		const next = `${candidate}-${i}`;
		if (!taken.has(next.toLowerCase()) && isValidProviderName(next)) return next;
	}
	return `${candidate}-${Date.now() % 10000}`;
}

const NON_CHAT_MODEL_RE = /(?:^|[-/_])(embed|embedding|whisper|tts|audio|speech|rerank|moderation|dall-e|imagen|flux|midjourney|sora|veo|wan|kling|ocr|asr)(?:$|[-/_0-9])/i;

const PRIORITY_MODEL_PATTERNS: readonly RegExp[] = [/claude.*sonnet/i, /claude.*opus/i, /gpt-5/i, /gpt-4o/i, /deepseek-chat|deepseek-v/i, /deepseek-reasoner|deepseek-r1/i, /gemini.*pro/i, /gemini.*flash/i, /kimi|moonshot/i, /qwen.*coder|qwen3/i, /glm-4|glm-5/i, /minimax/i];

/**
 * 从拉取的远端模型列表里自动挑出最适合先勾选的聊天模型（至多 maxCount 个）：
 * - 排除明显的非聊天模型（embedding / tts / whisper / 生图 / 生视频）；
 * - 按主流编程模型优先级各挑代表，不足则按原顺序补齐。
 */
export function pickRecommendedFetchedModels(models: readonly FetchedModel[], maxCount = 5): string[] {
	if (!models.length || maxCount <= 0) return [];
	const chatCandidates = models.filter((m) => m.id && !NON_CHAT_MODEL_RE.test(m.id));
	const pool = chatCandidates.length > 0 ? chatCandidates : models;
	const picked: string[] = [];
	const seen = new Set<string>();

	for (const pattern of PRIORITY_MODEL_PATTERNS) {
		if (picked.length >= maxCount) break;
		const hit = pool.find((m) => !seen.has(m.id) && pattern.test(m.id));
		if (hit) {
			seen.add(hit.id);
			picked.push(hit.id);
		}
	}
	for (const model of pool) {
		if (picked.length >= maxCount) break;
		if (!seen.has(model.id)) {
			seen.add(model.id);
			picked.push(model.id);
		}
	}
	return picked;
}
