import assert from "node:assert/strict";
import { constants } from "node:fs";
import { basename, dirname, extname } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const modulePath = "src/main/acp/findLocalAcpCommands.ts";

function virtualSearch(files) {
	const checked = [];
	const filesystem = {
		async stat(path) {
			checked.push(path);
			if (!files.has(path)) throw new Error("missing");
			return { isFile: () => files.get(path) !== "directory" };
		},
		async access(path, mode) {
			if (mode !== constants.X_OK || files.get(path) !== "executable") throw new Error("permission denied");
		},
	};
	return { checked, ...loadTsCommonJs(modulePath, { stubs: { "node:fs/promises": filesystem } }) };
}

test("Windows 按目录顺序发现本地 .cmd 和 .exe，忽略 PowerShell 垫片及非本地绝对目录", async () => {
	const { checked, findLocalAcpCommands } = virtualSearch(
		new Map([
			["C:\\first bin\\codex.cmd", "file"],
			["D:\\bin\\codex.exe", "file"],
			["D:\\bin\\gemini.exe", "file"],
			["D:\\bin\\kimi.ps1", "file"],
		]),
	);
	const commands = await findLocalAcpCommands(["", ".", "C:bin", "\\bin", "\\\\server\\share", "//server/share", "C:\\first bin", "D:/bin"], ["codex", "gemini", "kimi", "../helper"], "win32");
	assert.equal(commands.get("codex"), "C:\\first bin\\codex.cmd");
	assert.equal(commands.get("gemini"), "D:\\bin\\gemini.exe");
	assert.equal(commands.size, 2);
	assert.ok(checked.every((path) => path.startsWith("C:\\first bin\\") || path.startsWith("D:\\bin\\")));
});

test("POSIX 跳过目录、无执行权限的文件和失效路径，继续搜索其他命令", async () => {
	const { checked, findLocalAcpCommands } = virtualSearch(
		new Map([
			["/one/codex", "file"],
			["/two/codex", "executable"],
			["/one/kimi", "directory"],
			["/two/kimi", "executable"],
			["/one/qwen", "file"],
		]),
	);
	const commands = await findLocalAcpCommands(["", "bin", "//server/share", "/missing", "/one", "/two"], ["codex", "kimi", "qwen", "agy"], "linux");
	assert.equal(commands.get("codex"), "/two/codex");
	assert.equal(commands.get("kimi"), "/two/kimi");
	assert.equal(commands.size, 2);
	assert.ok(checked.every((path) => /^\/(missing|one|two)\//.test(path)));
});

test("长命令列表分批查找，实际运行环境中的可执行文件仍能被发现", async () => {
	const { findLocalAcpCommands } = loadTsCommonJs(modulePath);
	const node = basename(process.execPath, process.platform === "win32" ? extname(process.execPath) : "");
	const missing = Array.from({ length: 32 }, (_, index) => `missing-acp-command-${index}`);
	const commands = await findLocalAcpCommands([dirname(process.execPath)], [...missing, node]);
	assert.equal(commands.get(node), process.execPath);
});
