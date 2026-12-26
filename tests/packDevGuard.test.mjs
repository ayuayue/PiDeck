/** pack:dev 预检：识别仍占用 release-dev/win-unpacked 的残留进程、交互确认后自动清理，并清理半成品目录。 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import guard from "../scripts/packDevGuard.js";

const { assertReleaseDevIdle, buildTaskkillCommand, findDevOutputBlockers, isPiDeckSpawnedResidue, promptKillDecision } = guard;
const NEEDLES = ["D:\\project\\github\\pi-desktop\\release-dev\\win-unpacked", "release-dev\\win-unpacked", "release-dev/win-unpacked"];

function makeFakeInput() {
	const input = new EventEmitter();
	input.rawModes = [];
	input.setRawMode = (value) => {
		input.rawModes.push(value);
	};
	input.resume = () => {};
	input.pause = () => {};
	return input;
}

function makeFakeOutput() {
	const output = { chunks: [], isTTY: false, write: (chunk) => output.chunks.push(String(chunk)) };
	return output;
}

function withTempRoot(fn) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pideck-pack-guard-"));
	return Promise.resolve()
		.then(() => fn(root))
		.finally(() => fs.rmSync(root, { recursive: true, force: true }));
}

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

test("buildTaskkillCommand uses a single /T for multiple PIDs", () => {
	const command = buildTaskkillCommand([111, 222, 333]);
	assert.equal(command, "taskkill /F /T /PID 111 /PID 222 /PID 333");
	assert.equal(command.match(/\/T/g).length, 1, "重复 /T 会被 taskkill 判为无效语法");
});

test("assertReleaseDevIdle removes stale win-unpacked.tmp and aborts in non-interactive mode without killing", () =>
	withTempRoot(async (root) => {
		const tmpDir = path.join(root, "release-dev", "win-unpacked.tmp");
		fs.mkdirSync(tmpDir, { recursive: true });
		fs.writeFileSync(path.join(tmpDir, "stale.js"), "x");
		await assertReleaseDevIdle({ root, platform: "win32", listProcesses: () => [], log: () => {}, warn: () => {} });
		assert.equal(fs.existsSync(tmpDir), false, "上次失败遗留的 win-unpacked.tmp 应被清理");

		const blockers = [{ pid: 111, name: "node.exe", cmd: "node codebuddy-code --acp" }];
		const killed = [];
		await assert.rejects(
			assertReleaseDevIdle({
				root,
				platform: "win32",
				listProcesses: () => blockers,
				killProcess: (pid) => killed.push(pid),
				promptKill: async () => null,
				log: () => {},
				warn: () => {},
			}),
			(error) => {
				assert.match(error.message, /PID 111/);
				assert.match(error.message, /taskkill \/F \/T \/PID 111/);
				return true;
			},
		);
		assert.deepEqual(killed, [], "非交互环境不自动杀进程");
	}));

test("assertReleaseDevIdle kills blockers after explicit y confirmation and verifies release", () =>
	withTempRoot(async (root) => {
		let scans = 0;
		const blockers = [
			{ pid: 111, name: "node.exe", cmd: "node codebuddy-code --acp" },
			{ pid: 222, name: "PiDeck Dev.exe", exe: path.join(root, "release-dev", "win-unpacked", "PiDeck Dev.exe"), cmd: "" },
		];
		const killed = [];
		const logs = [];
		await assertReleaseDevIdle({
			root,
			platform: "win32",
			listProcesses: () => {
				scans += 1;
				return scans === 1 ? blockers : [];
			},
			killProcess: (pid) => killed.push(pid),
			promptKill: async (_blockers, options) => {
				assert.equal(options.timeoutMs, 30000);
				return "yes";
			},
			log: (msg) => logs.push(msg),
			warn: () => {},
			sleepFn: async () => {},
		});
		assert.deepEqual(killed, [111, 222]);
		assert.match(logs.at(-1), /占用已释放/);
	}));

test("assertReleaseDevIdle auto-kills on prompt timeout and reports remaining blockers if release fails", () =>
	withTempRoot(async (root) => {
		const blockers = [{ pid: 333, name: "node.exe", cmd: "node codebuddy-code --acp" }];
		const killed = [];
		const logs = [];
		await assert.rejects(
			assertReleaseDevIdle({
				root,
				platform: "win32",
				listProcesses: () => blockers,
				killProcess: (pid) => killed.push(pid),
				promptKill: async () => "timeout",
				timeoutMs: 30000,
				releaseTimeoutMs: 0,
				log: (msg) => logs.push(msg),
				warn: () => {},
			}),
			(error) => {
				assert.match(error.message, /仍有 1 个进程占用/);
				assert.match(error.message, /taskkill \/F \/T \/PID 333/);
				return true;
			},
		);
		assert.deepEqual(killed, [333], "超时未确认也要结束占用进程");
		assert.ok(
			logs.some((line) => /30 秒内未确认，自动结束/.test(line)),
			"应提示超时自动清理",
		);
	}));

test("assertReleaseDevIdle aborts without killing when user declines", () =>
	withTempRoot(async (root) => {
		const blockers = [{ pid: 444, name: "node.exe", cmd: "node codebuddy-code --acp" }];
		const killed = [];
		await assert.rejects(
			assertReleaseDevIdle({
				root,
				platform: "win32",
				listProcesses: () => blockers,
				killProcess: (pid) => killed.push(pid),
				promptKill: async () => "abort",
				log: () => {},
				warn: () => {},
			}),
			/PID 444/,
		);
		assert.deepEqual(killed, []);
	}));

test("promptKillDecision maps y/n keys, Ctrl+C and timeout to decisions and restores raw mode", async () => {
	const blockers = [{ pid: 1, name: "node.exe", cmd: "x" }];

	const yesInput = makeFakeInput();
	const yesOut = makeFakeOutput();
	const pendingYes = promptKillDecision(blockers, { timeoutMs: 5000, input: yesInput, output: yesOut });
	yesInput.emit("data", Buffer.from("y"));
	assert.equal(await pendingYes, "yes");
	assert.deepEqual(yesInput.rawModes, [true, false], "确认后恢复终端模式");
	assert.ok(yesOut.chunks.at(-1).includes("\n"));

	const noInput = makeFakeInput();
	const pendingNo = promptKillDecision(blockers, { timeoutMs: 5000, input: noInput, output: makeFakeOutput() });
	noInput.emit("data", Buffer.from("\r"));
	assert.equal(await pendingNo, "abort");

	const ctrlCInput = makeFakeInput();
	const pendingCtrlC = promptKillDecision(blockers, { timeoutMs: 5000, input: ctrlCInput, output: makeFakeOutput() });
	ctrlCInput.emit("data", Buffer.from("\x03"));
	assert.equal(await pendingCtrlC, "abort");

	const idleInput = makeFakeInput();
	const pendingTimeout = promptKillDecision(blockers, { timeoutMs: 30, input: idleInput, output: makeFakeOutput() });
	assert.equal(await pendingTimeout, "timeout");
	assert.deepEqual(idleInput.rawModes, [true, false]);

	assert.equal(await promptKillDecision(blockers, { openInput: () => null }), null, "无控制台时返回 null");
});
