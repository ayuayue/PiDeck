import { useMemo, useReducer } from "react";
import type { TimelineNodeReply, TimelineNodeRequest } from "../../../../../shared/timelineNodeReads";
import { TimelineNodeDemand, type TimelineNodeDemandResult } from "./timelineNodeDemand";
import { applyStoredToolRead, createStoredToolStructure, emptyStoredToolRows, planStoredToolDemand, retainStoredToolPayloads, retryStoredToolRead, type StoredToolRowsState } from "./timelineStoredToolRows";
import type { BodyReveal } from "./TimelineProcessBody";
import { timelineNodeDemandKey } from "./timelineNodeDemand";
import { timelineProcessGroupRowId } from "./timelineToolBranch";
import type { TimelineToolCompanion } from "./timelineToolBranch";
import type { RowId, VisibleTimelineRow } from "./timelineVisibleRows";

type ReadStoredNode = (request: TimelineNodeRequest) => Promise<TimelineNodeReply>;

type StoredToolRowsAction = TimelineNodeDemandResult | { kind: "retry"; key: string } | { kind: "retain"; mounted: ReadonlySet<string>; loadedReplies: ReadonlySet<string> };
function reduceStoredToolRows(state: StoredToolRowsState, action: StoredToolRowsAction): StoredToolRowsState {
	if (action.kind === "retry") return retryStoredToolRead(state, action.key);
	return action.kind === "retain" ? retainStoredToolPayloads(state, action.mounted, action.loadedReplies) : applyStoredToolRead(state, action);
}

/** The enclosing session/branch owns this hook's lifetime. A change to that
 * identity should key the enclosing component, rather than resetting in a
 * passive effect after another session has already been painted. */
export function useStoredTimelineTools(replies: ReadonlyMap<RowId, string>, read: ReadStoredNode, companions?: ReadonlyMap<RowId, readonly TimelineToolCompanion[]>, projectedTools?: Pick<ReadonlyMap<string, unknown>, "has">, reveal?: BodyReveal) {
	const [state, dispatch] = useReducer(reduceStoredToolRows, undefined, emptyStoredToolRows);
	const queue = useMemo(() => new TimelineNodeDemand(read, dispatch), [read]);
	const loadedReplies = useMemo(() => new Set(replies.values()), [replies]);
	const structure = useMemo(() => createStoredToolStructure(state.groups, replies, companions), [state.groups, replies, companions]);
	const rows = useMemo(() => structure.withPayloads(state, projectedTools), [structure, state, projectedTools]);
	const demand = useMemo(
		() => ({
			queue,
			plan(mounted: readonly VisibleTimelineRow[], liteMode: boolean, visible: number) {
				const { requests, keep } = planStoredToolDemand(rows, state, mounted, visible, liteMode ? 256 * 1024 : 2 * 1024 * 1024);
				// A deep target can be outside every currently mounted gap.
				if (reveal?.toolOffset !== undefined) {
					const offset = reveal.toolOffset;
					for (const branches of state.groups.values()) {
						const branch = branches.find((b) => timelineProcessGroupRowId(b.group.groupId) === reveal.group);
						if (!branch || branch.refresh || offset < 0 || offset >= branch.group.childCount || branch.slots.has(offset)) continue;
						const { groupId, revision, childCount } = branch.group;
						const start = Math.floor(offset / 48) * 48;
						const request: TimelineNodeRequest = { kind: "children", groupId, revision, start, count: Math.min(48, childCount - start) };
						const key = timelineNodeDemandKey(request);
						if (!keep.has(key) && !state.failures.has(key)) requests.unshift(request);
						keep.add(key);
						break;
					}
				}
				if (retainStoredToolPayloads(state, keep, loadedReplies) !== state) dispatch({ kind: "retain", mounted: keep, loadedReplies });
				return requests;
			},
		}),
		[queue, rows, state, loadedReplies, reveal],
	);
	const retry = (id: RowId) => {
		const key = rows.resourceKey(id);
		if (key !== undefined) dispatch({ kind: "retry", key });
	};
	return { structure, rows, demand, retry };
}
