import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function loadAutoDetect() {
	return loadTsCommonJs("src/main/editors/ExternalEditorAutoDetection.ts", {
		stubs: {
			"../process/windowsPathRefresh": { ensureWindowsPathFresh: async () => [] },
		},
	});
}

const vscode = { id: "vscode", name: "Visual Studio Code", command: "D:\\tools\\code.cmd", detectedFrom: "path" };
const winc = { id: "winc", name: "Winc", command: "D:\\software\\winc\\bin\\winc.cmd", detectedFrom: "path" };

test("后台多轮探测：晚安装命中的编辑器会保存，同一结果不重复写设置", async () => {
	const { runExternalEditorAutoDetection } = loadAutoDetect();
	let settings = { externalEditors: {} };
	const updates = [];
	const waits = [];
	let scans = 0;
	await runExternalEditorAutoDetection({
		settingsStore: {
			get: () => settings,
			update: async (patch) => {
				const resolved = typeof patch === "function" ? patch(settings) : patch;
				if (!resolved) return settings;
				updates.push(resolved);
				settings = { ...settings, ...resolved };
				return settings;
			},
		},
		detect: async () => {
			scans += 1;
			return scans === 1 ? [] : [winc];
		},
		refreshWindowsPath: async () => [],
		delaysMs: [0, 6, 20],
		wait: async (ms) => {
			waits.push(ms);
		},
		appLogger: { info: () => {}, warn: () => {} },
	});
	assert.equal(scans, 3);
	assert.deepEqual(waits, [6, 20]);
	assert.equal(updates.length, 1, "第二轮发现后保存一次；第三轮结果相同不再落盘");
	assert.equal(updates[0].externalEditors.winc.command, winc.command);
	assert.equal(updates[0].externalEditors.winc.enabled, true);
});

test("后台探测保留手动路径和用户禁用选择，只并入新发现", async () => {
	const { runExternalEditorAutoDetection } = loadAutoDetect();
	const { createDefaultExternalEditorSettings } = loadTsCommonJs("src/shared/types.ts");
	const externalEditors = createDefaultExternalEditorSettings();
	externalEditors.vscode = { enabled: true, command: "D:\\custom\\Code.exe", detectedFrom: "manual", updatedAt: 111 };
	externalEditors.cursor = { enabled: false, command: "D:\\old\\Cursor.exe", detectedFrom: "common-path", updatedAt: 222 };
	let settings = { externalEditors };
	let saved;
	await runExternalEditorAutoDetection({
		settingsStore: {
			get: () => settings,
			update: async (patch) => {
				const resolved = typeof patch === "function" ? patch(settings) : patch;
				if (!resolved) return settings;
				saved = resolved.externalEditors;
				settings = { ...settings, ...resolved };
				return settings;
			},
		},
		detect: async () => [vscode, { id: "cursor", name: "Cursor", command: "D:\\new\\Cursor.exe", detectedFrom: "common-path" }, winc],
		refreshWindowsPath: async () => [],
		delaysMs: [0],
		wait: async () => {},
		appLogger: { info: () => {}, warn: () => {} },
	});
	assert.equal(saved.vscode.command, "D:\\custom\\Code.exe", "手动配置不被自动结果覆盖");
	assert.equal(saved.vscode.detectedFrom, "manual");
	assert.equal(saved.cursor.command, "D:\\new\\Cursor.exe", "路径变更仍更新");
	assert.equal(saved.cursor.enabled, false, "用户关闭的编辑器不因后台探测重新启用");
	assert.equal(saved.winc.command, winc.command);
	assert.equal(saved.winc.enabled, true);
});

test("单轮探测失败只记日志，后续轮次仍然保存结果", async () => {
	const { runExternalEditorAutoDetection } = loadAutoDetect();
	let settings = { externalEditors: {} };
	const warnings = [];
	let scans = 0;
	await runExternalEditorAutoDetection({
		settingsStore: {
			get: () => settings,
			update: async (patch) => {
				const resolved = typeof patch === "function" ? patch(settings) : patch;
				if (resolved) settings = { ...settings, ...resolved };
				return settings;
			},
		},
		detect: async () => {
			scans += 1;
			if (scans === 1) throw new Error("boom");
			return [winc];
		},
		refreshWindowsPath: async () => [],
		delaysMs: [0, 6],
		wait: async () => {},
		appLogger: { info: () => {}, warn: (scope, message, detail) => warnings.push({ scope, message, detail }) },
	});
	assert.equal(scans, 2);
	assert.equal(warnings.length, 1);
	assert.equal(warnings[0].detail.error, "boom");
	assert.equal(settings.externalEditors.winc.command, winc.command);
});
