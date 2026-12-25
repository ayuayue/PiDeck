import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { posix, win32 } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function harness({ paths, env = {}, registry = "", platform = "win32" }) {
	const pathModule = platform === "win32" ? win32 : posix;
	const launches = [];
	const detector = loadTsCommonJs("src/main/editors/EditorDetector.ts", {
		globals: { process: { platform, env }, console: { log() {}, error() {}, warn() {} } },
		stubs: {
			"node:path": pathModule,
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
			"../cua/koffiRuntime": {},
			"../fs/openPath": {
				async openSystemPath() {
					assert.fail("unexpected fallback");
				},
			},
		},
	});
	return { ...detector, launches };
}

test("discovers Winc from its winc.cmd launcher on PATH", async () => {
	const binDir = String.raw`D:\software\winc\bin`;
	const command = win32.join(binDir, "winc.cmd");
	const { detectExternalEditors } = harness({ paths: [command], env: { PATH: binDir } });
	const winc = (await detectExternalEditors()).find((editor) => editor.id === "winc");
	assert.equal(winc?.name, "Winc");
	assert.equal(winc?.command, command);
	assert.equal(winc?.detectedFrom, "path");
});

test("discovers Winc in a custom install dir from the registry DisplayIcon directory", async () => {
	const installDir = String.raw`D:\software\winc`;
	const command = win32.join(installDir, "winc.exe");
	const registry = [String.raw`HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall\Winc`, "    DisplayName    REG_SZ    Winc", "    DisplayIcon    REG_SZ    D:\\software\\winc\\winc.ico", String.raw`    UninstallString    REG_SZ    "D:\software\winc\uninstall.exe"`].join("\r\n");
	const { detectExternalEditors } = harness({ paths: [command], env: { PATH: "" }, registry });
	const winc = (await detectExternalEditors()).find((editor) => editor.id === "winc");
	assert.equal(winc?.command, command);
	assert.equal(winc?.detectedFrom, "common-path");
});

test("detects Winc on Linux from PATH and common package install directories", async () => {
	for (const [command, env] of [
		["/usr/local/bin/winc", { PATH: "/usr/local/bin" }],
		["/usr/bin/winc", { PATH: "" }],
		["/home/dev/.local/bin/winc", { PATH: "", HOME: "/home/dev" }],
	]) {
		const { detectExternalEditors } = harness({ paths: [command], env, platform: "linux" });
		const winc = (await detectExternalEditors()).find((editor) => editor.id === "winc");
		assert.equal(winc?.command, command);
		assert.equal(winc?.detectedFrom, command === "/usr/local/bin/winc" ? "path" : "common-path");
	}
});

test("detects Winc on macOS from app bundles and Homebrew without shell PATH", async () => {
	for (const [command, env] of [
		["/Applications/Winc.app/Contents/MacOS/winc", { PATH: "" }],
		["/Users/dev/Applications/Winc.app/Contents/MacOS/winc", { PATH: "", HOME: "/Users/dev" }],
		["/opt/homebrew/bin/winc", { PATH: "" }],
	]) {
		const { detectExternalEditors } = harness({ paths: [command], env, platform: "darwin" });
		const winc = (await detectExternalEditors()).find((editor) => editor.id === "winc");
		assert.equal(winc?.command, command);
		assert.equal(winc?.detectedFrom, "common-path");
	}
});

test("detects Winc installed by winget or Scoop outside PATH", async () => {
	const localAppData = String.raw`C:\Users\Dev\AppData\Local`;
	for (const [command, env] of [
		[win32.join(localAppData, "Microsoft", "WinGet", "Links", "winc.exe"), { PATH: "", LOCALAPPDATA: localAppData }],
		[String.raw`C:\Users\Dev\scoop\shims\winc.cmd`, { PATH: "", USERPROFILE: String.raw`C:\Users\Dev` }],
	]) {
		const { detectExternalEditors } = harness({ paths: [command], env });
		const winc = (await detectExternalEditors()).find((editor) => editor.id === "winc");
		assert.equal(winc?.command, command);
		assert.equal(winc?.detectedFrom, "common-path");
	}
});

test("opens a project directly with the detected Winc executable", async () => {
	const installDir = String.raw`D:\software\winc`;
	const command = win32.join(installDir, "winc.exe");
	const projectPath = String.raw`D:\project with spaces`;
	const registry = [String.raw`HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall\Winc`, "    DisplayName    REG_SZ    Winc", "    DisplayIcon    REG_SZ    D:\\software\\winc\\winc.ico"].join("\r\n");
	const { detectExternalEditors, mergeDetectedExternalEditors, listConfiguredExternalEditors, openProjectInEditor, launches } = harness({
		paths: [command],
		env: { PATH: "" },
		registry,
	});
	const settings = { externalEditors: mergeDetectedExternalEditors(undefined, await detectExternalEditors()) };
	const [editor] = await listConfiguredExternalEditors(settings);
	assert.equal(editor?.id, "winc");
	await openProjectInEditor(editor, projectPath);
	assert.deepEqual(launches, [{ command, args: [projectPath], shell: false }]);
});

test("Winc cmd launcher resolves to the GUI executable and raises that window", async () => {
	const command = String.raw`D:\software\winc\bin\winc.cmd`;
	const guiCommand = String.raw`D:\software\winc\winc.exe`;
	const projectPath = String.raw`D:\project\t6-front-proxy`;
	const raised = [];
	const { openProjectInEditor, launches } = harness({
		paths: [command, guiCommand],
		env: { PATH: "" },
	});
	await openProjectInEditor({ id: "winc", name: "Winc", command, detectedFrom: "manual" }, projectPath, async (executablePath) => {
		raised.push(executablePath);
		return true;
	});
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(launches, [{ command: guiCommand, args: [projectPath], shell: false }]);
	assert.deepEqual(raised, [guiCommand]);
});
