import assert from "node:assert/strict";
import { chmodSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { mainIpcSource } from "./helpers/mainIpcSources.mjs";
import { agentManagerSource } from "./helpers/agentManagerSources.mjs";
import { readSessionScannerSources } from "./helpers/sessionScannerSources.mjs";
// 纯函数模块（零依赖）直接编译加载
const { extractBodyTextFromContent, inferSessionTitleFromLines, isLegacySessionNameEntry, isLegacySessionNameLine, moveLeadingOmpTitleAfterSession, stripLegacySessionNameLine, tryRestorePathGluedHeader } = loadTsCommonJs("src/main/sessions/sessionNameLine.ts");

// SessionScanner 依赖 electron（仅 app.getPath / shell），构造期需要桩
function loadScanner(stubs = {}) {
	return loadTsCommonJs("src/main/sessions/SessionScanner.ts", {
		stubs: {
			electron: { app: { getPath: () => tmpdir() }, shell: {} },
			...stubs,
		},
	}).SessionScanner;
}

const SessionScanner = loadScanner();

const SESSION_HEADER = JSON.stringify({
	type: "session",
	version: 3,
	id: "019fb217-0707-7853-a111-eabbfaceceb4",
	timestamp: "2026-07-30T08:14:41.416Z",
	cwd: "C:\\workspace",
});
const LEGACY_NAME_LINE = JSON.stringify({ sessionName: "你是什么模型123", ts: 1785405142248 });
const MESSAGE_LINE = JSON.stringify({
	type: "message",
	id: "aa192fae",
	parentId: null,
	timestamp: "2026-07-30T08:14:57.481Z",
	message: { role: "user", content: [{ type: "text", text: "你是什么模型" }] },
});

function damagedSessionText() {
	return [LEGACY_NAME_LINE, SESSION_HEADER, MESSAGE_LINE].join("\n") + "\n";
}

function healthySessionText() {
	return [SESSION_HEADER, MESSAGE_LINE].join("\n") + "\n";
}

// ── 纯函数：标题候选（#488 thinking 不得当正文） ───────────────

function messageLine(role, content) {
	return JSON.stringify({ type: "message", id: `${role}-1`, parentId: null, timestamp: "2026-08-22T04:00:01.000Z", message: { role, content } });
}

test("extractBodyTextFromContent 只看 text 块，thinking 不算正文（#488）", () => {
	assert.equal(
		extractBodyTextFromContent([
			{ type: "text", text: "正文" },
			{ type: "thinking", thinking: "草稿本" },
		]),
		"正文",
	);
	assert.equal(extractBodyTextFromContent([{ type: "thinking", thinking: "草稿本" }]), "", "只有 thinking 时没有正文可当标题");
	assert.equal(extractBodyTextFromContent("字符串消息"), "字符串消息");
	assert.equal(extractBodyTextFromContent(undefined), "");
});

test("inferSessionTitleFromLines 不让 thinking 抢在正文前面（#488）", () => {
	// 现场：头窗口里首条用户消息被 64KB 截断 → 只剩一条 thinking；修复后正文一出现就必须赢。
	const thinkingFirst = [messageLine("assistant", [{ type: "thinking", thinking: "让我想想接下来要做什么……" }]), messageLine("user", [{ type: "text", text: "真正的首条用户消息" }])];
	const inferred = inferSessionTitleFromLines(thinkingFirst);
	assert.equal(inferred.name, "真正的首条用户消息");
	assert.equal(inferred.fallbackKind, "user");

	// 整份窗口零正文时才降级用 thinking，但仍然要标出来源（catalog 靠它判可自愈）。
	const thinkingOnly = inferSessionTitleFromLines([messageLine("assistant", [{ type: "thinking", thinking: "让我想想接下来要做什么……" }])]);
	assert.equal(thinkingOnly.name, "让我想想接下来要做什么……");
	assert.equal(thinkingOnly.fallbackKind, "thinking");
	// 旧口径（thinking 也算正文）留着做存量指纹基准：catalog 里锁住的正是这一条。
	assert.equal(thinkingOnly.legacyFallbackName, "让我想想接下来要做什么……");
});

// ── 纯函数：识别与剔除 ─────────────────────────────────────────

test("isLegacySessionNameEntry 识别旧版私有行（有 sessionName 且无 type）", () => {
	assert.equal(isLegacySessionNameEntry({ sessionName: "x", ts: 1 }), true);
	// pi 原生记录一律有 type，即使带 sessionName 也不算私有行
	assert.equal(isLegacySessionNameEntry({ type: "session_info", name: "x" }), false);
	assert.equal(isLegacySessionNameEntry({ type: "session", id: "abc" }), false);
	assert.equal(isLegacySessionNameEntry(null), false);
	assert.equal(isLegacySessionNameEntry("str"), false);
	assert.equal(isLegacySessionNameEntry([{ sessionName: "x" }]), false);
	// sessionName 非字符串不算
	assert.equal(isLegacySessionNameEntry({ sessionName: 123 }), false);
});

test("isLegacySessionNameLine 容忍不可解析的行", () => {
	assert.equal(isLegacySessionNameLine('{"sessionName":"x","ts":1}'), true);
	assert.equal(isLegacySessionNameLine("not json at all"), false);
	assert.equal(isLegacySessionNameLine(""), false);
});

test("stripLegacySessionNameLine 剔除私有行并保留其余内容与顺序", () => {
	const stripped = stripLegacySessionNameLine(damagedSessionText());
	assert.equal(stripped, healthySessionText());
});

test("stripLegacySessionNameLine 处理 CRLF、空行与不可解析行", () => {
	const raw = ["", LEGACY_NAME_LINE, SESSION_HEADER, "broken line without json", MESSAGE_LINE, ""].join("\r\n") + "\r\n";
	const stripped = stripLegacySessionNameLine(raw);
	assert.deepEqual(
		stripped.split("\n").filter((line) => line),
		[SESSION_HEADER, "broken line without json", MESSAGE_LINE],
	);
});

test("stripLegacySessionNameLine 全私有行文件返回空串", () => {
	assert.equal(stripLegacySessionNameLine(LEGACY_NAME_LINE + "\n"), "");
	assert.equal(stripLegacySessionNameLine(""), "");
});

// ── SessionScanner.repairLegacySessionNameLine ──────────────────

function withTempSessionFile(content) {
	const dir = mkdtempSync(join(tmpdir(), "pideck-session-repair-"));
	const filePath = join(dir, "session.jsonl");
	writeFileSync(filePath, content, "utf8");
	return { dir, filePath };
}

test("repairCorruptSessionHeader 修复被私有头行破坏的会话文件", async () => {
	const scanner = new SessionScanner();
	const { dir, filePath } = withTempSessionFile(damagedSessionText());
	try {
		assert.equal(await scanner.repairCorruptSessionHeader(filePath), true, "应报告已修复");
		assert.equal(readFileSync(filePath, "utf8"), healthySessionText());
	} finally {
		// 清理临时目录（rmSync 在 node 18+ 可用）
		const { rmSync } = await import("node:fs");
		rmSync(dir, { recursive: true, force: true });
	}
});

test("repairCorruptSessionHeader 健康文件不落盘、返回 false", async () => {
	const scanner = new SessionScanner();
	const { dir, filePath } = withTempSessionFile(healthySessionText());
	try {
		assert.equal(await scanner.repairCorruptSessionHeader(filePath), false);
		assert.equal(readFileSync(filePath, "utf8"), healthySessionText(), "内容不得被改写");
	} finally {
		const { rmSync } = await import("node:fs");
		rmSync(dir, { recursive: true, force: true });
	}
});

test("repairCorruptSessionHeader 头部大行不误判（首条为正常 session 头）", async () => {
	const scanner = new SessionScanner();
	// 模拟超长首条记录（接近/超过 4KB 探测窗口）：必须是可解析 JSON，且不是私有行
	const longHeader = JSON.stringify({
		type: "session",
		version: 3,
		id: "long-header-session",
		timestamp: "2026-07-30T08:14:41.416Z",
		cwd: "x".repeat(6000),
	});
	const { dir, filePath } = withTempSessionFile(`${longHeader}\n${MESSAGE_LINE}\n`);
	try {
		assert.equal(await scanner.repairCorruptSessionHeader(filePath), false);
	} finally {
		const { rmSync } = await import("node:fs");
		rmSync(dir, { recursive: true, force: true });
	}
});

test("repairCorruptSessionHeader 文件不存在时抛错（由 PiProcess 启动预检捕获）", async () => {
	const scanner = new SessionScanner();
	await assert.rejects(() => scanner.repairCorruptSessionHeader(join(tmpdir(), "no-such-pideck-session.jsonl")));
});

// ── 首行路径粘连修复（2026-08 现场：路径与 session header 无换行粘连）──

function gluedFirstLineSessionText() {
	// 完整复刻用户现场：首行 = 文件路径 + session header 无换行，其后是正常记录
	return [`C:\\Users\\14012\\.pi\\agent\\sessions\\--D--project-github-pi-desktop--\\2026-08-12T03-52-21-371Z_019ff419-867b-7ae0-bb91-d0a31638a319.jsonl${SESSION_HEADER}`, MESSAGE_LINE].join("\n") + "\n";
}

test("tryRestorePathGluedHeader 剥离路径前缀并校验 session header", () => {
	const head = gluedFirstLineSessionText();
	assert.equal(tryRestorePathGluedHeader(head), SESSION_HEADER);
	// 非粘连（正常首行）不命中
	assert.equal(tryRestorePathGluedHeader(healthySessionText()), null);
	// 有 .jsonl{ 但 JSON 不是 session 头（如消息记录）不命中
	assert.equal(tryRestorePathGluedHeader(`C:\\x.jsonl${MESSAGE_LINE}\n`), null);
	// JSON 不完整（4KB 窗口截断）不命中
	assert.equal(tryRestorePathGluedHeader(`C:\\x.jsonl{"type":"session","id":"abc",`), null);
});

test("repairCorruptSessionHeader 修复首行路径粘连文件", async () => {
	const scanner = new SessionScanner();
	const { dir, filePath } = withTempSessionFile(gluedFirstLineSessionText());
	try {
		assert.equal(await scanner.repairCorruptSessionHeader(filePath), true, "应报告已修复");
		assert.equal(readFileSync(filePath, "utf8"), [SESSION_HEADER, MESSAGE_LINE].join("\n") + "\n");
	} finally {
		const { rmSync } = await import("node:fs");
		rmSync(dir, { recursive: true, force: true });
	}
});

test("两种会话头修复在部分写入失败后均保留原始字节，并可重试", async (t) => {
	const failure = Object.assign(new Error("simulated short write"), { code: "ENOSPC" });
	const FailingScanner = loadScanner({
		"node:fs/promises": {
			...fs,
			async writeFile(path, data, options) {
				await fs.writeFile(path, data.slice(0, 8), options);
				throw failure;
			},
		},
	});
	for (const content of [damagedSessionText(), gluedFirstLineSessionText()]) {
		const { dir, filePath } = withTempSessionFile(content);
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		await assert.rejects(new FailingScanner().repairCorruptSessionHeader(filePath), { code: "ENOSPC" });
		assert.deepEqual(readFileSync(filePath), Buffer.from(content));
		assert.deepEqual(readdirSync(dir), ["session.jsonl"]);
		const scanner = new SessionScanner();
		assert.equal(await scanner.repairCorruptSessionHeader(filePath), true);
		assert.equal(readFileSync(filePath, "utf8"), healthySessionText());
		assert.equal(await scanner.repairCorruptSessionHeader(filePath), false);
	}
});

test("通过符号链接修复时保留链接及目标文件权限", { skip: process.platform === "win32" }, async (t) => {
	const { dir, filePath } = withTempSessionFile(damagedSessionText());
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const alias = join(dir, "alias.jsonl");
	symlinkSync(filePath, alias);
	chmodSync(filePath, 0o640);
	assert.equal(await new SessionScanner().repairCorruptSessionHeader(alias), true);
	assert.equal(lstatSync(alias).isSymbolicLink(), true);
	assert.equal(statSync(filePath).mode & 0o777, 0o640);
	assert.equal(readFileSync(filePath, "utf8"), healthySessionText());
});

test("准备好修复内容后若会话又有追加，保留原文件和新消息", async (t) => {
	const original = gluedFirstLineSessionText();
	const { dir, filePath } = withTempSessionFile(original);
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const appended = messageLine("assistant", "刚追加的回复") + "\n";
	const ConcurrentScanner = loadScanner({
		"node:fs/promises": {
			...fs,
			async writeFile(...args) {
				await fs.writeFile(...args);
				await fs.appendFile(filePath, appended);
			},
		},
	});
	await assert.rejects(new ConcurrentScanner().repairCorruptSessionHeader(filePath), { code: "SESSION_FILE_CHANGED" });
	assert.equal(readFileSync(filePath, "utf8"), original + appended);
	assert.deepEqual(readdirSync(dir), ["session.jsonl"]);
});

// ── 装配链路（源码契约）─────────────────────────────────────────

test("omp 的 title 头行是权威标题，且不被当成旧版私有行删掉", () => {
	const title = JSON.stringify({ type: "title", v: 1, title: "极简模式", updatedAt: "2026-12-21T08:30:38.135Z", pad: "" });
	assert.equal(isLegacySessionNameLine(title), false);
	assert.equal(stripLegacySessionNameLine(`${title}\n${SESSION_HEADER}\n`), `${title}\n${SESSION_HEADER}\n`);
	const inferred = inferSessionTitleFromLines([title, SESSION_HEADER, MESSAGE_LINE]);
	assert.equal(inferred.name, "极简模式");
	assert.equal(inferred.fromSessionInfo, true);
});

test("omp 的 title 头行挪到 session 之后，普通 session 文件不动", () => {
	const title = JSON.stringify({ type: "title", title: "omp 会话" });
	const moved = moveLeadingOmpTitleAfterSession(`${title}\n${SESSION_HEADER}\n${MESSAGE_LINE}\n`);
	assert.equal(moved, `${SESSION_HEADER}\n${title}\n${MESSAGE_LINE}\n`);
	assert.equal(moveLeadingOmpTitleAfterSession(`${SESSION_HEADER}\n${title}\n`), null);
	assert.equal(moveLeadingOmpTitleAfterSession(`${title}\n${MESSAGE_LINE}\n`), null);
});

test("PiProcess 在 spawn 前调用修复回调，失败不阻塞启动", () => {
	const source = readFileSync("src/main/pi/PiProcess.ts", "utf8");
	assert.match(source, /repairSessionFileBeforeStart\?: \(sessionPath: string\) => Promise<boolean>/);
	assert.match(source, /if \(sessionPath && !noSession && sessionArgFlag !== "--fork" && this\.options\.repairSessionFileBeforeStart\)/);
	assert.match(source, /await this\.options\.repairSessionFileBeforeStart\(sessionPath\)/);
	assert.match(source, /Repaired legacy sessionName header before spawn/);
});

test("AgentManager 与 index.ts 完成修复回调装配", () => {
	const agentSource = agentManagerSource;
	assert.match(agentSource, /repairSessionFile\?: \(sessionPath: string\) => Promise<boolean>/);
	assert.match(agentSource, /repairSessionFileBeforeStart: this\.repairSessionFile/);
	const indexSource = mainIpcSource;
	assert.match(indexSource, /repairCorruptSessionHeader/);
});

test("rename 与修复共用同一剔除判定（无重复私有行判定实现）", async () => {
	const scannerSource = readSessionScannerSources();
	assert.match(scannerSource, /isLegacySessionNameEntry\(parsed\)/);
	assert.match(scannerSource, /repairedSessionHeader/);
	assert.doesNotMatch(scannerSource, /typeof parsed\.sessionName === "string" && typeof parsed\.type !== "string"/);
	const dir = mkdtempSync(join(tmpdir(), "pideck-name-repair-"));
	try {
		const file = join(dir, "session.jsonl");
		await fs.writeFile(file, `${JSON.stringify({ sessionName: "旧标题" })}\n${SESSION_HEADER}\n`, "utf8");
		assert.equal(await new SessionScanner({}).repairCorruptSessionHeader(file), true);
		const [first] = (await fs.readFile(file, "utf8")).split("\n").filter(Boolean);
		assert.equal(JSON.parse(first).type, "session");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
