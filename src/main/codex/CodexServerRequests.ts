import { ACP_DEFER_RESPONSE, AcpRpcError, type AcpConnection, type AcpRequestHandler } from "../acp/AcpConnection";
import type { AcpRpcId } from "../acp/acpProtocol";
import { codexRecord, codexString } from "./codexAppServerConfig";

type ConvertResponse = (value: unknown) => unknown;
export type CodexRequestScope = "match" | "pending" | "reject";
type WaitingRequest = { run: () => void; cancel: (silent?: boolean) => void };

function approvalResult(value: unknown): { decision: string } {
	const outcome = codexRecord(codexRecord(value).outcome);
	const decision = outcome.outcome === "selected" && ["accept", "acceptForSession", "decline", "cancel"].includes(String(outcome.optionId)) ? String(outcome.optionId) : "cancel";
	return { decision };
}

/** Reverse requests keep their native IDs; no approval is granted unless the existing policy/UI selects it. */
export class CodexServerRequests {
	private readonly handlers = new Map<string, AcpRequestHandler>();
	private readonly pending = new Map<AcpRpcId, ConvertResponse>();
	private readonly waiting = new Map<AcpRpcId, WaitingRequest>();

	constructor(
		private readonly wire: AcpConnection,
		private readonly scope: (params: Record<string, unknown>, allowUncorrelated: boolean) => CodexRequestScope,
	) {
		for (const kind of ["commandExecution", "fileChange"])
			wire.handleRequest(`item/${kind}/requestApproval`, (raw, id) => {
				const params = codexRecord(raw);
				const itemId = codexString(params.itemId);
				if (!itemId) return { decision: "cancel" };
				return this.dispatch(
					"session/request_permission",
					id,
					{
						sessionId: params.threadId,
						toolCall: { toolCallId: itemId, title: codexString(params.command) ?? codexString(params.reason) ?? kind, kind: kind === "commandExecution" ? "execute" : "edit", rawInput: { command: params.command, cwd: params.cwd, reason: params.reason } },
						options: [
							{ optionId: "accept", name: "Allow once", kind: "allow_once" },
							{ optionId: "acceptForSession", name: "Allow for session", kind: "allow_always" },
							{ optionId: "decline", name: "Decline", kind: "reject_once" },
							{ optionId: "cancel", name: "Cancel turn", kind: "reject_always" },
						],
					},
					approvalResult,
					() => this.scope(params, false),
				);
			});
		wire.handleRequest("mcpServer/elicitation/request", (raw, id) => {
			const params = codexRecord(raw);
			if (params.mode !== "form") return { action: "cancel" };
			return this.dispatch(
				"elicitation/create",
				id,
				{ ...params, sessionId: params.threadId },
				(value) => value ?? { action: "cancel" },
				() => this.scope(params, true),
			);
		});
	}

	handleRequest(method: string, handler: AcpRequestHandler): void {
		this.handlers.set(method, handler);
	}
	handleRequestDisappear(method: string): void {
		this.handlers.delete(method);
	}

	private async dispatch(method: string, id: AcpRpcId, params: Record<string, unknown>, convert: ConvertResponse, scope: () => CodexRequestScope): Promise<unknown> {
		const match = scope();
		if (match === "reject") return convert(undefined);
		// No approval UI or auto-approval policy runs before turn/start identifies the current turn.
		if (match === "pending")
			return new Promise((resolve) =>
				this.waiting.set(id, {
					run: () => {
						this.waiting.delete(id);
						resolve(this.dispatch(method, id, params, convert, scope));
					},
					cancel: (silent = false) => {
						this.waiting.delete(id);
						resolve(silent ? ACP_DEFER_RESPONSE : convert(undefined));
					},
				}),
			);
		const handler = this.handlers.get(method);
		if (!handler) return convert(undefined);
		const convertCurrent: ConvertResponse = (value) => convert(scope() === "match" ? value : undefined);
		this.pending.set(id, convertCurrent);
		try {
			const result = await handler(params, id);
			if (!this.pending.has(id) || result === ACP_DEFER_RESPONSE) return ACP_DEFER_RESPONSE;
			this.pending.delete(id);
			return convertCurrent(result);
		} catch (error) {
			this.pending.delete(id);
			throw error instanceof Error ? error : new AcpRpcError("Codex approval handler failed", -32603);
		}
	}

	respond(id: AcpRpcId, result: unknown): void {
		const convert = this.pending.get(id);
		if (!convert) return;
		this.pending.delete(id);
		this.wire.respond(id, convert(result));
	}
	respondError(id: AcpRpcId, code: number, message: string): void {
		if (!this.pending.delete(id)) return;
		this.wire.respondError(id, code, message);
	}
	flushWaiting(): void {
		for (const request of this.waiting.values()) request.run();
	}
	cancelWaiting(): void {
		for (const request of this.waiting.values()) request.cancel();
	}
	resolved(id: unknown): boolean {
		if (typeof id !== "string" && typeof id !== "number") return false;
		const waiting = this.waiting.get(id);
		waiting?.cancel(true);
		return this.pending.delete(id) || waiting !== undefined;
	}
	clear(): void {
		for (const request of this.waiting.values()) request.cancel(true);
		this.pending.clear();
	}
}
