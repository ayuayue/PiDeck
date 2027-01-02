import type { TimelineNodeRead, TimelineProcessChildPage, TimelineProcessGroupHead, TimelineProcessGroupRef, TimelineToolHead, TimelineToolReadRef } from "../../shared/timelineNodeReads";
import { activityCountsFromToolNames } from "../../shared/toolActivityCategory";

const MAX_CHILD_SLOTS = 128;

export type TimelineProcessGroupSource = {
	readonly groupId: string;
	readonly replyId: string;
	readonly order: number;
	readonly revision: string;
	readonly tools: readonly TimelineToolHead[];
};

export interface TimelineProcessIndex {
	groupsForReply(replyId: string): readonly TimelineProcessGroupHead[];
	children(ref: TimelineProcessGroupRef, start: number, count: number): TimelineNodeRead<TimelineProcessChildPage>;
	toolHead(ref: TimelineToolReadRef): TimelineNodeRead<TimelineToolHead>;
}

/** Query opaque source revisions and stable addresses without contacting the transport or loading bodies. */
export function createTimelineProcessIndex(source: Iterable<TimelineProcessGroupSource>): TimelineProcessIndex {
	const groups = new Map<string, TimelineProcessGroupSource>();
	const replies = new Map<string, TimelineProcessGroupHead[]>();
	const tools = new Map<string, ReadonlyMap<string, TimelineToolHead>>();
	for (const group of source) {
		if (groups.has(group.groupId)) throw new Error("TIMELINE_DUPLICATE_PROCESS_GROUP");
		groups.set(group.groupId, group);
		const { groupId, replyId, order, revision } = group;
		const reply = replies.get(replyId) ?? [];
		if (reply.length === 0) replies.set(replyId, reply);
		reply.push({ groupId, replyId, order, revision, childCount: group.tools.length, activityCounts: activityCountsFromToolNames(group.tools.map((tool) => tool.toolName ?? "")) });
		const byEntry = new Map<string, TimelineToolHead>();
		for (const tool of group.tools) {
			if (byEntry.has(tool.entryId)) throw new Error("TIMELINE_DUPLICATE_TOOL_ADDRESS");
			byEntry.set(tool.entryId, tool);
		}
		tools.set(groupId, byEntry);
	}
	return {
		groupsForReply: (replyId) => replies.get(replyId) ?? [],
		children(ref, start, count) {
			const group = groups.get(ref.groupId);
			if (!group) return { status: "not-found" };
			if (ref.revision !== group.revision) return { status: "stale" };
			if (!Number.isSafeInteger(start) || start < 0 || start >= group.tools.length || !Number.isSafeInteger(count) || count <= 0) return { status: "not-found" };
			const size = Math.min(count, MAX_CHILD_SLOTS);
			const stop = Math.min(group.tools.length, start + size);
			return {
				status: "ok",
				value: {
					groupId: group.groupId,
					revision: group.revision,
					start,
					total: group.tools.length,
					slots: group.tools.slice(start, stop).map(({ entryId, order }) => ({ entryId, order })),
					...(start > 0 ? { before: Math.max(0, start - size) } : {}),
					...(stop < group.tools.length ? { after: stop } : {}),
				},
			};
		},
		toolHead(ref) {
			const group = groups.get(ref.groupId);
			if (!group) return { status: "not-found" };
			if (ref.revision !== group.revision) return { status: "stale" };
			const head = tools.get(ref.groupId)?.get(ref.entryId);
			return head ? { status: "ok", value: head } : { status: "not-found" };
		},
	};
}
