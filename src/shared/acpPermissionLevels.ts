/**
 * ACP 权限档位归一（纯数据 + 纯函数，供 main 的审批/配置链路复用）。
 *
 * 各家 ACP agent 的「安全档位」是自由枚举：值名互不兼容，档数不同，连语义都不对齐
 * （agy 的 accept-edits 只管编辑、codex 的 agent 是「只对疑似危险提问」、Claude 的初始档
 * 还来自它自己的 settings.json）。所以这里不追求「一张平表」，只做两件事：
 * 1. **显式声明**：按工具身份给出每一档的取值（或只能启动参数、或压根没有）；
 * 2. **语义识别兜底**：声明表没覆盖的新版本/自建工具，按值名与 name/description 关键词归档。
 *
 * 纯数据、纯函数：不发 RPC、不读设置、不拼真实进程参数（flag 只是声明数据，由调用方决定用不用）。
 *
 * 档位来源（逐条已核对，详见 docs/acp-permission-levels-plan.md §2）：
 * - agy 1.5.23：default / accept-edits / plan（本机握手实测，无全放行档）
 * - codex-acp 2.13.0：read-only / workspace-write / agent / agent-full-access（本机实测）
 * - CodeBuddy 2.178.1：default / bypassPermissions / acceptEdits / auto / plan / delegate
 * - Qoder 1.1.80：default / accept_edits / auto / bypass_permissions(yolo)（运行期下发被拒，只能启动参数）
 * - claude-agent-acp：default(Manual) / acceptEdits / plan / auto / bypassPermissions
 * - Gemini CLI：default / auto_edit / yolo / plan（**只经 session/set_mode 暴露**）
 * - Kimi CLI：default / plan / auto / yolo
 * - Cursor / OpenCode / MiMo / Kilo / Cline / MiniMax / Copilot：无「权限档」概念或未确认，不声明
 */
export type AcpPermissionLevel = "read-only" | "ask" | "accept-edits" | "auto" | "bypass";

/** 声明表覆盖到的工具身份；`unknown` = 用户自建或未识别，只能走语义识别。 */
export type AcpPermissionAgentId = "agy" | "codex-app-server" | "codex-acp" | "claude-agent-acp" | "codebuddy" | "qoder" | "gemini-cli" | "kimi" | "unknown";

/**
 * 一档的下发方式：
 * - `option`：运行期 `session/set_config_option` 可写的取值；
 * - `flag`：只能靠启动参数定档（改当前会话无效）；
 * - `unsupported`：该 agent 明确没有这一档（必须告知，禁止静默当作已生效）。
 */
export type AcpPermissionRoute = { kind: "option"; value: string } | { kind: "flag"; args: readonly string[] } | { kind: "unsupported"; reason: string };

export type AcpPermissionProfile = Partial<Record<AcpPermissionLevel, AcpPermissionRoute>>;

/**
 * 兜底识别用的显式值表：值名语义不足（codex 的 `agent` 就是「Auto review」）或写法不统一
 * （accept_edits / acceptEdits / auto_edit）时靠它钉死。顺序 = 档位从强到弱，命中即返回。
 */
const MODE_LEVEL_VALUES: ReadonlyArray<{ level: AcpPermissionLevel; values: readonly string[] }> = [
	{ level: "bypass", values: ["bypass", "bypasspermissions", "yolo", "fullaccess", "agentfullaccess", "allowall", "unrestricted"] },
	{ level: "read-only", values: ["readonly", "plan"] },
	{ level: "accept-edits", values: ["acceptedits", "autoedit"] },
	{ level: "auto", values: ["auto", "agent"] },
	{ level: "ask", values: ["default", "workspacewrite", "manual", "ask"] },
];

/**
 * 关键词兜底（值名认不出时才看 name/description）：
 * 顺序同样从强到弱——「Approve file edits without asking」必须判成 accept-edits 而不是 auto。
 */
const LEVEL_KEYWORDS: ReadonlyArray<{ level: AcpPermissionLevel; pattern: RegExp }> = [
	{ level: "bypass", pattern: /(bypass|yolo|full[\s_-]?access|unrestricted|danger|allow[\s_-]?all|skip (all )?(permission|approval)|无事可拦|全部放行)/gi },
	{ level: "read-only", pattern: /(read[\s_-]?only|readonly|no tool execution|plan mode|cannot edit|只读)/gi },
	{ level: "accept-edits", pattern: /(accept[\s_-]?edit|auto[\s_-]?approve edit|approve (file )?edits?|编辑自动放行)/gi },
	{ level: "auto", pattern: /(auto review|automatically evaluated|auto mode|automatic approval|自动评估|自动放行)/gi },
	{ level: "ask", pattern: /(ask|prompt|confirm|manual|review before|询问|确认)/gi },
];

/** 归一化：大小写、下划线、连字符、空格都不参与比较（accept_edits == acceptEdits == accept-edits）。 */
export function normalizeAcpModeValue(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/[\s_-]+/g, "");
}

/**
 * 工具 → agent 身份。只看 command 与 args（工具配置就是这两项），不认识就返回 `unknown`：
 * 宁可走语义识别，也不要按名字猜成别家（会下发错的档位值）。
 */
export function resolveAcpPermissionAgent(tool: { command?: string; args?: readonly string[]; protocol?: string }): AcpPermissionAgentId {
	if (tool.protocol === "codex-app-server") return "codex-app-server";
	const command = (tool.command ?? "").trim();
	// 去掉路径与 Windows 壳层后缀：C:\tools\agy.exe 与 agy 是同一个 agent。
	const base = (command.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
	const joined = `${base} ${(tool.args ?? []).join(" ").toLowerCase()}`;
	if (base === "agy" || joined.includes("agy ")) return "agy";
	if (joined.includes("codex-acp")) return "codex-acp";
	if (joined.includes("claude-agent-acp")) return "claude-agent-acp";
	if (joined.includes("codebuddy")) return "codebuddy";
	if (base.startsWith("qodercli") || base === "qoder" || base.startsWith("qodercn")) return "qoder";
	if (base === "gemini") return "gemini-cli";
	if (base === "kimi") return "kimi";
	return "unknown";
}

/**
 * 声明表（逐条对应 §上方来源）。缺档 = 该 agent 没有这一档，调用方必须显式降级，
 * 不能按「名字像」硬塞一个值。
 */
export const ACP_PERMISSION_PROFILES: Readonly<Record<Exclude<AcpPermissionAgentId, "unknown">, AcpPermissionProfile>> = {
	// agy 只有三档；「全放行」只能启动参数（ACP 枚举里没有）。
	agy: {
		"read-only": { kind: "option", value: "plan" },
		ask: { kind: "option", value: "default" },
		"accept-edits": { kind: "option", value: "accept-edits" },
		bypass: { kind: "flag", args: ["acp", "--dangerously-skip-permissions"] },
	},
	"codex-app-server": {
		"read-only": { kind: "option", value: "read-only" },
		ask: { kind: "option", value: "ask" },
		bypass: { kind: "option", value: "bypass" },
	},
	"codex-acp": {
		"read-only": { kind: "option", value: "read-only" },
		ask: { kind: "option", value: "workspace-write" },
		auto: { kind: "option", value: "agent" },
		bypass: { kind: "option", value: "agent-full-access" },
	},
	"claude-agent-acp": {
		"read-only": { kind: "option", value: "plan" },
		ask: { kind: "option", value: "default" },
		"accept-edits": { kind: "option", value: "acceptEdits" },
		auto: { kind: "option", value: "auto" },
		bypass: { kind: "option", value: "bypassPermissions" },
	},
	codebuddy: {
		"read-only": { kind: "option", value: "plan" },
		ask: { kind: "option", value: "default" },
		"accept-edits": { kind: "option", value: "acceptEdits" },
		auto: { kind: "option", value: "auto" },
		// 更强的 fullAccess 只由 IDE 协议传入，CLI/ACP 侧拿不到。
		bypass: { kind: "option", value: "bypassPermissions" },
	},
	qoder: {
		ask: { kind: "option", value: "default" },
		"accept-edits": { kind: "option", value: "accept_edits" },
		auto: { kind: "option", value: "auto" },
		// 运行期 set_config_option 回 -32603 unknown permission_mode: yolo，只能启动时定档。
		bypass: { kind: "flag", args: ["--permission-mode", "bypass_permissions"] },
	},
	"gemini-cli": {
		"read-only": { kind: "option", value: "plan" },
		ask: { kind: "option", value: "default" },
		"accept-edits": { kind: "option", value: "auto_edit" },
		bypass: { kind: "option", value: "yolo" },
	},
	kimi: {
		"read-only": { kind: "option", value: "plan" },
		ask: { kind: "option", value: "default" },
		auto: { kind: "option", value: "auto" },
		bypass: { kind: "option", value: "yolo" },
	},
};

export function acpPermissionProfile(agent: AcpPermissionAgentId): AcpPermissionProfile | undefined {
	return agent === "unknown" ? undefined : ACP_PERMISSION_PROFILES[agent];
}

/** 该 agent 在某一档上声明的下发方式（没有声明则 undefined）。 */
export function acpPermissionRoute(agent: AcpPermissionAgentId, level: AcpPermissionLevel): AcpPermissionRoute | undefined {
	return acpPermissionProfile(agent)?.[level];
}

/**
 * 档位是否属于「客户端可以代为实现」的全放行档。
 *
 * 只有 `bypass`：它的意思就是「不要再问我」，客户端在 `session/request_permission` 上代答与
 * 语义一致。`auto` 不行——它的语义是「agent 自己判定，只对可疑动作问」，客户端只能全放行，
 * 比用户选的档更松，冒充它就是骗人（未声明的 `auto` 一律报 unsupported）。
 */
export function isAcpAutoApproveLevel(level: AcpPermissionLevel): boolean {
	return level === "bypass";
}

/**
 * 把一个模式值归到五档轴：先查声明表（该 agent 自己声明的取值），再查显式值表，
 * 最后看 name/description 关键词。全部不中返回 undefined（调用方按「未声明」处理）。
 */
export function identifyAcpModeLevel(agent: AcpPermissionAgentId, value: string, name?: string, description?: string): AcpPermissionLevel | undefined {
	const normalized = normalizeAcpModeValue(value);
	const profile = acpPermissionProfile(agent);
	if (profile) {
		for (const [level, route] of Object.entries(profile) as Array<[AcpPermissionLevel, AcpPermissionRoute]>) {
			if (route.kind === "option" && normalizeAcpModeValue(route.value) === normalized) return level;
		}
	}
	for (const entry of MODE_LEVEL_VALUES) {
		if (entry.values.includes(normalized)) return entry.level;
	}
	const text = `${name ?? ""} ${description ?? ""}`.trim();
	if (!text) return undefined;
	for (const entry of LEVEL_KEYWORDS) {
		entry.pattern.lastIndex = 0;
		if (entry.pattern.test(text)) return entry.level;
	}
	return undefined;
}

/** 选项枚举里的全部取值（分组拍平）。 */
function optionValues(option: { type?: string; options?: ReadonlyArray<{ value: string } | { group: string; options: ReadonlyArray<{ value: string }> }> } | undefined): string[] {
	if (!option || option.type === "boolean") return [];
	const values: string[] = [];
	for (const item of option.options ?? []) {
		if ("group" in item) for (const inner of item.options) values.push(inner.value);
		else values.push(item.value);
	}
	return values;
}

/**
 * 在 agent 自己报的枚举里找某一档的取值。
 *
 * 先按「档位强度顺序」逐值识别，再取第一个命中的值——一轮遍历即可，不需要候选值排序表：
 * 枚举里同时有 fullAccess 与 bypassPermissions 时，两者都归到 bypass，取第一个出现的
 * （agent 通常按强度从强到弱排列）；这正是 PiDeck 既有行为（fullAccess 优先）。
 */
export function findAcpModeValueForLevel(option: Parameters<typeof optionValues>[0], level: AcpPermissionLevel, agent: AcpPermissionAgentId = "unknown"): string | undefined {
	for (const value of optionValues(option)) {
		if (identifyAcpModeLevel(agent, value) === level) return value;
	}
	return undefined;
}

/** 五档轴的全部取值（UI 顺序：从严到松；「跟随 agent」= 不写字段，不在此表内）。 */
export const ACP_PERMISSION_LEVELS: readonly AcpPermissionLevel[] = ["read-only", "ask", "accept-edits", "auto", "bypass"];

/** 入参不可信（settings/表单）：只认五个归一档位字面量，其它一律当成未设置。 */
export function isAcpPermissionLevel(value: unknown): value is AcpPermissionLevel {
	return typeof value === "string" && (ACP_PERMISSION_LEVELS as readonly string[]).includes(value);
}

/**
 * 工具行上「配了哪一档」：`permissionLevel` 优先，旧布尔字段 `bypassPermissions: true` 归一成 `bypass`。
 *
 * 只读兼容的关键：老设置里没有 `permissionLevel`，读出来必须等价于「全放行」，否则升级后
 * 用户原有的 bypass 勾选会静默失效。
 */
export function resolveAcpToolPermissionLevel(tool: { permissionLevel?: unknown; bypassPermissions?: unknown }): AcpPermissionLevel | undefined {
	if (isAcpPermissionLevel(tool.permissionLevel)) return tool.permissionLevel;
	if (tool.bypassPermissions === true) return "bypass";
	return undefined;
}

/**
 * 档位 → 工具行要落盘的字段。
 *
 * `bypass` 同时写旧的 `bypassPermissions: true`：还没读 `permissionLevel` 的消费方（审批自动放行、
 * MCP 列表、旧版本回退）据此保持原行为，不需要两边同时改。其余档只写新字段。
 */
export function acpToolPermissionFields(level: AcpPermissionLevel | undefined): { permissionLevel?: AcpPermissionLevel; bypassPermissions?: true } {
	if (!level) return {};
	return level === "bypass" ? { permissionLevel: level, bypassPermissions: true } : { permissionLevel: level };
}

/**
 * 一档实际怎么下发（UI 标注 + 调用方分支共用一套口径）：
 * 声明表写了什么就报什么；没写的按 §6 降级矩阵——只有 `bypass`（“不要再问我”）能由客户端代答，
 * 其余档不伪造，明说没有（`auto` 的语义是 agent 自己判定，客户端全放行会超过用户所选）。
 */
export type AcpPermissionDelivery = { kind: "option"; value: string } | { kind: "flag"; args: readonly string[] } | { kind: "client-auto-approve" } | { kind: "unsupported" };

export function acpPermissionDelivery(agent: AcpPermissionAgentId, level: AcpPermissionLevel): AcpPermissionDelivery {
	const declared = acpPermissionRoute(agent, level);
	if (declared?.kind === "option") return { kind: "option", value: declared.value };
	if (declared?.kind === "flag") return { kind: "flag", args: declared.args };
	if (declared?.kind === "unsupported") return { kind: "unsupported" };
	return isAcpAutoApproveLevel(level) ? { kind: "client-auto-approve" } : { kind: "unsupported" };
}

/**
 * 会话内「能否原生切到该档」：声明表说没有（unsupported）或枚举里找不到，都算不可用。
 * 审批兜底据此决定是否需要客户端自动放行。
 */
export function hasNativeAcpPermissionLevel(option: { id?: string; type?: string; options?: ReadonlyArray<{ value: string } | { group: string; options: ReadonlyArray<{ value: string }> }> } | undefined, level: AcpPermissionLevel, agent: AcpPermissionAgentId = "unknown"): boolean {
	const declared = acpPermissionRoute(agent, level);
	if (declared?.kind === "unsupported") return false;
	if (!option) return false;
	if (declared?.kind === "option" && optionValues(option).some((value) => normalizeAcpModeValue(value) === normalizeAcpModeValue(declared.value))) return true;
	return findAcpModeValueForLevel(option, level, agent) !== undefined;
}
