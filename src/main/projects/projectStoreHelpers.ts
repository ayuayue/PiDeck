import { canonicalHostLocatorJson } from "../remote/HostRebindJournal";
import { readSshProjectLocator, type SshProjectLocator } from "../../shared/projectLocation";

/** 端口边界只允许稳定码（设计 §4.4）：与 codec / shared locator 判据的 ssh 读拒绝同码。 */
export const PROJECT_STORE_NEEDS_REPAIR = "PROJECT_STORE_NEEDS_REPAIR";
export const REBIND_UNKNOWN_OUTCOME = "REMOTE_HOST_REBIND_UNKNOWN_OUTCOME";
/**
 * 写事务的三个稳定码（INV-5c，设计 §3.2）。三者不可合并，因为用户/调用方的下一步动作不同：
 * - BUSY：另一个活着的实例正持有本 store 的锁 ⇒ 稍后重试（不是数据错误）；
 * - REVISION_CONFLICT：调用方持有的 revision 令牌已过期 ⇒ 重读磁盘后带新令牌重试；
 * - LOCK_UNWRITABLE：锁文件写不出来（权限/只读盘）⇒ 需要人工处理。
 */
export const PROJECT_STORE_BUSY = "PROJECT_STORE_BUSY";
export const PROJECT_STORE_REVISION_CONFLICT = "PROJECT_STORE_REVISION_CONFLICT";
export const PROJECT_STORE_LOCK_UNWRITABLE = "PROJECT_STORE_LOCK_UNWRITABLE";

/**
 * 远端项目去重键：`hostId + NUL + canonical remotePath`。
 *
 * 同一远端路径在不同主机上是两个项目，所以不能只用路径；NUL 分隔让 hostId 与 path 的拼接
 * 无歧义（hostId 不含 NUL，remotePath 由 codec 校验也不含控制字节）。远端 realpath 原样
 * 区分大小写，不能套 Windows 小写规则。
 */
export function remoteProjectKey(hostId: string, remotePath: string): string {
	return `${hostId}\u0000${remotePath}`;
}

/**
 * 解析规范 JSON 形式的 ssh locator；非 ssh、字段缺失或值域非法都返回 undefined（fail closed）。
 *
 * `readSshProjectLocator` 是写入 / codec / 引用扫描共用的唯一判据（shared 纯契约层），
 * 所以 rebind 补丁的 before/after 也落在同一值域内：判不出来就是 `changed`，绝不写盘。
 */
function parseSshLocator(canonical: string): SshProjectLocator | undefined {
	try {
		return readSshProjectLocator(JSON.parse(canonical));
	} catch {
		return undefined;
	}
}

/**
 * rebind 补丁只允许把 ssh locator 的 `hostId` 换成另一个：`remotePath` 必须原样保留。返回值只
 * 含新 hostId；不合法（非 ssh、hostId 未变、remotePath 被改动或含额外字段）返回 undefined，
 * 由调用方把该记录判 `changed`（收敛侧 STALE_PLAN），绝不写盘。
 */
export function rebindTargetLocator(beforeLocator: string, afterLocator: string): { hostId: string } | undefined {
	const before = parseSshLocator(beforeLocator);
	const after = parseSshLocator(afterLocator);
	if (!before || !after || before.hostId === after.hostId) return undefined;
	return canonicalHostLocatorJson({ ...before, hostId: after.hostId }) === afterLocator ? { hostId: after.hostId } : undefined;
}

export class ProjectStoreNeedsRepairError extends Error {
	readonly code = PROJECT_STORE_NEEDS_REPAIR;

	constructor(message: string) {
		super(message);
		this.name = "ProjectStoreNeedsRepairError";
	}
}

export function errorMessage(error: unknown): string {
	if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") return error.message;
	return String(error);
}
