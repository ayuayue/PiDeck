/**
 * ACP 会话级策略：审批入口装配 + 会话通知分流。
 * （从 AcpAgentManager 抽出——巨文件只准降不准升，见 docs/mega-file-split-plan.md。）
 *
 * 两件事都属于「会话内、跟 agent 无关的策略」，放在 manager 里只会继续膨胀：
 *
 * 1. **审批该不该由客户端代答**：判据是「本会话有没有真的停在工具级全放行档」。三条硬边界：
 *    - 只对 `bypass`（字面意思「不要再问我」）成立；`auto` 的语义是 agent 自己判定，
 *      客户端只能全放行，比用户所选更松，**不代答**；
 *    - 只看事实（`runtime.permissionLevelReached`），不看「agent 枚举里有没有这一档」：
 *      Qoder 的 `bypass_permissions` 在枚举里，运行期 `set_config_option` 却一律 -32603；
 *      按枚举判会当成已放行，用户继续每条点确认还不给提示；
 *    - 只影响「允许」侧：agent 自己的 deny 规则在发请求前就拦掉了，PiDeck 收不到该请求。
 *
 * 2. **`current_mode_update` 必须先落状态再进投影链**：投影器对它 no-op（没有可投影的 mode
 *    UI），错过这一步档位就永远停在旧值——只走标准 modes 的 agent（Gemini）尤其明显。
 */
import { isAcpAutoApproveLevel, resolveAcpToolPermissionLevel } from "../../shared/acpPermissionLevels";
import { agentEventTags } from "../../shared/ipc";
import type { AcpConfigOptions } from "./AcpConfigOptions";
import type { AcpSessionConnection } from "./AcpConnection";
import type { AcpUpdatePipeline } from "./AcpUpdatePipeline";
import type { AcpAgentRuntime } from "./acpAgentRuntime";
import { AcpPermissionRequests } from "./AcpPermissionRequests";
import type { AcpRpcNotification } from "./acpProtocol";
import { acpPermissionAutoApprovedNotice } from "./acpToolConfig";

export type AcpSessionPolicyDeps = {
	/** 按 agentId 取 runtime（会话已停时返回 undefined）。 */
	getRuntime: (agentId: string) => AcpAgentRuntime | undefined;
	/** 通道发射（ui-request / notice）：策略层不持有 outputListeners。 */
	emit: (channel: string, payload: unknown) => void;
	// 超时/日志用 getter：允许在字段初始化时构造策略（那时 manager 的 ctor 参数属性还没就位），
	// 顺带让设置变更实时生效。
	getTimeoutMs?: () => number | undefined;
	getLogger?: () => { info(channel: string, message: string, meta?: Record<string, unknown>): void } | undefined;
};

/** 已提示过「客户端自动放行」的 runtime：每会话一次，WeakSet 随 runtime 回收。 */
const autoApproveNoticeShown = new WeakSet<AcpAgentRuntime>();

export class AcpSessionPolicy {
	constructor(private readonly deps: AcpSessionPolicyDeps) {}

	/** 审批入口（新建会话与断线重连共用）。 */
	permissionRequests(agentId: string, conn: AcpSessionConnection): AcpPermissionRequests {
		return new AcpPermissionRequests(
			conn,
			(event) => {
				const runtime = this.deps.getRuntime(agentId);
				if (runtime?.conn === conn) runtime.codexWait?.approvalChanged();
				this.deps.emit(agentEventTags.agentsUiRequest, { agentId, ...event });
			},
			this.deps.getTimeoutMs?.(),
			{
				shouldAutoApprove: () => {
					const runtime = this.deps.getRuntime(agentId);
					if (!runtime) return false;
					const level = resolveAcpToolPermissionLevel(runtime.tool);
					if (!level || !isAcpAutoApproveLevel(level)) return false;
					// 只认事实：本会话是否真的停在所选档。枚举里有值 ≠ 能写进去（Qoder 运行期一律拒），
					// 而真切过去了就不该抢答（agent 自己会拦的危险命令不能被当成已批准）。
					return runtime.permissionLevelReached !== true;
				},
				onAutoApproved: ({ title }) => {
					const runtime = this.deps.getRuntime(agentId);
					if (!runtime) return;
					// 日志每次都记（审计），toast 每会话只弹一次。
					this.deps.getLogger?.()?.info("acp", `[${runtime.tool.name}] permission auto-approved (client-side): ${title}`);
					if (autoApproveNoticeShown.has(runtime)) return;
					autoApproveNoticeShown.add(runtime);
					this.deps.emit(agentEventTags.agentsNotice, acpPermissionAutoApprovedNotice(runtime.tool.name));
				},
			},
		);
	}

	/** 会话通知入口：现档位先落状态，再进投影链。 */
	enqueueNotification(runtime: AcpAgentRuntime, notification: AcpRpcNotification, updates: AcpUpdatePipeline, configOptions: AcpConfigOptions): void {
		if (notification.method === "session/update" && notification.params?.sessionId === runtime.acpSessionId) {
			const update = notification.params.update as { sessionUpdate?: unknown; currentModeId?: unknown } | undefined;
			if (update && typeof update === "object" && update.sessionUpdate === "current_mode_update" && typeof update.currentModeId === "string") configOptions.applyCurrentMode(runtime, update.currentModeId);
		}
		updates.enqueueSessionUpdate(runtime, notification);
	}
}
