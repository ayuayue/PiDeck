import type { ActivityCount } from "./toolActivityCategory";
import type { ChatMessage } from "./types/session";

/** Opaque identity of a stored display projection, not the user-visible row key. */
export type TimelineReadRevision = string;

export interface TimelineProcessGroupRef {
	readonly groupId: string;
	readonly revision: TimelineReadRevision;
}

export interface TimelineProcessGroupHead extends TimelineProcessGroupRef {
	readonly replyId: string;
	readonly order: number;
	readonly childCount: number;
	/** 全组类别直方图，不随工具子页或挂载窗口改变。 */
	readonly activityCounts?: ActivityCount[];
}

export interface TimelineToolSlot {
	readonly entryId: string;
	/** Stable position within the active branch, independent of child page boundaries. */
	readonly order: number;
}

export interface TimelineProcessChildPage extends TimelineProcessGroupRef {
	readonly start: number;
	readonly total: number;
	readonly slots: readonly TimelineToolSlot[];
	readonly before?: number;
	readonly after?: number;
}

export interface TimelineToolHead extends TimelineToolSlot {
	readonly toolName?: string;
	readonly message?: ChatMessage;
}

export interface TimelineToolReadRef extends TimelineProcessGroupRef {
	readonly entryId: string;
}

/** Data from an old branch must never be inserted into the current layout. */
export type TimelineNodeRead<T> = { readonly status: "ok"; readonly value: T } | { readonly status: "stale" | "not-found" };

export type TimelineAssistantPart = "text" | "thinking";
export type TimelineNodeRequest =
	| { readonly kind: "assistant-body"; readonly entryId: string; readonly part: TimelineAssistantPart }
	| { readonly kind: "tool-result"; readonly entryId: string }
	| { readonly kind: "groups"; readonly replyId: string }
	| ({ readonly kind: "children"; readonly start: number; readonly count: number } & TimelineProcessGroupRef)
	| ({ readonly kind: "tool-header" } & TimelineToolReadRef)
	| ({ readonly kind: "tool-body" } & TimelineToolReadRef);

export type TimelineNodeReply =
	| { readonly kind: "groups"; readonly value: readonly TimelineProcessGroupHead[] }
	| { readonly kind: "children"; readonly value: TimelineNodeRead<TimelineProcessChildPage> }
	| { readonly kind: "tool-header"; readonly value: TimelineNodeRead<TimelineToolHead> }
	| { readonly kind: "tool-body" | "assistant-body" | "tool-result"; readonly value: TimelineNodeRead<{ text: string }> }
	| { readonly kind: "unsupported" };
