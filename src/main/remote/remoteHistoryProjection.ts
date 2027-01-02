import { buildActiveBranchEntryIds } from "../pi/AgentMessageProjector";
import { buildTimelineProjection, type ProjectedSessionEntry } from "../pi/sessionContextProjection";
import { isRoleMessageRole } from "../pi/sessionEntryIds";

export type RemoteSessionHistoryLine = { text: string; offset: number };

/** 一行的解析结果：原始 pi 消息 + 它所在的条目（parentId 链要用）。 */
type ParsedEntry = { id: string; parentId: string | null; type?: string; message?: { role?: string }; raw?: unknown };

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 窗口内的完整行 → pi 条目 + 投影输入。
 *
 * - 单行 JSON 坏掉（截断、非法 UTF-8 被替换、非对象、缺 id）：跳过并计数（fail-soft，当页照常返回）；
 * - 只有 `type === "message"` 且 role 是角色消息的行进入投影输入，且必须能在 parentId 链上走通
 *   （`buildActiveBranchEntryIds`，与本地显示分支同一份实现）：被 rewind/fork 甩掉的旧分支条目
 *   不会混进当页。
 * - **叶子可以是上一页递来的 `seedEntryId`**：窗口的最后一行未必在活动链上（它可能是 rewind 之前的
 *   旧分支条目，文件是 append-only 的，旧分支就在中间）。上一页把「链在窗口外的第一个祖先 id」递下来，
 *   这一页从它回溯，活动链才能跨页连续——否则那一页会把旧分支当活动链，用户看到的是「顺序乱、
 *   夹着别处的对话」以及一大批本来该显示的消息被排除。
 * - **必须用 `buildTimelineProjection` 应用 `context_edit`（但不裁剪 compaction）**：远端编辑/删除是追加
 *   context_edit（原文行保留），只把消息行原样交给消息投影器会让编辑后的正文永远停在原文、删除的
 *   消息继续显示。这里复用与本地/离线 Viewer 同一份投影纯函数，再按活动链把已生效的消息交给消息
 *   投影器；entryId 槽位同步只包含实际投影的消息，避免被排除的消息让后续 meta.entryId 整体错位。
 *   不能用 `buildSessionProjection`：它会按「窗口内最后一条 compaction」裁剪，而窗口里看不到更新的那条
 *   compaction 时，那段历史就被错误地当成「已被摘要替代」——真机现象是远端上翻时整段自己的消息消失。
 */
export function parseWindowEntries(
	lines: readonly RemoteSessionHistoryLine[],
	seedEntryId?: string,
): { rawMessages: unknown[]; activeEntryIds: string[] | undefined; corruptLines: number; branchAnchorParentId: string | undefined; reachedRoot: boolean; seedApplied: boolean; boundaries: ReadonlyMap<string, { offset: number; parentId: string | null }> } {
	const entries: ParsedEntry[] = [];
	const boundaries = new Map<string, { offset: number; parentId: string | null }>();
	let corruptLines = 0;
	for (const line of lines) {
		if (line.text.trim().length === 0) continue;
		let record: unknown;
		try {
			record = JSON.parse(line.text);
		} catch {
			corruptLines += 1;
			continue;
		}
		if (!isRecord(record) || typeof record.id !== "string" || record.id.length === 0) {
			corruptLines += 1;
			continue;
		}
		boundaries.set(record.id, { offset: line.offset, parentId: typeof record.parentId === "string" ? record.parentId : null });
		entries.push({
			id: record.id,
			parentId: typeof record.parentId === "string" ? record.parentId : null,
			...(typeof record.type === "string" ? { type: record.type } : {}),
			...(isRecord(record.message) ? { message: { role: typeof record.message.role === "string" ? record.message.role : undefined } } : {}),
			raw: record,
		});
	}
	const seed = typeof seedEntryId === "string" && seedEntryId.length > 0 && entries.some((entry) => entry.id === seedEntryId) ? seedEntryId : undefined;
	const leaf = seed === undefined ? entries[entries.length - 1] : entries.find((entry) => entry.id === seed);
	// 链在窗口外的第一个祖先：交给下一页当叶子种子。显式根终止分页，窗口缺行时继续查找。
	const ancestor = leaf === undefined ? seedEntryId : traceBranchAnchorParent(entries, leaf.id);
	const activeEntryIds = leaf === undefined ? undefined : buildActiveBranchEntryIds(entries, leaf.id);
	const activeSet = activeEntryIds === undefined ? undefined : new Set(activeEntryIds);
	// 窗口内叶节点的上下文投影：应用 context_edit（替换正文 / 移出时间线），与本地读同一套语义。
	const projection =
		leaf === undefined
			? undefined
			: buildTimelineProjection(
					entries.flatMap((entry) => (isRecord(entry.raw) ? [entry.raw] : [])),
					leaf.id,
				);
	const projectedById = new Map<string, ProjectedSessionEntry>();
	for (const projected of projection?.projectedEntries ?? []) projectedById.set(projected.entryId, projected);
	const rawMessages: unknown[] = [];
	const projectedEntryIds: string[] = [];
	for (const entry of entries) {
		if (entry.type !== "message") continue;
		const role = entry.message?.role;
		if (!isRoleMessageRole(role)) continue;
		// 链上走不通（窗口外的祖先/失效分支）：不投影。宁可少显示一条，也不把分支归属编出来。
		if (activeSet !== undefined && !activeSet.has(entry.id)) continue;
		const projected = projectedById.get(entry.id);
		// 被 context_edit 的 replacement:null 移出上下文（远端删除）、或已被压缩区间裁掉：不显示。
		if (projected === undefined || projected.excluded || projected.messages.length === 0) continue;
		rawMessages.push(projected.messages[0]);
		projectedEntryIds.push(entry.id);
	}
	return { rawMessages, activeEntryIds: projectedEntryIds, corruptLines, branchAnchorParentId: ancestor ?? undefined, reachedRoot: ancestor === null, seedApplied: seed !== undefined, boundaries };
}

/**
 * 从叶子回溯，返回「第一个落在窗口外的祖先 id」。
 *
 * 这个 id 是下一页的叶子种子：本页的链走到窗口边界就断了，下一页接着往下走，活动链才能跨页连续。
 * 走到 parentId=null 说明已到活动分支根，文件前面仍可能有废弃分支；碰到环（脏文件）时放弃种子，不冒死循环风险。
 */
function traceBranchAnchorParent(entries: readonly ParsedEntry[], leafId: string): string | null | undefined {
	const entryById = new Map<string, ParsedEntry>();
	for (const entry of entries) entryById.set(entry.id, entry);
	const seen = new Set<string>();
	let current: string | null = leafId;
	while (current !== null) {
		if (seen.has(current)) return undefined;
		seen.add(current);
		const entry = entryById.get(current);
		if (entry === undefined) return current;
		if (entry.parentId === null && (!isRecord(entry.raw) || entry.raw.parentId !== null)) return undefined;
		current = entry.parentId;
	}
	return null;
}
