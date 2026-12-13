/**
 * ACP 工具登记表的校验与消毒(纯函数)。
 *
 * 设置(IPC 入参不可信)与渲染层表单共用同一份规则,单测见
 * tests/acpToolConfig.test.mjs。非法**条目**丢弃而不是拒绝整表:
 * 用户增删一条工具时,另一条脏数据不应阻断保存。
 */
import type { AcpToolConfig, AcpToolValidation } from "../../shared/types/acp";
import type { AcpConfigOption, AcpSessionModeState } from "./acpProtocol";
import { acpToolPermissionFields, findAcpModeValueForLevel, isAcpPermissionLevel, normalizeAcpModeValue, resolveAcpToolPermissionLevel, type AcpPermissionAgentId, type AcpPermissionLevel } from "../../shared/acpPermissionLevels";

/** 单字段长度上限(显示名/命令足够,防滥用)。 */
const NAME_MAX_CHARS = 80;
const COMMAND_MAX_CHARS = 300;
const ARGS_LIMIT = 32;
const TOOLS_LIMIT = 32;
const ENV_LIMIT = 16;
const ENV_VALUE_MAX_CHARS = 2000;

function cleanString(value: unknown, maxChars: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > maxChars) return undefined;
	// 控制字符一律拒绝(路径/参数里不该出现;也防终端转义注入展示文案)。
	if (/[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
	return trimmed;
}

/** env 注入消毒:键必须是合法环境变量名,值限非控制字符文本(API key 等);失败条目丢弃。 */
function sanitizeEnv(value: unknown): Record<string, string> | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const env: Record<string, string> = {};
	let count = 0;
	for (const [rawKey, rawVal] of Object.entries(value as Record<string, unknown>)) {
		if (count >= ENV_LIMIT) break;
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(rawKey)) continue;
		if (typeof rawVal !== "string" || !rawVal || rawVal.length > ENV_VALUE_MAX_CHARS) continue;
		if (/[\u0000-\u001f\u007f]/.test(rawVal)) continue;
		env[rawKey] = rawVal;
		count += 1;
	}
	return count > 0 ? env : undefined;
}

/**
 * 新建/编辑单条工具的表单校验:返回 ok=false 时 reasonKey 供渲染层本地化。
 * duplicateAgainst 用于查重(编辑时排除自身 id)。
 */
export function validateAcpTool(input: { id?: string; name?: unknown; command?: unknown; args?: unknown; protocol?: unknown; env?: unknown; permissionLevel?: unknown; bypassPermissions?: unknown }, existing: AcpToolConfig[] = []): AcpToolValidation & { tool?: AcpToolConfig } {
	if (input.protocol !== undefined && input.protocol !== "acp" && input.protocol !== "codex-app-server") return { ok: false, reasonKey: "acp.toolInvalidProtocol" };
	const name = cleanString(input.name, NAME_MAX_CHARS);
	const command = cleanString(input.command, COMMAND_MAX_CHARS);
	const args = Array.isArray(input.args) ? input.args.filter((arg): arg is string => typeof arg === "string" && arg.trim().length > 0).slice(0, ARGS_LIMIT) : [];
	const env = sanitizeEnv(input.env);
	// 归一档位（旧布尔开关也归一到同一根轴）：非法值当成「跟随 agent」，不拒绝整行。
	const permissionLevel = resolveAcpToolPermissionLevel({ permissionLevel: input.permissionLevel, bypassPermissions: input.bypassPermissions });
	if (!name) return { ok: false, reasonKey: "acp.toolNameRequired" };
	if (!command) return { ok: false, reasonKey: "acp.toolCommandRequired" };
	// 显示名重复会让会话列表/选择器难区分;命令本身允许重复(同一 CLI 不同参数)。
	if (existing.some((tool) => tool.name === name && tool.id !== input.id)) return { ok: false, reasonKey: "acp.toolDuplicateName" };
	return {
		ok: true,
		tool: {
			id: typeof input.id === "string" && input.id.trim() ? input.id : createAcpToolId(),
			name,
			command,
			args,
			...(input.protocol ? { protocol: input.protocol } : {}),
			...(env ? { env } : {}),
			// 缺省不写字段 = 跟随 agent 自己的默认档（与升级前「不勾 bypass」等价）
			...acpToolPermissionFields(permissionLevel),
			enabled: true,
		},
	};
}

/** 渲染层不应用 crypto/randomUUID 造 id(纯函数可测):时间戳+随机后缀。 */
export function createAcpToolId(): string {
	return `acp-tool-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** settings.acpToolConfigDefaults 的运行时形态：工具 id → 选项 id → 值（外加语义键，见下）。 */
export type AcpToolConfigDefaults = Record<string, Record<string, string | boolean>>;

/**
 * 记忆表里的语义键：存归一权限档（`read-only`/`ask`/`accept-edits`/`auto`/`bypass`）。
 *
 * 与 `optionId → 原始值` 并存：原始值回答「这家 CLI 上次选了哪个值」，语义键回答「我习惯哪一档」。
 * 不是真选项 id，重放/记忆链路必须跳过它（`planAcpConfigReplay` 与 `withAcpConfigDefault` 的分工）。
 */
export const ACP_PERMISSION_LEVEL_DEFAULTS_KEY = "permissionLevel";

const DEFAULTS_TOOLS_LIMIT = 32;
const DEFAULTS_OPTIONS_LIMIT = 16;
const DEFAULT_TOOL_ID_MAX_CHARS = 128;
const DEFAULT_OPTION_ID_MAX_CHARS = 80;
const DEFAULT_VALUE_MAX_CHARS = 200;

/**
 * 是否记忆该 configOption：用户口径只记思考档/模式/权限，模型与模型参数不记。
 * category 缺失时用 id 兜底排除 model（少数 agent 不回 category）。
 */
export function isRememberedAcpConfigOption(option: { id: string; category?: string }): boolean {
	const category = option.category?.trim().toLowerCase();
	if (category === "model" || category === "model_config") return false;
	if (!category && option.id.trim().toLowerCase() === "model") return false;
	return true;
}

/** configOption 里承载「会话模式/权限档」的那一项（id 或 category 为 mode）。 */
export function isAcpModeOption(option: { id: string; category?: string }): boolean {
	return option.id.trim().toLowerCase() === "mode" || option.category?.trim().toLowerCase() === "mode";
}

/** 当前枚举里的模式项；boolean 型不是模式枚举（无值可选），跳过。 */
export function findAcpModeOption(options: ReadonlyArray<AcpConfigOption> | undefined): AcpConfigOption | undefined {
	return (options ?? []).find((option) => option.type !== "boolean" && isAcpModeOption(option));
}

/** select 型选项的全部可选值（分组展开）；非 select/无枚举回空数组。 */
export function acpConfigOptionValues(option: Pick<AcpConfigOption, "type" | "options"> | undefined): string[] {
	if (!option || option.type === "boolean") return [];
	const values: string[] = [];
	for (const item of option.options ?? []) {
		if ("group" in item) for (const inner of item.options) values.push(inner.value);
		else values.push(item.value);
	}
	return values;
}

/**
 * 「跳过审批」档的值名识别。
 *
 * 前五项是历史字面量顺序（语义从强到弱：CodeBuddy 的 fullAccess 连危险命令都不拦，
 * 强于 bypassPermissions；Qoder 的 yolo 与其余 bypass 前缀并列），保留它以保证已有
 * 行为不变——枚举里同时出现多个时仍取最强者。
 *
 * 之后才回落到 `acpPermissionLevels` 的声明表 + 语义识别：codex-acp 的 `agent-full-access`、
 * Gemini/Copilot 的 `yolo`、`allow-all` 这类新值不再落空（#556 后的第二个缺口）。
 */
const ACP_BYPASS_MODE_PRIORITY = ["fullaccess", "bypasspermissions", "bypass", "yolo"];

export function findAcpBypassModeValue(option: Pick<AcpConfigOption, "type" | "options"> | undefined, agent: AcpPermissionAgentId = "unknown"): string | undefined {
	const values = acpConfigOptionValues(option);
	for (const target of ACP_BYPASS_MODE_PRIORITY) {
		const hit = values.find((value) => normalizeAcpModeValue(value) === target);
		if (hit !== undefined) return hit;
	}
	return findAcpModeValueForLevel(option, "bypass", agent);
}

/** 模式值是否属于「跳过审批」档（与 findAcpBypassModeValue 同一套识别，大小写/下划线无关）。 */
export function isAcpBypassModeValue(value: string | boolean): boolean {
	if (typeof value !== "string") return false;
	if (ACP_BYPASS_MODE_PRIORITY.includes(normalizeAcpModeValue(value))) return true;
	return findAcpModeValueForLevel({ type: "select", options: [{ value }] }, "bypass") !== undefined;
}

/**
 * 把标准 `modes` 投影成等价的 mode configOption。
 *
 * 档位识别（声明表 + 语义兜底）只认 configOptions 这一种形状；投影之后
 * `findAcpBypassModeValue` / `findAcpModeValueForLevel` 不必再分两套实现，通道差异只留在
 * 「发哪个 RPC」一处。id 固定 `mode`：与 agent 自己的 mode configOption 同名，记忆键不分叉。
 */
export function acpSessionModesAsOption(state: AcpSessionModeState | undefined): AcpConfigOption | undefined {
	if (!state || state.availableModes.length === 0) return undefined;
	return {
		id: "mode",
		name: "Mode",
		category: "mode",
		type: "select",
		...(state.currentModeId ? { currentValue: state.currentModeId } : {}),
		options: state.availableModes.map((mode) => ({ value: mode.id, name: mode.name ?? mode.id })),
	};
}

/** 模式档位的下发通道：configOptions 的 mode 项 → set_config_option；标准 modes → set_mode。 */
export type AcpModeChannel = { option: AcpConfigOption; transport: "config_option" | "set_mode" };

/**
 * 当前会话改档走哪条路。
 *
 * agent 自己声明了 mode configOption 就用它（既有行为，Kimi/MiMo 这类两种都给的 agent
 * 保持原样，**不双发**）；否则回落标准 modes + `session/set_mode`（Gemini CLI 唯一的通路）。
 * 两条都没有 = 该会话不可改档（返回 undefined，调用方不得静默发一个空档位）。
 */
export function resolveAcpModeChannel(configOptions: ReadonlyArray<AcpConfigOption> | undefined, modes: AcpSessionModeState | undefined): AcpModeChannel | undefined {
	const declared = findAcpModeOption(configOptions);
	if (declared) return { option: declared, transport: "config_option" };
	const view = acpSessionModesAsOption(modes);
	return view ? { option: view, transport: "set_mode" } : undefined;
}

/** 设置加载/更新边界的整表消毒：脏工具/脏选项/超长值丢弃，不因一条坏数据拒绝整表。 */
export function sanitizeAcpToolConfigDefaults(value: unknown): AcpToolConfigDefaults {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	const result: AcpToolConfigDefaults = {};
	let toolCount = 0;
	for (const [rawToolId, rawOptions] of Object.entries(value as Record<string, unknown>)) {
		if (toolCount >= DEFAULTS_TOOLS_LIMIT) break;
		const toolId = cleanString(rawToolId, DEFAULT_TOOL_ID_MAX_CHARS);
		if (!toolId || !rawOptions || typeof rawOptions !== "object" || Array.isArray(rawOptions)) continue;
		const options: Record<string, string | boolean> = {};
		let optionCount = 0;
		for (const [rawOptionId, rawValue] of Object.entries(rawOptions as Record<string, unknown>)) {
			if (optionCount >= DEFAULTS_OPTIONS_LIMIT) break;
			const optionId = cleanString(rawOptionId, DEFAULT_OPTION_ID_MAX_CHARS);
			if (!optionId) continue;
			// 语义键只收五个归一档位：旧数据里的原始 option 值、拼写变体一律丢弃（宁可不记，不下发错的档）。
			if (optionId === ACP_PERMISSION_LEVEL_DEFAULTS_KEY) {
				if (!isAcpPermissionLevel(rawValue)) continue;
				options[optionId] = rawValue;
				optionCount += 1;
				continue;
			}
			if (typeof rawValue === "boolean") {
				options[optionId] = rawValue;
			} else {
				const text = cleanString(rawValue, DEFAULT_VALUE_MAX_CHARS);
				if (!text) continue;
				options[optionId] = text;
			}
			optionCount += 1;
		}
		if (optionCount > 0) {
			result[toolId] = options;
			toolCount += 1;
		}
	}
	return result;
}

/**
 * 计算新建会话要重放的配置：只保留当前 agent 枚举里仍存在、类型匹配且值确实不同的项。
 * 顺序按 defaults 的插入顺序；单条失败由调用方跳过，不阻塞会话创建。
 */
export function planAcpConfigReplay(options: ReadonlyArray<Pick<AcpConfigOption, "id" | "category" | "type" | "currentValue">> | undefined, defaults: Record<string, string | boolean> | undefined): Array<{ id: string; value: string | boolean }> {
	if (!options || !defaults) return [];
	const plan: Array<{ id: string; value: string | boolean }> = [];
	for (const [id, value] of Object.entries(defaults)) {
		// 语义键不是真选项:重放只有 configOptions 里的 optionId 才发
		if (id === ACP_PERMISSION_LEVEL_DEFAULTS_KEY) continue;
		const option = options.find((candidate) => candidate.id === id);
		if (!option || !isRememberedAcpConfigOption(option)) continue;
		if (option.type === "boolean" ? typeof value !== "boolean" : typeof value !== "string") continue;
		if (option.currentValue === value) continue;
		plan.push({ id, value });
	}
	return plan;
}

/** 单条记忆写入（不可变）：值非法或与现值相同时返回 undefined，调用方跳过落盘。 */
export function withAcpPermissionLevelDefault(defaults: AcpToolConfigDefaults, toolId: string, level: AcpPermissionLevel | undefined): AcpToolConfigDefaults | undefined {
	const cleanToolId = cleanString(toolId, DEFAULT_TOOL_ID_MAX_CHARS);
	if (!cleanToolId) return undefined;
	const current = defaults[cleanToolId] ?? {};
	if (level === undefined) {
		// 「跟随 agent」= 删键（不是写空串）：剩下的 option 记忆保留，重跑无变化。
		if (!(ACP_PERMISSION_LEVEL_DEFAULTS_KEY in current)) return undefined;
		const rest = { ...current };
		delete rest[ACP_PERMISSION_LEVEL_DEFAULTS_KEY];
		const next = { ...defaults };
		if (Object.keys(rest).length > 0) next[cleanToolId] = rest;
		else delete next[cleanToolId];
		return next;
	}
	return withAcpConfigDefault(defaults, cleanToolId, ACP_PERMISSION_LEVEL_DEFAULTS_KEY, level);
}

/** 单条记忆写入（不可变）：值非法或与现值相同时返回 undefined，调用方跳过落盘。 */
export function withAcpConfigDefault(defaults: AcpToolConfigDefaults, toolId: string, optionId: string, value: string | boolean): AcpToolConfigDefaults | undefined {
	const cleanToolId = cleanString(toolId, DEFAULT_TOOL_ID_MAX_CHARS);
	const cleanOptionId = cleanString(optionId, DEFAULT_OPTION_ID_MAX_CHARS);
	if (!cleanToolId || !cleanOptionId) return undefined;
	if (typeof value === "string" && !cleanString(value, DEFAULT_VALUE_MAX_CHARS)) return undefined;
	const current = defaults[cleanToolId] ?? {};
	if (current[cleanOptionId] === value) return undefined;
	return { ...defaults, [cleanToolId]: { ...current, [cleanOptionId]: value } };
}

/** 设置加载/更新边界的整表消毒:非法条目丢弃,合法条目字段归一。 */
export function sanitizeAcpTools(value: unknown): AcpToolConfig[] {
	if (!Array.isArray(value)) return [];
	const seenIds = new Set<string>();
	const seenNames = new Set<string>();
	const tools: AcpToolConfig[] = [];
	for (const raw of value.slice(0, TOOLS_LIMIT)) {
		if (!raw || typeof raw !== "object") continue;
		const record = raw as Record<string, unknown>;
		if (record.protocol !== undefined && record.protocol !== "acp" && record.protocol !== "codex-app-server") continue;
		const id = typeof record.id === "string" && record.id.trim() ? record.id : createAcpToolId();
		if (seenIds.has(id)) continue;
		const name = cleanString(record.name, NAME_MAX_CHARS);
		const command = cleanString(record.command, COMMAND_MAX_CHARS);
		if (!name || !command || seenNames.has(name)) continue;
		const args = Array.isArray(record.args) ? record.args.filter((arg): arg is string => typeof arg === "string" && arg.trim().length > 0).slice(0, ARGS_LIMIT) : [];
		const env = sanitizeEnv(record.env);
		// 旧设置只有布尔 bypassPermissions：读到就归一成 bypass（不要求磁盘重写；重存时幂等收敛）。
		const permissionLevel = resolveAcpToolPermissionLevel({ permissionLevel: record.permissionLevel, bypassPermissions: record.bypassPermissions });
		seenIds.add(id);
		seenNames.add(name);
		tools.push({ id, name, command, args, ...(record.protocol ? { protocol: record.protocol } : {}), ...(env ? { env } : {}), ...acpToolPermissionFields(permissionLevel), enabled: record.enabled !== false });
	}
	return tools;
}

/**
 * 工具勾了「bypass 权限」、agent 又没有 bypass 档，于是由客户端就地放行时的告知。
 *
 * 取代旧的 acpBypassUnavailable（#556）：那条通知的是「配置不生效」，而 W2 之后配置**是生效的**
 * （生效点在审批桥接）。旧提示在开会话时就弹、且与实际行为相反，所以随 W2 一起退休。
 *
 * 仍必须留一条可见记录：否则用户会以为自己选的是 agent 自己的全放行档（语义、审计都不同）。
 */
export type AcpPermissionAutoApprovedNotice = {
	i18nKey: "notice.acpPermissionsAutoApproved";
	i18nParams: { tool: string };
	kind: "info";
	duration: number;
	message: string;
};

export function acpPermissionAutoApprovedNotice(toolName: string): AcpPermissionAutoApprovedNotice {
	return {
		i18nKey: "notice.acpPermissionsAutoApproved",
		i18nParams: { tool: toolName },
		kind: "info",
		duration: 8_000,
		message: `"${toolName}" has no bypass mode tier; this session auto-approves every permission request (agent-side deny rules still apply).`,
	};
}

/**
 * 会话配了附加根目录、但工具在 initialize 里没声明 `sessionCapabilities.additionalDirectories`
 * 时的用户提示（#560）：配置不会下发，必须说出来，不能静默丢弃。
 */
export type AcpAdditionalDirectoriesIgnoredNotice = {
	i18nKey: "notice.acpAdditionalDirectoriesIgnored";
	i18nParams: { tool: string; count: number };
	kind: "warning";
	duration: number;
	message: string;
};

export function acpAdditionalDirectoriesIgnoredNotice(toolName: string, count: number): AcpAdditionalDirectoriesIgnoredNotice {
	return {
		i18nKey: "notice.acpAdditionalDirectoriesIgnored",
		i18nParams: { tool: toolName, count },
		kind: "warning",
		duration: 8_000,
		message: `"${toolName}" does not declare additional directories support; ${count} configured director(ies) were not sent.`,
	};
}
