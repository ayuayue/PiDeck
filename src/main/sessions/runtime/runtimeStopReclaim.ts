import type { AgentTab, SessionCommandResult, SessionRuntimeTarget } from "../../../shared/types";
import type { SshSessionLocator } from "../../../shared/projectLocation";
import type { StoppedMessageIdentityCache } from "../../pi/stoppedMessageIdentity";
import type { SessionRuntimeBinding } from "../SessionRuntimeCoordinator";
import { SessionRuntimeCommandError } from "./sessionRuntimeCommandError";
import type { RemoteMessageMutation } from "./remoteMessageMutation";
import type { SessionAgentGateway, SessionCatalogGateway, SessionRuntimeLogger } from "./sessionRuntimeGateways";

/**
 * 运行时「停止收尾 + 闲置自动回收」协作对象。
 *
 * 为什么独立成模块：这两件事共用同一条 replacement 槽收尾序列（占槽 → 解绑 → 按身份释放），
 * 差别只在入口——手动强停无视 dispatch lease，自动回收必须尊重它并复查 idle。把判定与收尾
 * 放在一起，协调器只剩「谁在什么时候调用」，不再持有这段策略；闲置复原（error → idle）同样
 * 属于闲置生命周期的准入判定，一并放在这里。
 *
 * 宿主（`SessionRuntimeCoordinator`）保留同名薄包装，公开方法签名与调用点都不动；本文件只对宿主
 * 做**类型**依赖（`SessionRuntimeBinding`），运行时无环。
 */

/** 与宿主 `RuntimeReplacement` 同形：停止/回收占位只需要 identity 比对。 */
export type StopReservation = SessionRuntimeBinding & { replacementId: number };

/** `RuntimeBinding.getRuntimeBinding` 的返回值（不含 agentId，agentId 由调用方持有）。 */
type BoundRuntime = Pick<SessionRuntimeBinding, "sessionId" | "runtimeGeneration">;

/**
 * 协作对象对宿主的需求面。成员名与宿主同名字段/方法一致，搬走的正文因此保持 `this.x` 逐字不变。
 */
export type RuntimeStopReclaimHost = {
	catalog: Pick<SessionCatalogGateway, "getLocator">;
	agents: Pick<SessionAgentGateway, "getMessages" | "list" | "stop">;
	logger: SessionRuntimeLogger | undefined;
	messageMutation: Pick<RemoteMessageMutation, "commandFailure" | "remoteMessageIdentityKey">;
	stoppedMessageIdentities: Pick<StoppedMessageIdentityCache, "capture">;
	replacementByAgent: Map<string, StopReservation>;
	getRuntimeBinding(agentId: string): BoundRuntime | undefined;
	getSessionId(agentId: string): string | undefined;
	hasLiveRuntime(sessionId: string): boolean;
	hasDispatchLease(sessionId: string, agentId: string): boolean;
	hasReplacement(sessionId: string, agentId: string): boolean;
	reserveBoundRuntime(sessionId: string, agentId: string): StopReservation;
	requireCurrentReservation(reservation: StopReservation): void;
	releaseRuntimeReplacement(reservation: StopReservation): void;
	unbindAgentUnchecked(agentId: string): void;
	reviveTerminalAgent(agentId: string): boolean;
	/** 手动强停（stop 必须永远可行，不受 dispatch lease 阻挡）。 */
	stopRuntime(target: SessionRuntimeTarget): Promise<SessionCommandResult<SessionRuntimeTarget>>;
};

export class RuntimeStopReclaim {
	constructor(private readonly host: RuntimeStopReclaimHost) {}

	/**
	 * 占用 replacement 槽之后的停止收尾（手动强停 stopRuntime 与自动回收 stopAgentIfIdle 共用）。
	 * reservation 在这里释放：成功路径先放槽再解绑；抛错时 finally 按身份释放，不会把槽留给后续 dispatch。
	 */
	async finishStop(stopTarget: SessionRuntimeTarget, reservation: StopReservation, requestedSessionId: string): Promise<SessionCommandResult<SessionRuntimeTarget>> {
		try {
			const locator = this.host.catalog.getLocator(stopTarget.sessionId);
			if (locator?.kind === "ssh") {
				// stop 会销毁 gateway 消息缓存；必须在它之前捕获，且不能把远端路径交给本机 fs。
				this.host.stoppedMessageIdentities.capture(this.host.messageMutation.remoteMessageIdentityKey(locator), this.host.agents.getMessages(stopTarget.agentId));
			}
			await this.host.agents.stop(stopTarget.agentId);
			this.host.requireCurrentReservation(reservation);
			this.host.releaseRuntimeReplacement(reservation);
			this.host.unbindAgentUnchecked(stopTarget.agentId);
			void this.host.logger?.info("session-runtime", "Runtime stopped", {
				sessionId: stopTarget.sessionId,
				agentId: stopTarget.agentId,
				runtimeGeneration: stopTarget.runtimeGeneration,
				// 渲染层原始目标仅入日志，便于排查「停止报会话不存在」类反馈。
				requestedSessionId,
			});
			return { ok: true, value: stopTarget };
		} finally {
			// 失败收尾按 live 绑定身份释放（此前按渲染层原始 target 比对，身份被 remap 时槽会泄漏）。
			if (this.host.replacementByAgent.get(stopTarget.agentId) === reservation) this.host.releaseRuntimeReplacement(reservation);
		}
	}

	/**
	 * 按 agentId 停止 agent（进程监控「停止」入口用，调用方只有 agentId）。
	 * 通过 sessionIdByAgent 反查会话并构造完整 target，复用 stopRuntime 的
	 * 保留/解绑收尾，确保会话运行时状态同步；无会话绑定（游离 agent）时幂等直停。
	 */
	async stopAgentById(agentId: string): Promise<SessionCommandResult<SessionRuntimeTarget | undefined>> {
		try {
			const binding = this.host.getRuntimeBinding(agentId);
			if (!binding) {
				await this.host.agents.stop(agentId);
				void this.host.logger?.info("session-runtime", "Agent stopped (unbound)", { agentId });
				return { ok: true, value: undefined };
			}
			const target: SessionRuntimeTarget = {
				sessionId: binding.sessionId,
				agentId,
				runtimeGeneration: binding.runtimeGeneration,
			};
			return await this.host.stopRuntime(target);
		} catch (error) {
			return this.host.messageMutation.commandFailure(error);
		}
	}

	/**
	 * 自动回收入口（IdleAgentReleaser 专用）：只停「确实空闲且不在发送」的 agent。
	 *
	 * 与手动强停 `stopRuntime` 的区别就是尊重在途 dispatch lease：lease 覆盖整个 prompt 回合，
	 * 而 agent 状态在回合刚开始时可能还没从 idle 翻到 running，自动回收若照旧强停就会杀掉
	 * 刚发出的请求。这里在 replacement 槽前与占槽后各复查一次：槽前检查避免无意义占槽；
	 * 占槽后新 lease 进不来（acquireDispatchLease 会拒），但 agent 侧状态事件仍可能把 idle
	 * 翻成 running，所以杀进程前再读一次状态。忙 → SESSION_RUNTIME_BUSY（调用方按跳过处理）。
	 */
	async stopIfIdle(agentId: string): Promise<SessionCommandResult<SessionRuntimeTarget | undefined>> {
		try {
			const binding = this.host.getRuntimeBinding(agentId);
			if (!binding) {
				this.assertIdle(agentId);
				await this.host.agents.stop(agentId);
				void this.host.logger?.info("session-runtime", "Agent stopped (unbound, idle)", { agentId });
				return { ok: true, value: undefined };
			}
			this.assertIdle(agentId);
			if (this.host.hasDispatchLease(binding.sessionId, agentId)) {
				throw new SessionRuntimeCommandError("SESSION_RUNTIME_BUSY", "Session runtime prompt dispatch is in progress");
			}
			if (this.host.hasReplacement(binding.sessionId, agentId)) {
				throw new SessionRuntimeCommandError("SESSION_RUNTIME_BUSY", "Session runtime replacement is in progress");
			}
			const target: SessionRuntimeTarget = {
				sessionId: binding.sessionId,
				agentId,
				runtimeGeneration: binding.runtimeGeneration,
			};
			const reservation = this.host.reserveBoundRuntime(target.sessionId, agentId);
			try {
				this.assertIdle(agentId);
				return await this.finishStop(target, reservation, target.sessionId);
			} finally {
				if (this.host.replacementByAgent.get(agentId) === reservation) this.host.releaseRuntimeReplacement(reservation);
			}
		} catch (error) {
			return this.host.messageMutation.commandFailure(error);
		}
	}

	/** 自动回收的空闲判据：只认 agent 列表里的 idle，缺行或其它状态一律不回收。 */
	private assertIdle(agentId: string): void {
		if (this.host.agents.list().every((tab: AgentTab) => tab.id !== agentId || tab.status !== "idle")) {
			throw new SessionRuntimeCommandError("SESSION_RUNTIME_BUSY", "Agent is not idle");
		}
	}

	/**
	 * 闲置释放器专用的 error → idle 复原（复用 Issue #218 语义的对外入口）。
	 *
	 * error 终态永远不进 idle 生命周期，闲置释放器因此永远回收不到它的进程；而回复级错误
	 * 不杀进程，这类会话的 pi 进程会一直常驻（多会话长跑时是最主要的内存残留）。这里只复活
	 * 「已绑定会话、没有待答请求、进程仍存活」的 error agent：状态翻回 idle，进程、消息与错误
	 * 卡片全部保留，随后由闲置释放器按既有 keepCount/timeout 规则回收。
	 * 未绑定（启动阶段就失败）的 agent 复活只会把失败伪装成 idle，一律不动。
	 */
	reviveErrorAgent(agentId: string): boolean {
		const sessionId = this.host.getSessionId(agentId);
		if (!sessionId) return false;
		// 与 getAgentId/hasLiveRuntime 同口径：error + 待答请求说明任务仍在等用户回答，属于在用任务
		if (this.host.hasLiveRuntime(sessionId)) return false;
		return this.host.reviveTerminalAgent(agentId);
	}
}
