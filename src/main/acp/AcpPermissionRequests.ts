/** ACP approvals and forms share pending-user-input lifecycle hooks for cancel, expiry and watchdogs. */
import type { AgentUiResponse } from "../../shared/types/agent";
import type { AcpElicitationResult, AcpPermissionOption, AcpPermissionOutcome, AcpPermissionResult, AcpRpcId } from "./acpProtocol";
import { AcpElicitationRequests, type AcpElicitationUiEvent } from "./AcpElicitationRequests";
import { ACP_DEFER_RESPONSE, type AcpSessionConnection } from "./AcpConnection";

const PERMISSION_TIMEOUT_MS = 10 * 60_000;
const CANCELLED: AcpPermissionResult = { outcome: { outcome: "cancelled" } };
const PERMISSION_KINDS = new Set(["allow_once", "allow_always", "reject_once", "reject_always"]);

type PermissionUiEvent = AcpElicitationUiEvent | ({ requestId: string } & ({ method: "select"; title: string; options: string[]; allowOther: false } | { completed: true }));
type PendingPermission = { rpcId: AcpRpcId; optionsByLabel: Map<string, string>; timer: NodeJS.Timeout };

/**
 * 客户端自动放行（协议允许：ACP v1 Tool Calls ——「Clients MAY automatically allow or reject
 * permission requests according to the user settings」）。
 *
 * 为什么需要：不少 agent 的模式枚举里根本没有「全放行」档（agy 只有 default / accept-edits /
 * plan），勾了「bypass 权限」也只能由客户端就地应答，否则用户每条命令都要点一次。
 * 安全边界：只影响「允许」侧；agent 自己的 deny 规则在发请求前就拦掉了；没有 allow 类选项时
 * 一律回落人工审批（fail-closed）。
 */
export type AcpPermissionAutoApprove = {
	/** 每次收到审批请求时实时判定（会话期切换设置/档位立刻生效）。 */
	shouldAutoApprove: () => boolean;
	/** 自动放行后的可审计回调（调用方负责一次性提示与日志）。 */
	onAutoApproved: (info: { title: string; optionId: string; optionName: string }) => void;
};

/** 优先「记住」（allow_always），否则「这次」（allow_once）；拒绝侧不参与自动放行。 */
function pickAutoApproveOption(options: readonly AcpPermissionOption[]): AcpPermissionOption | undefined {
	return options.find((option) => option.kind === "allow_always") ?? options.find((option) => option.kind === "allow_once");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPermissionOption(value: unknown): value is AcpPermissionOption {
	return isRecord(value) && typeof value.optionId === "string" && value.optionId.length > 0 && typeof value.name === "string" && typeof value.kind === "string" && PERMISSION_KINDS.has(value.kind);
}

/** UI only exposes string labels; disambiguate them without substituting kind for the wire optionId. */
function permissionLabels(options: readonly AcpPermissionOption[]): Map<string, string> {
	const counts = new Map<string, number>();
	for (const option of options) counts.set(option.name, (counts.get(option.name) ?? 0) + 1);
	const labels = new Map<string, string>();
	for (const option of options) {
		const base = option.name || option.optionId;
		const candidate = (counts.get(option.name) ?? 0) > 1 ? `${base} (${option.optionId})` : base;
		let label = candidate;
		let suffix = 2;
		while (labels.has(label)) label = `${candidate} (${suffix++})`;
		labels.set(label, option.optionId);
	}
	return labels;
}

/** Session-local permission owner; every pending entry has one terminal response and one UI withdrawal. */
export class AcpPermissionRequests {
	private readonly pending = new Map<string, PendingPermission>();
	private nextRequestId = 0;
	private readonly elicitations: AcpElicitationRequests;

	constructor(
		private readonly conn: AcpSessionConnection,
		private readonly emit: (event: PermissionUiEvent) => void,
		private readonly timeoutMs = PERMISSION_TIMEOUT_MS,
		private readonly autoApprove?: AcpPermissionAutoApprove,
	) {
		this.elicitations = new AcpElicitationRequests(conn, emit, timeoutMs);
	}

	requestElicitation(params: unknown, rpcId: AcpRpcId, sessionId: string, cancelling: boolean): AcpElicitationResult | typeof ACP_DEFER_RESPONSE {
		return this.elicitations.request(params, rpcId, sessionId, cancelling);
	}

	/** Malformed/foreign requests are answered immediately; valid ones defer until selection, cancel or expiry. */
	request(params: unknown, rpcId: AcpRpcId, sessionId: string, cancelling: boolean): AcpPermissionResult | typeof ACP_DEFER_RESPONSE {
		if (cancelling || !isRecord(params) || params.sessionId !== sessionId || !isRecord(params.toolCall) || typeof params.toolCall.toolCallId !== "string" || !params.toolCall.toolCallId || !Array.isArray(params.options) || params.options.length === 0 || !params.options.every(isPermissionOption)) return CANCELLED;
		if (new Set(params.options.map((option) => option.optionId)).size !== params.options.length) return CANCELLED;
		const title = typeof params.toolCall.title === "string" && params.toolCall.title ? params.toolCall.title : params.toolCall.toolCallId;
		// 自动放行在「合法请求」之后、“弹卡”之前：没有 allow 类选项时不抢答，照旧回落人工审批。
		if (this.autoApprove?.shouldAutoApprove() === true) {
			const auto = pickAutoApproveOption(params.options);
			if (auto) {
				this.autoApprove.onAutoApproved({ title, optionId: auto.optionId, optionName: auto.name });
				return { outcome: { outcome: "selected", optionId: auto.optionId } };
			}
		}
		const requestId = `acp-ask-${++this.nextRequestId}`;
		const optionsByLabel = permissionLabels(params.options);
		const timer = setTimeout(() => this.finish(requestId, { outcome: "cancelled" }), this.timeoutMs);
		timer.unref?.();
		this.pending.set(requestId, { rpcId, optionsByLabel, timer });
		this.emit({ requestId, method: "select", title, options: [...optionsByLabel.keys()], allowOther: false });
		return ACP_DEFER_RESPONSE;
	}

	/** Map a UI label back to the original ACP optionId; unknown values fail closed. */
	respond(requestId: string, response: AgentUiResponse): boolean {
		const pending = this.pending.get(requestId);
		if (!pending) return this.elicitations.respond(requestId, response);
		const optionId = typeof response.value === "string" ? pending.optionsByLabel.get(response.value) : undefined;
		this.finish(requestId, !response.cancelled && optionId !== undefined ? { outcome: "selected", optionId } : { outcome: "cancelled" });
		return true;
	}

	/** Abort, stop and connection failure share the same idempotent cleanup path. */
	cancelAll(): void {
		for (const requestId of this.pending.keys()) this.finish(requestId, { outcome: "cancelled" });
		this.elicitations.cancelAll();
	}

	/** 回合 stall 看门狗用：审批挂起 = agent 合法等待用户输入，不算挂死。 */
	hasPending(): boolean {
		return this.pending.size > 0 || this.elicitations.hasPending();
	}

	/** A server-resolved request is no longer answerable; withdraw only its card and expiry. */
	withdraw(rpcId: AcpRpcId): void {
		for (const [requestId, pending] of this.pending) if (pending.rpcId === rpcId) this.finish(requestId, { outcome: "cancelled" }, false);
		this.elicitations.withdraw(rpcId);
	}

	private finish(requestId: string, outcome: AcpPermissionOutcome, respond = true): void {
		const pending = this.pending.get(requestId);
		if (!pending) return;
		this.pending.delete(requestId);
		clearTimeout(pending.timer);
		if (respond) this.conn.respond(pending.rpcId, { outcome });
		this.emit({ requestId, completed: true });
	}
}
