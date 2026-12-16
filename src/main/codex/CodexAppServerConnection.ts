import { EventEmitter } from "node:events";
import { AcpConnection, AcpRpcError, AcpTimeoutError, type AcpRequestHandler, type AcpSessionConnection } from "../acp/AcpConnection";
import type { AcpRpcId, AcpSessionUpdate } from "../acp/acpProtocol";
import { CodexAppServerConfig, codexArray, codexRecord, codexString } from "./codexAppServerConfig";
import { CodexEventProjection } from "./CodexEventProjection";
import { CodexServerRequests } from "./CodexServerRequests";

type ActiveTurn = {
	id?: string;
	cancelled: boolean;
	interruptSent: boolean;
	queued: Array<{ method: string; params: Record<string, unknown> }>;
	lastError?: Error;
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
	timer?: NodeJS.Timeout;
	refreshAck?: () => void;
	deadlineError?: AcpTimeoutError;
	refresh: () => void;
};

/** Native Codex stdio protocol. Only the internal session port is shared with ACP. */
export class CodexAppServerConnection extends EventEmitter implements AcpSessionConnection {
	private readonly wire: AcpConnection;
	private readonly config = new CodexAppServerConfig();
	private readonly projection = new CodexEventProjection((update) => this.update(update));
	private readonly requests: CodexServerRequests;
	private threadId?: string;
	private active?: ActiveTurn;

	constructor(
		stdin: NodeJS.WritableStream,
		stdout: NodeJS.ReadableStream,
		private readonly options: { discoveryOnly?: boolean } = {},
	) {
		super();
		this.wire = new AcpConnection(stdin, stdout, { omitJsonRpcVersion: true });
		this.requests = new CodexServerRequests(this.wire, (params, allowUncorrelated) => {
			const turn = this.active;
			if (params.threadId !== this.threadId || !turn || turn.cancelled) return "reject";
			if (!turn.id) return "pending";
			return params.turnId === turn.id || (allowUncorrelated && params.turnId === null) ? "match" : "reject";
		});
		this.wire.on("notification", (message) => {
			const event = codexRecord(message);
			if (typeof event.method === "string") this.notification(event.method, codexRecord(event.params));
		});
		this.wire.on("log", (entry) => this.emit("log", entry));
		this.wire.on("protocol-error", (error) => this.emit("protocol-error", error));
		this.wire.on("closed", (error: Error | null) => {
			if (this.active) this.settle(this.active, error ?? new Error("Codex app-server connection closed"));
			this.requests.clear();
			this.emit("closed", error);
		});
	}

	handleRequest(method: string, handler: AcpRequestHandler): void {
		this.requests.handleRequest(method, handler);
	}
	handleRequestDisappear(method: string): void {
		this.requests.handleRequestDisappear(method);
	}
	respond(id: AcpRpcId, result: unknown): void {
		this.requests.respond(id, result);
	}
	respondError(id: AcpRpcId, code: number, message: string): void {
		this.requests.respondError(id, code, message);
	}
	close(error?: Error): void {
		this.wire.close(error);
	}
	finish(error?: Error): void {
		this.wire.finish(error);
	}
	isClosed(): boolean {
		return this.wire.isClosed();
	}

	async request(method: string, params: Record<string, unknown> = {}, timeoutMs = 60_000, onArm?: (refresh: () => void) => void): Promise<unknown> {
		if (method === "initialize") {
			await this.wire.request("initialize", { clientInfo: { name: "codex_cli_rs", title: "Codex CLI", version: "unknown" } }, timeoutMs);
			this.wire.notify("initialized");
			if (!this.options.discoveryOnly) {
				let cursor: string | undefined;
				const seen = new Set<string>();
				do {
					const result = codexRecord(await this.wire.request("model/list", { limit: 100, ...(cursor ? { cursor } : {}) }, timeoutMs));
					this.config.addModels(result.data);
					cursor = codexString(result.nextCursor);
					if (cursor && seen.has(cursor)) throw new Error("Codex model/list returned a repeated cursor");
					if (cursor) seen.add(cursor);
				} while (cursor);
			}
			return { protocolVersion: 1, agentInfo: { name: "Codex App Server" }, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} }, promptCapabilities: { image: true } } };
		}
		if (method === "session/list") {
			const cursor = codexString(params.cursor);
			// List active user threads only; discovery must not unarchive or load anything.
			const result = codexRecord(await this.wire.request("thread/list", { limit: 100, sortKey: "updated_at", archived: false, modelProviders: [], sourceKinds: ["cli", "vscode", "exec", "appServer"], ...(cursor ? { cursor } : {}) }, timeoutMs));
			if (!Array.isArray(result.data)) throw new Error("Invalid Codex thread/list page");
			return {
				sessions: result.data.flatMap((raw) => {
					const thread = codexRecord(raw);
					if (thread.ephemeral === true || typeof thread.id !== "string" || typeof thread.cwd !== "string") return [];
					return [{ sessionId: thread.id, cwd: thread.cwd, title: codexString(thread.name)?.trim() || codexString(thread.preview), createdAt: typeof thread.createdAt === "number" ? thread.createdAt * 1000 : undefined, updatedAt: typeof thread.updatedAt === "number" ? thread.updatedAt * 1000 : undefined }];
				}),
				nextCursor: result.nextCursor,
			};
		}
		if (method === "session/new" || method === "session/load") return this.openSession(params, method === "session/load", timeoutMs);
		if (method === "session/set_config_option") return this.config.set(params.configId, params.value);
		if (method === "session/prompt") return this.prompt(params, timeoutMs, onArm);
		throw new AcpRpcError(`Unsupported Codex session operation: ${method}`, -32601);
	}

	notify(method: string): void {
		if (method === "session/cancel" && this.active) {
			this.active.cancelled = true;
			this.interrupt(this.active);
		}
	}

	private async openSession(params: Record<string, unknown>, resume: boolean, timeoutMs: number): Promise<unknown> {
		const cwd = codexString(params.cwd);
		if (!cwd) throw new Error("Codex session requires a working directory");
		const id = codexString(params.sessionId);
		if (resume && !id) throw new Error("Codex resume requires a thread ID");
		const result = codexRecord(await this.wire.request(resume ? "thread/resume" : "thread/start", { cwd, ...(resume ? { threadId: id } : {}) }, timeoutMs));
		const thread = codexRecord(result.thread);
		const threadId = codexString(thread.id);
		if (!threadId) throw new Error("Codex app-server did not return a thread ID");
		this.threadId = threadId;
		this.config.setSession(result, cwd);
		this.projection.reset();
		if (resume) {
			let turns = codexArray(thread.turns);
			// Newer servers only hydrate the tail. Fetch the complete item stream instead of silently losing old messages.
			if (
				result.turnsBackwardsCursor ||
				result.itemsBackwardsCursor ||
				turns.some((turn) => {
					const view = codexRecord(turn).itemsView;
					return view !== undefined && view !== "full";
				})
			)
				turns = await this.history(threadId, timeoutMs);
			this.projection.replay(turns);
		}
		return { sessionId: threadId, configOptions: this.config.options(), ...(typeof thread.name === "string" ? { title: thread.name } : {}) };
	}

	private async history(threadId: string, timeoutMs: number): Promise<unknown[]> {
		const turns: Array<{ id: string; items: unknown[] }> = [];
		const byId = new Map<string, { id: string; items: unknown[] }>();
		const seen = new Set<string>();
		let cursor: string | undefined;
		do {
			const result = codexRecord(await this.wire.request("thread/items/list", { threadId, limit: 100, sortDirection: "asc", ...(cursor ? { cursor } : {}) }, timeoutMs));
			for (const raw of codexArray(result.data)) {
				const entry = codexRecord(raw);
				const id = codexString(entry.turnId);
				if (!id || !entry.item) continue;
				let turn = byId.get(id);
				if (!turn) {
					turn = { id, items: [] };
					byId.set(id, turn);
					turns.push(turn);
				}
				turn.items.push(entry.item);
			}
			cursor = codexString(result.nextCursor);
			if (cursor && seen.has(cursor)) throw new Error("Codex history returned a repeated cursor");
			if (cursor) seen.add(cursor);
		} while (cursor);
		return turns;
	}

	private prompt(params: Record<string, unknown>, timeoutMs: number, onArm?: (refresh: () => void) => void): Promise<unknown> {
		if (!this.threadId || params.sessionId !== this.threadId) return Promise.reject(new Error("Codex thread ID does not match this session"));
		if (this.active) return Promise.reject(new Error("Codex turn is already running"));
		const input = codexArray(params.prompt).flatMap((raw): Array<Record<string, unknown>> => {
			const block = codexRecord(raw);
			if (block.type === "text" && typeof block.text === "string") return [{ type: "text", text: block.text, text_elements: [] }];
			if (block.type === "image" && typeof block.data === "string" && block.data.length > 0 && typeof block.mimeType === "string") return [{ type: "image", url: `data:${block.mimeType};base64,${block.data}` }];
			throw new Error(`Unsupported Codex prompt content: ${String(block.type)}`);
		});
		this.projection.reset();
		return new Promise((resolve, reject) => {
			const turn: ActiveTurn = {
				cancelled: false,
				interruptSent: false,
				queued: [],
				resolve,
				reject,
				refresh: () => {
					if (this.active !== turn || turn.cancelled) return;
					if (turn.timer) clearTimeout(turn.timer);
					turn.refreshAck?.();
					turn.timer = setTimeout(() => {
						if (this.active !== turn || turn.cancelled) return;
						// interrupt 可能同步收到 completed，先固定失败原因，不能被当成用户停止。
						turn.deadlineError = new AcpTimeoutError("session/prompt", timeoutMs);
						this.emit("turn-deadline");
						turn.cancelled = true;
						this.interrupt(turn);
						this.failUnconfirmedTurn(turn, turn.deadlineError);
					}, timeoutMs);
				},
			};
			this.active = turn;
			turn.refresh();
			onArm?.(turn.refresh);
			void this.wire
				.request("turn/start", { threadId: this.threadId, input, ...this.config.turnOverrides() }, timeoutMs, (refresh) => {
					turn.refreshAck = refresh;
				})
				.then(
					(value) => {
						turn.refreshAck = undefined;
						turn.id = codexString(codexRecord(codexRecord(value).turn).id);
						if (!turn.id) {
							this.failUnconfirmedTurn(turn, new Error("Codex turn/start did not return a turn ID"));
							return;
						}
						if (turn.cancelled) this.interrupt(turn);
						if (this.active !== turn) return;
						this.turnProgress(turn);
						for (const event of turn.queued.splice(0)) this.turnNotification(turn, event.method, event.params);
						if (this.active === turn) this.requests.flushWaiting();
					},
					(error: unknown) => {
						const failure = error instanceof Error ? error : new Error(String(error));
						if (failure instanceof AcpTimeoutError && this.active === turn) {
							this.emit("turn-deadline");
							this.failUnconfirmedTurn(turn, failure);
						} else this.settle(turn, failure);
					},
				);
		});
	}

	private failUnconfirmedTurn(turn: ActiveTurn, error: Error): void {
		if (this.active !== turn) return;
		// The server may already be executing. Without its turn ID, only closing our owned process is safe.
		this.wire.close(error);
		this.emit("turn-uncertain");
	}

	private interrupt(turn: ActiveTurn): void {
		if (!turn.id || turn.interruptSent || this.wire.isClosed()) return;
		turn.interruptSent = true;
		void this.wire.request("turn/interrupt", { threadId: this.threadId, turnId: turn.id }, 10_000).catch((error: unknown) => this.emit("log", { direction: "error", data: error instanceof Error ? error.message : String(error) }));
	}

	private settle(turn: ActiveTurn, error?: Error, stopReason = "end_turn"): void {
		if (this.active !== turn) return;
		this.active = undefined;
		if (turn.timer) clearTimeout(turn.timer);
		turn.queued.length = 0;
		this.requests.cancelWaiting();
		const failure = turn.deadlineError ?? error;
		if (failure) turn.reject(failure);
		else turn.resolve({ stopReason });
	}

	private update(update: AcpSessionUpdate): void {
		if (this.threadId) this.emit("notification", { jsonrpc: "2.0", method: "session/update", params: { sessionId: this.threadId, update } });
	}

	private notification(method: string, params: Record<string, unknown>): void {
		if (!this.threadId || params.threadId !== this.threadId) return;
		if (method === "serverRequest/resolved") {
			if (this.requests.resolved(params.requestId)) this.emit("server-request-resolved", params.requestId);
			return;
		}
		if (method === "thread/name/updated" || (method === "thread/tokenUsage/updated" && (!this.active || !params.turnId))) {
			this.projection.notification(method, params);
			return;
		}
		const turn = this.active;
		if (!turn) return;
		if (!turn.id) {
			turn.queued.push({ method, params });
			return;
		}
		this.turnNotification(turn, method, params);
	}

	private turnProgress(turn: ActiveTurn, method?: string, item?: unknown): void {
		if (turn.cancelled) return;
		turn.refresh();
		this.emit("turn-progress", method, item);
	}

	private turnNotification(turn: ActiveTurn, method: string, params: Record<string, unknown>): void {
		const id = method === "turn/completed" || method === "turn/started" ? codexRecord(params.turn).id : params.turnId;
		if (id !== turn.id || this.active !== turn) return;
		// 线程元数据和传输保活即使带有 turnId，也不能让一轮停滞的请求无限续期。
		if (!method.startsWith("item/") && !method.startsWith("turn/") && !method.startsWith("hook/") && !["error", "thread/tokenUsage/updated", "rawResponseItem/completed", "rawResponse/completed", "thread/compacted", "model/rerouted"].includes(method)) return;
		this.turnProgress(turn, method, params.item);
		if (method === "turn/completed") {
			const completed = codexRecord(params.turn);
			if (completed.status === "failed") this.settle(turn, turn.lastError ?? codexTurnError(completed.error));
			else if (completed.status === "interrupted" && turn.lastError) this.settle(turn, turn.lastError);
			else this.settle(turn, undefined, completed.status === "interrupted" || turn.cancelled ? "cancelled" : "end_turn");
		} else if (method === "error" && params.willRetry === true) this.emit("turn-retrying", codexTurnError(params.error).message);
		else if (method === "error") turn.lastError = codexTurnError(params.error);
		else this.projection.notification(method, params);
	}
}

function codexTurnError(value: unknown): Error {
	const error = codexRecord(value);
	const message = codexString(error.message) ?? "Codex app-server error";
	const evidence = Object.fromEntries(["code", "message", "codexErrorInfo", "additionalDetails", "requestId", "httpStatus"].flatMap((key) => (error[key] === undefined ? [] : [[key, error[key]]])));
	return Object.assign(new Error(message), { debugDetails: JSON.stringify(evidence).slice(0, 1000) });
}
