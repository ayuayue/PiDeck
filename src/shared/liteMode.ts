/**
 * 极简模式：一个开关压住常驻开销，而不是再造一套「隐藏界面」。
 *
 * 磁盘只存 `liteMode` 布尔。开启时由 `applyLiteMode` 在读取边界叠加覆盖：
 * 关掉 standby 预热、输入预测、自动标题、公告弹窗，把闲置释放收紧到
 * 保留 0 个、1 分钟超时，并并入一批模块入口隐藏。被覆盖的原值留在磁盘，
 * 关掉开关后 `get()` 不再叠加，原设置原样回来——不写第二份配置、不需要快照。
 *
 * 为什么是读取时覆盖而不是打开时改写那些字段：用户在极简模式里调过的
 * 「保留数量 / 已隐藏模块」不该在关掉极简时被回滚成打开前的旧值，也不该
 * 在打开时被静默改掉。覆盖只在开关为真时生效，两边都可重入。
 *
 * 不杀正在跑的会话、不删配置。标题与 standby 的进程侧只在新建/重启 Agent
 * 时读这份覆盖后的值（与它们原本的生效时机一致）；闲置释放、公告、入口隐藏
 * 读的就是同一份，下一轮即生效。
 */
import { HIDEABLE_MODULE_IDS, normalizeHiddenModules, type HideableModuleId } from "./hiddenModules";

/**
 * 极简模式并入隐藏的模块。不含 `respondingTips`：那只是几行文案，藏了不省内存。
 * 清单必须是 HIDEABLE_MODULE_IDS 的子集，否则 `isModuleHidden` 的类型对不上，
 * 测试 `liteMode.test.mjs` 会红。
 */
export const LITE_MODE_HIDDEN_MODULES = ["im", "pet", "vision", "imagegen", "videogen", "acp", "hostplugins", "git", "usage", "process", "dsh", "automation", "agents", "favorites"] as const satisfies readonly HideableModuleId[];

/** 极简模式的闲置释放：一个不留，连续闲置 1 分钟即可释放（当前正在看的会话仍豁免）。 */
export const LITE_MODE_IDLE_KEEP_COUNT = 0;
export const LITE_MODE_IDLE_TIMEOUT_MIN = 1;

/** 极简模式覆盖的字段。调用方用它判断「这一项现在不由用户值决定」。 */
export const LITE_MODE_OVERRIDDEN_FIELDS = ["standbyRuntimeEnabled", "promptSuggestionEnabled", "autoSessionTitle", "announcementNotificationEnabled", "idleAgentAutoRelease", "idleAgentKeepCount", "idleAgentTimeoutMin", "hiddenModules"] as const;

export type LiteModeOverriddenField = (typeof LITE_MODE_OVERRIDDEN_FIELDS)[number];

export type LiteModeSettings = {
	liteMode?: boolean;
	standbyRuntimeEnabled?: boolean;
	promptSuggestionEnabled?: boolean;
	autoSessionTitle: boolean;
	announcementNotificationEnabled: boolean;
	idleAgentAutoRelease: boolean;
	idleAgentKeepCount: number;
	idleAgentTimeoutMin: number;
	hiddenModules?: string[];
};

/** 开关只接受布尔；缺省与脏值都是关，避免旧 settings.json 或缺字段被误开。 */
export function normalizeLiteMode(value: unknown): boolean {
	return value === true;
}

/**
 * 把极简模式覆盖叠加到一份已校验的设置上，返回新对象（不改入参）。
 * 开关未开时原样返回，让调用方可以跳过拷贝。
 * `hiddenModules` 是并集：用户自己藏的项在关掉极简后仍然藏着。
 */
export function applyLiteMode<T extends LiteModeSettings>(settings: T): T {
	if (settings.liteMode !== true) return settings;
	const hidden = new Set(settings.hiddenModules ?? []);
	for (const id of LITE_MODE_HIDDEN_MODULES) hidden.add(id);
	return {
		...settings,
		standbyRuntimeEnabled: false,
		promptSuggestionEnabled: false,
		autoSessionTitle: false,
		announcementNotificationEnabled: false,
		idleAgentAutoRelease: true,
		idleAgentKeepCount: LITE_MODE_IDLE_KEEP_COUNT,
		idleAgentTimeoutMin: LITE_MODE_IDLE_TIMEOUT_MIN,
		hiddenModules: [...hidden],
	};
}

/** 开启时这些字段的界面值由极简模式决定，单项开关应禁用并说明原因。 */
export function isLiteModeOverridden(settings: { liteMode?: boolean }, field: LiteModeOverriddenField): boolean {
	return settings.liteMode === true && LITE_MODE_OVERRIDDEN_FIELDS.includes(field);
}

/** 供测试/类型侧确认隐藏清单没有写出可隐藏模块之外的 id。 */
export function liteModeHiddenModulesAreKnown(): boolean {
	const known = new Set<string>(HIDEABLE_MODULE_IDS);
	return LITE_MODE_HIDDEN_MODULES.every((id) => known.has(id));
}

/** 极简模式覆盖字段的用户原值快照（隐藏模块拷贝一份，避免引用共享）。 */
export type LiteModeOverriddenValues = {
	standbyRuntimeEnabled?: boolean;
	promptSuggestionEnabled?: boolean;
	autoSessionTitle: boolean;
	announcementNotificationEnabled: boolean;
	idleAgentAutoRelease: boolean;
	idleAgentKeepCount: number;
	idleAgentTimeoutMin: number;
	hiddenModules: string[];
};

/** 取出极简模式覆盖字段的当前值，供草稿在开关切换时恢复用户原值。 */
export function pickLiteModeOverriddenFields(settings: LiteModeSettings): LiteModeOverriddenValues {
	const values: LiteModeOverriddenValues = {
		autoSessionTitle: settings.autoSessionTitle,
		announcementNotificationEnabled: settings.announcementNotificationEnabled,
		idleAgentAutoRelease: settings.idleAgentAutoRelease,
		idleAgentKeepCount: settings.idleAgentKeepCount,
		idleAgentTimeoutMin: settings.idleAgentTimeoutMin,
		hiddenModules: [...(settings.hiddenModules ?? [])],
	};
	if (settings.standbyRuntimeEnabled !== undefined) values.standbyRuntimeEnabled = settings.standbyRuntimeEnabled;
	if (settings.promptSuggestionEnabled !== undefined) values.promptSuggestionEnabled = settings.promptSuggestionEnabled;
	return values;
}

/** 把极简模式覆盖字段恢复成给定快照；未出现在快照里的可选字段回落为未设置。 */
export function restoreLiteModeOverriddenFields<T extends LiteModeSettings>(settings: T, values: LiteModeOverriddenValues | null | undefined): T {
	if (!values) return settings;
	const restored: T = { ...settings, ...values, hiddenModules: [...values.hiddenModules] };
	if (!("standbyRuntimeEnabled" in values)) delete restored.standbyRuntimeEnabled;
	if (!("promptSuggestionEnabled" in values)) delete restored.promptSuggestionEnabled;
	return restored;
}

/**
 * 写入边界过滤：极简模式生效时，渲染层草稿里的覆盖值不能落盘。
 * 标量覆盖字段直接丢弃；`hiddenModules` 只保留用户自己的改动——
 * 磁盘上原本已隐藏的项继续保留，只剥离极简模式并入的项。
 */
export function filterLiteModeOverriddenPatch<T extends Partial<LiteModeSettings>>(patch: T, current: LiteModeSettings): T {
	const nextLite = "liteMode" in patch ? patch.liteMode === true : current.liteMode === true;
	if (!nextLite) return patch;
	const next: Record<string, unknown> = { ...patch };
	for (const field of LITE_MODE_OVERRIDDEN_FIELDS) {
		if (field === "hiddenModules") continue;
		delete next[field];
	}
	if ("hiddenModules" in next) {
		const raw = new Set(current.hiddenModules ?? []);
		const lite = new Set<string>(LITE_MODE_HIDDEN_MODULES);
		next.hiddenModules = normalizeHiddenModules(next.hiddenModules).filter((id) => !lite.has(id) || raw.has(id));
	}
	return next as T;
}
