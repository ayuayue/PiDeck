/**
 * ACP 会话 runtime 的形状定义 + 构造/状态投影。
 *
 * 从 AcpAgentManager 抽出：看门狗/快照存储/握手等协作者模块需要引用同一 runtime
 * 结构，集中放此处避免循环 import（manager → 协作者 → 类型 ← manager）。
 * 字段语义注释是行为契约的一部分，迁移时原样保留。
 */
import type { ChildProcess } from "node:child_process";
import type { AcpAgentInfo, AcpToolConfig } from "../../shared/types/acp";
import type { AgentRuntimeState, AgentStatus, AgentTab, CreateAgentInput } from "../../shared/types/agent";
import type { ChatMessage } from "../../shared/types/session";
import { ACP_PROTOCOL_VERSION, type AcpConfigOption, type AcpSessionModeState } from "./acpProtocol";
import type { AcpSessionConnection } from "./AcpConnection";
import type { CodexTurnWait, CodexWaitFailure } from "../codex/CodexTurnWait";
import type { AcpPermissionRequests } from "./AcpPermissionRequests";
import { initialAcpProjection, type AcpProjectionState } from "./AcpEventProjector";
import { acpSessionTps, type AcpUsageTotals } from "./acpUsageMetrics";

/** cancel 发起方:user_stop=用户主动停止(空白收口属正常);stall=看门狗代发(按失败收口)。 */
export type AcpCancelSource = "user_stop" | "stall";

export function buildAcpRestartInput(runtime: AcpAgentRuntime): CreateAgentInput {
	return {
		projectId: runtime.tab.projectId,
		title: runtime.tab.title,
		deckSessionId: runtime.tab.deckSessionId,
		backend: "acp",
		agentPreset: runtime.tool.id,
		// 即使不支持 loadSession，也保留原 ID，让握手能从投影快照恢复可见历史。
		acpSessionId: runtime.acpSessionId || undefined,
		acpResumeRequired: runtime.resumeRequired,
		acpResumeCwd: runtime.resumeRequired ? runtime.tab.cwd : undefined,
		acpMode: runtime.sessionMode,
		noSession: runtime.tab.noSession,
	};
}

/** 升级强杀原因;sendPrompt catch 依此定向结算(delivery=unknown + 本地化文案)。 */
export type AcpAbortEscalationReason = "abort_repeat" | "abort_no_response" | "stall";

export type AcpAgentRuntime = {
	tab: AgentTab;
	/** agent 侧 sessionId(ACP 会话身份,catalog 持久化为 acpSessionId)。 */
	acpSessionId: string;
	resumeRequired?: boolean;
	/** 使用的工具配置快照(会话期工具被删/改不影响运行中进程)。 */
	tool: AcpToolConfig;
	/** 会话级附加根目录（#560）：握手时按工具能力下发给 session/new 与 session/load。 */
	additionalDirectories?: string[];
	/** 会话级记住的 ACP 安全策略/模式：用户在本会话显式切换（或新会话继承）后保持，恢复/重启/断线重连优先按本会话原档还原。 */
	sessionMode?: string;
	proc: ChildProcess | null;
	conn: AcpSessionConnection | null;
	projection: AcpProjectionState;
	agentInfo: AcpAgentInfo;
	status: AgentStatus;
	/** 是否有进行中的 prompt 回合(session/prompt 尚未返回)。 */
	turnActive: boolean;
	/** PiDeck 发起的手动 /compact 命令正在执行。 */
	isCompacting?: boolean;
	permissions: AcpPermissionRequests;
	/** cancel 后到 prompt 结算前仍允许尾部 update，但不再接受新审批。 */
	cancelling: boolean;
	/** 本次 cancel 的发起方:user_stop=用户主动停止(空白收口属正常);stall=看门狗
	 *  代发(用户没叫停,空白回合是 CLI 异常,必须按失败收口而非谎报成功)。 */
	cancelReason: AcpCancelSource | null;
	/** load 尚未成功时不发布半段历史、标题或配置，失败可完整丢弃。 */
	reloading: boolean;
	/** 握手时 session/load 成功（历史会话恢复）：不全量重放工具级记忆（交给 agent 恢复会话状态），只补回 bypass 权限档。 */
	loadedSession: boolean;
	flushTimer: NodeJS.Timeout | null;
	flushPending: boolean;
	/**
	 * 投递窗口起点（runtime 数组下标）：>0 表示只把 [windowStart..] 发给渲染层，
	 * 更早的历史由「加载更多」经 materializedTimelinePage 按轮翻回来。重放时按
	 * resolveAcpWindowStart 定一次，会话期内固定——窗口只向前长，不中途右移
	 * （右移会牵动前缀去重/滑出协议，pi 那套 slideOut 这里不需要）。
	 */
	windowStart: number;
	/** 最近一次完整投递出去的消息数组引用（供 AcpUpdatePipeline 做 upsertFrom 增量 diff，避免每 80ms 全量序列化）。 */
	lastFlushedMessages?: readonly ChatMessage[];
	/** 与 lastFlushedMessages 配对的投递窗口起点；窗口变化时退回全量 flush。 */
	lastFlushedWindowStart?: number;
	/** abort/超时升级强杀前的宽限定时器;回合正常结算时清除。 */
	abortEscalateTimer: NodeJS.Timeout | null;
	/** 回合 stall 看门狗 interval;回合结算时清除。 */
	stallTimer: NodeJS.Timeout | null;
	/** 最近一次 session/update 或回合派发的时间戳,stall 判定基准。 */
	lastUpdateAt: number;
	/** 回合兑底超时的滚动刷新句柄：session/prompt 在途时由连接层布防，回合内每有进展
	 *  （session/update、挂起审批）就顺延截止——超时口径因此是「无进展静默上限」而非
	 *  总时长硬上限，长但健康的回合不会被误杀；回合结算/stop/连接死亡统一置空。 */
	turnDeadlineRefresh: (() => void) | null;
	codexWait?: CodexTurnWait;
	/** 先于取消/断连清理固定原因，供同步 completed 和异步拒绝共用。 */
	codexWaitFailure?: CodexWaitFailure;
	/** 在途工具调用 id 集：tool_call 开始入集，tool_call_update 终态出集（AcpUpdatePipeline 维护）。
	 *  stall 看门狗把「有在途工具调用」视作合法等待（同挂起审批）：长命令 started→completed
	 *  之间可长时间无流式输出，不算静默；回合各收口点清空，防跨回合泄漏成永久豁免。 */
	inFlightToolCalls: Set<string>;
	/** 本回合升级强杀原因;sendPrompt catch 依此定向结算(delivery=unknown + 本地化文案)。 */
	escalatedStop: AcpAbortEscalationReason | null;
	/**
	 * 本回合是否见过 agent 侧动静（任何 session/update 通知或挂起审批）。
	 * 断线重连的判据：有过动静说明工具可能已经开跑，重开会重跑一遍；每回合派发前清空。
	 */
	turnSawActivity: boolean;
	/**
	 * 本回合收到的 session/update 类型计数（诊断用）：空白回合要靠它区分
	 * 「事件流真的没来」与「来了但我们没消费」（如 agent 发的是非标准 update 类型）。
	 * 每回合派发前清空。
	 */
	turnUpdateKinds: Map<string, number>;
	/** 本回合收到的非 session/update 通知的最后一个样本（method + 截断原文），诊断用。 */
	turnForeignNotification?: string;
	/** CLI stderr 尾部（最近几行，限流/登录失败等只打在 stderr 的错误靠它带进 UI）。 */
	stderrTail: string[];
	/** 会话标题(session_info_update / new 返回值;供 catalog 自动标题)。 */
	title?: string;
	/** 本回合派发时刻（TTFT/总耗时的计时基准；回合结算或失败后清空）。 */
	turnStartedAt?: number;
	/** 本回合首个正文 chunk 到达时刻（TTFT 首选，与 pi 的 text delta 同口径）。 */
	turnFirstTextAt?: number;
	/** 本回合首个思考 chunk 到达时刻（无正文时作为 TTFT 回退，与 pi 同语义）。 */
	turnFirstThoughtAt?: number;
	/** 会话累计 token/缓存用量（session/prompt 响应的实验性 usage 累计；CLI 不返回时缺省）。 */
	usageTotals?: AcpUsageTotals;
	/** 最近一次成功回合的性能快照（TTFT/总耗时/TPS），供底栏圆环面板展示。 */
	lastReplyPerf?: { ttftMs?: number; totalMs?: number; tps?: number; endToEndTps?: number; at: number };
	/** session/new|load 与 set_config_option 返回的会话级配置(模型/思考档/模式)。
	 *  渲染层按 category 渲染选择器;agent 不提供时恒 undefined(回退隐藏)。 */
	configOptions?: AcpConfigOption[];
	/**
	 * session/new|load 回传的标准 `modes`（Gemini CLI 这类只经它暴露权限档的 agent）。
	 * 只做两件事：给 `session/set_mode` 提供 modeId 枚举、存 agent 自报的 currentModeId。
	 * 下发通道选择见 acpToolConfig.resolveAcpModeChannel：configOptions 里有 mode 项时优先它，
	 * 本字段不参与渲染（无 UI，见 docs/acp-permission-levels-plan.md W2b）。
	 */
	sessionModes?: AcpSessionModeState;
	/** session/update 串行链:投影→物化(异步落盘)→flush 必须按序完成,
	 * 否则并发的物化回写会用旧 messages 快照覆盖后到的投影结果(图片/流式块丢失)。 */
	updateChain: Promise<void>;
	/** session/set_config_option 串行链:并发的响应可能乱序,迟到的旧整表会回退
	 *  configOptions 并推过期通知;排队发送使应用顺序=请求顺序。失败不阻塞后续。 */
	configChain?: Promise<void>;
	/**
	 * 本次会话是否真的处在于工具级权限档上（undefined = 工具没配档位或尚未尝试）。
	 *
	 * 审批兜底只认这个事实，不认「agent 枚举里有没有这一档」：Qoder 的 bypass_permissions
	 * 就在枚举里，运行期 set_config_option 却一律 -32603；按枚举判会把「其实没切过去」当成
	 * 已放行，结果每次还是弹卡、又不给提示。
	 */
	permissionLevelReached?: boolean;
};

/** AcpAgentManager 的注入依赖（超时类字段供测试注入短值验证定时器路径）。 */
export type AcpManagerLogger = { info(channel: string, message: string, meta?: Record<string, unknown>): void; warn(channel: string, message: string, meta?: Record<string, unknown>): void };

/**
 * 新建 runtime（create 的唯一构造点）：把 spawn 结果与审批入口装成 runtime 初始态。
 * 审批对象由 manager 构造并传入（弹窗回包走 agents:ui-request 通道），
 * 其余字段全是初始值；字段顺序与原字面量一致，无隐式默认。
 */
export function buildAcpAgentRuntime(args: { agentId: string; input: CreateAgentInput; tool: AcpToolConfig; cwd: string; proc: ChildProcess | null; conn: AcpSessionConnection; permissions: AcpPermissionRequests }): AcpAgentRuntime {
	const { agentId, input, tool, cwd, proc, conn, permissions } = args;
	return {
		tab: {
			id: agentId,
			projectId: input.projectId,
			cwd,
			title: input.title ?? `${tool.name} 会话`,
			status: "starting",
			deckSessionId: input.deckSessionId,
			backend: "acp",
			agentPreset: tool.id,
			noSession: input.noSession,
			createdAt: Date.now(),
		},
		acpSessionId: "",
		resumeRequired: input.acpResumeRequired,
		tool,
		additionalDirectories: input.additionalDirectories,
		sessionMode: input.acpMode,
		proc,
		conn,
		projection: initialAcpProjection(),
		updateChain: Promise.resolve(),
		agentInfo: { capabilities: { loadSession: false, agentThought: false, sessionList: false, promptImage: false, additionalDirectories: false }, protocolVersion: ACP_PROTOCOL_VERSION },
		status: "starting",
		turnActive: false,
		permissions,
		cancelling: false,
		cancelReason: null,
		reloading: false,
		loadedSession: false,
		flushTimer: null,
		flushPending: false,
		windowStart: 0,
		abortEscalateTimer: null,
		stallTimer: null,
		lastUpdateAt: 0,
		turnDeadlineRefresh: null,
		inFlightToolCalls: new Set<string>(),
		escalatedStop: null,
		turnSawActivity: false,
		turnUpdateKinds: new Map<string, number>(),
		stderrTail: [],
	};
}

/** runtime → agentsRuntimeState 通道载荷（底栏状态/上下文仪表数据源）。纯映射，无副作用。 */
export function buildAgentRuntimeState(runtime: AcpAgentRuntime): AgentRuntimeState {
	const usage = runtime.projection.usage;
	// token/缓存/命中率来自 session/prompt 响应的实验性 usage 累计（CLI 不返回时整组缺省）；
	// TTFT/总耗时/TPS 由适配层本地计时，任何流式 CLI 都有值。
	const totals = runtime.usageTotals;
	const perf = runtime.lastReplyPerf;
	const sessionTps = acpSessionTps(totals);
	return {
		isStreaming: runtime.turnActive,
		isTurnActive: runtime.turnActive,
		...(runtime.tool.protocol === "codex-app-server" ? { codexWait: runtime.codexWait?.notice ?? null } : {}),
		// 必须显式下发 false：渲染层 mergeAgentRuntimeState 是浅合并，省略该键会让
		// 压缩结束后的 isCompacting=true 永久残留（导致「正在压缩」不消失且后续轮次失去流式态）。
		isCompacting: runtime.isCompacting === true,
		// 工具名作展示模型位：让底栏显示当前 CLI（如 "Gemini CLI"）。
		modelName: runtime.tool.name,
		provider: "acp",
		modelId: runtime.tool.id,
		todos: runtime.projection.todos,
		// usage_update（ACP v1 规范字段，实现间有顶层/usage 嵌套变体）→ 上下文仪表数据源。
		...(usage?.used !== undefined ? { contextTokens: usage.used } : {}),
		...(usage?.size !== undefined ? { contextWindow: usage.size } : {}),
		...(usage?.used !== undefined && usage?.size !== undefined ? { contextPercent: Math.max(0, Math.min(100, Math.round((usage.used / usage.size) * 1000) / 10)) } : {}),
		...(usage?.costAmount !== undefined ? { cost: usage.costAmount } : {}),
		...(usage?.modelCalls !== undefined ? { modelCalls: usage.modelCalls } : {}),
		...(totals
			? {
					inputTokens: totals.inputTokens,
					outputTokens: totals.outputTokens,
					// 缓存/命中率只在 agent 真的上报过缓存字段时下发（Qoder 只报 input/output，
					// 显示一排 0 会让用户以为缓存完全没命中）。
					...(totals.cacheReported
						? {
								cacheRead: totals.cacheRead,
								cacheWrite: totals.cacheWrite,
								cacheTotal: totals.cacheRead + totals.cacheWrite,
								...(totals.cacheHitLatest !== undefined ? { cacheHitPercent: totals.cacheHitLatest } : {}),
								...(totals.cacheHitSamples > 0 ? { cacheHitAveragePercent: totals.cacheHitSum / totals.cacheHitSamples, cacheHitSampleCount: totals.cacheHitSamples } : {}),
							}
						: {}),
				}
			: {}),
		...sessionTps,
		...(perf ? { ttftMs: perf.ttftMs, totalMs: perf.totalMs, tps: perf.tps, endToEndTps: perf.endToEndTps } : {}),
	};
}
