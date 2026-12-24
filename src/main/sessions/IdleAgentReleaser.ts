import type { AgentTab, SessionRuntimeTarget } from "../../shared/types";
import type { AppSettings } from "../../shared/types/settings";
import type { SessionAgentGateway, SessionRuntimeLogger } from "./SessionRuntimeCoordinator";
import type { SessionRuntimeCoordinator } from "./SessionRuntimeCoordinator";

/**
 * 闲置 agent 自动释放器（内存优化，见设置「闲置 agent 内存优化」）。
 *
 * AgentTab 没有 lastActivityAt 字段，本模块只能靠轮询 agents.list() 自己记录
 * 每个 agent「首次观测到 idle」的时间（idleSinceById）。每轮扫描：
 *  0. error 复原：连续 error ≥ timeoutMs、已绑定会话且无待答请求的 agent 先翻回 idle
 *     （Issue #218：回复级错误不杀进程，但 error 终态永不进入释放候选，进程会长期常驻）；
 *  1. 计算最新 idleSince 快照（新 idle 的记入、已非 idle 的剔除、已退出的清理）；
 *  2. 候选 = 连续闲置 ≥ timeoutMs 且非当前聚焦/可见会话的 idle agent；
 *  3. 候选数 > keepCount 时，按「闲置最久优先」释放超出部分。
 *
 * 释放一律走 coordinator.stopAgentIfIdle —— 自动回收专用入口：它尊重在途 dispatch lease
 * （忙就返回 SESSION_RUNTIME_BUSY，本轮跳过），并负责解绑 + agents.stop +
 * agents:state 推送，会话下次发送时自动懒启动新 agent，状态同步由既有链路保证，
 * 本模块不做任何状态复刻。手动「停止」仍走 stopRuntime（强停语义不变）。
 */

/** 一轮扫描的输入参数（与模块解耦，便于纯函数单测）。 */
export interface IdleReleaseOptions {
	/** 开关：关闭时不做任何释放/复原，同时清空计时（重新开启后从零计时） */
	autoRelease: boolean;
	/** 保留的闲置 agent 数量；候选超过该数量才释放超出部分 */
	keepCount: number;
	/** 闲置判定阈值（毫秒）；连续闲置低于该值不进入候选 */
	timeoutMs: number;
	/** 当前聚焦会话的 agentId；聚焦会话豁免释放（用户正在看的不动） */
	focusedAgentId?: string;
	/** 附加豁免（装配层注入的可见分栏等）：命中的 agent 既不释放也不占保留名额 */
	protectedAgentIds?: ReadonlySet<string>;
}

/** 一轮扫描的决策结果。 */
export interface IdleReleasePlan {
	/** 下一轮应使用的 idleSince 快照（已剔除失效项，纯副本） */
	idleSinceById: ReadonlyMap<string, number>;
	/** 本轮应释放的 agentId，按闲置最久优先排序 */
	toRelease: string[];
}

/** error 复原决策：下一轮的 errorSince 快照 + 本轮应翻回 idle 的 agentId。 */
export interface IdleAgentRevivalPlan {
	errorSinceById: ReadonlyMap<string, number>;
	toRevive: string[];
}

/** 释放成功后的收尾回调（由装配层注入：关终端 + detach 推送），本模块保持可单测。 */
export type IdleAgentReleasedHandler = (agentId: string, target: SessionRuntimeTarget | undefined) => void;

/** 计时快照替换（就地更新，保持 Map 引用不变）。 */
function replaceTimings(target: Map<string, number>, next: ReadonlyMap<string, number>): void {
	target.clear();
	for (const [id, since] of next) target.set(id, since);
}

/** 阈值兜底：旧版本/手改的持久化值可能是 0、负数或 NaN。 */
function normalizeTimeoutMs(value: number): number {
	return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 60 * 60_000;
}

/**
 * 纯策略：给定当前 tabs、上一轮 idleSince 快照和配置，产出本轮决策。
 * 不做任何副作用（不停止进程、不写状态），便于 node --test 直接验证。
 */
export function planIdleAgentRelease(tabs: AgentTab[], prevIdleSinceById: ReadonlyMap<string, number>, now: number, options: IdleReleaseOptions): IdleReleasePlan {
	// 开关关闭：清空计时快照，重新开启后所有 agent 从零计时
	if (!options.autoRelease) {
		return { idleSinceById: new Map(), toRelease: [] };
	}
	// 坏配置兜底（防止旧版本/手改的非法持久化值进来）：钳制到默认语义范围
	const timeoutMs = normalizeTimeoutMs(options.timeoutMs);
	// 下限 0：极简模式要求一个不留。正在看的会话已在上面豁免，不进 candidates。
	const keepCount = Number.isFinite(options.keepCount) ? Math.max(0, Math.floor(options.keepCount)) : 5;

	// 1. 剔除已退出/消失的 agent 的计时
	const liveIds = new Set(tabs.map((tab) => tab.id));
	const idleSinceById = new Map<string, number>();
	for (const [id, since] of prevIdleSinceById) {
		if (liveIds.has(id)) idleSinceById.set(id, since);
	}

	// 2. 维护 idle 计时：新 idle 记 now；已恢复 busy 的删除（再次 idle 时从零计时）
	const idleTabs: AgentTab[] = [];
	for (const tab of tabs) {
		if (tab.status !== "idle") {
			idleSinceById.delete(tab.id);
			continue;
		}
		idleTabs.push(tab);
		if (!idleSinceById.has(tab.id)) idleSinceById.set(tab.id, now);
	}

	// 3. 候选：闲置超时、非聚焦会话、未被装配层标记为可见（可见分栏正在展示）
	const candidates = idleTabs.filter((tab) => {
		if (tab.id === options.focusedAgentId) return false;
		if (options.protectedAgentIds?.has(tab.id)) return false;
		const since = idleSinceById.get(tab.id);
		return since !== undefined && now - since >= timeoutMs;
	});
	if (candidates.length <= keepCount) {
		return { idleSinceById, toRelease: [] };
	}

	// 4. 按闲置最久优先释放超出 keepCount 的部分
	const sorted = [...candidates].sort((a, b) => (idleSinceById.get(a.id) ?? 0) - (idleSinceById.get(b.id) ?? 0));
	const toRelease = sorted.slice(0, candidates.length - keepCount).map((tab) => tab.id);
	return { idleSinceById, toRelease };
}

/**
 * 纯策略：error 会话的复原决策。
 *
 * error 终态的 agent 永远不会进入 planIdleAgentRelease 的候选集合，而回复级错误
 * （API 400/模型报错/投递未知）并不会杀掉 pi 进程。长期运行下这些进程连同
 * messages 快照会一直常驻。这里只做「计时 + 选出到期项」，是否真的能复活由
 * coordinator.reviveIdleErrorAgent 判定（未绑定会话 / 仍有待答请求 / 进程已死都拒绝）。
 * 复活后 agent 变回 idle，下一轮起按普通闲置规则回收。
 */
export function planErrorAgentRevival(tabs: AgentTab[], prevErrorSinceById: ReadonlyMap<string, number>, now: number, options: IdleReleaseOptions): IdleAgentRevivalPlan {
	// 开关关闭：不动任何终态 agent（保留用户看到错误状态的语义）
	if (!options.autoRelease) {
		return { errorSinceById: new Map(), toRevive: [] };
	}
	const timeoutMs = normalizeTimeoutMs(options.timeoutMs);

	const liveIds = new Set(tabs.map((tab) => tab.id));
	const errorSinceById = new Map<string, number>();
	for (const [id, since] of prevErrorSinceById) {
		if (liveIds.has(id)) errorSinceById.set(id, since);
	}

	const toRevive: string[] = [];
	for (const tab of tabs) {
		if (tab.status !== "error") {
			errorSinceById.delete(tab.id);
			continue;
		}
		if (!errorSinceById.has(tab.id)) errorSinceById.set(tab.id, now);
		if (now - (errorSinceById.get(tab.id) ?? now) < timeoutMs) continue;
		if (tab.id === options.focusedAgentId) continue;
		if (options.protectedAgentIds?.has(tab.id)) continue;
		toRevive.push(tab.id);
	}
	return { errorSinceById, toRevive };
}

/** 装配层可注入的可见性探针：可见（分栏展示中）的会话不释放、也不复原其状态。 */
export interface IdleAgentReleaserHooks {
	isAgentVisible?: (agentId: string) => boolean;
}

/**
 * 轮询式释放器：默认 60s 扫一轮。start/stop 生命周期配对，quit 时必须 stop。
 * 注意：本文件会被 node --test 直接 import，只能用可擦除语法
 * （不用 constructor 参数属性，字段显式声明 + 构造器赋值）。
 */
export class IdleAgentReleaser {
	private readonly coordinator: SessionRuntimeCoordinator;
	private readonly agents: SessionAgentGateway;
	private readonly getSettings: () => AppSettings;
	private readonly logger?: SessionRuntimeLogger;
	private readonly sweepIntervalMs: number;
	private readonly idleSinceById = new Map<string, number>();
	private readonly errorSinceById = new Map<string, number>();
	private readonly onAgentReleased?: IdleAgentReleasedHandler;
	private readonly hooks: IdleAgentReleaserHooks;
	private timer: NodeJS.Timeout | undefined;

	constructor(coordinator: SessionRuntimeCoordinator, agents: SessionAgentGateway, getSettings: () => AppSettings, logger?: SessionRuntimeLogger, sweepIntervalMs = 60_000, onAgentReleased?: IdleAgentReleasedHandler, hooks: IdleAgentReleaserHooks = {}) {
		this.coordinator = coordinator;
		this.agents = agents;
		this.getSettings = getSettings;
		this.logger = logger;
		this.sweepIntervalMs = sweepIntervalMs;
		this.onAgentReleased = onAgentReleased;
		this.hooks = hooks;
	}

	/** 启动轮询；幂等。 */
	start(): void {
		if (this.timer) return;
		this.timer = setInterval(() => {
			void this.sweep();
		}, this.sweepIntervalMs);
		// 不阻止进程退出：释放只是内存优化，不是必须完成的收尾任务
		this.timer.unref?.();
	}

	/** 停止轮询并清空计时（应用退出/关闭开关路径）；幂等。 */
	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
		this.idleSinceById.clear();
		this.errorSinceById.clear();
	}

	/** 立即执行一轮扫描（测试入口/设置变更后可手动触发）。 */
	async sweep(): Promise<void> {
		const settings = this.getSettings();
		const now = Date.now();
		const tabs = this.agents.list();
		const options: IdleReleaseOptions = {
			autoRelease: settings.idleAgentAutoRelease,
			keepCount: settings.idleAgentKeepCount,
			timeoutMs: settings.idleAgentTimeoutMin * 60_000,
			focusedAgentId: this.resolveFocusedAgentId(),
			protectedAgentIds: this.resolveProtectedAgentIds(tabs),
		};
		// 0. error → idle 复原：错误卡片、进程与消息全部保留，只是让会话重新进入闲置生命周期
		const revival = planErrorAgentRevival(tabs, this.errorSinceById, now, options);
		replaceTimings(this.errorSinceById, revival.errorSinceById);
		let revived = false;
		for (const agentId of revival.toRevive) {
			if (this.reviveErrorAgent(agentId)) revived = true;
		}
		// 复原会原地翻转 tab 状态（agents.list() 返回同一引用），重新取一轮让释放决策看到 idle
		const currentTabs = revived ? this.agents.list() : tabs;
		// 1-2. 闲置释放
		const plan = planIdleAgentRelease(currentTabs, this.idleSinceById, now, options);
		// 用本轮快照替换旧计时
		replaceTimings(this.idleSinceById, plan.idleSinceById);
		for (const agentId of plan.toRelease) {
			// 逐个串行释放：每个 stop 都会触发 agents:state 推送，串行让日志与状态更有序
			// 前一次异步停止期间，后面的会话可能已切到前台或开始新一轮任务。
			const latest = this.agents.list().find((tab) => tab.id === agentId);
			if (!this.getSettings().idleAgentAutoRelease) break;
			if (latest?.status !== "idle" || this.resolveFocusedAgentId() === agentId || this.resolveProtectedAgentIds([latest])?.has(agentId)) {
				this.idleSinceById.delete(agentId);
				continue;
			}
			const result = await this.coordinator.stopAgentIfIdle(agentId);
			// 自动回收入口会尊重在途 dispatch lease：忙是正常跳过（下轮再看），不记 warn。
			if (!result.ok && result.error.code === "SESSION_RUNTIME_BUSY") continue;
			if (!result.ok) {
				void this.logger?.warn("idle-releaser", "Failed to release idle agent", {
					agentId,
					error: result.error,
				});
				continue;
			}
			// 收尾（关终端 + sessions:runtime-detach 推送）由装配层回调完成：
			// 没有 detach 推送时渲染层的会话运行标记会停留在 running。
			void this.onAgentReleased?.(agentId, result.value);
			void this.logger?.info("idle-releaser", "Released idle agent", { agentId });
		}
	}

	/** 当前聚焦会话的 agentId；无聚焦会话时 undefined（此时无人豁免）。 */
	private resolveFocusedAgentId(): string | undefined {
		const sessionId = this.coordinator.getFocusedSession();
		return sessionId ? this.coordinator.getAgentId(sessionId) : undefined;
	}

	/** 装配层注入的可见性豁免（未注入时不豁免，行为与旧版一致）。 */
	private resolveProtectedAgentIds(tabs: readonly AgentTab[]): ReadonlySet<string> | undefined {
		const isVisible = this.hooks.isAgentVisible;
		if (!isVisible) return undefined;
		const protectedIds = new Set<string>();
		for (const tab of tabs) {
			// 只有可能是释放/复原对象的状态需要探针，避免每轮对全部 agent 做无意义查询
			if (tab.status !== "idle" && tab.status !== "error") continue;
			try {
				if (isVisible(tab.id)) protectedIds.add(tab.id);
			} catch (error) {
				// 探针来自装配层，失败不能中断释放轮次：保守跳过（下一轮会重试）
				protectedIds.add(tab.id);
				void this.logger?.warn("idle-releaser", "Visibility probe failed", { agentId: tab.id, error });
			}
		}
		return protectedIds;
	}

	/** 把到期的 error agent 翻回 idle；网关不支持或 coordinator 拒绝时返回 false。 */
	private reviveErrorAgent(agentId: string): boolean {
		try {
			if (!this.coordinator.reviveIdleErrorAgent(agentId)) return false;
		} catch (error) {
			void this.logger?.warn("idle-releaser", "Failed to revive error-state agent", { agentId, error });
			return false;
		}
		void this.logger?.info("idle-releaser", "Revived error-state agent to idle", { agentId });
		return true;
	}
}
