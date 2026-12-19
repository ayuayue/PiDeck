/**
 * ACP（Agent Client Protocol）后端的跨进程契约。
 *
 * backend="acp" 的会话由外部 ACP agent CLI（gemini --acp / opencode acp /
 * kimi acp / codex-acp …）驱动；PiDeck 是通用 ACP client。用户在设置里登记
 * CLI 工具（AcpToolConfig），会话记录用 acpToolId 引用。
 */
import type { AcpPermissionLevel } from "../acpPermissionLevels";

/** Missing protocol preserves existing ACP registrations. Native Codex still uses the external-tool lifecycle. */
export type AcpToolProtocol = "acp" | "codex-app-server";

/**
 * ACP 会话来源三态：
 * - pideck：在 PiDeck 内新建；
 * - imported：用户通过按需导入显式接入，或在外部会话中实际发送消息/固定后收编；
 * - discovered：开启后台自动发现时扫描到的未认领外部会话。
 */
export type AcpSessionProvenance = "pideck" | "imported" | "discovered";

/** 会话目录和侧栏摘要共用的 ACP 身份；Pi 导入副本只保留精确的源 ID。 */
export type AcpSessionMetadata = {
	/** 会话来源：pideck/imported 默认显示；discovered 仅在开启自动显示外部会话时出现。 */
	acpProvenance?: AcpSessionProvenance;
	/** 原 agent 会话 ID，供 session/load 使用。 */
	acpSessionId?: string;
	/** 原生历史的工作目录；恢复失败不得回退新建。 */
	acpOrigin?: import("../acpSessionIdentity").AcpSessionOrigin;
	/** 精确关联的原生/导入副本，只在展示时派生，不合并历史。 */
	linkedSessionIds?: string[];
	/** 直接来自导入标记的原始 ID，不从文件名推断。 */
	acpImportedSessionId?: string;
	/** AcpToolConfig.id；恢复预设及侧栏品牌徽标共用。 */
	acpToolId?: string;
	/** 会话级 ACP 安全策略/模式（如 auto/accept-edits/plan/yolo）；重开历史会话优先按本会话原档还原。 */
	acpMode?: string;
};

export type AcpExternalSessionStatus = "available" | "imported";

export type AcpExternalSessionSummary = {
	namespace: string;
	toolId: string;
	toolName: string;
	sessionId: string;
	cwd: string;
	title: string;
	createdAt?: number;
	updatedAt?: number;
	status: AcpExternalSessionStatus;
	/** 已在 PiDeck 列表中时对应的 catalog 会话 id，支持直接打开。 */
	existingSessionId?: string;
	/** 已有同源 Pi 转译副本（仅作展示提示，不阻止原生接入）。 */
	hasPiImportCopy?: boolean;
};

export type AcpExternalToolScanError = {
	toolId: string;
	toolName: string;
	message: string;
};

export type AcpExternalSessionsScanResult = {
	sessions: AcpExternalSessionSummary[];
	tools: Array<{ id: string; name: string; command: string; args: string[]; protocol?: AcpToolProtocol }>;
	errors: AcpExternalToolScanError[];
};

export type AcpImportSessionInput = {
	namespace: string;
	toolId: string;
	sessionId: string;
	cwd: string;
	title?: string;
	createdAt?: number;
	updatedAt?: number;
};

export type AcpImportSessionsResult = {
	imported: number;
	skipped: number;
	sessionIds: string[];
};

/** 用户登记的一个外部 agent CLI 工具。 */
export type AcpToolConfig = {
	/** 稳定 id（randomUUID）；会话记录 acpToolId 引用它，删除工具后旧会话只读降级。 */
	id: string;
	/** 显示名（如 "Gemini CLI"）；用户可改。 */
	name: string;
	/** 可执行命令（如 "gemini"、"npx"）；Windows .cmd 垫片由 PiLocator 启动通道还原。 */
	command: string;
	/** 启动参数（如 ["--acp"]）。 */
	args: string[];
	protocol?: AcpToolProtocol;
	/** 追加注入子进程的环境变量（如 codex-acp 需要 ZAI_CODING_KEY）；键名限 [A-Za-z0-9_]，值不落日志。 */
	env?: Record<string, string>;
	/**
	 * 工具级归一权限档（`read-only` / `ask` / `accept-edits` / `auto` / `bypass`）：新建会话握手后
	 * 按 `acpPermissionLevels` 的声明表下发；缺省 = 跟随 agent 自己的默认档。
	 *
	 * 各家的值名/档数/下发手段都不一样（agy 的 accept-edits 只管编辑、codex 的 agent 是「Auto review」、
	 * Qoder 只能靠启动参数定档），所以这里只存**归一档位**，原始值由声明表翻译，见 acpPermissionLevels。
	 */
	permissionLevel?: AcpPermissionLevel;
	/**
	 * 旧布尔开关（读兼容）：`true` 等价 `permissionLevel: "bypass"`，`acpToolPermissionFields` 在
	 * 全放行档上继续写它，供尚未读 permissionLevel 的消费方（审批自动放行、MCP 列表）保持原行为。
	 *
	 * 新写入一律同时带 `permissionLevel`；本字段不再单独表达档位，读到 false/缺失不看它。
	 */
	bypassPermissions?: boolean;
	/** 禁用后不出现在新建会话选择中；已建会话不受影响。 */
	enabled: boolean;
};

/** 保存/校验时的表单输入形态：id 缺省 = 新增行（主进程分配）；enabled 不参与编辑（保留服务端原值）。 */
export type AcpToolInput = {
	id?: string;
	name: string;
	command: string;
	args: string[];
	protocol?: AcpToolProtocol;
	/** 归一权限档（缺省 = 跟随 agent）；旧布尔 `bypassPermissions` 仍被读兼容。 */
	permissionLevel?: AcpPermissionLevel;
	bypassPermissions?: boolean;
	env?: Record<string, string>;
};

/** settings.acpTools 的运行时形态（数组保序，展示顺序即登记顺序）。 */
export type AcpToolsSettings = {
	tools: AcpToolConfig[];
};

/** 新建/编辑工具时的 IPC 输入校验产物：规范化后的字段与拒绝原因。 */
export type AcpToolValidation = {
	ok: boolean;
	/** 拒绝时的 i18n key（渲染层本地化）。 */
	reasonKey?: "acp.toolNameRequired" | "acp.toolCommandRequired" | "acp.toolDuplicateName" | "acp.toolInvalidCharacters" | "acp.toolInvalidProtocol";
};

/** 预设工具的安装状态（设置页徽章数据源；主/渲染共享契约）。 */
export type AcpToolStatus = {
	presetId: import("../acpToolPresets").AcpToolPresetId;
	/** installed=命令存在且 --version 成功；missing=命令不存在；npx-ready=npx 按需形态（node/npm 可用即永远可跑）；unknown=检测自身失败。 */
	state: "installed" | "missing" | "npx-ready" | "unknown";
	/** 版本号（解析自 --version 首个语义版本词）；npx-ready 时为 npm 版本。 */
	version?: string;
};

/** 安装/卸载进度事件（主→渲染 webContents 推送；preload 白名单转发）。 */
export type AcpLifecycleEvent = { presetId: import("../acpToolPresets").AcpToolPresetId; phase: "line"; line: string } | { presetId: import("../acpToolPresets").AcpToolPresetId; phase: "done"; ok: boolean; output: string };

/** 模型倍率(magpie credits 口径;PiDeck 补充字段,非 ACP wire 字段)。 */
export type AcpModelRate = { rate: number /** 折扣前倍率(仅 rate<was 时给)。 */; was?: number /** 不计积分(免费)。 */; free?: boolean };

/** 会话级配置选项(ACP configOptions 规范的渲染层 DTO,与主进程协议类型同构;`rate` 是 PiDeck 补充)。 */
export type AcpSessionConfigOption = {
	id: string;
	name: string;
	description?: string;
	type?: "select" | "boolean";
	currentValue?: string | boolean;
	options?: Array<{ value: string; name: string; description?: string; rate?: AcpModelRate } | { group: string; name: string; options: Array<{ value: string; name: string; description?: string; rate?: AcpModelRate }> }>;
	/** 语义类别(mode/model/model_config/thought_level):渲染层按它分组呈现。 */
	category?: string;
	/** agent 声明这一项当前不可改（原因原样透出,由 agent 给出,不翻译）;渲染层据此置灰。 */
	lockedReason?: string;
};

/** configOptions 变更事件载荷(按 agentId 隔离,渲染层按当前 runtime 过滤迟到结果)。 */
export type AcpSessionConfigChangedEvent = { agentId: string; options: AcpSessionConfigOption[] };

/** ACP agent 在 initialize/session 握手后暴露给 UI 的能力快照。 */
export type AcpAgentInfo = {
	/** initialize 返回的 agent 名（显示用，可能缺失）。 */
	name?: string;
	/** agent 声明的能力（loadSession / promptCapabilities / sessionCapabilities）。 */
	capabilities: {
		loadSession: boolean;
		agentThought: boolean;
		sessionList: boolean;
		/** promptCapabilities.image：会话可接收图片附件；未声明时发送图片必须拒收
		 * （给不支持图片的 agent 发 image 块只会得到整回合协议错误）。 */
		promptImage: boolean;
		/** sessionCapabilities.additionalDirectories（#560）：会话接受额外根目录列表；
		 *  未声明时不得携带该字段，否则会被 zod 校验拒成 -32602。 */
		additionalDirectories: boolean;
	};
	/** agent 声明的协议版本。 */
	protocolVersion: number;
};

/**
 * 单次模型调用的指标（#560 ③）：CodeBuddy ≥2.184 在 usage 的 `model_calls` 里给出。
 *
 * 只在客户端于 initialize 的 `_meta["codebuddy.ai"].modelCallMetrics` 显式 opt-in 时下发；
 * 字段缺失表示 agent 没给（展示为未知，不补 0）。值原样透传，不翻译 result/finishReason。
 */
export type AcpModelCallMetric = {
	/** 第几次尝试（agent 的 attempt_no，重试时 >1）。 */
	attempt?: number;
	durationMs?: number;
	firstTokenMs?: number;
	model?: string;
	result?: string;
	finishReason?: string;
	outputTokens?: number;
};
