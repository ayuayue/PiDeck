/**
 * 极简模式：磁盘只存开关，读取时叠加覆盖，关掉即恢复。
 * 覆盖必须可重入，隐藏模块是并集（用户自己藏的项关掉极简后仍然藏着）。
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { applyLiteMode, filterLiteModeOverriddenPatch, liteModeHiddenModulesAreKnown, LITE_MODE_HIDDEN_MODULES, LITE_MODE_IDLE_KEEP_COUNT, LITE_MODE_IDLE_TIMEOUT_MIN, normalizeLiteMode, pickLiteModeOverriddenFields, restoreLiteModeOverriddenFields } = loadTsCommonJs("src/shared/liteMode.ts");
const { createDefaultAppSettings } = loadTsCommonJs("src/shared/types/settings.ts");
const { planIdleAgentRelease } = loadTsCommonJs("src/main/sessions/IdleAgentReleaser.ts");

function base() {
	return {
		liteMode: false,
		standbyRuntimeEnabled: true,
		promptSuggestionEnabled: true,
		autoSessionTitle: true,
		announcementNotificationEnabled: true,
		idleAgentAutoRelease: false,
		idleAgentKeepCount: 3,
		idleAgentTimeoutMin: 10,
		hiddenModules: ["git"],
	};
}

test("隐藏清单都是已知可隐藏模块", () => {
	assert.equal(liteModeHiddenModulesAreKnown(), true);
	assert.ok(LITE_MODE_HIDDEN_MODULES.includes("im"));
	assert.equal(LITE_MODE_HIDDEN_MODULES.includes("respondingTips"), false);
});

test("开关未开时原样返回，不拷贝", () => {
	const settings = base();
	assert.equal(applyLiteMode(settings), settings);
	assert.equal(normalizeLiteMode(undefined), false);
	assert.equal(normalizeLiteMode("true"), false);
	assert.equal(normalizeLiteMode(true), true);
});

test("开启后覆盖常驻开销，并集隐藏模块，不改入参", () => {
	const settings = { ...base(), liteMode: true };
	const applied = applyLiteMode(settings);
	assert.equal(applied.standbyRuntimeEnabled, false);
	assert.equal(applied.promptSuggestionEnabled, false);
	assert.equal(applied.autoSessionTitle, false);
	assert.equal(applied.announcementNotificationEnabled, false);
	assert.equal(applied.idleAgentAutoRelease, true);
	assert.equal(applied.idleAgentKeepCount, LITE_MODE_IDLE_KEEP_COUNT);
	assert.equal(applied.idleAgentTimeoutMin, LITE_MODE_IDLE_TIMEOUT_MIN);
	assert.ok(applied.hiddenModules.includes("git"));
	assert.ok(applied.hiddenModules.includes("im"));
	assert.equal(settings.idleAgentKeepCount, 3, "不改入参");
	const again = applyLiteMode(applied);
	assert.deepEqual(JSON.parse(JSON.stringify(again)), JSON.parse(JSON.stringify(applied)), "可重入：再叠一次字段不变");
});

test("保留 0 时释放全部已超时且不在看的闲置会话", () => {
	const now = 1_000_000;
	const min = 60_000;
	const tabs = [
		{ id: "focus", projectId: "p", cwd: "/w", title: "focus", status: "idle", createdAt: 1 },
		{ id: "old", projectId: "p", cwd: "/w", title: "old", status: "idle", createdAt: 1 },
		{ id: "older", projectId: "p", cwd: "/w", title: "older", status: "idle", createdAt: 1 },
	];
	const prev = new Map([
		["focus", now - 10 * min],
		["old", now - 5 * min],
		["older", now - 8 * min],
	]);
	const plan = planIdleAgentRelease(tabs, prev, now, {
		autoRelease: true,
		keepCount: 0,
		timeoutMs: min,
		focusedAgentId: "focus",
	});
	assert.deepEqual([...plan.toRelease].sort(), ["old", "older"]);
});

function makeStore(t) {
	const root = mkdtempSync(join(tmpdir(), "pideck-lite-mode-"));
	const userData = join(root, "userData");
	const home = join(root, "home");
	mkdirSync(userData);
	mkdirSync(home);
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const { SettingsStore } = loadTsCommonJs("src/main/settings/SettingsStore.ts", {
		stubs: {
			electron: {
				app: { getPath: (key) => (key === "userData" ? userData : home) },
				BrowserWindow: class {},
				Menu: { setApplicationMenu: () => undefined },
			},
			"../logging/sharedLogger": { getAppLogger: () => undefined },
			"../git/gitExecutable": { setConfiguredGitPath: () => undefined },
		},
	});
	return { SettingsStore, filePath: join(userData, "settings.json") };
}

test("默认关闭，且共享默认值带上这个字段", async (t) => {
	assert.equal(createDefaultAppSettings().liteMode, false);
	const { SettingsStore } = makeStore(t);
	const store = new SettingsStore();
	await store.load();
	assert.equal(store.get().liteMode, false);
	assert.equal(store.get().standbyRuntimeEnabled, false);
});

test("开启只改开关落盘，get() 叠加覆盖，关掉后原值回来", async (t) => {
	const { SettingsStore, filePath } = makeStore(t);
	writeFileSync(
		filePath,
		JSON.stringify({
			standbyRuntimeEnabled: true,
			autoSessionTitle: true,
			idleAgentKeepCount: 4,
			hiddenModules: ["git"],
		}),
	);
	const store = new SettingsStore();
	await store.load();
	await store.update({ liteMode: true });
	const onDisk = JSON.parse(readFileSync(filePath, "utf8"));
	assert.equal(onDisk.liteMode, true);
	assert.equal(onDisk.standbyRuntimeEnabled, true, "磁盘原值不被覆盖写回");
	assert.equal(onDisk.idleAgentKeepCount, 4);
	const applied = store.get();
	assert.equal(applied.standbyRuntimeEnabled, false);
	assert.equal(applied.autoSessionTitle, false);
	assert.equal(applied.idleAgentKeepCount, 0);
	assert.ok(applied.hiddenModules.includes("git"));
	assert.ok(applied.hiddenModules.includes("pet"));

	await store.update({ liteMode: false });
	const restored = store.get();
	assert.equal(restored.standbyRuntimeEnabled, true);
	assert.equal(restored.autoSessionTitle, true);
	assert.equal(restored.idleAgentKeepCount, 4);
	assert.deepEqual(JSON.parse(JSON.stringify(restored.hiddenModules)), ["git"]);
});

test("非法开关不落盘", async (t) => {
	const { SettingsStore } = makeStore(t);
	const store = new SettingsStore();
	await store.load();
	await store.update({ liteMode: "yes" });
	assert.equal(store.get().liteMode, false);
});

test("极简开启时保存草稿覆盖值不会污染磁盘，关掉后原值回来", async (t) => {
	const { SettingsStore, filePath } = makeStore(t);
	writeFileSync(
		filePath,
		JSON.stringify({
			standbyRuntimeEnabled: true,
			promptSuggestionEnabled: true,
			autoSessionTitle: true,
			announcementNotificationEnabled: true,
			idleAgentAutoRelease: false,
			idleAgentKeepCount: 4,
			idleAgentTimeoutMin: 10,
			hiddenModules: ["git"],
		}),
	);
	const store = new SettingsStore();
	await store.load();
	// 模拟设置页草稿：打开极简后 applyLiteMode 叠出的整份覆盖值随保存一起提交
	const overlaidDraft = applyLiteMode({ ...store.get(), liteMode: true });
	await store.update(overlaidDraft);
	const onDisk = JSON.parse(readFileSync(filePath, "utf8"));
	assert.equal(onDisk.liteMode, true);
	assert.equal(onDisk.standbyRuntimeEnabled, true);
	assert.equal(onDisk.promptSuggestionEnabled, true);
	assert.equal(onDisk.autoSessionTitle, true);
	assert.equal(onDisk.announcementNotificationEnabled, true);
	assert.equal(onDisk.idleAgentAutoRelease, false);
	assert.equal(onDisk.idleAgentKeepCount, 4);
	assert.equal(onDisk.idleAgentTimeoutMin, 10);
	assert.deepEqual(onDisk.hiddenModules, ["git"], "用户原本隐藏的项保留，极简并入项不落盘");

	await store.update({ liteMode: false });
	const restored = store.get();
	assert.equal(restored.standbyRuntimeEnabled, true);
	assert.equal(restored.promptSuggestionEnabled, true);
	assert.equal(restored.autoSessionTitle, true);
	assert.equal(restored.announcementNotificationEnabled, true);
	assert.equal(restored.idleAgentAutoRelease, false);
	assert.equal(restored.idleAgentKeepCount, 4);
	assert.equal(restored.idleAgentTimeoutMin, 10);
	assert.deepEqual(JSON.parse(JSON.stringify(restored.hiddenModules)), ["git"]);
});

test("极简开启时仍可调整非极简模块的隐藏项", async (t) => {
	const { SettingsStore, filePath } = makeStore(t);
	writeFileSync(filePath, JSON.stringify({ hiddenModules: ["pet"] }));
	const store = new SettingsStore();
	await store.load();
	await store.update({ liteMode: true });
	const overlaid = store.get();
	assert.ok(overlaid.hiddenModules.includes("respondingTips") === false);
	await store.update({ hiddenModules: [...overlaid.hiddenModules, "respondingTips"] });
	const onDisk = JSON.parse(readFileSync(filePath, "utf8"));
	assert.deepEqual([...onDisk.hiddenModules].sort(), ["pet", "respondingTips"]);
});

test("取原值 / 恢复覆盖字段：关掉开关回到开启前快照", () => {
	const raw = { ...base(), liteMode: false, hiddenModules: ["pet"] };
	const snapshot = pickLiteModeOverriddenFields(raw);
	const overlaid = applyLiteMode({ ...raw, liteMode: true });
	const restored = restoreLiteModeOverriddenFields({ ...overlaid, liteMode: false }, snapshot);
	assert.equal(restored.liteMode, false);
	assert.equal(restored.standbyRuntimeEnabled, true);
	assert.equal(restored.promptSuggestionEnabled, true);
	assert.equal(restored.autoSessionTitle, true);
	assert.equal(restored.announcementNotificationEnabled, true);
	assert.equal(restored.idleAgentAutoRelease, false);
	assert.equal(restored.idleAgentKeepCount, 3);
	assert.equal(restored.idleAgentTimeoutMin, 10);
	assert.deepEqual(JSON.parse(JSON.stringify(restored.hiddenModules)), ["pet"]);
});

test("filterLiteModeOverriddenPatch 仅在极简生效时剥离覆盖字段", () => {
	const current = { ...base(), liteMode: false };
	const patch = { liteMode: true, standbyRuntimeEnabled: false, autoSessionTitle: false, hiddenModules: ["git", "pet", "respondingTips"] };
	const filtered = filterLiteModeOverriddenPatch(patch, current);
	assert.deepEqual(Object.keys(filtered).sort(), ["hiddenModules", "liteMode"]);
	assert.deepEqual(JSON.parse(JSON.stringify(filtered.hiddenModules)), ["git", "respondingTips"], "只保留磁盘原本隐藏的 git 与非极简的 respondingTips");

	const offPatch = { liteMode: false, standbyRuntimeEnabled: true, hiddenModules: ["git"] };
	assert.equal(filterLiteModeOverriddenPatch(offPatch, { ...base(), liteMode: true }), offPatch);
});

test("getRaw 返回磁盘原值，get 叠加极简覆盖", async (t) => {
	const { SettingsStore, filePath } = makeStore(t);
	writeFileSync(filePath, JSON.stringify({ autoSessionTitle: true, hiddenModules: ["git"] }));
	const store = new SettingsStore();
	await store.load();
	await store.update({ liteMode: true });
	assert.equal(store.getRaw().autoSessionTitle, true);
	assert.equal(store.get().autoSessionTitle, false);
	assert.deepEqual(JSON.parse(JSON.stringify(store.getRaw().hiddenModules)), ["git"]);
	assert.ok(store.get().hiddenModules.includes("pet"));
});
