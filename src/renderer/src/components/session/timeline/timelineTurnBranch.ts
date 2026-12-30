import type { ChatMessage } from "../../../../../shared/types";
import type { TurnProcessNode, TurnStandaloneEntry } from "./groupTurnProcess";
import type { ReadingScopePath } from "./useReadingState";
import type { RowId, TimelineRowSlot, TimelineTreeSlots } from "./timelineVisibleRows";
import type { TurnProcessEntry } from "./types";

type ProcessGroup = Extract<TurnProcessNode, { kind: "group" }>;
type ProcessMember = Exclude<TurnProcessEntry, TurnStandaloneEntry>;

export type TimelineTurnRowContent =
	| { readonly kind: "author" | "execution"; readonly turnId: string }
	| { readonly kind: "answer"; readonly message: ChatMessage }
	| { readonly kind: "process-group"; readonly group: ProcessGroup }
	| { readonly kind: "diagnostic"; readonly entry: TurnStandaloneEntry }
	| { readonly kind: "process-header" | "process-body"; readonly entry: ProcessMember };

export interface TimelineTurnBranchSource {
	readonly turnId: string;
	readonly answers: readonly ChatMessage[];
	readonly hasExecution: boolean;
	process(): readonly TurnProcessNode[];
}

export interface TimelineTurnRowSlot extends TimelineRowSlot {
	readonly scope: ReadingScopePath;
	readonly estimate: number;
}

export interface TimelineTurnBranch extends TimelineTreeSlots {
	children(parentId: RowId | null): readonly TimelineTurnRowSlot[];
	parentOf(id: RowId): RowId | null | undefined;
	row(id: RowId): TimelineTurnRowSlot | undefined;
	content(id: RowId): TimelineTurnRowContent | undefined;
}

/** Source IDs are scoped to a branch, not positions or render-time fold state.
 * An assistant answer can move from the process to the tail without a re-key. */
function rowId(turnId: string, kind: string, id?: string): RowId {
	return JSON.stringify([turnId, kind, id ?? null]);
}

interface BranchRow {
	readonly slot: TimelineTurnRowSlot;
	readonly content: () => TimelineTurnRowContent;
	readonly children?: () => readonly TimelineTurnRowSlot[];
}

/** Adapts our current process grouping for already loaded turns. Heading/body
 * access is separate from traversal; this adapter never fetches data. Disk
 * tool nodes should instead populate the same projection from node reads. */
export function createTimelineTurnBranch(source: TimelineTurnBranchSource): TimelineTurnBranch {
	const { turnId } = source;
	const byId = new Map<RowId, BranchRow>();
	const cachedChildren = new Map<RowId, readonly TimelineTurnRowSlot[]>();
	const rootScope: ReadingScopePath = [turnId];

	const add = (parentId: RowId | null, order: number, id: RowId, kind: TimelineRowSlot["kind"], estimate: number, content: BranchRow["content"], children?: BranchRow["children"]): TimelineTurnRowSlot => {
		const ancestor = parentId === null ? rootScope : byId.get(parentId)?.slot.scope;
		if (ancestor === undefined || byId.has(id)) throw new Error("TIMELINE_TURN_ROW_IDENTITY_CONFLICT");
		const slot = { id, parentId, order, kind, estimate, expandable: children !== undefined, scope: [...ancestor, id] };
		byId.set(id, { slot, content, children });
		return slot;
	};

	const addAnswer = (parent: RowId | null, order: number, message: ChatMessage) => add(parent, order, rowId(turnId, "answer", message.id), "body", 116, () => ({ kind: "answer", message }));
	const execution = rowId(turnId, "execution");
	const addProcess = (node: TurnProcessNode, order: number): TimelineTurnRowSlot => {
		if (node.kind === "interim") return addAnswer(execution, order, node.message);
		if (node.kind === "entry") return add(execution, order, rowId(turnId, "diagnostic", node.id), "body", 52, () => ({ kind: "diagnostic", entry: node.entry }));
		const group = rowId(turnId, "process-group", node.id);
		return add(
			execution,
			order,
			group,
			"header",
			36,
			() => ({ kind: "process-group", group: node }),
			() =>
				node.members.flatMap((entry, index) => {
					if (entry.kind === "retry-entry" || entry.kind === "error-entry") return [];
					const member = rowId(turnId, "process-header", entry.id);
					return [
						add(
							group,
							index,
							member,
							"header",
							32,
							() => ({ kind: "process-header", entry }),
							() => [add(member, 0, rowId(turnId, "process-body", entry.id), "body", 108, () => ({ kind: "process-body", entry }))],
						),
					];
				}),
		);
	};
	const root = [add(null, 0, rowId(turnId, "author"), "header", 36, () => ({ kind: "author", turnId }))];
	if (source.hasExecution)
		root.push(
			add(
				null,
				root.length,
				execution,
				"header",
				40,
				() => ({ kind: "execution", turnId }),
				() => source.process().map(addProcess),
			),
		);
	for (const message of source.answers) root.push(addAnswer(null, root.length, message));
	return {
		children(parentId) {
			if (parentId === null) return root;
			const cached = cachedChildren.get(parentId);
			if (cached !== undefined) return cached;
			const rows = byId.get(parentId)?.children?.();
			if (rows === undefined) return [];
			cachedChildren.set(parentId, rows);
			return rows;
		},
		parentOf: (id) => byId.get(id)?.slot.parentId,
		row: (id) => byId.get(id)?.slot,
		content: (id) => byId.get(id)?.content(),
	};
}
