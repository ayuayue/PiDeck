#!/usr/bin/env node
// verify-search-index.mjs —— 验证「搜索索引里的正文 == 时间线上看到的正文」（只读、可复跑）。
//
// 为什么需要：侧栏搜索与会话内查找命中后直接跳到时间线。时间线应用了
// context_edit（移除的条目不显示、改写的显示新正文）。索引若不一致，就会
// 出现「搜到了、点进去没有这条」——用户看到的症状是「跳转乱」。
//
// 判据（依赖类型理论：结论必须能被命令证伪）：
//   构造一个只含四种条目的会话文件：保留 / 被移除 / 被改写 / 正常回复，
//   然后要求 sidecar 的两种检索口径都满足：
//     保留文本 → 1 命中；被移除文本 → 0；改写后的新正文 → 1；改写前的旧正文 → 0
//   --selftest 用「不含 context_edit 的同文本文件」跑同一组断言：它必须报红，
//   证明检查器本身不是恒绿。
//
// 依赖：先构建 sidecar（npm run build:session-index，需要 Go）。二进制不是
// Git 资产，缺失时本脚本 rc=2 并提示，不静默跳过。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const BIN = process.platform === "win32" ? "session-index.exe" : "session-index";
const binPath = path.resolve("resources", "session-index", "bin", BIN);

if (!fs.existsSync(binPath)) {
	console.error("verify-search-index: 缺少 sidecar 二进制 " + binPath);
	console.error("先运行 npm run build:session-index（需要 Go 工具链）");
	process.exit(2);
}

const KEEP = "保留句 KeepFixtureMark";
const GONE = "删除句 GoneFixtureMark";
const OLD = "旧正文 OldFixtureMark";
const NEW = "新正文 NewFixtureMark";

function messageLine(id, role, text, ts) {
	const content = role === "user" ? JSON.stringify(text) : JSON.stringify([{ type: "text", text }]);
	return JSON.stringify({ type: "message", id, timestamp: ts, message: { role, content: JSON.parse(content) } });
}

function contextEditLine(id, targetId, replacement) {
	return JSON.stringify({ type: "context_edit", id, timestamp: "2026-01-01T00:00:09.000Z", targetId, replacement });
}

/** 带 context_edit 的语料：时间线看到的是 KEEP / NEW / 正常回复。 */
function timelineFile() {
	return [
		messageLine("u1", "user", KEEP, "2026-01-01T00:00:01.000Z"),
		messageLine("a1", "assistant", GONE, "2026-01-01T00:00:02.000Z"),
		messageLine("a2", "assistant", OLD, "2026-01-01T00:00:03.000Z"),
		messageLine("a3", "assistant", "正常回复 ReplyFixtureMark", "2026-01-01T00:00:04.000Z"),
		contextEditLine("e1", "a1", null),
		contextEditLine("e2", "a2", { content: NEW }),
	].join("\n");
}

/** 同一批正文但不应用任何编辑：用来证明检查器会红。 */
function rawFile() {
	return [messageLine("u1", "user", KEEP, "2026-01-01T00:00:01.000Z"), messageLine("a1", "assistant", GONE, "2026-01-01T00:00:02.000Z"), messageLine("a2", "assistant", OLD, "2026-01-01T00:00:03.000Z"), messageLine("a3", "assistant", "正常回复 ReplyFixtureMark", "2026-01-01T00:00:04.000Z")].join("\n");
}

function startSidecar(root, corpusDir) {
	const child = spawn(binPath, [corpusDir, root], { stdio: ["pipe", "pipe", "pipe"] });
	child.stderr.on("data", () => {});
	let buffer = "";
	let readyResolve;
	let readyReject;
	const ready = new Promise((resolve, reject) => {
		readyResolve = resolve;
		readyReject = reject;
	});
	const pending = new Map();
	let nextId = 0;
	child.stdout.on("data", (chunk) => {
		buffer += chunk.toString();
		let index;
		while ((index = buffer.indexOf("\n")) >= 0) {
			const line = buffer.slice(0, index);
			buffer = buffer.slice(index + 1);
			if (!line.trim()) continue;
			let frame;
			try {
				frame = JSON.parse(line);
			} catch {
				continue;
			}
			if (frame.type === "ready") readyResolve(frame);
			else if (frame.type === "response") {
				const settle = pending.get(String(frame.id));
				if (settle) {
					pending.delete(String(frame.id));
					settle(frame);
				}
			}
		}
	});
	child.on("error", readyReject);
	const request = (payload) =>
		new Promise((resolve) => {
			const id = String(++nextId);
			pending.set(id, resolve);
			child.stdin.write(JSON.stringify({ id, ...payload }) + "\n");
		});
	return {
		ready,
		search: (query) => request({ cmd: "search", query, limit: 20, perSession: 5 }),
		searchInSession: (query, sessionPath) => request({ cmd: "search-session", query, path: sessionPath, limit: 50 }),
		/** 等进程真的退出：Windows 上句柄未释放会让临时目录删不掉。 */
		close: () =>
			new Promise((resolve) => {
				if (child.exitCode !== null) {
					resolve();
					return;
				}
				child.once("exit", () => resolve());
				child.stdin.end();
				child.kill();
			}),
	};
}

function hitsOf(frame) {
	if (!frame || !frame.ok) return -1;
	const result = frame.result ?? {};
	return typeof result.totalHitSessions === "number" ? result.totalHitSessions : -1;
}

/** 期望表：query → 时间线语义下的命中会话数。 */
const EXPECT = [
	{ query: KEEP, want: 1 },
	{ query: GONE, want: 0 },
	{ query: NEW, want: 1 },
	{ query: OLD, want: 0 },
	{ query: "ReplyFixtureMark", want: 1 },
];

async function runCase(label, body) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "verify-search-index-"));
	const sessions = path.join(dir, "sessions", "probe");
	fs.mkdirSync(sessions, { recursive: true });
	const sessionPath = path.join(sessions, "fixture.jsonl");
	fs.writeFileSync(sessionPath, body + "\n", "utf8");
	const corpus = path.join(dir, "corpus");
	const sidecar = startSidecar(path.join(dir, "sessions"), corpus);
	const ready = await sidecar.ready;
	const failures = [];
	for (const item of EXPECT) {
		const globalHits = hitsOf(await sidecar.search(item.query));
		const localHits = hitsOf(await sidecar.searchInSession(item.query, sessionPath));
		if (globalHits !== item.want) failures.push({ label, mode: "search", query: item.query, got: globalHits, want: item.want });
		// 会话内查找按「命中条数」计；单文件里每条正文只出现一次，所以与全局口径同为 0/1。
		if (localHits !== item.want) failures.push({ label, mode: "search-session", query: item.query, got: localHits, want: item.want });
	}
	await sidecar.close();
	// 清理失败不影响判据（Windows 偶发句柄延迟释放）。
	try {
		fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	} catch {
		// 目录残留不影响判据
	}
	return { ready, failures };
}

async function main() {
	if (process.argv.includes("--selftest")) {
		// 不含 context_edit 的同一批正文：检查器必须报红，否则它没有判定力。
		const { failures } = await runCase("raw", rawFile());
		if (failures.length === 0) {
			console.log("selftest FAIL：无 context_edit 的语料也被判为正确，检查器没有判定力");
			process.exit(1);
		}
		console.log("selftest ok：无 context_edit 的语料被判红 " + failures.length + " 条（检查器有判定力）");
		return;
	}
	const { ready, failures } = await runCase("timeline", timelineFile());
	const summary = "sessions=" + (ready.sessionCount ?? "?") + " entries=" + (ready.entryCount ?? "?") + " checks=" + EXPECT.length * 2;
	if (failures.length > 0) {
		console.log("verify-search-index: FAIL " + summary);
		console.log(JSON.stringify(failures, null, 2));
		process.exit(1);
	}
	console.log("verify-search-index: " + summary + "（保留 1 / 移除 0 / 新正文 1 / 旧正文 0，两种检索口径一致）");
}

await main();
