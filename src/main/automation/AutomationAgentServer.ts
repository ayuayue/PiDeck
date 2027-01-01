import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { getAppLogger } from "../logging/sharedLogger";

/**
 * 自动任务宿主回环端点（docs/host-boundaries.md 例外十一）：
 * 只绑 127.0.0.1，每 agent 一份随机 token。
 * 调用方身份与项目归属完全由 token → agentId 在服务端解析，不信请求体声称的身份。
 */

export type AutomationAgentBudgetInput = {
	timeout_minutes?: number | null;
	max_tokens?: number | null;
	max_cost_usd?: number | null;
};

export type AutomationAgentRequest =
	| ({
			op: "create";
			name: string;
			prompt: string;
			schedule_type: "cron" | "manual";
			cron?: string;
			enabled?: boolean;
			mode?: "normal" | "plan" | "goal";
			agent_id?: string;
			quiet_when_clean?: boolean;
			run_now?: boolean;
	  } & AutomationAgentBudgetInput)
	| { op: "list" }
	| ({
			op: "manage";
			action: "update" | "run_now" | "delete";
			task_id: string;
			name?: string;
			prompt?: string;
			schedule_type?: "cron" | "manual";
			cron?: string;
			enabled?: boolean;
			mode?: "normal" | "plan" | "goal";
			agent_id?: string;
			quiet_when_clean?: boolean;
	  } & AutomationAgentBudgetInput);

export type AutomationAgentResponse = { ok: true; data: unknown } | { ok: false; error: string };
export type AutomationAgentHandler = (agentId: string, request: AutomationAgentRequest) => Promise<AutomationAgentResponse>;

const MAX_BODY_BYTES = 128 * 1024;
const TOKEN_HEADER = "x-pideck-automation-token";

class BodyTooLargeError extends Error {
	constructor() {
		super("body-too-large");
	}
}

export class AutomationAgentServer {
	private server: Server | null = null;
	private startPromise: Promise<boolean> | null = null;
	private port = 0;
	/** token → agentId */
	private readonly agents = new Map<string, string>();

	constructor(private readonly handler: AutomationAgentHandler) {}

	get ready(): boolean {
		return this.server !== null;
	}

	async start(): Promise<boolean> {
		if (this.server) return true;
		if (this.startPromise) return this.startPromise;
		this.startPromise = this.startInternal().finally(() => {
			this.startPromise = null;
		});
		return this.startPromise;
	}

	private async startInternal(): Promise<boolean> {
		if (this.server) return true;
		try {
			const server = createServer((req, res) => {
				void this.handleRequest(req, res);
			});
			server.headersTimeout = 30_000;
			server.requestTimeout = 30_000;
			await new Promise<void>((resolve, reject) => {
				server.once("error", reject);
				server.listen(0, "127.0.0.1", () => {
					server.off("error", reject);
					resolve();
				});
			});
			const address = server.address();
			if (!address || typeof address === "string") {
				server.close();
				return false;
			}
			this.server = server;
			this.port = address.port;
			void getAppLogger()?.info("automation", "Automation agent endpoint listening", { port: this.port });
			return true;
		} catch (error) {
			void getAppLogger()?.warn("automation", "Automation agent endpoint failed to start; tools stay disabled", {
				error: error instanceof Error ? error.message : String(error),
			});
			return false;
		}
	}

	stop(): void {
		this.agents.clear();
		const server = this.server;
		this.server = null;
		this.port = 0;
		try {
			server?.close();
			server?.closeAllConnections?.();
		} catch {
			// 已关闭
		}
	}

	/** 端点未就绪返回 undefined：调用方不注入 env，扩展整体不注册工具。 */
	registerAgent(agentId: string): Record<string, string> | undefined {
		if (!this.server) return undefined;
		let token: string | undefined;
		for (const [existing, owner] of this.agents) if (owner === agentId) token = existing;
		token ??= randomUUID();
		this.agents.set(token, agentId);
		return {
			PIDECK_AUTOMATION_URL: `http://127.0.0.1:${this.port}/automation/${token}`,
			PIDECK_AUTOMATION_TOKEN: token,
		};
	}

	unregisterAgent(agentId: string): void {
		for (const [token, owner] of this.agents) if (owner === agentId) this.agents.delete(token);
	}

	private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
		try {
			if (req.method !== "POST") return this.respond(res, 405, { ok: false, error: "method-not-allowed" });
			if (req.headers.origin !== undefined) return this.respond(res, 403, { ok: false, error: "origin-forbidden" });
			const host = typeof req.headers.host === "string" ? req.headers.host.trim().toLowerCase() : "";
			if (host && host !== `127.0.0.1:${this.port}`) {
				return this.respond(res, 403, { ok: false, error: "host-forbidden" });
			}
			const match = (req.url ?? "").match(/^\/automation\/([^/?#]+)\/?$/);
			if (!match) return this.respond(res, 404, { ok: false, error: "not-found" });
			const token = match[1];
			const agentId = this.agents.get(token);
			if (!agentId) return this.respond(res, 403, { ok: false, error: "runtime-gone" });
			if (req.headers[TOKEN_HEADER] !== token) return this.respond(res, 403, { ok: false, error: "token-mismatch" });
			let parsed: unknown;
			try {
				parsed = JSON.parse(await readBody(req));
			} catch (err) {
				if (err instanceof BodyTooLargeError) {
					// Let HTTP close the connection after flushing the 413, rather than resetting the socket mid-response.
					res.setHeader("connection", "close");
					this.respond(res, 413, { ok: false, error: "body-too-large" });
					return;
				}
				return this.respond(res, 400, { ok: false, error: "invalid-json" });
			}
			const request = parseAutomationAgentRequest(parsed);
			if (!request) return this.respond(res, 400, { ok: false, error: "invalid-request" });
			const result = await this.handler(agentId, request);
			this.respond(res, 200, result);
		} catch (error) {
			void getAppLogger()?.warn("automation", "Automation agent request failed", {
				error: error instanceof Error ? error.message : String(error),
			});
			this.respond(res, 200, { ok: false, error: "operation-failed" });
		}
	}

	private respond(res: ServerResponse, status: number, body: AutomationAgentResponse): void {
		if (res.writableEnded || res.destroyed || res.headersSent) return;
		const payload = JSON.stringify(body);
		res.statusCode = status;
		res.setHeader("content-type", "application/json; charset=utf-8");
		res.setHeader("content-length", Buffer.byteLength(payload, "utf8"));
		res.end(payload);
	}
}

export function parseAutomationAgentRequest(raw: unknown): AutomationAgentRequest | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (r.op === "list") return { op: "list" };
	const budgetFields = parseBudgetFields(r);
	if (budgetFields === null) return null;
	if (r.op === "create") {
		if (typeof r.name !== "string" || !r.name.trim()) return null;
		if (typeof r.prompt !== "string" || !r.prompt.trim()) return null;
		if (r.schedule_type !== "cron" && r.schedule_type !== "manual") return null;
		if (r.cron !== undefined && typeof r.cron !== "string") return null;
		if (r.enabled !== undefined && typeof r.enabled !== "boolean") return null;
		if (r.mode !== undefined && r.mode !== "normal" && r.mode !== "plan" && r.mode !== "goal") return null;
		if (r.agent_id !== undefined && typeof r.agent_id !== "string") return null;
		if (r.quiet_when_clean !== undefined && typeof r.quiet_when_clean !== "boolean") return null;
		if (r.run_now !== undefined && typeof r.run_now !== "boolean") return null;
		return {
			op: "create",
			name: r.name,
			prompt: r.prompt,
			schedule_type: r.schedule_type,
			...(r.cron !== undefined ? { cron: r.cron } : {}),
			...(r.enabled !== undefined ? { enabled: r.enabled } : {}),
			...(r.mode !== undefined ? { mode: r.mode } : {}),
			...(r.agent_id !== undefined ? { agent_id: r.agent_id } : {}),
			...(r.quiet_when_clean !== undefined ? { quiet_when_clean: r.quiet_when_clean } : {}),
			...(r.run_now !== undefined ? { run_now: r.run_now } : {}),
			...budgetFields,
		};
	}
	if (r.op === "manage") {
		if (r.action !== "update" && r.action !== "run_now" && r.action !== "delete") return null;
		if (typeof r.task_id !== "string" || !r.task_id.trim()) return null;
		if (r.name !== undefined && typeof r.name !== "string") return null;
		if (r.prompt !== undefined && typeof r.prompt !== "string") return null;
		if (r.schedule_type !== undefined && r.schedule_type !== "cron" && r.schedule_type !== "manual") return null;
		if (r.cron !== undefined && typeof r.cron !== "string") return null;
		if (r.enabled !== undefined && typeof r.enabled !== "boolean") return null;
		if (r.mode !== undefined && r.mode !== "normal" && r.mode !== "plan" && r.mode !== "goal") return null;
		if (r.agent_id !== undefined && typeof r.agent_id !== "string") return null;
		if (r.quiet_when_clean !== undefined && typeof r.quiet_when_clean !== "boolean") return null;
		return {
			op: "manage",
			action: r.action,
			task_id: r.task_id.trim(),
			...(r.name !== undefined ? { name: r.name } : {}),
			...(r.prompt !== undefined ? { prompt: r.prompt } : {}),
			...(r.schedule_type !== undefined ? { schedule_type: r.schedule_type } : {}),
			...(r.cron !== undefined ? { cron: r.cron } : {}),
			...(r.enabled !== undefined ? { enabled: r.enabled } : {}),
			...(r.mode !== undefined ? { mode: r.mode } : {}),
			...(r.agent_id !== undefined ? { agent_id: r.agent_id } : {}),
			...(r.quiet_when_clean !== undefined ? { quiet_when_clean: r.quiet_when_clean } : {}),
			...budgetFields,
		};
	}
	return null;
}

/** 工具侧可选预算字段：不传/0/null = 不限；非有限数或负数视为非法请求。 */
function parseBudgetFields(r: Record<string, unknown>): AutomationAgentBudgetInput | null {
	const result: AutomationAgentBudgetInput = {};
	for (const key of ["timeout_minutes", "max_tokens", "max_cost_usd"] as const) {
		const value = r[key];
		if (value === undefined) continue;
		if (value === null || value === 0) {
			result[key] = null;
			continue;
		}
		if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
		result[key] = value;
	}
	return result;
}

function readBody(req: IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let total = 0;
		let settled = false;
		const finish = (fn: () => void) => {
			if (settled) return;
			settled = true;
			fn();
		};
		req.on("data", (chunk: Buffer) => {
			if (settled) return;
			total += chunk.length;
			if (total > MAX_BODY_BYTES) {
				req.pause();
				finish(() => reject(new BodyTooLargeError()));
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => finish(() => resolve(Buffer.concat(chunks).toString("utf8"))));
		req.on("aborted", () => finish(() => reject(new Error("request-aborted"))));
		req.on("close", () => {
			if (!req.complete) finish(() => reject(new Error("request-closed")));
		});
		req.on("error", (err) => finish(() => reject(err)));
	});
}
