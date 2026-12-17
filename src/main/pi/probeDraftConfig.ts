/**
 * 「测试连接」隔离探针的临时 agent 目录构建（纯函数，便于单测）。
 *
 * 为什么需要：测试必须校验「用户眼前的值」（卡片里改到一半的字段、添加/编辑页的草稿），
 * 而真实探针（probePiModel）fork 的 pi 只读磁盘 agent 目录（models.json/auth.json/settings.json）。
 * 直接落盘会污染正式配置（半成品写盘、取消失效），所以把待测值写进临时 agent 目录，
 * 用 PI_CODING_AGENT_DIR 环境变量把 pi 的配置读取指向临时目录，探针结束后整目录删除。
 *
 * 三份文件：
 * - models.json：只含待测 provider（当前表单值，含 apiKey——pi 也认 models.json 层的 models_json_key）；
 * - auth.json：待测 provider 的 api_key 条目（无 key 时为空对象，回退 models.json 内 key）；
 * - settings.json：正式 settings.json 的副本（扩展供应商靠它加载，如扩展注册 api 协议的供应商）；
 *   刻意不复制正式 auth.json——避免 token 副本；测试按钮本就要求 baseUrl + apiKey 非空，
 *   OAuth/登录态供应商不在这条路径的覆盖范围内。
 *
 * pi 侧环境变量名：PI_CODING_AGENT_DIR（APP_NAME=pi → `PI_CODING_AGENT_DIR`，见 pi 的 agent-dir 解析）。
 * 实测（2026-09，pi 0.85.1）：设置后 pi 从该目录读配置，探针能按临时目录里的 provider 发起真实调用。
 */

/** pi 的 agent 配置目录覆盖环境变量（`${APP_NAME.toUpperCase()}_CODING_AGENT_DIR`）。 */
export const PROBE_AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";

const COST_RATE_KEYS = ["input", "output", "cacheRead", "cacheWrite"] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 对齐 ConfigManager.normalizeApiForSave：仅清洗空白并归一已知历史别名，不发明默认值。 */
function normalizeProbeApi(apiType: unknown): string | undefined {
	if (typeof apiType !== "string") return undefined;
	const trimmed = apiType.trim();
	if (!trimmed) return undefined;
	switch (trimmed) {
		case "anthropic":
			return "anthropic-messages";
		case "openai-chat-completions":
			return "openai-completions";
		default:
			return trimmed;
	}
}

/** 对齐 pi ModelCostSchema：四费率缺项补 0，空对象删键；tiers 逐档同规则补齐。 */
function normalizeProbeModelCost(cost: Record<string, unknown>): Record<string, unknown> | undefined {
	if (!COST_RATE_KEYS.some((key) => typeof cost[key] === "number" && Number.isFinite(cost[key]))) {
		return undefined;
	}
	const normalized: Record<string, unknown> = Object.fromEntries(COST_RATE_KEYS.map((key) => [key, typeof cost[key] === "number" && Number.isFinite(cost[key]) ? cost[key] : 0]));
	if (Array.isArray(cost.tiers)) {
		const tiers = cost.tiers
			.filter(isPlainObject)
			.map((tier): Record<string, unknown> | null => {
				if (typeof tier.inputTokensAbove !== "number" || !Number.isFinite(tier.inputTokensAbove)) return null;
				const tierRates = Object.fromEntries(COST_RATE_KEYS.map((key) => [key, typeof tier[key] === "number" && Number.isFinite(tier[key]) ? tier[key] : 0]));
				return { inputTokensAbove: tier.inputTokensAbove, ...tierRates };
			})
			.filter((tier): tier is Record<string, unknown> => tier !== null);
		if (tiers.length > 0) normalized.tiers = tiers;
	}
	return normalized;
}

function normalizeProbeInputModalities(input: unknown): ("text" | "image")[] | undefined {
	if (!Array.isArray(input)) return undefined;
	const legal = input.filter((item): item is "text" | "image" => item === "text" || item === "image");
	return legal.length > 0 ? legal : undefined;
}

/**
 * 清洗单条待测模型，对齐 pi 的 ModelDefinitionSchema（避免草稿字段触发整份 models.json 校验失败，
 * 导致自定义 provider 被 pi 静默丢弃并报 `Unknown provider`）。
 */
function normalizeProbeModel(raw: unknown): Record<string, unknown> | null {
	if (!isPlainObject(raw)) return null;
	const id = typeof raw.id === "string" ? raw.id.trim() : "";
	if (!id) return null;
	const normalized: Record<string, unknown> = { ...raw, id };
	const modelApi = normalizeProbeApi(normalized.api);
	if (modelApi !== undefined) normalized.api = modelApi;
	else delete normalized.api;
	for (const field of ["name", "baseUrl"] as const) {
		const value = normalized[field];
		if (typeof value === "string") {
			const trimmed = value.trim();
			if (trimmed.length === 0) delete normalized[field];
			else normalized[field] = trimmed;
		}
	}
	for (const field of ["contextWindow", "maxTokens"] as const) {
		const value = normalized[field];
		if (typeof value === "number" && (!Number.isFinite(value) || value <= 0)) {
			delete normalized[field];
		}
	}
	if (normalized.cost !== undefined) {
		const cleanedCost = isPlainObject(normalized.cost) ? normalizeProbeModelCost(normalized.cost) : undefined;
		if (cleanedCost) normalized.cost = cleanedCost;
		else delete normalized.cost;
	}
	if (normalized.input !== undefined) {
		const legalInput = normalizeProbeInputModalities(normalized.input);
		if (legalInput) normalized.input = legalInput;
		else delete normalized.input;
	}
	return normalized;
}

function normalizeProbeModelOverrides(raw: unknown): Record<string, unknown> | undefined {
	if (!isPlainObject(raw)) return undefined;
	const next: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(raw)) {
		if (!isPlainObject(entry)) continue;
		const override: Record<string, unknown> = { ...entry };
		if (typeof override.name === "string") {
			const trimmed = override.name.trim();
			if (trimmed.length === 0) delete override.name;
			else override.name = trimmed;
		}
		for (const field of ["contextWindow", "maxTokens"] as const) {
			const value = override[field];
			if (typeof value === "number" && (!Number.isFinite(value) || value <= 0)) {
				delete override[field];
			}
		}
		if (override.input !== undefined) {
			const legalInput = normalizeProbeInputModalities(override.input);
			if (legalInput) override.input = legalInput;
			else delete override.input;
		}
		next[key] = override;
	}
	return next;
}

/**
 * 将表单中的待测 provider 归一化为 pi `models.json` 可通过校验的形态，并确保待测 `modelId`
 * 已注册在 `models` 中：
 * - pi 校验失败时会丢弃整份 `models.json`，自定义 provider（不在内置目录里）随后就会报
 *   `Unknown provider "<name>"`，而保存路径的 `normalizeModelsForPi` 会清洗这些问题，造成
 *   「保存后会话正常、测试连接报 Unknown provider」的分叉（#578）；
 * - 卡片或草稿中 `models` 为空 / 含未填完空行 / 待测 `testModelId` 不在列表时，自定义 provider
 *   不会注册出待测模型，补一条最小 `{ id: modelId }` 即可让探针按真实路径执行。
 */
function normalizeProbeProvider(provider: Record<string, unknown>, modelId?: string): Record<string, unknown> {
	const normalized: Record<string, unknown> = { ...provider };
	const providerApi = normalizeProbeApi(normalized.api);
	if (providerApi !== undefined) normalized.api = providerApi;
	else delete normalized.api;
	for (const field of ["name", "baseUrl", "apiKey"] as const) {
		const value = normalized[field];
		if (typeof value === "string") {
			const trimmed = value.trim();
			if (trimmed.length === 0) delete normalized[field];
			else normalized[field] = trimmed;
		}
	}
	if (normalized.modelOverrides !== undefined) {
		const cleanedOverrides = normalizeProbeModelOverrides(normalized.modelOverrides);
		if (cleanedOverrides !== undefined) normalized.modelOverrides = cleanedOverrides;
		else delete normalized.modelOverrides;
	}
	const trimmedModelId = typeof modelId === "string" ? modelId.trim() : "";
	if (Array.isArray(provider.models) || trimmedModelId) {
		const models = Array.isArray(provider.models) ? provider.models.map(normalizeProbeModel).filter((item): item is Record<string, unknown> => item !== null) : [];
		if (trimmedModelId && !models.some((item) => item.id === trimmedModelId)) {
			// provider 未设顶层 api 时沿用已有模型里的首个 api，避免补出的待测条目因缺 api 被 pi 跳过。
			const inheritedApi = providerApi ? undefined : (models.find((item) => typeof item.api === "string" && item.api.length > 0)?.api as string | undefined);
			models.push(inheritedApi ? { id: trimmedModelId, api: inheritedApi } : { id: trimmedModelId });
		}
		normalized.models = models;
	}
	return normalized;
}

/**
 * 构建临时 agent 目录的文件内容。调用方负责 mkdtemp/写盘/删除。
 * settings 传正式 settings.json 的解析值；空对象时不生成 settingsJson（少写一个文件）。
 * modelId 传本次待测模型 ID：保证自定义 provider 即使草稿模型列表为空或未含该模型，也能被 pi 注册。
 */
export function buildProbeDraftFiles(providerName: string, provider: Record<string, unknown>, apiKey?: string, settings?: Record<string, unknown>, modelId?: string): { modelsJson: string; authJson: string; settingsJson?: string } {
	const normalizedProvider = normalizeProbeProvider(provider, modelId);
	const modelsFile = { providers: { [providerName]: normalizedProvider } };
	const trimmedApiKey = typeof apiKey === "string" ? apiKey.trim() : "";
	const authFile = trimmedApiKey ? { [providerName]: { type: "api_key", key: trimmedApiKey } } : {};
	return {
		modelsJson: JSON.stringify(modelsFile, null, 2),
		authJson: JSON.stringify(authFile, null, 2),
		...(settings && Object.keys(settings).length > 0 ? { settingsJson: JSON.stringify(settings, null, 2) } : {}),
	};
}

/**
 * Windows 绝对路径 → WSL 可访问路径（默认挂载 /mnt/<drive>，WSL 发行版标准行为）。
 * 非 Windows 绝对路径或已是非 Windows 形式的路径原样返回。
 * 局限：自定义挂载点（非 /mnt/<drive>）的发行版不支持，按注释留待按需扩展。
 */
export function toWslAccessiblePath(winPath: string): string {
	const drive = /^([A-Za-z]):[\\/]/.exec(winPath);
	if (!drive) return winPath;
	return `/mnt/${drive[1].toLowerCase()}${winPath.slice(2).replace(/\\/g, "/")}`;
}
