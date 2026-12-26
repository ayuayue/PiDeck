/**
 * 会话自动归档设置子契约（Issue #655）：默认值、校验与磁盘/patch 归一规则同源。
 * 拆出原因同 webRemoteSettings.ts：`settings.ts` 与 `SettingsStore.ts` 均属存量巨文件（行数只准降不准升）。
 */

/** 阈值预设档位（天） */
export const SESSION_AUTO_ARCHIVE_PRESET_DAYS = [3, 7, 14, 30] as const;
/** 默认未活动阈值（天） */
export const SESSION_AUTO_ARCHIVE_DEFAULT_DAYS = 14;
/** 自定义阈值下限（天） */
export const SESSION_AUTO_ARCHIVE_MIN_DAYS = 1;
/** 自定义阈值上限（天） */
export const SESSION_AUTO_ARCHIVE_MAX_DAYS = 365;

export type SessionAutoArchivePresetDays = (typeof SESSION_AUTO_ARCHIVE_PRESET_DAYS)[number];

export type SessionAutoArchiveSettings = {
	/** 是否开启闲置会话自动归档（默认关闭） */
	sessionAutoArchiveEnabled: boolean;
	/** 未活动阈值（天，整数 1–365，默认 14） */
	sessionAutoArchiveOlderThanDays: number;
	/** 是否跳过置顶会话（默认开启） */
	sessionAutoArchiveExcludePinned: boolean;
};

export function createDefaultSessionAutoArchiveSettings(): SessionAutoArchiveSettings {
	return {
		sessionAutoArchiveEnabled: false,
		sessionAutoArchiveOlderThanDays: SESSION_AUTO_ARCHIVE_DEFAULT_DAYS,
		sessionAutoArchiveExcludePinned: true,
	};
}

/** 校验阈值天数：仅接受 1–365 范围内的有限整数；非法值返回 undefined（供 UI 提示）。 */
export function parseSessionAutoArchiveDays(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) return undefined;
	if (value < SESSION_AUTO_ARCHIVE_MIN_DAYS || value > SESSION_AUTO_ARCHIVE_MAX_DAYS) return undefined;
	return value;
}

/** 归一阈值天数：非法/越界值统一回退默认 14 天。 */
export function normalizeSessionAutoArchiveDays(value: unknown): number {
	return parseSessionAutoArchiveDays(value) ?? SESSION_AUTO_ARCHIVE_DEFAULT_DAYS;
}

export function isSessionAutoArchivePresetDays(days: number): days is SessionAutoArchivePresetDays {
	return (SESSION_AUTO_ARCHIVE_PRESET_DAYS as readonly number[]).includes(days);
}

/** 从磁盘 settings.json 读入后归一：开关严格按布尔语义收窄，老配置缺省保持默认（关 / 14 天 / 跳过置顶）。 */
export function applySessionAutoArchiveSettingsFromDisk(target: SessionAutoArchiveSettings, parsed: Partial<SessionAutoArchiveSettings>): void {
	target.sessionAutoArchiveEnabled = parsed.sessionAutoArchiveEnabled === true;
	target.sessionAutoArchiveOlderThanDays = normalizeSessionAutoArchiveDays(parsed.sessionAutoArchiveOlderThanDays);
	target.sessionAutoArchiveExcludePinned = parsed.sessionAutoArchiveExcludePinned !== false;
}

/** 渲染层 patch 清洗：脏布尔值丢弃保留原值，非法天数回退默认 14 天。 */
export function sanitizeSessionAutoArchivePatch(patch: Partial<SessionAutoArchiveSettings>): void {
	if ("sessionAutoArchiveEnabled" in patch && typeof patch.sessionAutoArchiveEnabled !== "boolean") {
		delete patch.sessionAutoArchiveEnabled;
	}
	if ("sessionAutoArchiveOlderThanDays" in patch) {
		patch.sessionAutoArchiveOlderThanDays = normalizeSessionAutoArchiveDays(patch.sessionAutoArchiveOlderThanDays);
	}
	if ("sessionAutoArchiveExcludePinned" in patch && typeof patch.sessionAutoArchiveExcludePinned !== "boolean") {
		delete patch.sessionAutoArchiveExcludePinned;
	}
}
