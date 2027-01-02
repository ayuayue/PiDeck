import type { TimelineProcessGroupHead, TimelineNodeRequest, TimelineToolHead, TimelineToolReadRef } from "../../../../../shared/timelineNodeReads";
import { timelineNodeDemandKey, type TimelineNodeDemandResult } from "./timelineNodeDemand";
import { TimelineToolPageConflict, createTimelineToolBranch, mergeTimelineToolPage, projectTimelineToolBranch, timelineProcessGroupRowId, type TimelineToolCompanion, type TimelineToolBranch } from "./timelineToolBranch";
import type { TimelineNodeLocator } from "./timelineTreeNavigation";
import type { RowId, TimelineRowSlot, TimelineTreeSlots } from "./timelineVisibleRows";

type StoredBranch = TimelineToolBranch & { refresh?: boolean; conflict?: Extract<TimelineNodeRequest, { kind: "children" }> };

export interface StoredToolRowsState {
	readonly groups: ReadonlyMap<string, readonly StoredBranch[]>;
	readonly headers: ReadonlyMap<string, TimelineToolHead>;
	readonly failures: ReadonlyMap<string, TimelineNodeRequest | "limit" | undefined>;
}

export function emptyStoredToolRows(): StoredToolRowsState {
	return { groups: new Map(), headers: new Map(), failures: new Map() };
}

/** Structural pages live as long as their loaded reply. Failures and payloads belong to one mount. */
export function retainStoredToolPayloads(state: StoredToolRowsState, mounted: ReadonlySet<string>, loadedReplies?: ReadonlySet<string>): StoredToolRowsState {
	function retain<V>(items: ReadonlyMap<string, V>, keep: ReadonlySet<string>): ReadonlyMap<string, V> {
		for (const key of items.keys()) if (!keep.has(key)) return new Map([...items].filter(([id]) => keep.has(id)));
		return items;
	}
	const groups = loadedReplies ? retain(state.groups, loadedReplies) : state.groups;
	const headers = retain(state.headers, mounted);
	// A page conflict belongs to the loaded branch even while it is offscreen.
	const keep = new Set(mounted);
	for (const [key, request] of state.failures) {
		if (request && request !== "limit" && request.kind === "children") {
			for (const branches of groups.values())
				if (branches.some((branch) => branch.conflict === request)) {
					keep.add(key);
					break;
				}
		}
	}
	const failures = retain(state.failures, keep);
	return groups === state.groups && headers === state.headers && failures === state.failures ? state : { groups, headers, failures };
}
function replaceValue<K, V>(values: ReadonlyMap<K, V>, key: K, value: V): ReadonlyMap<K, V> {
	return new Map(values).set(key, value);
}

export function retryStoredToolRead(state: StoredToolRowsState, key: string): StoredToolRowsState {
	if (!state.failures.has(key)) return state;
	const stale = state.failures.get(key);
	const failures = new Map(state.failures);
	failures.delete(key);
	if (stale !== "limit" && (stale?.kind === "children" || stale?.kind === "tool-header")) {
		for (const [replyId, branches] of state.groups) {
			const index = branches.findIndex(({ group }) => group.groupId === stale.groupId && group.revision === stale.revision);
			if (index < 0) continue;
			// Keep siblings mounted while fetching the current revision of this group.
			const next = branches.slice();
			next[index] = { group: branches[index].group, slots: branches[index].slots, refresh: true };
			return { ...state, failures, groups: replaceValue(state.groups, replyId, next) };
		}
	}
	return { ...state, failures };
}
export function applyStoredToolRead(state: StoredToolRowsState, result: TimelineNodeDemandResult): StoredToolRowsState {
	const { request } = result;
	const key = timelineNodeDemandKey(request);
	const fail = (stale = false): StoredToolRowsState => (state.failures.has(key) ? state : { ...state, failures: replaceValue(state.failures, key, stale ? request : undefined) });
	if (result.kind === "error") {
		if (/(?:REMOTE|DSH)_TIMELINE_ADDRESS_WINDOW_LIMIT/.test(String(result.error))) return { ...state, failures: replaceValue(state.failures, key, "limit" as const) };
		return fail();
	}
	const response = result.value;
	if (request.kind !== response.kind) return fail();
	if (request.kind === "groups" && response.kind === "groups") {
		const previous = new Map((state.groups.get(request.replyId) ?? []).map((branch) => [branch.group.groupId, branch]));
		const branches = [...response.value]
			.sort((a, b) => a.order - b.order)
			.map((group) => {
				const branch = previous.get(group.groupId);
				return !branch?.refresh && branch?.group.revision === group.revision && branch.group.childCount === group.childCount ? branch : createTimelineToolBranch(group);
			});
		return { ...state, groups: replaceValue(state.groups, request.replyId, branches) };
	}
	if (response.kind === "groups" || request.kind === "groups") return fail();
	if (response.value.status !== "ok") return fail(response.value.status === "stale");
	if (request.kind === "tool-header" && response.kind === "tool-header") return { ...state, headers: replaceValue(state.headers, key, response.value.value) };
	if (request.kind !== "children" || response.kind !== "children") return fail();
	const page = response.value.value;
	for (const [replyId, branches] of state.groups) {
		const index = branches.findIndex(({ group }) => group.groupId === request.groupId && group.revision === request.revision);
		if (index < 0) continue;
		if (branches[index].refresh || branches[index].conflict || state.failures.has(key)) return state;
		let next: TimelineToolBranch;
		try {
			next = mergeTimelineToolPage(branches[index], page);
		} catch (error) {
			if (error instanceof TimelineToolPageConflict) {
				const marked = branches.slice();
				marked[index] = { ...branches[index], conflict: request };
				return { ...fail(true), groups: replaceValue(state.groups, replyId, marked) };
			}
			throw error;
		}
		if (next === branches[index]) return state;
		const merged = branches.slice();
		merged[index] = next;
		return { ...state, groups: replaceValue(state.groups, replyId, merged) };
	}
	return state;
}

export type StoredToolRow =
	| { readonly kind: "groups-loading" | "children-loading"; readonly failed: boolean; readonly limit: boolean }
	| { readonly kind: "group"; readonly group: TimelineProcessGroupHead }
	| { readonly kind: "header"; readonly entryId: string; readonly readRef: TimelineToolReadRef; readonly header: TimelineToolHead | undefined; readonly failed: boolean; readonly limit: boolean };

export interface StoredToolRows extends TimelineTreeSlots, TimelineNodeLocator {
	content(id: RowId): StoredToolRow | undefined;
	request(id: RowId): TimelineNodeRequest | undefined;
	resourceKey(id: RowId): string | undefined;
}

/** Budget the replaceable UTF-16 payload, not index slots or visible content.
 * Never speculate on unknown-size outputs: otherwise an oversized result
 * repeatedly evicts and re-requests itself without any scroll input. */
export function planStoredToolDemand(rows: Pick<StoredToolRows, "request" | "resourceKey">, state: StoredToolRowsState, mounted: readonly { readonly id: RowId }[], visible: number, budgetBytes: number) {
	const keep = new Set<string>();
	const requests: TimelineNodeRequest[] = [];
	let remaining = budgetBytes;
	for (const [index, { id }] of mounted.entries()) {
		const key = rows.resourceKey(id);
		if (key === undefined || keep.has(key)) continue;
		const request = rows.request(id);
		const header = state.headers.get(key);
		const bytes = header === undefined ? 0 : 2 * (key.length + (header.message?.text.length ?? 0) + String(header.message?.meta?.result ?? "").length);
		if (index >= visible && (request?.kind === "tool-header" || bytes > Math.max(0, remaining))) continue;
		remaining -= bytes;
		keep.add(key);
		if (request) requests.push(request);
	}
	return { keep, requests };
}
/** A set of already indexed execution entries. Missing parts are explicit
 * rows and the request descriptor is inert until that row is mounted. */
export function createStoredToolRows(state: StoredToolRowsState, replies: ReadonlyMap<RowId, string>, companions?: ReadonlyMap<RowId, readonly TimelineToolCompanion[]>): StoredToolRows {
	return createStoredToolStructure(state.groups, replies, companions).withPayloads(state);
}

/** Cursor pages and ancestors define the tree. Resolving a title or dropping
 * an offscreen result must not rebuild its siblings or invalidate geometry. */
export function createStoredToolStructure(groups: StoredToolRowsState["groups"], replies: ReadonlyMap<RowId, string>, companions?: ReadonlyMap<RowId, readonly TimelineToolCompanion[]>) {
	const parents = new Map<RowId, RowId>();
	const nodes = new Map<RowId, () => readonly TimelineRowSlot[]>();
	const material = new Map<RowId, (state: StoredToolRowsState) => StoredToolRow>();
	const requests = new Map<RowId, TimelineNodeRequest>();
	const resources = new Map<RowId, string>();
	const empty: readonly TimelineRowSlot[] = [];
	const childrenCache = new Map<RowId, readonly TimelineRowSlot[]>();
	const bind = (slot: TimelineRowSlot, content: (state: StoredToolRowsState) => StoredToolRow, request?: TimelineNodeRequest) => {
		material.set(slot.id, content);
		if (slot.parentId !== null) parents.set(slot.id, slot.parentId);
		if (request !== undefined) {
			requests.set(slot.id, request);
			resources.set(slot.id, timelineNodeDemandKey(request));
		}
		return slot;
	};
	const groupChildren = (branch: StoredBranch) => {
		const { groupId, revision } = branch.group;
		const { rows, gaps, toolIds } = projectTimelineToolBranch(branch, companions?.get(timelineProcessGroupRowId(branch.group.groupId)));
		for (const slot of rows) {
			const gap = gaps.get(slot.id);
			if (gap !== undefined) {
				if (branch.conflict || branch.refresh) continue;
				// Decorations split paint gaps, not the source cursor. Adjacent
				// visible holes in the same metadata page share one request.
				const pageSize = 48;
				const start = Math.floor(gap.start / pageSize) * pageSize;
				const request: TimelineNodeRequest = { kind: "children", groupId, revision, start, count: Math.min(pageSize, branch.group.childCount - start) };
				const key = timelineNodeDemandKey(request);
				bind(slot, (state) => ({ kind: "children-loading", failed: state.failures.has(key), limit: state.failures.get(key) === "limit" }), request);
				continue;
			}
			const entryId = toolIds.get(slot.id);
			if (entryId === undefined) continue;
			const request: TimelineNodeRequest = { kind: "tool-header", groupId, revision, entryId };
			const key = timelineNodeDemandKey(request);
			bind(slot, (state) => ({ kind: "header", entryId, readRef: request, header: state.headers.get(key), failed: state.failures.has(key), limit: state.failures.get(key) === "limit" }), request);
		}
		if (!branch.refresh && !branch.conflict) return rows;
		// The original gap may have disappeared when an overlapping page won.
		// Keep valid rows, omit gaps, and expose exactly one recovery action.
		return rows.filter((row) => !gaps.has(row.id)).map((row, i) => ({ ...row, order: i + 1 }));
	};
	for (const [parentId, replyId] of replies) {
		const branches = groups.get(replyId);
		if (!branches) {
			nodes.set(parentId, () => {
				const request: TimelineNodeRequest = { kind: "groups", replyId };
				const key = timelineNodeDemandKey(request);
				return [bind({ id: parentId + "/groups-loading", parentId, order: 0, kind: "continuation" }, (state) => ({ kind: "groups-loading", failed: state.failures.has(key), limit: state.failures.get(key) === "limit" }), request)];
			});
			continue;
		}
		// Index loaded group addresses independently of traversal order. Only a
		// children lookup projects slots or creates the corresponding demand.
		for (const branch of branches) {
			const { group } = branch;
			const id = timelineProcessGroupRowId(group.groupId);
			parents.set(id, parentId);
			material.set(id, () => ({ kind: "group", group }));
			if (branch.conflict || branch.refresh) {
				nodes.set(id, () => {
					const request: TimelineNodeRequest = branch.conflict ?? { kind: "groups", replyId };
					const key = timelineNodeDemandKey(request);
					const recovery = bind({ id: id + "/refresh", parentId: id, order: 0, kind: "continuation" }, (state) => ({ kind: "groups-loading", failed: !!branch.conflict || state.failures.has(key), limit: state.failures.get(key) === "limit" }), request);
					return [recovery, ...groupChildren(branch)];
				});
			} else if (group.childCount > 0) nodes.set(id, () => groupChildren(branch));
		}
		nodes.set(parentId, () => branches.map(({ group }) => ({ id: timelineProcessGroupRowId(group.groupId), parentId, order: group.order, kind: "header" as const, expandable: group.childCount > 0 })));
	}
	const structure: TimelineTreeSlots & TimelineNodeLocator = {
		children(id) {
			if (id === null) return empty;
			const existing = childrenCache.get(id);
			if (existing !== undefined) return existing;
			const children = nodes.get(id)?.() ?? empty;
			childrenCache.set(id, children);
			return children;
		},
		parentOf: (id) => parents.get(id),
	};
	return {
		...structure,
		withPayloads(state: StoredToolRowsState, projectedTools?: Pick<ReadonlyMap<string, unknown>, "has">): StoredToolRows {
			if (state.groups !== groups) throw new Error("Mismatched timeline structure");
			return {
				...structure,
				content: (id) => material.get(id)?.(state),
				request(id) {
					const request = requests.get(id);
					if (!request) return undefined;
					const key = resources.get(id) ?? timelineNodeDemandKey(request);
					if (state.failures.has(key) || state.headers.has(key)) return undefined;
					if (request.kind === "tool-header" && projectedTools?.has(request.entryId)) return undefined;
					return request;
				},
				resourceKey: (id) => resources.get(id),
			};
		},
	};
}
