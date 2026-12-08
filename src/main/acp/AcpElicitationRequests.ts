/** Session-scoped ACP forms own their deferred RPC, question card and expiry as one unit. */
import { randomUUID } from "node:crypto";
import type { AgentUiBatchQuestion, AgentUiResponse } from "../../shared/types/agent";
import type { AcpElicitationResult, AcpRpcId } from "./acpProtocol";
import { ACP_DEFER_RESPONSE, type AcpSessionConnection } from "./AcpConnection";
import { type AcpElicitationForm, compileAcpElicitationForm, elicitationFormResponse, isElicitationRecord } from "./acpElicitationForm";

export type AcpElicitationUiEvent = { requestId: string } & ({ method: "batch_ask"; title: string; batchQuestions: AgentUiBatchQuestion[]; batchReview: true } | { method: "confirm"; title: string } | { completed: true });
type PendingForm = { rpcId: AcpRpcId; form: AcpElicitationForm; timer: NodeJS.Timeout };

export class AcpElicitationRequests {
	private readonly pending = new Map<string, PendingForm>();

	constructor(
		private readonly conn: AcpSessionConnection,
		private readonly emit: (event: AcpElicitationUiEvent) => void,
		private readonly timeoutMs: number,
	) {}

	request(params: unknown, rpcId: AcpRpcId, sessionId: string, cancelling: boolean): AcpElicitationResult | typeof ACP_DEFER_RESPONSE {
		// Request-scoped/auth elicitation has no matching session card; never route it into another session.
		if (cancelling || !isElicitationRecord(params) || params.sessionId !== sessionId) return { action: "cancel" };
		const form = compileAcpElicitationForm(params);
		const requestId = `acp-form-${randomUUID()}`;
		const timer = setTimeout(() => this.finish(requestId, { action: "cancel" }), this.timeoutMs);
		timer.unref?.();
		this.pending.set(requestId, { rpcId, form, timer });
		this.emit(form.fields.length ? { requestId, method: "batch_ask", title: form.title, batchQuestions: form.fields.map((field) => field.question), batchReview: true } : { requestId, method: "confirm", title: form.title });
		return ACP_DEFER_RESPONSE;
	}

	respond(requestId: string, response: AgentUiResponse): boolean {
		const pending = this.pending.get(requestId);
		if (!pending) return false;
		this.finish(requestId, elicitationFormResponse(pending.form, response));
		return true;
	}

	cancelAll(): void {
		for (const requestId of this.pending.keys()) this.finish(requestId, { action: "cancel" });
	}

	hasPending(): boolean {
		return this.pending.size > 0;
	}

	withdraw(rpcId: AcpRpcId): void {
		for (const [requestId, pending] of this.pending) if (pending.rpcId === rpcId) this.finish(requestId, { action: "cancel" }, false);
	}

	private finish(requestId: string, result: AcpElicitationResult, respond = true): void {
		const pending = this.pending.get(requestId);
		if (!pending) return;
		this.pending.delete(requestId);
		clearTimeout(pending.timer);
		if (respond) this.conn.respond(pending.rpcId, result);
		this.emit({ requestId, completed: true });
	}
}
