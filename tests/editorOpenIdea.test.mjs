import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { win32 } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function harness({ paths, env = {}, registry = "" }) {
	const launches = [];
	const detector = loadTsCommonJs("src/main/editors/EditorDetector.ts", {
		globals: { process: { platform: "win32", env }, console: { log() {}, error() {} } },
		stubs: {
			"node:path": win32,
			"node:fs/promises": {
				async access(path) {
					if (!paths.includes(path)) throw new Error("ENOENT");
				},
			},
			"node:child_process": {
				spawn(command, args, options) {
					const child = new EventEmitter();
					if (command === "reg") {
						child.stdout = new EventEmitter();
						child.stdout.setEncoding = () => {};
						queueMicrotask(() => {
							if (args[1].startsWith("HKCU\\")) child.stdout.emit("data", registry);
							child.emit("close");
						});
					} else {
						launches.push({ command, args: Array.from(args), shell: options.shell });
						child.unref = () => {};
						queueMicrotask(() => child.emit("spawn"));
					}
					return child;
				},
			},
			"../fs/openPath": {
				async openSystemPath() {
					assert.fail("unexpected fallback");
				},
			},
		},
	});
	return { ...detector, launches };
}

function openIdeaRegistry(...values) {
	return [String.raw`HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenIDEA`, "    DisplayName    REG_SZ    OpenIDEA", ...values].join("\r\n");
}

test("discovers OpenIDEA on PATH separately from IntelliJ IDEA", async () => {
	const toolsDir = String.raw`C:\DevTools`;
	const command = win32.join(toolsDir, "openidea.exe");
	const { detectExternalEditors } = harness({ paths: [command, win32.join(toolsDir, "idea64.exe")], env: { PATH: toolsDir } });
	const detected = await detectExternalEditors();
	assert.deepEqual(Array.from(detected, ({ id }) => id).sort(), ["idea", "openidea"]);
	assert.equal(detected.find(({ id }) => id === "openidea")?.command, command);
	assert.equal(detected.find(({ id }) => id === "openidea")?.detectedFrom, "path");
});

test("discovers OpenIDEA in a standard per-user install directory", async () => {
	const localAppData = String.raw`C:\Users\Dev\AppData\Local`;
	const command = win32.join(localAppData, "OpenIDEA", "openidea.exe");
	const { detectExternalEditors } = harness({ paths: [command], env: { LOCALAPPDATA: localAppData } });
	const [detected] = await detectExternalEditors();
	assert.equal(detected?.id, "openidea");
	assert.equal(detected?.command, command);
	assert.equal(detected?.detectedFrom, "common-path");
});

test("finds a custom OpenIDEA install from its registry DisplayIcon and opens a project with that executable", async () => {
	const command = String.raw`D:\Custom Tools\OpenIDEA\openidea.exe`;
	const projectPath = String.raw`D:\project with spaces`;
	const { detectExternalEditors, mergeDetectedExternalEditors, listConfiguredExternalEditors, openProjectInEditor, launches } = harness({
		paths: [command],
		registry: openIdeaRegistry(`    DisplayIcon    REG_SZ    "${command}"`),
	});
	const settings = { externalEditors: mergeDetectedExternalEditors(undefined, await detectExternalEditors()) };
	const [editor] = await listConfiguredExternalEditors(settings);
	assert.equal(editor?.id, "openidea");
	assert.equal(editor?.name, "OpenIDEA");
	assert.equal(editor?.detectedFrom, "common-path");
	await openProjectInEditor(editor, projectPath);
	assert.deepEqual(launches, [{ command, args: [projectPath], shell: false }]);
});

test("falls back to OpenIDEA's quoted InstallLocation when DisplayIcon is stale", async () => {
	const installDir = String.raw`D:\Custom Tools\OpenIDEA`;
	const command = win32.join(installDir, "openidea.exe");
	const { detectExternalEditors } = harness({
		paths: [command],
		registry: openIdeaRegistry(String.raw`    DisplayIcon    REG_SZ    "C:\Old Install\openidea.exe"`, `    InstallLocation    REG_SZ    "${installDir}"`),
	});
	const [detected] = await detectExternalEditors();
	assert.equal(detected?.id, "openidea");
	assert.equal(detected?.command, command);
});
