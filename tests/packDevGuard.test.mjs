/** pack:dev 预检：识别仍占用 release-dev/win-unpacked 的残留进程并清理半成品目录。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import guard from "../scripts/packDevGuard.js";

const { assertReleaseDevIdle, findDevOutputBlockers, isPiDeckSpawnedResidue } = guard;
const NEEDLES = ["D:\\project\\github\\pi-desktop\\release-dev\\win-unpacked", "release-dev\\win-unpacked", "release-dev/win-unpacked"];

test("findDevOutputBlockers matches processes tied to release-dev and PiDeck-spawned ACP/pi residue only", () => {
	const rows = [
		{ pid: 1, name: "PiDeck Dev.exe", exe: "D:\\project\\github\\pi-desktop\\release-dev\\win-unpacked\\PiDeck Dev.exe", cmd: "" },
		{ pid: 2, name: "PiDeck Dev.exe", exe: "D:\\mise-data\\installs\\node\\24.13.0\\node.exe", cmd: '"node.exe" "D:\\project\\github\\pi-desktop\\release-dev\\win-unpacked\\resources\\agent-memory\\server.mjs"' },
		{ pid: 3, name: "node.exe", exe: "D:\\mise-data\\installs\\node\\24.13.0\\node.exe", cmd: '"node.exe" "D:\\mise-data\\...\\@tencent-ai\\codebuddy-code\\bin\\codebuddy" --acp' },
		{ pid: 4, name: "node.exe", exe: "D:\\mise-data\\installs\\node\\24.13.0\\node.exe", cmd: '"node.exe" "D:\\mise-data\\...\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js" --mode rpc --offline --no-session' },
		{ pid: 5, name: "node.exe", exe: "D:\\mise-data\\installs\\node\\24.13.0\\node.exe", cmd: '"node.exe" C:\\Users\\x\\AppData\\Local\\...\\node_modules\\@capcut\\jianying-mcp\\index.js' },
		{ pid: 6, name: "node.exe", exe: "C:\\Program Files\\Raycast\\node.exe", cmd: "raycast-server" },
		{ pid: 7, name: "node.exe", exe: "D:\\mise-data\\installs\\node\\24.13.0\\node.exe", cmd: "yaml-language-server --stdio" },
	];
	const blockers = findDevOutputBlockers(rows, NEEDLES);
	assert.deepEqual(
		blockers.map((entry) => entry.pid),
		[1, 2, 3, 4],
	);
	assert.equal(isPiDeckSpawnedResidue("codex-acp --acp"), false, "非 codebuddy 的 --acp 不按命令行宽杀");
});

test("assertReleaseDevIdle removes stale win-unpacked.tmp and fails clearly when processes remain", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pideck-pack-guard-"));
	try {
		const tmpDir = path.join(root, "release-dev", "win-unpacked.tmp");
		fs.mkdirSync(tmpDir, { recursive: true });
		fs.writeFileSync(path.join(tmpDir, "stale.js"), "x");
		assertReleaseDevIdle({ root, platform: "win32", listProcesses: () => [], log: () => {}, warn: () => {} });
		assert.equal(fs.existsSync(tmpDir), false, "上次失败遗留的 win-unpacked.tmp 应被清理");

		const blockers = [{ pid: 111, name: "node.exe", cmd: "node codebuddy-code --acp" }];
		assert.throws(
			() => assertReleaseDevIdle({ root, platform: "win32", listProcesses: () => blockers, log: () => {}, warn: () => {} }),
			(error) => {
				assert.match(error.message, /PID 111/);
				assert.match(error.message, /taskkill \/PID 111 \/T \/F/);
				return true;
			},
		);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});
