/**
 * 侧栏「父会话 → 子项」索引（纯函数，零 React 依赖，可单测）。
 *
 * 为什么独立于项目顶层列表存在：分组改造前只有 `SessionTree` 用 `getProjectAgentSessionDisplay`
 * 顺带算出子代理列表，而那个函数的输入是「过滤掉已入组会话、过滤掉关联子会话之后的项目行」——
 * 父会话一旦入组，父行从输入里消失，它的 pi 子代理 / Codex 子代理 / 关联子会话就在项目树里失去挂载点，
 * 而分组行又没渲染子项，于是子项从整个侧栏消失、父行右侧计数胶囊也没了。
 *
 * 这里把父子关联只建立在 catalog 会话记录 + 关联关系表上，与「父行显示在项目列表还是分组里」解耦：
 * - 关联子会话（linkedSessions 的 start_session 子对话）：按同项目 parentSessionId 挂靠（与 SessionTree 同口径）；
 * - pi 子会话（parentSessionPath）：按归一化路径匹配父会话 filePath → 父会话 catalog id；
 * - Codex 子代理（codexThreadSource === "subagent"）：按 codexParentThreadId 匹配父会话 codexSessionId ?? id。
 * 注意：不用 `record.parentSessionId`——它只在 mergeScanned 当次返回值上临时计算，不进 catalog entry。
 */
import { getSessionEnvironment } from "../../../../shared/sessionIdentity";
import type { SessionRecord, SessionSummary } from "../../../../shared/types";
import type { LinkedSessionLink } from "../../../../shared/types/linkedSessions";
import { normalizeSessionPathForCompare } from "../../agentListDisplay";
import { sessionRecordToSummary } from "../../atoms/session-selectors";
import { groupLinkedChildren } from "./activitySessionsModel";

export type SessionChildIndex = {
	/** 关联子会话按父会话 id 分组（未归档、无环、同项目、兄弟按关系创建时间排序）。 */
	linkedChildrenByParent: ReadonlyMap<string, readonly SessionRecord[]>;
	/** 已挂到同项目父会话下的关联子会话 id（项目顶层不再平铺）。 */
	linkedChildIds: ReadonlySet<string>;
	/** 以「当前子会话 id」为键的关联关系（含别名解析），供 SessionChildBranch 逐行读取状态/回报。 */
	linkByChildId: ReadonlyMap<string, LinkedSessionLink>;
	/** pi 子会话按父会话 catalog id 索引，按 updatedAt 降序。 */
	piSubagentsByParentId: ReadonlyMap<string, readonly SessionSummary[]>;
	/** Codex 子代理按父会话 catalog id 索引，按 updatedAt 降序。 */
	codexSubagentsByParentId: ReadonlyMap<string, readonly SessionSummary[]>;
};

function pushToMap<T>(map: Map<string, T[]>, key: string, value: T): void {
	const list = map.get(key);
	if (list) list.push(value);
	else map.set(key, [value]);
}

function sortByUpdatedAtDesc(rows: SessionSummary[]): SessionSummary[] {
	return rows.sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id));
}

export function buildSessionChildIndex(records: readonly SessionRecord[], linkByChildId: ReadonlyMap<string, LinkedSessionLink>): SessionChildIndex {
	const recordsById = new Map<string, SessionRecord>();
	for (const record of records) recordsById.set(record.id, record);

	// 链接表可能仍存草稿期旧 id（随后被 catalog 合并进 mergedSessionIds）：先按别名解析回当前记录 id。
	const linkForRecord = (record: SessionRecord): LinkedSessionLink | undefined => {
		const direct = linkByChildId.get(record.id);
		if (direct) return direct;
		for (const aliasId of record.mergedSessionIds ?? []) {
			const byAlias = linkByChildId.get(aliasId);
			if (byAlias) return byAlias;
		}
		return undefined;
	};

	// 关联子会话按项目分桶再嵌套：与 SessionTree 每个项目列表单独 groupLinkedChildren 的结果一致，
	// 避免跨项目链接在子会话所属项目顶层仍平铺、又在分组里重复挂一次。
	const recordsByProject = new Map<string, SessionRecord[]>();
	for (const record of records) pushToMap(recordsByProject, record.projectId, record);

	const linkedChildrenByParent = new Map<string, readonly SessionRecord[]>();
	const linkedChildIds = new Set<string>();
	const normalizedLinkByChildId = new Map<string, LinkedSessionLink>();
	for (const bucket of recordsByProject.values()) {
		const grouped = groupLinkedChildren(bucket, (sessionId) => {
			const record = recordsById.get(sessionId);
			return record ? linkForRecord(record) : undefined;
		});
		for (const [parentId, children] of grouped.childrenByParent) {
			linkedChildrenByParent.set(parentId, children);
			for (const child of children) {
				linkedChildIds.add(child.id);
				const link = linkForRecord(child);
				if (link) normalizedLinkByChildId.set(child.id, link);
			}
		}
	}

	const summaries: SessionSummary[] = [];
	for (const record of records) {
		const summary = sessionRecordToSummary(record);
		if (summary) summaries.push(summary);
	}
	const byUpdatedAtDesc = [...summaries].sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id));

	// pi 子会话：parentSessionPath 按环境 + 规范化路径建索引（Windows 盘符/UNC 折大小写由 canonicalizeSessionPath 负责）。
	const parentIdByEnvPath = new Map<string, string>();
	for (const summary of byUpdatedAtDesc) {
		if (!summary.filePath) continue;
		for (const env of ["native", "wsl"] as const) {
			const key = `${env}:${normalizeSessionPathForCompare(summary.filePath, env)}`;
			if (!parentIdByEnvPath.has(key)) parentIdByEnvPath.set(key, summary.id);
		}
	}

	const piSubagentsMutable = new Map<string, SessionSummary[]>();
	for (const summary of byUpdatedAtDesc) {
		if (!summary.parentSessionPath) continue;
		const env = getSessionEnvironment(summary);
		const fallbackEnv = env === "wsl" ? "native" : "wsl";
		const primaryKey = `${env}:${normalizeSessionPathForCompare(summary.parentSessionPath, env)}`;
		const fallbackKey = `${fallbackEnv}:${normalizeSessionPathForCompare(summary.parentSessionPath, fallbackEnv)}`;
		const parentId = parentIdByEnvPath.get(primaryKey) ?? parentIdByEnvPath.get(fallbackKey);
		if (parentId && parentId !== summary.id) pushToMap(piSubagentsMutable, parentId, summary);
	}

	// Codex 子代理：父键与 agentListDisplay.getCodexParentKey 一致（codexSessionId ?? id）。
	const codexParentIdByThreadKey = new Map<string, string>();
	for (const summary of byUpdatedAtDesc) {
		if (summary.codexThreadSource === "subagent") continue;
		const threadKey = summary.codexSessionId ?? summary.id;
		if (!codexParentIdByThreadKey.has(threadKey)) codexParentIdByThreadKey.set(threadKey, summary.id);
	}
	const codexSubagentsMutable = new Map<string, SessionSummary[]>();
	for (const summary of byUpdatedAtDesc) {
		if (summary.codexThreadSource !== "subagent" || !summary.codexParentThreadId) continue;
		const parentId = codexParentIdByThreadKey.get(summary.codexParentThreadId);
		if (parentId && parentId !== summary.id) pushToMap(codexSubagentsMutable, parentId, summary);
	}

	const piSubagentsByParentId = new Map<string, readonly SessionSummary[]>();
	for (const [parentId, rows] of piSubagentsMutable) piSubagentsByParentId.set(parentId, sortByUpdatedAtDesc(rows));
	const codexSubagentsByParentId = new Map<string, readonly SessionSummary[]>();
	for (const [parentId, rows] of codexSubagentsMutable) codexSubagentsByParentId.set(parentId, sortByUpdatedAtDesc(rows));

	return {
		linkedChildrenByParent,
		linkedChildIds,
		linkByChildId: normalizedLinkByChildId,
		piSubagentsByParentId,
		codexSubagentsByParentId,
	};
}
