import type { TimelineAssistantPart } from "../../../../../shared/timelineNodeReads";
import type { ChatMessage } from "../../../../../shared/types";
import type { RenderMessage } from "../../app/AppUtils";
import { buildTurnDisplay } from "./buildTurnDisplay";
import { cleanAnswerText } from "./answerText.ts";
import { timelineProcessGroupRowId, timelineToolBodyRowId, timelineToolRowId, type TimelineToolCompanion } from "./timelineToolBranch";
import type { RowId, TimelineRowSlot, TimelineTreeSlots } from "./timelineVisibleRows";

type Run = Extract<RenderMessage, { kind: "agent-run" }>;
export type StoredHistoryRow =
	| { kind: "legacy"; item: RenderMessage }
	| { kind: "author"; run: Run }
	| { kind: "execution" | "thinking"; id: RowId; toolCount?: number }
	| { kind: "runtime-group"; count: number }
	| { kind: "runtime-tool" | "runtime-output"; message: ChatMessage }
	| { kind: "live-answer"; messageId: string }
	| { kind: "answer"; text: string; messageId: string; body?: readonly TimelineBodySegment[] };

export type TimelineBodySegment = { readonly kind: "inline"; readonly text: string } | { readonly kind: "indexed"; readonly entryId: string; readonly part: TimelineAssistantPart };

export function timelineBodySegments(messages: readonly ChatMessage[] | undefined, part: TimelineAssistantPart): readonly TimelineBodySegment[] | undefined {
	const marker = part === "text" ? "timelineDeferredText" : "timelineDeferredThinking";
	if (!messages || !messages.some((message) => message.meta?.[marker] === true)) return undefined;
	return messages.map((message) => {
		const entryId = message.meta?.entryId;
		if (typeof entryId === "string" && message.meta?.[marker] === true) return { kind: "indexed", entryId, part };
		return { kind: "inline", text: part === "text" ? message.text : (message.thinking ?? "") };
	});
}

interface HistoryProcessPosition {
	groupId: string;
	source: number;
	toolsBefore: number;
	hasTools: boolean;
}

interface SupplementalStep {
	id: string;
	position: HistoryProcessPosition;
	kind: "thinking" | "interim";
	text: string;
	messages: readonly ChatMessage[];
}

function positionOf(message: ChatMessage): HistoryProcessPosition | undefined {
	const groupId = message.meta?.historyGroupId;
	const order = message.meta?.historyOrder;
	if (typeof groupId !== "string" || !order || typeof order !== "object") return undefined;
	if (!("source" in order && "toolsBefore" in order && "hasTools" in order)) return undefined;
	const { source, toolsBefore, hasTools } = order;
	if (typeof source !== "number" || !Number.isSafeInteger(source) || typeof toolsBefore !== "number" || !Number.isSafeInteger(toolsBefore) || typeof hasTools !== "boolean") return undefined;
	return { groupId, source, toolsBefore, hasTools };
}

function hasInlineAttachments(message: ChatMessage) {
	return Boolean(message.images?.length || message.meta?.imageGen || message.meta?.videoGen);
}

function replyOwner(run: Run) {
	const first = run.items[0];
	return first && ("messages" in first ? first.messages[0] : first.message)?.meta;
}

/** Convert the supported, completed subset without changing the order in which
 * assistant steps and tool results appeared in the source. A reply with an
 * unsupported card still takes the complete legacy path. */
function readIndexedReply(run: Run, showThinking: boolean) {
	const owner = replyOwner(run);
	if (typeof owner?.historyReplyId !== "string" || !owner.historyReplyFinished) return undefined;
	const display = buildTurnDisplay(run, { showThinking, isComplete: true });
	const tools: ChatMessage[] = [];
	const answers: ChatMessage[] = [];
	const steps: SupplementalStep[] = [];
	for (const item of display) {
		if (item.kind === "final-answer") {
			if (hasInlineAttachments(item.message)) return undefined;
			answers.push(item.message);
		} else if (item.kind === "interim-answer") {
			const position = positionOf(item.message);
			if (!position || hasInlineAttachments(item.message)) return undefined;
			steps.push({ id: item.id, position, kind: "interim", text: item.message.text, messages: [item.message] });
		} else if (item.entry.kind === "tool-entry") {
			for (const message of item.entry.group.messages) {
				if (message.meta?.historyReplyId !== owner.historyReplyId || !positionOf(message) || hasInlineAttachments(message)) return undefined;
				tools.push(message);
			}
		} else if (item.entry.kind === "thinking-entry") {
			if (!showThinking) continue;
			const positions = item.entry.group.messages.map(positionOf);
			const position = positions[0];
			if (!position || positions.some((other) => !other || other.groupId !== position.groupId || other.toolsBefore !== position.toolsBefore)) return undefined;
			steps.push({ id: item.entry.id, position, kind: "thinking", text: item.entry.group.text, messages: item.entry.group.messages });
		} else {
			return undefined;
		}
	}
	return { replyId: owner.historyReplyId, hasTools: owner.historyReplyHasTools === true || tools.length > 0, tools, answers, steps };
}

type IndexedReply = NonNullable<ReturnType<typeof readIndexedReply>>;

export function projectStoredHistory(items: readonly RenderMessage[], showThinking: boolean, liveRunId?: string, liveTextActive = false) {
	const rows = new Map<RowId, StoredHistoryRow>();
	const children = new Map<RowId | null, TimelineRowSlot[]>();
	const parents = new Map<RowId, RowId | null>();
	const replies = new Map<RowId, string>();
	const companions = new Map<RowId, TimelineToolCompanion[]>();
	const byEntry = new Map<string, RowId>();
	const sourceByRow = new Map<RowId, string>();
	const entryByRow = new Map<RowId, string>();
	const indexed = new Map<Run, IndexedReply>();
	let liveExecution: RowId | undefined;
	let liveGroup: RowId | undefined;
	const hasTools = new Set<string>();
	const useLegacy = new Set<string>();

	for (const item of items) {
		if (item.kind !== "agent-run") continue;
		const plan = item.id === liveRunId ? undefined : readIndexedReply(item, showThinking);
		if (plan) {
			indexed.set(item, plan);
			if (plan.hasTools) hasTools.add(plan.replyId);
		} else {
			const id = replyOwner(item)?.historyReplyId;
			if (typeof id === "string") useLegacy.add(id);
		}
	}
	const indexMessage = (message: ChatMessage, row: RowId) => {
		if (!entryByRow.has(row) && typeof message.meta?.entryId === "string") entryByRow.set(row, message.meta.entryId);
		if (!sourceByRow.has(row)) {
			const replyId = message.meta?.historyReplyId;
			sourceByRow.set(row, typeof replyId === "string" && row.startsWith('["legacy",') ? "history-reply:" + replyId : message.id);
		}
		byEntry.set(message.id, row);
		if (typeof message.meta?.entryId === "string") byEntry.set(message.meta.entryId, row);
	};
	const add = (id: RowId, parent: RowId | null, content: StoredHistoryRow, options?: { order: number; beforeTool?: number }) => {
		if (rows.has(id)) return;
		rows.set(id, content);
		parents.set(id, parent);
		const siblings = children.get(parent) ?? [];
		const slot: TimelineRowSlot = {
			id,
			parentId: parent,
			order: options?.order ?? siblings.length,
			kind: content.kind === "answer" ? "body" : "header",
			expandable: content.kind === "execution" || content.kind === "thinking" || content.kind === "runtime-tool" || content.kind === "runtime-group",
		};
		if (parent !== null && options?.beforeTool !== undefined) {
			const group = companions.get(parent) ?? [];
			group.push({ beforeTool: options.beforeTool, row: slot });
			companions.set(parent, group);
		} else {
			siblings.push(slot);
			children.set(parent, siblings);
		}
	};

	// The runtime already owns these messages. Do not issue disk reads or put a
	// second scroll area around the process when its file is still being written.
	const addRuntime = (run: Run) => {
		const live = run.id === liveRunId;
		const display = buildTurnDisplay(run, { showThinking, isComplete: !live });
		if (!display.some((step) => step.kind === "process-entry" && step.entry.kind === "tool-entry")) return false;
		for (const step of display) {
			if (step.kind !== "process-entry") {
				if (hasInlineAttachments(step.message)) return false;
			} else if (step.entry.kind !== "tool-entry" && step.entry.kind !== "thinking-entry") return false;
			else if (step.entry.group.messages.some(hasInlineAttachments)) return false;
		}
		const owner = replyOwner(run);
		const reply = typeof owner?.historyReplyId === "string" ? owner.historyReplyId : run.id;
		const execution = JSON.stringify(["execution", reply]);
		if (live) liveExecution = execution;
		// A tool event can follow the assistant skeleton. The session's text
		// channel, not the last display item's kind, owns the live mount.
		const streaming = live && liveTextActive;
		const mount = streaming ? display.findLast((step) => step.kind === "interim-answer" && (step.message.stopReason === "pending" || !step.message.text.trim())) : undefined;
		const loaded = new Set<string>();
		for (const step of display) {
			if (step.kind === "process-entry" && step.entry.kind === "tool-entry") {
				for (const message of step.entry.group.messages) loaded.add(message.id);
			}
		}
		const total = typeof owner?.historyReplyToolCount === "number" ? Math.max(loaded.size, owner.historyReplyToolCount) : loaded.size;
		const author = JSON.stringify(["author", reply]);
		add(author, null, { kind: "author", run });
		add(execution, null, { kind: "execution", id: execution, toolCount: total });
		for (const step of display) {
			if (step.kind !== "process-entry") {
				const message = step.message;
				const id = JSON.stringify(["answer", message.id]);
				if (step === mount) continue;
				// 空骨架在流开始前只定位到执行标题；一旦正文通道激活，交给上面的 mount。
				if (message.meta?.timelineDeferredText !== true && !cleanAnswerText(message.text)) {
					indexMessage(message, execution);
					continue;
				}
				add(id, step.kind === "final-answer" ? null : execution, { kind: "answer", messageId: message.id, text: message.text, body: timelineBodySegments([message], "text") });
				indexMessage(message, id);
			} else if (step.entry.kind === "tool-entry") {
				const first = step.entry.group.messages[0];
				if (!first) continue;
				const groupId = typeof first.meta?.historyGroupId === "string" ? first.meta.historyGroupId : step.entry.id;
				const group = timelineProcessGroupRowId(groupId);
				if (live) liveGroup = group;
				add(group, execution, { kind: "runtime-group", count: step.entry.group.messages.length });
				sourceByRow.set(group, first.id);
				for (const message of step.entry.group.messages) {
					const entry = typeof message.meta?.entryId === "string" ? message.meta.entryId : message.id;
					const heading = timelineToolRowId(entry);
					const body = timelineToolBodyRowId(entry);
					add(heading, group, { kind: "runtime-tool", message });
					add(body, heading, { kind: "runtime-output", message });
					indexMessage(message, heading);
					sourceByRow.set(body, message.id);
					if (!sourceByRow.has(execution)) {
						sourceByRow.set(execution, message.id);
						sourceByRow.set(author, message.id);
					}
				}
			} else if (step.entry.kind === "thinking-entry") {
				const id = JSON.stringify(["stored-step", "thinking", step.entry.id]);
				add(id, execution, { kind: "thinking", id });
				add(JSON.stringify(["stored-step-body", step.entry.id]), id, { kind: "answer", text: step.entry.group.text, messageId: step.entry.id, body: timelineBodySegments(step.entry.group.messages, "thinking") });
			}
		}
		if (streaming) {
			const message = mount?.kind === "interim-answer" ? mount.message : undefined;
			const id = message ? JSON.stringify(["answer", message.id]) : JSON.stringify(["live", run.id]);
			add(id, null, { kind: "live-answer", messageId: message?.id ?? run.id });
			if (message) indexMessage(message, id);
		}
		return true;
	};

	for (const item of items) {
		const plan = item.kind === "agent-run" ? indexed.get(item) : undefined;
		if (item.kind !== "agent-run" || !plan || useLegacy.has(plan.replyId) || !hasTools.has(plan.replyId)) {
			if (item.kind === "agent-run" && !plan && addRuntime(item)) continue;
			const legacy = JSON.stringify(["legacy", item.kind === "message" ? item.message.id : item.id]);
			add(legacy, null, { kind: "legacy", item });
			if (item.kind === "message") indexMessage(item.message, legacy);
			else if (item.kind === "agent-run") {
				for (const child of item.items) for (const message of "messages" in child ? child.messages : [child.message]) indexMessage(message, legacy);
			}
			continue;
		}

		const execution = JSON.stringify(["execution", plan.replyId]);
		add(JSON.stringify(["author", plan.replyId]), null, { kind: "author", run: item });
		const toolCount = replyOwner(item)?.historyReplyToolCount;
		add(execution, null, { kind: "execution", id: execution, toolCount: typeof toolCount === "number" ? toolCount : undefined });
		replies.set(execution, plan.replyId);
		const replyPin = "history-reply:" + plan.replyId;
		sourceByRow.set(execution, replyPin);
		sourceByRow.set(JSON.stringify(["author", plan.replyId]), replyPin);
		for (const message of plan.tools) {
			indexMessage(message, execution);
			if (typeof message.meta?.entryId === "string") {
				sourceByRow.set(timelineToolRowId(message.meta.entryId), message.id);
				sourceByRow.set(timelineToolBodyRowId(message.meta.entryId), message.id);
				entryByRow.set(timelineToolRowId(message.meta.entryId), message.meta.entryId);
				entryByRow.set(timelineToolBodyRowId(message.meta.entryId), message.meta.entryId);
				const heading = JSON.stringify(["author", plan.replyId]);
				if (!entryByRow.has(heading)) entryByRow.set(heading, message.meta.entryId);
			}
		}
		for (const step of plan.steps) {
			const { groupId, source, toolsBefore, hasTools: inGroup } = step.position;
			const parent = inGroup ? timelineProcessGroupRowId(groupId) : execution;
			const order = { order: source, ...(inGroup ? { beforeTool: toolsBefore } : {}) };
			const id = JSON.stringify(["stored-step", step.kind, step.id]);
			const body = { kind: "answer" as const, text: step.text, messageId: step.id, body: timelineBodySegments(step.messages, step.kind === "thinking" ? "thinking" : "text") };
			if (step.kind === "thinking") {
				add(id, parent, { kind: "thinking", id }, order);
				add(JSON.stringify(["stored-step-body", step.id]), id, body);
			} else {
				add(id, parent, body, order);
			}
			for (const message of step.messages) indexMessage(message, execution);
			const stepHead = step.messages[0];
			if (stepHead) {
				sourceByRow.set(id, stepHead.id);
				const bodyId = JSON.stringify(["stored-step-body", step.id]);
				if (typeof stepHead.meta?.entryId === "string") entryByRow.set(id, stepHead.meta.entryId);
				if (step.kind === "thinking") {
					sourceByRow.set(bodyId, stepHead.id);
					const entryId = entryByRow.get(id);
					if (entryId) entryByRow.set(bodyId, entryId);
				}
			}
		}
		for (const message of plan.answers) {
			const id = JSON.stringify(["answer", message.id]);
			add(id, null, { kind: "answer", text: message.text, messageId: message.id, body: timelineBodySegments([message], "text") });
			indexMessage(message, id);
		}
	}
	const tree: TimelineTreeSlots & { parentOf: (id: RowId) => RowId | null | undefined } = {
		children: (id) => children.get(id) ?? [],
		parentOf: (id) => parents.get(id),
	};
	return { tree, liveExecution, liveGroup, material: rows, replies, companions, byEntry, sourceByRow, entryByRow };
}

type Projection = ReturnType<typeof projectStoredHistory>;

/** 只读叠加两段，不复制已结束回合的工具映射，也不串联历次流式快照。 */
function overlay<T>(prefix: ReadonlyMap<string, T>, tail: ReadonlyMap<string, T>) {
	return {
		get: (id: string) => tail.get(id) ?? prefix.get(id),
		has: (id: string) => tail.has(id) || prefix.has(id),
	};
}

/** 每个视口只保留一份固定前缀。跨页拆分同一回复时必须联合判定分组，不能分段投影。 */
export function createHistoryProjector() {
	let base: { items: readonly RenderMessage[]; showThinking: boolean; projection: Projection } | undefined;
	return (items: readonly RenderMessage[], showThinking: boolean, liveRunId?: string, liveTextActive = false) => {
		const last = items.at(-1);
		if (items.length < 2 || last?.kind !== "agent-run" || last.id !== liveRunId) {
			base = undefined;
			return projectStoredHistory(items, showThinking, liveRunId, liveTextActive);
		}
		const reply = replyOwner(last)?.historyReplyId ?? last.id;
		const split = items.length - 1;
		if (!base || base.showThinking !== showThinking || base.items.length !== split || !base.items.every((item, i) => item === items[i])) {
			const prefix = items.slice(0, split);
			base = { items: prefix, showThinking, projection: projectStoredHistory(prefix, showThinking) };
		}
		const head = base.projection;
		if (head.material.has(JSON.stringify(["execution", reply])) || base.items.some((item) => item.kind === "agent-run" && (item.id === liveRunId || replyOwner(item)?.historyReplyId === reply))) return projectStoredHistory(items, showThinking, liveRunId, liveTextActive);
		const tail = projectStoredHistory([last], showThinking, liveRunId, liveTextActive);
		// 重复的行身份（例如分页边界重叠）沿用完整投影的去重规则。
		for (const id of tail.material.keys()) if (head.material.has(id)) return projectStoredHistory(items, showThinking, liveRunId, liveTextActive);
		const roots = head.tree.children(null);
		const combined = [...roots, ...tail.tree.children(null).map((slot, i) => ({ ...slot, order: roots.length + i }))];
		return {
			tree: {
				children: (id: RowId | null) => (id === null ? combined : tail.material.has(id) ? tail.tree.children(id) : head.tree.children(id)),
				parentOf: (id: RowId) => (tail.material.has(id) ? tail.tree.parentOf(id) : head.tree.parentOf(id)),
			},
			material: overlay(head.material, tail.material),
			byEntry: overlay(head.byEntry, tail.byEntry),
			sourceByRow: overlay(head.sourceByRow, tail.sourceByRow),
			entryByRow: overlay(head.entryByRow, tail.entryByRow),
			replies: head.replies,
			companions: head.companions,
			liveExecution: tail.liveExecution,
			liveGroup: tail.liveGroup,
		};
	};
}

/** Translate painted row IDs into retention pins without making disk cursors
 * depend on collapse state. A mounted placeholder represents its source group. */
export function visibleHistoryPins(rowIds: readonly RowId[], sourceByRow: Pick<ReadonlyMap<RowId, string>, "get">): readonly string[] {
	const pins = new Set<string>();
	for (const id of rowIds) {
		let source = sourceByRow.get(id);
		if (!source && id.startsWith("process-group:")) source = id.slice("process-group:".length);
		if (!source && id.startsWith("tool-gap:")) {
			try {
				const range: unknown = JSON.parse(id.slice("tool-gap:".length));
				if (Array.isArray(range) && typeof range[0] === "string") source = range[0];
			} catch {
				// An unknown placeholder has no retention identity.
			}
		}
		if (!source && id.endsWith("/groups-loading")) source = sourceByRow.get(id.slice(0, -"/groups-loading".length));
		if (source) pins.add(source);
	}
	return [...pins];
}
