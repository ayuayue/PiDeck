import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { settingsModalSource } from "./helpers/settingsModalSources.mjs";

const { summarizeSettingsUnsavedChanges, formatSettingsUnsavedMessage, dirtySettingsTabIds } = loadTsCommonJs("src/renderer/src/components/app/settings/unsavedChangesSummary.ts");
const i18n = loadTsCommonJs("src/renderer/src/i18n.ts");
const settingsModal = settingsModalSource;

test("关闭确认列出全部变更项（按设置页顺序），不再只点第一条", () => {
	const summary = summarizeSettingsUnsavedChanges({
		dirtyFields: ["gitCommitMessageModel", "theme", "gitCommitMessageProvider"],
	});
	assert.equal(summary.totalCount, 2);
	// Git 模型相关字段合成一项；目录顺序「外观 → Git」：主题在前。
	// 模块经 VM 加载，对象跨 realm，比较时先映射成 [tabKey, itemKey] 原生数组。
	assert.deepEqual(JSON.parse(JSON.stringify(summary.items.map((i) => [i.tabKey, i.itemKey]))), [
		["settings.tabs.appearance", "settings.theme"],
		["settings.tabs.git", "settings.gitCommitMessageModel"],
	]);
});

test("单项变更时 items 只含一项，tabKey/itemKey 指向该项", () => {
	const summary = summarizeSettingsUnsavedChanges({
		dirtyFields: ["gitCommitMessageModel", "gitCommitMessageProvider"],
	});
	assert.equal(summary.totalCount, 1);
	assert.deepEqual(JSON.parse(JSON.stringify(summary.items.map((i) => [i.tabKey, i.itemKey]))), [["settings.tabs.git", "settings.gitCommitMessageModel"]]);
});

test("视觉桥脏标记挂到视觉桥 tab，而不是当成未知 AppSettings 字段", () => {
	const summary = summarizeSettingsUnsavedChanges({
		dirtyFields: [],
		visionDirty: true,
	});
	assert.equal(summary.totalCount, 1);
	assert.deepEqual(JSON.parse(JSON.stringify(summary.items.map((i) => [i.tabKey, i.itemKey]))), [["settings.tabs.vision", "settings.vision.section"]]);
});

test("webServiceRequiresAuth 变更指向连接手机的访问令牌项", () => {
	const summary = summarizeSettingsUnsavedChanges({
		dirtyFields: ["webServiceRequiresAuth"],
	});
	assert.equal(summary.totalCount, 1);
	assert.deepEqual(JSON.parse(JSON.stringify(summary.items.map((i) => [i.tabKey, i.itemKey]))), [["settings.tabs.phone", "settings.webUseTokenAuth"]]);
});

test("未建目录的内部字段合成「其他选项」，不按 Set 插入顺序抢第一条", () => {
	const summary = summarizeSettingsUnsavedChanges({
		dirtyFields: ["sidebarExpandedProjectIds", "language"],
	});
	assert.equal(summary.totalCount, 2);
	assert.deepEqual(JSON.parse(JSON.stringify(summary.items.map((i) => [i.tabKey, i.itemKey]))), [
		["settings.tabs.common", "settings.language"],
		["settings.tabs.common", "settings.unsavedUnknownItem"],
	]);
});

test("无任何脏来源时返回 null（关闭时不弹确认）", () => {
	assert.equal(summarizeSettingsUnsavedChanges({ dirtyFields: [], visionDirty: false, imageGenDirty: false, videoGenDirty: false, acpDirty: false }), null);
});

test("生视频/ACP 脏标记纳入关闭确认摘要与 tab 黄点（不再静默丢失）", () => {
	// 回归：此前 videoGenDirty/acpDirty 漏算，改完生视频供应商或 ACP 工具表直接关弹窗不弹确认
	const summary = summarizeSettingsUnsavedChanges({ dirtyFields: [], imageGenDirty: false, videoGenDirty: true, acpDirty: true });
	assert.equal(summary.totalCount, 2);
	assert.deepEqual(JSON.parse(JSON.stringify(summary.items.map((i) => [i.tabKey, i.itemKey]))), [
		["settings.tabs.videogen", "settings.tabs.videogen"],
		["settings.tabs.acp", "settings.tabs.acp"],
	]);
	// 关闭/安装前检查的脏源合并判定在 SettingsModal 里，验证四个独立草稿全部接入
	assert.match(settingsModal, /hasIndependentDraftsDirty = visionDraft\.dirty \|\| imageGenDirty \|\| videoGenDirty \|\| acpDirty/);
	assert.match(settingsModal, /dirtySettingsTabIds\(\{ dirtyFields, visionDirty: visionDraft\.dirty, imageGenDirty, videoGenDirty, acpDirty \}\)/);
});

test("中文关闭文案带 tab 和项名；多项只展开第一条并带总数（单行兜底文案）", () => {
	i18n.setI18nLocale("zh-CN");
	const one = formatSettingsUnsavedMessage(summarizeSettingsUnsavedChanges({ dirtyFields: ["theme"] }), i18n.t);
	assert.equal(one, "「外观设置」的「主题」尚未保存，是否在关闭前保存？");

	const more = formatSettingsUnsavedMessage(summarizeSettingsUnsavedChanges({ dirtyFields: ["theme", "language"] }), i18n.t);
	assert.equal(more, "「常用设置」的「语言」等共 2 项尚未保存，是否在关闭前保存？");
});

test("终端字段纳入关闭确认摘要与侧栏黄点（Wave 6）", () => {
	const summary = summarizeSettingsUnsavedChanges({ dirtyFields: ["terminalTheme", "terminalStartupCommand"] });
	assert.ok(summary, "terminal dirty 必须生成摘要");
	assert.equal(summary.totalCount, 2);
	// TranslationKey 是 TS 私有 brand 的字面量联合（结构相等但引用不等），与既有用例一致走 JSON 序列化比较
	assert.deepEqual(JSON.parse(JSON.stringify(summary.items.map((i) => [i.tabKey, i.itemKey]))), [
		["settings.tabs.terminal", "settings.terminal.theme"],
		["settings.tabs.terminal", "settings.terminal.startupCommand"],
	]);
	const tabs = dirtySettingsTabIds({ dirtyFields: ["terminalCursorStyle"] });
	assert.ok(tabs.has("terminal"), "terminal 必须出现在黄点集合");
});

test("skillSediment 字段纳入关闭确认摘要与侧栏黄点", () => {
	const summary = summarizeSettingsUnsavedChanges({ dirtyFields: ["skillSediment"] });
	assert.ok(summary);
	assert.equal(summary.totalCount, 1);
	assert.deepEqual(JSON.parse(JSON.stringify(summary.items.map((i) => [i.tabKey, i.itemKey]))), [["settings.tabs.skillsediment", "settings.tabs.skillsediment"]]);
	const tabs = dirtySettingsTabIds({ dirtyFields: ["skillSediment"] });
	assert.ok(tabs.has("skillsediment"));
});

test("SettingsModal 关闭确认渲染完整变更列表（intro + 两区分区 items 合并）", () => {
	assert.match(settingsModal, /formatSettingsUnsavedMessage/);
	assert.match(settingsModal, /summarizeSettingsUnsavedChanges/);
	assert.match(settingsModal, /settings\.unsavedListIntro/);
	// 合并列表：系统设置 + 配置管理两区未保存项统一渲染（不允许回退到只显示单条）
	assert.match(settingsModal, /mergedUnsavedItems\.map/);
	assert.match(settingsModal, /computeDirtyFields/);
	// 旧的「只显示单条 + totalCount」描述不再作为列表唯一来源
	assert.doesNotMatch(settingsModal, /AlertDialogDescription>\{unsavedCloseMessage\}/);
});
