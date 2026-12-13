import type { AcpSessionUpdate, AcpToolCallContent } from "../acp/acpProtocol";
import { codexArray, codexRecord, codexString } from "./codexAppServerConfig";

type EmitUpdate = (update: AcpSessionUpdate) => void;

/** Native items are normalized at the connection boundary; existing timeline/archive code stays shared. */
export class CodexEventProjection {
	private readonly text = new Map<string, string>();
	private readonly thoughtItems = new Set<string>();
	private readonly output = new Map<string, string>();

	constructor(private readonly emit: EmitUpdate) {}

	reset(): void {
		this.text.clear();
		this.thoughtItems.clear();
		this.output.clear();
	}

	private chunk(itemId: string, delta: string, thinking = false): void {
		if (!delta) return;
		if (thinking) this.thoughtItems.add(itemId);
		else this.text.set(itemId, (this.text.get(itemId) ?? "") + delta);
		this.emit({ sessionUpdate: thinking ? "agent_thought_chunk" : "agent_message_chunk", content: { type: "text", text: delta } });
	}

	item(value: unknown, completed: boolean, replay = false): void {
		const item = codexRecord(value);
		const id = codexString(item.id);
		if (!id) return;
		if (item.type === "agentMessage") {
			const full = codexString(item.text);
			if (!full) return;
			const previous = this.text.get(id) ?? "";
			// item/completed contains the complete text after all streamed deltas, not another message.
			if (full.startsWith(previous)) this.chunk(id, full.slice(previous.length));
			return;
		}
		if (item.type === "reasoning") {
			if (!this.thoughtItems.has(id)) {
				const summary = codexArray(item.summary).filter((part): part is string => typeof part === "string");
				const text = summary.length ? summary : codexArray(item.content).filter((part): part is string => typeof part === "string");
				this.chunk(id, text.join("\n"), true);
			}
			return;
		}
		if (item.type === "userMessage") {
			if (replay)
				for (const raw of codexArray(item.content)) {
					const content = codexRecord(raw);
					if (content.type === "text" && typeof content.text === "string") this.emit({ sessionUpdate: "user_message_chunk", content: { type: "text", text: content.text } });
					if (content.type === "image" && typeof content.url === "string") {
						const match = /^data:([^;,]+);base64,(.+)$/s.exec(content.url);
						if (match) this.emit({ sessionUpdate: "user_message_chunk", content: { type: "image", mimeType: match[1], data: match[2] } });
					}
				}
			return;
		}
		if (item.type === "plan" && typeof item.text === "string") {
			if (completed) this.chunk(id, item.text);
			return;
		}
		const failed = item.status === "failed" || item.status === "declined" || item.error != null || (typeof item.exitCode === "number" && item.exitCode !== 0);
		const status = completed ? (failed ? "failed" : "completed") : "in_progress";
		let title: string;
		let kind: string;
		let rawInput: unknown;
		let rawOutput: unknown;
		let text = "";
		let locations: Array<{ path: string }> | undefined;
		if (item.type === "commandExecution") {
			title = "bash";
			kind = "execute";
			rawInput = { command: item.command, cwd: item.cwd };
			text = typeof item.aggregatedOutput === "string" ? item.aggregatedOutput : (this.output.get(id) ?? "");
			rawOutput = { output: text, exitCode: item.exitCode };
		} else if (item.type === "fileChange") {
			title = "apply_patch";
			kind = "edit";
			const changes = codexArray(item.changes).map(codexRecord);
			locations = changes.flatMap((change) => (typeof change.path === "string" ? [{ path: change.path }] : []));
			text = changes.map((change) => `${codexString(change.path) ?? ""}\n${codexString(change.diff) ?? ""}`).join("\n");
			rawInput = { changes };
			rawOutput = text;
		} else if (item.type === "mcpToolCall" || item.type === "dynamicToolCall") {
			title = [codexString(item.server), codexString(item.tool)].filter(Boolean).join("/") || "tool";
			kind = "other";
			rawInput = item.arguments;
			rawOutput = item.error ?? item.result ?? item.contentItems;
			text = typeof rawOutput === "string" ? rawOutput : (JSON.stringify(rawOutput) ?? "");
		} else if (item.type === "webSearch") {
			title = "web_search";
			kind = "search";
			rawInput = { query: item.query };
			rawOutput = item.action;
		} else return;
		const content: AcpToolCallContent[] = text ? [{ type: "content", content: { type: "text", text } }] : [];
		this.emit({ sessionUpdate: completed ? "tool_call_update" : "tool_call", toolCallId: id, title, kind, status, rawInput, rawOutput, content, ...(locations ? { locations } : {}) });
	}

	notification(method: string, params: Record<string, unknown>): void {
		const id = codexString(params.itemId);
		if (method === "item/started" || method === "item/completed") this.item(params.item, method === "item/completed");
		else if (method === "item/agentMessage/delta" && id && typeof params.delta === "string") this.chunk(id, params.delta);
		else if ((method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/textDelta") && id && typeof params.delta === "string") this.chunk(id, params.delta, true);
		else if (method === "item/commandExecution/outputDelta" && id && typeof params.delta === "string") {
			const output = (this.output.get(id) ?? "") + params.delta;
			this.output.set(id, output);
			this.emit({ sessionUpdate: "tool_call_update", toolCallId: id, content: [{ type: "content", content: { type: "text", text: output } }] });
		} else if (method === "turn/plan/updated") {
			const entries = codexArray(params.plan).flatMap((raw) => {
				const entry = codexRecord(raw);
				if (typeof entry.step !== "string" || (entry.status !== "pending" && entry.status !== "inProgress" && entry.status !== "completed")) return [];
				const status: "pending" | "in_progress" | "completed" = entry.status === "inProgress" ? "in_progress" : entry.status;
				return [{ content: entry.step, status }];
			});
			this.emit({ sessionUpdate: "plan", entries });
		} else if (method === "thread/name/updated" && typeof params.threadName === "string") this.emit({ sessionUpdate: "session_info_update", title: params.threadName });
		else if (method === "thread/tokenUsage/updated") {
			const usage = codexRecord(params.tokenUsage);
			const total = codexRecord(usage.total);
			const last = codexRecord(usage.last);
			this.emit({ sessionUpdate: "usage_update", used: last.totalTokens, size: usage.modelContextWindow, inputTokens: total.inputTokens, outputTokens: total.outputTokens, cachedReadTokens: total.cachedInputTokens });
		}
	}

	replay(turns: unknown): void {
		for (const raw of codexArray(turns)) {
			this.reset();
			for (const item of codexArray(codexRecord(raw).items)) this.item(item, true, true);
		}
	}
}
