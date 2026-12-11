import { access } from "node:fs/promises";
import type { SessionRecord } from "../../shared/types";
import { mapLimited } from "./scanner/sessionRootEnumeration";

/** 列表死链判定允许 2s 陈旧，但冷缓存探测也不能同步阻塞 Electron 主进程。 */
const SESSION_FILE_LIVENESS_TTL_MS = 2_000;
const SESSION_FILE_LIVENESS_CACHE_MAX = 2_000;
const SESSION_FILE_LIVENESS_CONCURRENCY = 8;
const cache = new Map<string, { result: Promise<boolean>; expires: number }>();

/** 缓存进行中的探测和结果；同路径并发读取只发起一次 access。 */
export function sessionFileExistsCached(filePath: string, now: number = Date.now()): Promise<boolean> {
	const cached = cache.get(filePath);
	if (cached && cached.expires > now) return cached.result;
	const entry = { result: Promise.resolve(false), expires: Number.POSITIVE_INFINITY };
	entry.result = access(filePath)
		.then(
			() => true,
			() => false,
		)
		.then((exists) => {
			entry.expires = now + SESSION_FILE_LIVENESS_TTL_MS;
			return exists;
		});
	if (cache.size >= SESSION_FILE_LIVENESS_CACHE_MAX) cache.clear();
	cache.set(filePath, entry);
	return entry.result;
}

/** 保留原有死链/运行时豁免与列表顺序，不探测 UNC、WSL 或宿主后端的路径。 */
export async function filterLiveSessionRecords(records: SessionRecord[], hasLiveRuntime: (id: string) => boolean): Promise<SessionRecord[]> {
	const visible = await mapLimited(records, SESSION_FILE_LIVENESS_CONCURRENCY, async (record) => {
		if (!record.filePath || record.backend === "dsh" || record.backend === "acp" || record.environment === "wsl" || record.filePath.startsWith("\\\\") || hasLiveRuntime(record.id)) return true;
		const exists = await sessionFileExistsCached(record.filePath);
		// 探测等待期间可能刚绑定尚未落盘的 standby，不能把新聚焦会话剔除。
		return exists || hasLiveRuntime(record.id);
	});
	return records.filter((_record, index) => visible[index]);
}

/** 清空缓存；未完成的旧探测不会重新插入缓存。 */
export function clearSessionFileLivenessCache(): void {
	cache.clear();
}
