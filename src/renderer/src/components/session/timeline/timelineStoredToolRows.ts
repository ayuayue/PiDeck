import type { TimelineProcessGroupHead, TimelineNodeRequest, TimelineToolHead } from "../../../../../shared/timelineNodeReads";
import { timelineNodeDemandKey, type TimelineNodeDemandResult } from "./timelineNodeDemand";
import { createTimelineToolBranch, mergeTimelineToolPage, projectTimelineToolBranch, timelineProcessGroupRowId, timelineToolBodySlot, type TimelineToolCompanion, type TimelineToolBranch } from "./timelineToolBranch";
import type { TimelineNodeLocator } from "./timelineTreeNavigation";
import type { RowId, TimelineRowSlot, TimelineTreeSlots } from "./timelineVisibleRows";

export interface StoredToolRowsState {
	readonly groups: ReadonlyMap<string, readonly TimelineToolBranch[]>;
	readonly headers: ReadonlyMap<string, TimelineToolHead>;
	readonly bodies: ReadonlyMap<string, string>;
	readonly failures: ReadonlySet<string>;
}

export function emptyStoredToolRows(): StoredToolRowsState {
	return { groups: new Map(), headers: new Map(), bodies: new Map(), failures: new Set() };
}

/** Structural pages live as long as their loaded reply. Failures and payloads belong to one mount. */
export function retainStoredToolPayloads(state: StoredToolRowsState, mounted: ReadonlySet<string>, loadedReplies?: ReadonlySet<string>): StoredToolRowsState {
	function retain<V>(items: ReadonlyMap<string, V>, keep: ReadonlySet<string>): ReadonlyMap<string, V> {
		for (const key of items.keys()) if (!keep.has(key)) return new Map([...items].filter(([id]) => keep.has(id)));
		return items;
	}
	const groups = loadedReplies ? retain(state.groups, loadedReplies) : state.groups;
	const headers = retain(state.headers, mounted);
	const bodies = retain(state.bodies, mounted);
	const failures = [...state.failures].every((key) => mounted.has(key)) ? state.failures : new Set([...state.failures].filter((key) => mounted.has(key)));
	return groups === state.groups && headers === state.headers && bodies === state.bodies && failures === state.failures ? state : { groups, headers, bodies, failures };
}
function replaceValue<K, V>(values: ReadonlyMap<K, V>, key: K, value: V): ReadonlyMap<K, V> {
	return new Map(values).set(key, value);
}

export function applyStoredToolRead(state: StoredToolRowsState, result: TimelineNodeDemandResult): StoredToolRowsState {
	const { request } = result;
	const key = timelineNodeDemandKey(request);
	const fail = (): StoredToolRowsState => (state.failures.has(key) ? state : { ...state, failures: new Set([...state.failures, key]) });
	if (result.kind === "error") return fail();
	const response = result.value;
	if (request.kind !== response.kind) return fail();
	if (request.kind === "groups" && response.kind === "groups") {
		const previous = new Map((state.groups.get(request.replyId) ?? []).map((branch) => [branch.group.groupId, branch]));
		const branches = [...response.value]
			.sort((a, b) => a.order - b.order)
			.map((group) => {
				const branch = previous.get(group.groupId);
				return branch?.group.revision === group.revision && branch.group.childCount === group.childCount ? branch : createTimelineToolBranch(group);
			});
		return { ...state, groups: replaceValue(state.groups, request.replyId, branches) };
	}
	if (response.kind === "groups" || request.kind === "groups") return fail();
	if (response.value.status !== "ok") return fail();
	if (request.kind === "tool-header" && response.kind === "tool-header") return { ...state, headers: replaceValue(state.headers, key, response.value.value) };
	if (request.kind === "tool-body" && response.kind === "tool-body") return { ...state, bodies: replaceValue(state.bodies, key, response.value.value.text) };
	if (request.kind !== "children" || response.kind !== "children") return fail();
	const page = response.value.value;
	for (const [replyId, branches] of state.groups) {
		const index = branches.findIndex(({ group }) => group.groupId === request.groupId && group.revision === request.revision);
		if (index < 0) continue;
		const next = mergeTimelineToolPage(branches[index], page);
		if (next === branches[index]) return state;
		const merged = branches.slice();
		merged[index] = next;
		return { ...state, groups: replaceValue(state.groups, replyId, merged) };
	}
	return state;
}

export type StoredToolRow =
	| { readonly kind: "groups-loading" | "children-loading"; readonly failed: boolean }
	| { readonly kind: "group"; readonly group: TimelineProcessGroupHead }
	| { readonly kind: "header"; readonly header: TimelineToolHead | undefined; readonly failed: boolean }
	| { readonly kind: "body"; readonly text: string | undefined; readonly failed: boolean };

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
		const body = state.bodies.get(key);
		const bytes = body === undefined ? 0 : 2 * (body.length + key.length);
		if (index >= visible && (request?.kind === "tool-body" || bytes > Math.max(0, remaining))) continue;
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
	const groupChildren = (branch: TimelineToolBranch) => {
		const { groupId, revision } = branch.group;
		const { rows, gaps, toolIds } = projectTimelineToolBranch(branch, companions?.get(timelineProcessGroupRowId(branch.group.groupId)));
		for (const slot of rows) {
			const gap = gaps.get(slot.id);
			if (gap !== undefined) {
				// Decorations split paint gaps, not the source cursor. Adjacent
				// visible holes in the same metadata page share one request.
				const pageSize = 48;
				const start = Math.floor(gap.start / pageSize) * pageSize;
				const request: TimelineNodeRequest = { kind: "children", groupId, revision, start, count: Math.min(pageSize, branch.group.childCount - start) };
				const key = timelineNodeDemandKey(request);
				bind(slot, (state) => ({ kind: "children-loading", failed: state.failures.has(key) }), request);
				continue;
			}
			const entryId = toolIds.get(slot.id);
			if (entryId === undefined) continue;
			const request: TimelineNodeRequest = { kind: "tool-header", groupId, revision, entryId };
			const key = timelineNodeDemandKey(request);
			bind(slot, (state) => ({ kind: "header", header: state.headers.get(key), failed: state.failures.has(key) }), request);
			nodes.set(slot.id, () => {
				const request: TimelineNodeRequest = { kind: "tool-body", groupId, revision, entryId };
				const key = timelineNodeDemandKey(request);
				return [bind(timelineToolBodySlot(entryId), (state) => ({ kind: "body", text: state.bodies.get(key), failed: state.failures.has(key) }), request)];
			});
		}
		return rows;
	};
	for (const [parentId, replyId] of replies) {
		nodes.set(parentId, () => {
			const branches = groups.get(replyId);
			if (branches === undefined) {
				const request: TimelineNodeRequest = { kind: "groups", replyId };
				const key = timelineNodeDemandKey(request);
				return [bind({ id: parentId + "/groups-loading", parentId, order: 0, kind: "continuation" }, (state) => ({ kind: "groups-loading", failed: state.failures.has(key) }), request)];
			}
			return branches.map((branch) => {
				const { group } = branch;
				const id = timelineProcessGroupRowId(group.groupId);
				if (group.childCount > 0) nodes.set(id, () => groupChildren(branch));
				return bind({ id, parentId, order: group.order, kind: "header", expandable: group.childCount > 0 }, () => ({ kind: "group", group }));
			});
		});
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
		withPayloads(state: StoredToolRowsState): StoredToolRows {
			if (state.groups !== groups) throw new Error("Mismatched timeline structure");
			return {
				...structure,
				content: (id) => material.get(id)?.(state),
				request(id) {
					const request = requests.get(id);
					if (!request) return undefined;
					const key = resources.get(id) ?? timelineNodeDemandKey(request);
					if (state.failures.has(key) || state.headers.has(key) || state.bodies.has(key)) return undefined;
					return request;
				},
				resourceKey: (id) => resources.get(id),
			};
		},
	};
}
