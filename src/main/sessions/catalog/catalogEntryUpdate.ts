import type { SessionModelPreference, SessionProxyOverride } from "../../../shared/types/session";
import type { SessionCatalogEntry } from "../SessionCatalog";
import { cloneModelPreference, setLocalSessionFilePath } from "./catalogEntryProjection";
import { assignTitleOrigin } from "./catalogTitleOwnership";

export type SessionCatalogPatch = Partial<Pick<SessionCatalogEntry, "title" | "backend" | "updatedAt" | "additionalDirectories">> & {
	model?: SessionModelPreference | null;
	thinkingLevel?: string | null;
	permissionPreset?: string | null;
	/** DSH agent 预设：草稿期预选；null = 清除预选。 */
	agentPreset?: string | null;
	/** ACP 工具预选：草稿期切换；null = 清除预选。 */
	acpToolId?: string | null;
	/** 会话级 ACP 安全策略/模式（如 auto/accept-edits/plan）；null = 清空。 */
	acpMode?: string | null;
	/** ACP 会话身份：激活回写/清理（null = 清空）。 */
	acpSessionId?: string | null;
	/** 外部历史显式固定/认领或按需接入时更新来源。 */
	acpProvenance?: "pideck" | "imported";
	proxy?: SessionProxyOverride | null;
	/** 切到生图后端时甩开 pi 会话文件引用（null = 清空）。 */
	filePath?: string | null;
	piSessionId?: string | null;
	/** fork 身份元数据，仅显式 true 时置位。 */
	forked?: boolean | null;
	/** null = 释放回普通会话，会话本身保留。 */
	sideTask?: boolean | null;
};

const ACP_MODE_MAX_CHARS = 200;

/** 消毒会话级 ACP 安全策略/模式值：非法、空串、超长或含控制字符一律丢弃为 undefined。 */
export function sanitizeAcpMode(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > ACP_MODE_MAX_CHARS) return undefined;
	if (/[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
	return trimmed;
}

/** Called inside the catalog transaction, against the latest resolved entry. */
export function applyPersistedCatalogPatch(entry: SessionCatalogEntry, patch: SessionCatalogPatch): void {
	if (entry.acpOrigin && ((patch.backend !== undefined && patch.backend !== "acp") || (patch.acpToolId !== undefined && patch.acpToolId !== entry.acpToolId) || (patch.acpSessionId !== undefined && patch.acpSessionId !== entry.acpSessionId)))
		throw new Error("Native ACP history is bound to its original tool and session");
	// 空草稿换后端/ACP 工具时，旧预热身份不能用于下一次恢复。
	// 只解除草稿的 runtime 引用，不删除任何后端历史文件或会话。
	if (entry.status === "draft" && ((patch.backend !== undefined && patch.backend !== entry.backend) || (entry.backend === "acp" && patch.acpToolId !== undefined && patch.acpToolId !== entry.acpToolId))) {
		setLocalSessionFilePath(entry, undefined);
		entry.originKey = undefined;
		entry.piSessionId = undefined;
		entry.dshSessionId = undefined;
		entry.acpSessionId = undefined;
		entry.acpMode = undefined;
	}
	if (patch.title !== undefined) {
		entry.title = patch.title;
		assignTitleOrigin(entry, "manual");
	}
	if (patch.model !== undefined) entry.model = cloneModelPreference(patch.model ?? undefined);
	if (patch.thinkingLevel !== undefined) entry.thinkingLevel = patch.thinkingLevel ?? undefined;
	if (patch.permissionPreset !== undefined) entry.permissionPreset = patch.permissionPreset ?? undefined;
	if (patch.agentPreset !== undefined) entry.agentPreset = patch.agentPreset ?? undefined;
	if (patch.acpToolId !== undefined) entry.acpToolId = patch.acpToolId ?? undefined;
	if (patch.acpMode !== undefined) entry.acpMode = sanitizeAcpMode(patch.acpMode);
	if (patch.additionalDirectories !== undefined) entry.additionalDirectories = patch.additionalDirectories.length > 0 ? [...patch.additionalDirectories] : undefined;
	if (patch.acpSessionId !== undefined) entry.acpSessionId = patch.acpSessionId ?? undefined;
	if (patch.acpProvenance === "pideck" || patch.acpProvenance === "imported") entry.acpProvenance = patch.acpProvenance;
	if (patch.backend !== undefined) entry.backend = patch.backend;
	if (patch.filePath !== undefined || patch.backend === "dsh" || patch.backend === "imagegen") {
		setLocalSessionFilePath(entry, patch.filePath ?? undefined);
	}
	if (patch.piSessionId !== undefined) entry.piSessionId = patch.piSessionId ?? undefined;
	if (patch.forked === true) entry.forked = true;
	if (patch.sideTask !== undefined) entry.sideTask = patch.sideTask ? true : undefined;
	if (patch.proxy !== undefined) entry.proxy = patch.proxy ?? undefined;
	entry.updatedAt = patch.updatedAt ?? Date.now();
}

/** 内存匿名会话（noSession）的就地字段补丁：与持久化补丁保持同口径，不写盘。 */
export function applyTransientCatalogPatch(transient: SessionCatalogEntry, patch: SessionCatalogPatch): void {
	if (transient.status === "draft" && ((patch.backend !== undefined && patch.backend !== transient.backend) || (transient.backend === "acp" && patch.acpToolId !== undefined && patch.acpToolId !== transient.acpToolId))) {
		transient.acpMode = undefined;
	}
	if (patch.title !== undefined) {
		transient.title = patch.title;
		assignTitleOrigin(transient, "manual");
	}
	if (patch.model !== undefined) transient.model = cloneModelPreference(patch.model ?? undefined);
	if (patch.thinkingLevel !== undefined) transient.thinkingLevel = patch.thinkingLevel ?? undefined;
	if (patch.permissionPreset !== undefined) transient.permissionPreset = patch.permissionPreset ?? undefined;
	if (patch.agentPreset !== undefined) transient.agentPreset = patch.agentPreset ?? undefined;
	if (patch.acpToolId !== undefined) transient.acpToolId = patch.acpToolId ?? undefined;
	if (patch.acpMode !== undefined) transient.acpMode = sanitizeAcpMode(patch.acpMode);
	if (patch.acpProvenance === "pideck" || patch.acpProvenance === "imported") transient.acpProvenance = patch.acpProvenance;
	if (patch.backend !== undefined) transient.backend = patch.backend;
	// 切到生图/DSH 后端时需甩开 Pi 文件定位；路径变更时同步规范 locator。
	if (patch.filePath !== undefined || patch.backend === "dsh" || patch.backend === "imagegen") {
		setLocalSessionFilePath(transient, patch.filePath ?? undefined);
	}
	if (patch.piSessionId !== undefined) transient.piSessionId = patch.piSessionId ?? undefined;
	if (patch.forked === true) transient.forked = true;
	if (patch.sideTask !== undefined) transient.sideTask = patch.sideTask ? true : undefined;
	// null = 清除覆盖恢复跟随全局
	if (patch.proxy !== undefined) transient.proxy = patch.proxy ?? undefined;
	transient.updatedAt = patch.updatedAt ?? Date.now();
}
