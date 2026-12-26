import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { win32 } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function harness(existingPaths) {
	const calls = [];
	const { openProjectInEditor } = loadTsCommonJs("src/main/editors/EditorDetector.ts", {
		globals: { process: { platform: "win32", env: {} }, console: { log() {}, error() {} } },
		stubs: {
			"node:path": win32,
			"node:fs/promises": {
				async access(path) {
					if (!existingPaths.includes(win32.normalize(path))) throw new Error("ENOENT");
				},
			},
			"node:child_process": {
				spawn(command, args, options) {
					calls.push({ command, args, options });
					const child = new EventEmitter();
					child.unref = () => {};
					queueMicrotask(() => child.emit("spawn"));
					return child;
				},
			},
			"../fs/openPath": {
				async openSystemPath() {
					throw new Error("unexpected fallback");
				},
			},
		},
	});
	return { openProjectInEditor, calls };
}

test("direct GUI editor launch does not request a hidden window", async () => {
	const command = "D:\\Program Files\\Microsoft VS Code\\Code.exe";
	const { openProjectInEditor, calls } = harness([command]);
	await openProjectInEditor({ id: "vscode", name: "VS Code", command, args: ["--disable-extensions"] }, "D:\\repo with spaces");
	assert.equal(calls.length, 1);
	assert.equal(calls[0].command, command);
	assert.deepEqual(Array.from(calls[0].args), ["--disable-extensions", "--new-window", "D:\\repo with spaces"]);
	assert.notEqual(calls[0].options.windowsHide, true);
	assert.equal(calls[0].options.detached, true);
	assert.equal(calls[0].options.stdio, "ignore");
});

test("batch shim hides the launcher and uses start to open the editor normally", async () => {
	const command = "D:\\Tools\\custom-editor.cmd";
	const { openProjectInEditor, calls } = harness([command]);
	await openProjectInEditor({ id: "cursor", name: "Editor", command }, "D:\\repo with spaces");
	assert.equal(calls.length, 1);
	assert.equal(calls[0].command, "cmd.exe");
	assert.equal(calls[0].options.windowsHide, true);
	assert.deepEqual(Array.from(calls[0].args), ["/d", "/s", "/c", 'start "" "D:\\Tools\\custom-editor.cmd" "D:\\repo with spaces"']);
});

test("legacy VS Code shim resolves to the visible GUI executable", async () => {
	const command = "D:\\VSCode\\bin\\code.cmd";
	const guiCommand = "D:\\VSCode\\Code.exe";
	const { openProjectInEditor, calls } = harness([command, guiCommand]);
	await openProjectInEditor({ id: "vscode", name: "VS Code", command }, "D:\\repo");
	assert.equal(calls[0].command, guiCommand);
	assert.notEqual(calls[0].options.windowsHide, true);
});

function spawnErrorHarness({ platform = "linux", statImpl, fallbackError = "" }) {
	const fallbackCalls = [];
	const spawnError = Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
	const { openProjectInEditor } = loadTsCommonJs("src/main/editors/EditorDetector.ts", {
		globals: { process: { platform, env: {} }, console: { log() {}, error() {} } },
		stubs: {
			"node:fs/promises": {
				async access() {},
				stat: statImpl,
			},
			"node:child_process": {
				spawn() {
					const child = new EventEmitter();
					child.unref = () => {};
					queueMicrotask(() => child.emit("error", spawnError));
					return child;
				},
			},
			"../fs/openPath": {
				async openSystemPath(target) {
					fallbackCalls.push(target);
					return fallbackError;
				},
			},
		},
	});
	return { openProjectInEditor, fallbackCalls, spawnError };
}

test("editor launch failure on a single file rejects without falling back to openSystemPath", async () => {
	const { openProjectInEditor, fallbackCalls, spawnError } = spawnErrorHarness({
		statImpl: async () => ({ isDirectory: () => false }),
	});
	await assert.rejects(openProjectInEditor({ id: "vscode", name: "VS Code", command: "/missing/code" }, "/tmp/run.sh"), (error) => error === spawnError);
	assert.deepEqual(fallbackCalls, []);
});

test("editor launch failure when stat fails or target is macOS .app bundle rejects without fallback", async () => {
	const missing = spawnErrorHarness({
		statImpl: async () => {
			throw new Error("ENOENT");
		},
	});
	await assert.rejects(missing.openProjectInEditor({ id: "vscode", name: "VS Code", command: "/missing/code" }, "/tmp/gone.ts"), (error) => error === missing.spawnError);
	assert.deepEqual(missing.fallbackCalls, []);

	const appBundle = spawnErrorHarness({
		platform: "darwin",
		statImpl: async () => ({ isDirectory: () => true }),
	});
	await assert.rejects(appBundle.openProjectInEditor({ id: "vscode", name: "VS Code", command: "/missing/code" }, "/tmp/Evil.app"), (error) => error === appBundle.spawnError);
	assert.deepEqual(appBundle.fallbackCalls, []);
});

test("editor launch failure on a directory keeps the openSystemPath fallback", async () => {
	const { openProjectInEditor, fallbackCalls } = spawnErrorHarness({
		statImpl: async () => ({ isDirectory: () => true }),
	});
	await openProjectInEditor({ id: "vscode", name: "VS Code", command: "/missing/code" }, "/tmp/project");
	assert.deepEqual(fallbackCalls, ["/tmp/project"]);
});
