import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "./helpers/tempDir.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

test("原生菜单只在已提交的开关变化时安装，不抢占关闭标签页快捷键", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pideck-menu-"));
	const calls = [];
	const { SettingsStore } = loadTsCommonJs("src/main/settings/SettingsStore.ts", {
		stubs: {
			electron: { app: { getPath: () => dir }, BrowserWindow: class {}, Menu: { buildFromTemplate: (template) => template, setApplicationMenu: (menu) => calls.push(menu) } },
			"../logging/sharedLogger": { getAppLogger: () => undefined },
			"../git/gitExecutable": { setConfiguredGitPath: () => undefined },
		},
	});
	const store = new SettingsStore();
	await store.load();
	assert.equal(calls.at(-1), null);
	await store.update({ showNativeMenu: true });
	const template = calls.at(-1);
	assert.ok(template?.some((item) => item.role === "editMenu"));
	assert.ok(!JSON.stringify(template).includes('"close"'));
	const n = calls.length;
	await store.update({ chatContentWidthPct: 91 });
	assert.equal(calls.length, n);
	await store.update({ showNativeMenu: "false" });
	assert.equal(store.get().showNativeMenu, true);
	const reload = new SettingsStore();
	await reload.load();
	assert.equal(reload.get().showNativeMenu, true);
	assert.ok(calls.at(-1));
	await reload.update({ showNativeMenu: false });
	assert.equal(calls.at(-1), null);
});
