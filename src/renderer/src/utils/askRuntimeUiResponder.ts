import type { AgentUiRequest, AgentUiResponse, SessionUiResponseInput } from "../../../shared/types";

/**
 * 提问卡应答器：把一次「用户点了某个答案」转成一次受校验的 IPC。
 *
 * 从 SessionRuntimeUiOverlay 就地迁出（该文件已过 600 行硬线，见 docs/mega-file-split-plan.md）：
 * 这段是纯协议逻辑，与卡片渲染无关，独立后改应答/续期不必碰布局代码。
 */

export type RuntimeUiBinding = {
	sessionId: string;
	agentId: string;
	runtimeGeneration: number;
};

type ResponseClaim = (input: SessionUiResponseInput & { request: AgentUiRequest }) => boolean;
type ResponseRollback = (input: SessionUiResponseInput & { request: AgentUiRequest }) => boolean;

export type SessionRuntimeUiResponder = {
	respond: (request: AgentUiRequest, response: AgentUiResponse) => Promise<boolean>;
	/** 续期兜底超时（fire-and-forget）：见 askTimeoutTouch.ts。 */
	touch: (request: AgentUiRequest) => void;
};

export function createSessionRuntimeUiResponder(input: {
	binding: RuntimeUiBinding;
	readBinding: () => RuntimeUiBinding | undefined;
	claim: ResponseClaim;
	rollback: ResponseRollback;
	send: (input: SessionUiResponseInput) => Promise<void>;
	/** 续期通道：只重置主进程兜底超时，不结算请求。 */
	touch: (input: Omit<SessionUiResponseInput, "response">) => Promise<boolean>;
	onError?: (error: unknown) => void;
	/** 应答成功（host 已收到）后的旁路回调：DSH 回显等，不参与应答流程 */
	onAccepted?: (request: AgentUiRequest, response: AgentUiResponse) => void;
}): SessionRuntimeUiResponder {
	return {
		respond: async (request, response) => {
			const start = input.readBinding();
			if (!start || !sameBinding(start, input.binding) || request.agentId !== start.agentId) return false;
			const envelope = { ...input.binding, requestId: request.requestId, response };
			if (!input.claim({ ...envelope, request })) return false;
			// Re-read immediately before IPC: a detach/rebind between render and click must win.
			const latest = input.readBinding();
			if (!latest || !sameBinding(latest, input.binding)) {
				input.rollback({ ...envelope, request });
				return false;
			}
			try {
				await input.send(envelope);
				input.onAccepted?.(request, response);
				return true;
			} catch (error) {
				input.rollback({ ...envelope, request });
				input.onError?.(error);
				return false;
			}
		},
		touch: (request) => {
			// 与 respond 同源校验：绑定读不到 / 已换代时不再续期，避免给旧 runtime 续命。
			const latest = input.readBinding();
			if (!latest || !sameBinding(latest, input.binding) || request.agentId !== latest.agentId) return;
			// 续期失败（请求已作答/已取消）无需任何反馈：正常竞态，不打扰用户。
			void input.touch({ ...input.binding, requestId: request.requestId }).catch(() => undefined);
		},
	};
}

export function sameBinding(left: RuntimeUiBinding, right: RuntimeUiBinding) {
	return left.sessionId === right.sessionId && left.agentId === right.agentId && left.runtimeGeneration === right.runtimeGeneration;
}
