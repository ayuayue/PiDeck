import { randomUUID } from "node:crypto";
import type { CodexWaitNotice } from "../../shared/types/agent";
import type { AcpAgentRuntime } from "../acp/acpAgentRuntime";
import { codexRecord, codexString } from "./codexAppServerConfig";

export type CodexWaitFailure = {
	reason: "deadline" | "stall" | "disconnect";
	phase: CodexWaitNotice["phase"] | "approval";
	silentMs: number;
	budgetUsedMs: number;
	timeoutMs: number;
	rollingMs: number;
	elapsedMs: number;
	extensions: number;
	tools: number;
	subagents: number;
};

/** 只消费连接已按 threadId + turnId 验证的实时 item，不从历史投影或子线程流推断进度。 */
class CodexWork {
	readonly tools = new Set<string>();
	readonly children = new Set<string>();
	readonly calls = new Set<string>();

	update(method: string | undefined, raw: unknown): void {
		if (method !== "item/started" && method !== "item/completed") return;
		const item = codexRecord(raw);
		const id = codexString(item.id);
		if (item.type === "subAgentActivity") {
			const child = codexString(item.agentThreadId);
			if (!child) return;
			if (item.kind === "started" || item.kind === "interacted") this.children.add(child);
			else if (item.kind === "completed" || item.kind === "interrupted") this.children.delete(child);
		} else if (item.type === "collabAgentToolCall" && id) {
			if (method === "item/started") this.calls.add(id);
			else this.calls.delete(id);
			for (const [child, state] of Object.entries(codexRecord(item.agentsStates))) {
				const { status } = codexRecord(state);
				if (!child) continue;
				if (status === "pendingInit" || status === "running") this.children.add(child);
				else if (["completed", "interrupted", "errored", "shutdown", "notFound"].includes(String(status))) this.children.delete(child);
			}
		} else if (id && ["commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "webSearch", "imageGeneration", "sleep"].includes(String(item.type))) {
			if (method === "item/started") this.tools.add(id);
			else this.tools.delete(id);
		}
	}
}

/** 一个实例只属于一次派发。滚动截止仍由连接执行；这里负责提示、短静默及审批续时。 */
export class CodexTurnWait {
	notice?: CodexWaitNotice;
	private readonly work = new CodexWork();
	private readonly startedAt = Date.now();
	private budgetAt = this.startedAt;
	private lastProgressAt = this.startedAt;
	private extensions = 0;
	private acknowledged = false;
	private timer?: NodeJS.Timeout;
	private readonly connection;

	constructor(
		private readonly runtime: AcpAgentRuntime,
		private readonly rollingMs: number,
		private readonly stallMs: number | undefined,
		private readonly publish: () => void,
		private readonly stall: () => void,
	) {
		this.connection = runtime.conn;
	}

	private get active(): boolean {
		const rt = this.runtime;
		return rt.codexWait === this && rt.turnActive && !rt.cancelling && !rt.codexWaitFailure && rt.conn === this.connection && !!rt.conn && !rt.conn.isClosed();
	}

	private get phase(): CodexWaitFailure["phase"] {
		if (this.runtime.permissions.hasPending()) return "approval";
		if (!this.acknowledged) return "ack";
		if (this.work.children.size || this.work.calls.size) return "subagent";
		return this.work.tools.size ? "tool" : "model";
	}

	private get budget(): number {
		return this.phase === "model" || this.phase === "ack" ? Math.min(this.stallMs ?? this.rollingMs, this.rollingMs) : this.rollingMs;
	}

	/** 真实进度重置两只时钟；续等只移动预算起点。 */
	progress(method?: string, item?: unknown): void {
		if (!this.active) return;
		this.acknowledged = true;
		this.work.update(method, item);
		this.lastProgressAt = Date.now();
		this.restart(false);
	}

	approvalChanged(): void {
		if (this.active) this.restart(true);
	}

	private restart(refresh: boolean): void {
		this.budgetAt = Date.now();
		if (refresh) this.runtime.turnDeadlineRefresh?.();
		this.clear();
		this.schedule();
	}

	private later(ms: number): void {
		this.timer = setTimeout(() => this.schedule(), Math.max(1, Math.ceil(ms)));
		this.timer.unref?.();
	}

	/** 按实际截止点调度，避免固定轮询间隔跳过短预算的最后 10%。 */
	schedule(): void {
		if (!this.active) return;
		const phase = this.phase;
		if (phase === "approval") {
			this.budgetAt = Date.now();
			this.runtime.turnDeadlineRefresh?.();
			this.later(Math.min(5000, this.rollingMs / 3));
			return;
		}
		const budget = this.budget;
		const deadline = this.budgetAt + budget;
		const remaining = deadline - Date.now();
		if (remaining <= 0) {
			if (budget < this.rollingMs && this.budgetAt + this.rollingMs > Date.now()) {
				this.fail("stall");
				this.stall();
			}
			return;
		}
		if (remaining > budget / 2) return this.later(remaining - budget / 2);
		const finalWindow = Math.min(60_000, budget / 10);
		const actionable = remaining <= finalWindow;
		this.notice = { requestId: `codex-wait-${randomUUID()}`, phase, lastProgressAt: this.lastProgressAt, deadline, actionable };
		this.publish();
		if (!actionable) this.later(remaining - finalWindow);
		else if (budget < this.rollingMs) this.later(remaining);
	}

	respond(requestId: string, extend: boolean): boolean {
		const notice = this.notice;
		if (!this.active || !notice?.actionable || notice.requestId !== requestId || notice.phase !== this.phase || notice.deadline !== this.budgetAt + this.budget || Date.now() >= notice.deadline) return false;
		if (extend) {
			this.extensions++;
			this.restart(true);
		} else {
			this.notice = undefined;
			this.publish();
		}
		return true;
	}

	fail(reason: CodexWaitFailure["reason"]): void {
		if (this.runtime.codexWaitFailure || this.runtime.cancelling) return;
		const now = Date.now();
		this.runtime.codexWaitFailure = {
			reason,
			phase: this.phase,
			silentMs: now - this.lastProgressAt,
			budgetUsedMs: now - this.budgetAt,
			timeoutMs: this.budget,
			rollingMs: this.rollingMs,
			elapsedMs: now - this.startedAt,
			extensions: this.extensions,
			tools: this.work.tools.size + this.work.calls.size,
			subagents: this.work.children.size,
		};
		this.runtime.turnSawActivity = true;
		this.clear();
	}

	clear(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = undefined;
		if (!this.notice) return;
		this.notice = undefined;
		this.publish();
	}
}
