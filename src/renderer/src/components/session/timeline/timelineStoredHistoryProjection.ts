import { groupHeaderActivity } from "../../../../../shared/toolActivityCategory";
import { getToolName } from "../TimelineFormat";
import type { TimelineAssistantPart } from "../../../../../shared/timelineNodeReads";
import type { ChatMessage } from "../../../../../shared/types";
import type { RenderMessage } from "../../app/AppUtils";
import { groupTurnProcess, lastProcessGroup, lastRunningTool, type TurnProcessNode, type TurnStandaloneEntry } from "./groupTurnProcess";
import type { TurnDisplayItem, TurnProcessEntry } from "./types";
import { buildProcessSummary, type ProcessSummary } from "./segmentSummary";
import { buildTurnDisplay, hasFoldableContent, shouldShowReplyLoading } from "./buildTurnDisplay";
import { cleanAnswerText } from "./answerText.ts";
import { timelineProcessGroupRowId, timelineToolRowId, type TimelineToolCompanion } from "./timelineToolBranch";
import type { RowId, TimelineRowSlot, TimelineTreeSlots } from "./timelineVisibleRows";

type Run = Extract<RenderMessage, { kind: "agent-run" }>;
export type StoredHistoryRow =
	| { kind: "message"; item: Extract<RenderMessage, { kind: "message" }> }
	| { kind: "author"; run: Run; foldable: boolean; loading?: boolean }
	| { kind: "diagnostic"; entry: TurnStandaloneEntry }
	| { kind: "extension"; messages: readonly ChatMessage[] }
	| { kind: "execution"; id: RowId; runId: string; summary: ProcessSummary }
	| { kind: "thinking"; text: string; body?: readonly TimelineBodySegment[]; messageId: string; startedAt?: number; endedAt?: number }
	| { kind: "runtime-group"; running: boolean; group: Extract<TurnProcessNode, { kind: "group" }> }
	| { kind: "runtime-tool"; message: ChatMessage; stopped: boolean }
	| { kind: "runtime-thinking"; group: Extract<TurnProcessEntry, { kind: "thinking-entry" }>["group"]; stopped: boolean }
	| { kind: "live-answer"; messageId: string; execution: RowId; run: Run }
	| { kind: "outcome"; execution: RowId; run: Run }
	| { kind: "answer"; outcome?: { run: Run; execution: RowId }; text: string; messageId: string; body?: readonly TimelineBodySegment[]; process?: boolean; streaming?: boolean };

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
	startedAt?: number;
	endedAt?: number;
}

export function positionOf(message: ChatMessage): HistoryProcessPosition | undefined {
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

/** Indexed facts can supply the structural child pages for completed turns.
 * Other facts are projected as message-backed rows in the same viewport. */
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
			const { messages, text, startedAt, endedAt } = item.entry.group;
			const positions = messages.map(positionOf);
			const position = positions[0];
			if (!position || positions.some((other) => !other || other.groupId !== position.groupId || other.toolsBefore !== position.toolsBefore)) return undefined;
			steps.push({ id: item.entry.id, position, kind: "thinking", text, messages, startedAt, endedAt });
		} else {
			return undefined;
		}
	}
	return { replyId: owner.historyReplyId, summary: buildProcessSummary(display), hasTools: owner.historyReplyHasTools === true || tools.length > 0, tools, answers, steps };
}

type IndexedReply = NonNullable<ReturnType<typeof readIndexedReply>>;

export const timelineMessageRowId = (messageId: string): RowId => JSON.stringify(["message", messageId]);
export function projectStoredHistory(items: readonly RenderMessage[], showThinking: boolean, liveRunId?: string, liveTextActive = false) {
	const rows = new Map<RowId, StoredHistoryRow>();
	const children = new Map<RowId | null, TimelineRowSlot[]>();
	const parents = new Map<RowId, RowId | null>();
	const replies = new Map<RowId, string>();
	const deferredReplies = new Map<RowId, string>();
	const projectedTools = new Map<string, ChatMessage>();
	const companions = new Map<RowId, TimelineToolCompanion[]>();
	const byEntry = new Map<string, RowId>();
	// Persisted fact IDs and view-model message IDs can have identical strings.
	const byMessage = new Map<string, RowId>();
	const sourceByRow = new Map<RowId, string>();
	const entryByRow = new Map<RowId, string>();
	const indexed = new Map<Run, IndexedReply>();
	let liveExecution: RowId | undefined;
	let autoGroup: RowId | undefined;
	const hasTools = new Set<string>();
	const useRuntimeFacts = new Set<string>();

	for (const item of items) {
		if (item.kind !== "agent-run") continue;
		const plan = item.id === liveRunId ? undefined : readIndexedReply(item, showThinking);
		if (plan) {
			indexed.set(item, plan);
			if (plan.hasTools) hasTools.add(plan.replyId);
		} else {
			const id = replyOwner(item)?.historyReplyId;
			if (typeof id === "string") useRuntimeFacts.add(id);
		}
	}
	const indexMessage = (message: ChatMessage, row: RowId) => {
		if (!entryByRow.has(row) && typeof message.meta?.entryId === "string") entryByRow.set(row, message.meta.entryId);
		if (!sourceByRow.has(row)) sourceByRow.set(row, message.id);
		byMessage.set(message.id, row);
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
			expandable: content.kind === "execution" || content.kind === "runtime-group",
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
	const addRuntime = (run: Run, materializedReply?: string) => {
		const live = run.id === liveRunId;
		const display = buildTurnDisplay(run, { showThinking, isComplete: !live });
		const owner = replyOwner(run);
		// Use the run ID as the row identity: disk pages can split an indexed reply into several runs.
		const reply = materializedReply ?? run.id;
		const execution = JSON.stringify(["execution", reply]);
		const foldable = hasFoldableContent(display);
		if (live && foldable) liveExecution = execution;
		// A tool event can follow the assistant skeleton. The session's text
		// channel, not the last display item's kind, owns the live mount.
		const streaming = live && liveTextActive;
		const mount = streaming ? display.findLast((step): step is Extract<TurnDisplayItem, { kind: "interim-answer" }> => step.kind === "interim-answer" && (step.message.stopReason === "pending" || !step.message.text.trim())) : undefined;
		// 用上游的正文边界切组；工具类型变化、思考和空占位都不是新组。
		const groups = new Map<object, Extract<TurnProcessNode, { kind: "group" }>>();
		const processNodes = groupTurnProcess(display);
		const lastProcessNode = processNodes.at(-1);
		const latestGroup = lastProcessGroup(processNodes);
		const groupAddresses = new Map<TurnProcessNode, { id: string; running: boolean }>();
		const used = new Set<string>();
		for (const node of processNodes) {
			if (node.kind !== "group") continue;
			for (const entry of node.members) groups.set(entry, node);
			// Source-level group IDs can span multiple visible prose boundaries.
			const origin = node.id.startsWith("history-group:") ? node.id.slice("history-group:".length) : node.id;
			const address = used.has(origin) ? JSON.stringify([origin, node.members[0].id]) : origin;
			used.add(address);
			// Several calls can still be running across prose boundaries.
			// Compute once per group. Only the latest group owns auto-expansion.
			const tail = node === lastProcessNode;
			if (live) {
				const pending = lastRunningTool(node.members, true);
				const thinking = tail && node.members.findLast((entry) => entry.kind !== "extension-entry")?.kind === "thinking-entry";
				node.toolActivity = groupHeaderActivity(pending ? { name: getToolName(pending), status: "running" as const } : undefined, node.toolActivity, thinking);
			}
			const running = live && (node.toolActivity ? node.toolActivity.status === "running" : tail);
			groupAddresses.set(node, { id: timelineProcessGroupRowId(address), running });
		}
		const loaded = new Set<string>();
		for (const step of display) {
			if (step.kind === "process-entry" && step.entry.kind === "tool-entry") {
				for (const message of step.entry.group.messages) loaded.add(message.id);
			}
		}
		const total = typeof owner?.historyReplyToolCount === "number" ? Math.max(loaded.size, owner.historyReplyToolCount) : loaded.size;
		const author = JSON.stringify(["author", reply]);
		add(author, null, { kind: "author", run, foldable, loading: shouldShowReplyLoading(display, live, mount?.id) && !display.some((step) => step.kind !== "process-entry" && hasInlineAttachments(step.message)) });
		if (foldable) add(execution, null, { kind: "execution", id: execution, runId: run.id, summary: { ...buildProcessSummary(display, live, mount?.id), toolCount: total } });
		const ownerMessage = run.items[0];
		const source = ownerMessage && ("messages" in ownerMessage ? ownerMessage.messages[0] : ownerMessage.message);
		if (source) {
			const pin = typeof owner?.historyReplyId === "string" ? "history-reply:" + owner.historyReplyId : source.id;
			sourceByRow.set(author, pin);
			sourceByRow.set(execution, pin);
			if (typeof source.meta?.entryId === "string") {
				entryByRow.set(author, source.meta.entryId);
				entryByRow.set(execution, source.meta.entryId);
			}
		}
		byMessage.set(run.id, author);
		for (const step of display) {
			if (step.kind !== "process-entry") {
				const message = step.message;
				const id = JSON.stringify(["answer", message.id]);
				if (step === mount) continue;
				// 空骨架在流开始前只定位到执行标题；一旦正文通道激活，交给上面的 mount。
				if (!hasInlineAttachments(message) && message.meta?.timelineDeferredText !== true && !cleanAnswerText(message.text)) {
					indexMessage(message, foldable ? execution : author);
					continue;
				}
				const process = step.kind === "interim-answer";
				const streamingInline = live && !streaming && process && lastProcessNode?.kind === "interim" && lastProcessNode.id === step.id && message.stopReason === "pending";
				add(id, step.kind === "final-answer" ? null : execution, { kind: "answer", outcome: step.kind === "final-answer" ? { run, execution } : undefined, messageId: message.id, text: message.text, body: timelineBodySegments([message], "text"), process, streaming: streamingInline });
				indexMessage(message, id);
			} else {
				const entry = step.entry;
				if (entry.kind === "error-entry" || entry.kind === "retry-entry") {
					const id = JSON.stringify([entry.kind, entry.id]);
					add(id, execution, { kind: "diagnostic", entry });
					indexMessage(entry.message, id);
					continue;
				}
				const node = groups.get(entry);
				if (!node) continue;
				const address = groupAddresses.get(node);
				if (!address) continue;
				const group = address.id;
				if (live && node === latestGroup) autoGroup = group;
				add(group, execution, { kind: "runtime-group", group: node, running: address.running });
				if (step.entry.kind === "tool-entry") {
					const first = step.entry.group.messages[0];
					if (!first) continue;
					if (!sourceByRow.has(group)) sourceByRow.set(group, first.id);
					for (const message of step.entry.group.messages) {
						const entry = typeof message.meta?.entryId === "string" ? message.meta.entryId : message.id;
						const row = timelineToolRowId(entry);
						add(row, group, { kind: "runtime-tool", message, stopped: !live });
						indexMessage(message, row);
					}
				} else if (step.entry.kind === "thinking-entry") {
					const id = JSON.stringify(["thinking", step.entry.id]);
					add(id, group, { kind: "runtime-thinking", group: step.entry.group, stopped: !live });
					for (const message of step.entry.group.messages) indexMessage(message, id);
				} else if (step.entry.kind === "extension-entry") {
					const id = JSON.stringify(["extension", step.entry.id]);
					add(id, group, { kind: "extension", messages: step.entry.messages });
					for (const message of step.entry.messages) indexMessage(message, id);
				}
			}
		}
		if (streaming) {
			const message = mount?.kind === "interim-answer" ? mount.message : undefined;
			const id = message ? JSON.stringify(["answer", message.id]) : JSON.stringify(["live", run.id]);
			add(id, null, { kind: "live-answer", execution, run, messageId: message?.id ?? run.id });
			if (message) indexMessage(message, id);
		} else if (!display.some((step) => step.kind === "final-answer" && (hasInlineAttachments(step.message) || step.message.meta?.timelineDeferredText === true || cleanAnswerText(step.message.text)))) {
			add(JSON.stringify(["outcome", reply]), null, { kind: "outcome", execution, run });
		}
	};
	for (const item of items) {
		if (item.kind !== "agent-run") {
			if (item.kind !== "message") continue;
			const id = timelineMessageRowId(item.message.id);
			add(id, null, { kind: "message", item });
			indexMessage(item.message, id);
			continue;
		}
		const plan = indexed.get(item);
		if (!plan || useRuntimeFacts.has(plan.replyId) || !hasTools.has(plan.replyId)) {
			addRuntime(item);
			continue;
		}

		const execution = JSON.stringify(["execution", plan.replyId]);
		const toolCount = replyOwner(item)?.historyReplyToolCount;
		replies.set(execution, plan.replyId);
		// A complete materialized turn already has its tool payloads. A bounded
		// process lookup can fail for older history; it must not replace loaded
		// rows with an error or force a second read of the entire session.
		if (plan.tools.length && plan.tools.length === toolCount && plan.tools.every((tool) => tool.meta?.timelineMaterialized === true)) {
			addRuntime(item, plan.replyId);
			continue;
		}
		add(JSON.stringify(["author", plan.replyId]), null, { kind: "author", run: item, foldable: true });
		add(execution, null, { kind: "execution", id: execution, runId: item.id, summary: typeof toolCount === "number" ? { ...plan.summary, toolCount } : plan.summary });
		deferredReplies.set(execution, plan.replyId);
		const replyPin = "history-reply:" + plan.replyId;
		sourceByRow.set(execution, replyPin);
		sourceByRow.set(JSON.stringify(["author", plan.replyId]), replyPin);
		for (const message of plan.tools) {
			const entry = message.meta?.entryId;
			const position = positionOf(message);
			if (position?.hasTools && typeof entry === "string") {
				// Index logical ancestry before the child page has been requested.
				const group = timelineProcessGroupRowId(position.groupId);
				const tool = timelineToolRowId(entry);
				parents.set(group, execution);
				parents.set(tool, group);
				indexMessage(message, tool);
			} else indexMessage(message, execution);
			if (typeof message.meta?.entryId === "string") {
				sourceByRow.set(timelineToolRowId(message.meta.entryId), message.id);
				projectedTools.set(message.meta.entryId, message);
				entryByRow.set(timelineToolRowId(message.meta.entryId), message.meta.entryId);
				const heading = JSON.stringify(["author", plan.replyId]);
				if (!entryByRow.has(heading)) entryByRow.set(heading, message.meta.entryId);
			}
		}
		for (const step of plan.steps) {
			const { groupId, source, toolsBefore, hasTools: inGroup } = step.position;
			// Visible prose ends a process group. Keep it at execution depth even
			// when the same source record contributes thinking to the prior group.
			const thinking = step.kind === "thinking";
			const parent = thinking ? timelineProcessGroupRowId(groupId) : execution;
			if (thinking && !inGroup) {
				// The disk tool index has no header for an analysis-only group.
				add(parent, execution, { kind: "runtime-group", running: false, group: { kind: "group", id: "history-group:" + groupId, counts: [], members: [], hasThinking: true, toolCount: 0, extensionCount: 0 } }, { order: source });
				if (!sourceByRow.has(parent)) sourceByRow.set(parent, step.messages[0].id);
			} else if (thinking) parents.set(parent, execution);
			const order = { order: source, ...(thinking && inGroup ? { beforeTool: toolsBefore } : {}) };
			const id = JSON.stringify(["stored-step", step.kind, step.id]);
			// The shared reasoning card owns its disclosure, so its header and content are measured as one row.
			if (step.kind === "thinking") {
				add(id, parent, { kind: "thinking", text: step.text, body: timelineBodySegments(step.messages, "thinking"), messageId: step.id, startedAt: step.startedAt, endedAt: step.endedAt }, order);
			} else {
				add(id, parent, { kind: "answer", text: step.text, messageId: step.id, body: timelineBodySegments(step.messages, "text"), process: true }, order);
			}
			for (const message of step.messages) indexMessage(message, id);
		}
		if (!plan.answers.length) add(JSON.stringify(["outcome", plan.replyId]), null, { kind: "outcome", execution, run: item });
		for (const message of plan.answers) {
			const id = JSON.stringify(["answer", message.id]);
			add(id, null, { kind: "answer", outcome: { run: item, execution }, text: message.text, messageId: message.id, body: timelineBodySegments([message], "text") });
			indexMessage(message, id);
		}
	}
	const tree: TimelineTreeSlots & { parentOf: (id: RowId) => RowId | null | undefined } = {
		children: (id) => children.get(id) ?? [],
		parentOf: (id) => parents.get(id),
	};
	return { tree, liveExecution, autoGroup, material: rows, replies, deferredReplies, companions, projectedTools, byEntry, byMessage, sourceByRow, entryByRow };
}

type Projection = ReturnType<typeof projectStoredHistory>;

/** 只读叠加两段，不复制已结束回合的工具映射，也不串联历次流式快照。 */
function overlay<T>(prefix: ReadonlyMap<string, T>, tail: ReadonlyMap<string, T>) {
	return {
		get: (id: string) => tail.get(id) ?? prefix.get(id),
		has: (id: string) => tail.has(id) || prefix.has(id),
	};
}

type HistoryTree = Projection["tree"];

interface TailTreeSnapshot {
	readonly parents: ReadonlyMap<RowId, RowId | null | undefined>;
	readonly slots: ReadonlyMap<RowId | null, readonly TimelineRowSlot[]>;
	readonly combined: HistoryTree;
}

function sameSlots(a: readonly TimelineRowSlot[], b: readonly TimelineRowSlot[]): boolean {
	if (a.length !== b.length) return false;
	return a.every((row, index) => {
		const other = b[index];
		return row.id === other.id && row.parentId === other.parentId && row.order === other.order && row.kind === other.kind && row.expandable === other.expandable;
	});
}

function matchesTailTopology(snapshot: TailTreeSnapshot, tail: Projection): boolean {
	if (snapshot.parents.size !== tail.material.size || !sameSlots(snapshot.slots.get(null) ?? [], tail.tree.children(null))) return false;
	for (const id of tail.material.keys()) {
		if (!snapshot.parents.has(id) || snapshot.parents.get(id) !== tail.tree.parentOf(id) || !sameSlots(snapshot.slots.get(id) ?? [], tail.tree.children(id))) return false;
	}
	return true;
}

/** Reusable topology holds only slot/address metadata, never the previous tail's material. */
function joinTailTree(head: HistoryTree, tail: HistoryTree, keys: Iterable<RowId>): TailTreeSnapshot {
	const parents = new Map<RowId, RowId | null | undefined>();
	const slots = new Map<RowId | null, readonly TimelineRowSlot[]>();
	for (const id of keys) {
		parents.set(id, tail.parentOf(id));
		const children = tail.children(id);
		if (children.length > 0) slots.set(id, children);
	}
	const roots = head.children(null);
	const tailRoots = tail.children(null);
	slots.set(null, tailRoots);
	const joined = [...roots, ...tailRoots.map((slot, i) => ({ ...slot, order: roots.length + i }))];
	return {
		parents,
		slots,
		combined: {
			children: (id) => (id === null ? joined : parents.has(id) ? (slots.get(id) ?? []) : head.children(id)),
			parentOf: (id) => (parents.has(id) ? parents.get(id) : head.parentOf(id)),
		},
	};
}

/** 每个视口只保留一份固定前缀。跨页拆分同一回复时必须联合判定分组，不能分段投影。 */
export function createHistoryProjector() {
	let base: { items: readonly RenderMessage[]; showThinking: boolean; projection: Projection; tailTree?: TailTreeSnapshot } | undefined;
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
		const priorTree = base.tailTree;
		const snapshot = priorTree && matchesTailTopology(priorTree, tail) ? priorTree : joinTailTree(head.tree, tail.tree, tail.material.keys());
		base.tailTree = snapshot;
		return {
			tree: snapshot.combined,
			material: overlay(head.material, tail.material),
			byEntry: overlay(head.byEntry, tail.byEntry),
			byMessage: overlay(head.byMessage, tail.byMessage),
			sourceByRow: overlay(head.sourceByRow, tail.sourceByRow),
			entryByRow: overlay(head.entryByRow, tail.entryByRow),
			replies: head.replies,
			deferredReplies: head.deferredReplies,
			companions: head.companions,
			projectedTools: overlay(head.projectedTools, tail.projectedTools),
			liveExecution: tail.liveExecution,
			autoGroup: tail.autoGroup,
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
