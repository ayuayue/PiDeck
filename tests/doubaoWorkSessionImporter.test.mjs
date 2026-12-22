import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

/**
 * DoubaoWorkSessionImporter 单测。
 *
 * 豆包工作会话目录 fixture：<root>/<sessionId>/agents/<agentId>/system/{assignment.md,trajectory.jsonl}，
 * 与真实安装一致（不触达用户 AppData）。通过 createTsSandbox 转译 TS 并 mock electron.app.getPath("home")。
 */

function loadImporter(homePath) {
	const load = createTsSandbox({ stubs: { electron: { app: { getPath: () => homePath } } } });
	const source = load("src/main/sessions/doubaoWorkSessionSource.ts");
	const mod = load("src/main/sessions/DoubaoWorkSessionImporter.ts");
	return { importer: mod.DoubaoWorkSessionImporter, source, homePath };
}

const PROJECT_PATH = "D:\\work\\demo";
const SESSION_ID = "38460670149483522";
const MAIN_AGENT = "m_main";
const T0 = Date.parse("2026-12-16T08:03:52.000Z");
const T1 = Date.parse("2026-12-16T08:05:00.000Z");

function assignmentText() {
	return [
		"# Assignment",
		`- Agent ID: ${MAIN_AGENT}`,
		"- Role: main",
		"- Assigned by: user",
		"- Created: 2026-12-16T08:03:52.000Z",
		"",
		"> append-only: 每个 turn 的需求按时间戳追加在下方，最新在末尾。",
		"",
		"## [2026-12-16T08:03:52.000Z] 需求",
		"帮我整理 SQL",
		"",
		"## [2026-12-16T08:05:00.000Z] 需求",
		"关联订单状态",
		"",
	].join("\n");
}

function trajectoryLines() {
	return [
		{
			role: "assistant",
			tool_calls: [{ id: "call-1", type: "function", function: { name: "PowerShell", arguments: { command: "Get-Date" } } }],
		},
		{ role: "tool", content: "Command 'Get-Date' exited with code 0. stdout: 2026-12-16", tool_call_id: "call-1" },
		{
			role: "assistant",
			content: "先看状态表",
			tool_calls: [{ id: "call-2", type: "function", function: { name: "Grep", arguments: { pattern: "ORDER" } } }],
		},
		{ role: "tool", content: "Error: no match", tool_call_id: "call-2" },
		{ role: "user", content: "关联订单状态" },
		{ role: "assistant", content: "已整理完成" },
	];
}

function writeSession(sessionsRoot, { sessionId = SESSION_ID, agentId = MAIN_AGENT, assignment = assignmentText(), trajectory = trajectoryLines() } = {}) {
	const systemDir = join(sessionsRoot, sessionId, "agents", agentId, "system");
	mkdirSync(systemDir, { recursive: true });
	writeFileSync(join(systemDir, "assignment.md"), assignment, "utf8");
	writeFileSync(join(systemDir, "trajectory.jsonl"), trajectory.map((entry) => JSON.stringify(entry)).join("\n") + "\n", "utf8");
	return join(systemDir, "trajectory.jsonl");
}

function readJsonl(file) {
	return readFileSync(file, "utf8")
		.split(/\r?\n/)
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

test("resolveDoubaoWorkSessionsRoot: 各平台固定目录", () => {
	const { source } = loadImporter(tmpdir());
	const normalize = (value) => value.replace(/\\/g, "/");
	const win = normalize(source.resolveDoubaoWorkSessionsRoot("C:\\Users\\me", "win32", { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }));
	assert.ok(win.endsWith("DoubaoWork/User Data/Default/.doubaowork/agent_mode/workspace/.sessions"));
	assert.ok(win.startsWith("C:/Users/me/AppData/Local/"));
	const mac = normalize(source.resolveDoubaoWorkSessionsRoot("/Users/me", "darwin", {}));
	assert.ok(mac.startsWith("/Users/me/Library/Application Support/DoubaoWork/"));
	const linux = normalize(source.resolveDoubaoWorkSessionsRoot("/home/me", "linux", { XDG_CONFIG_HOME: "/home/me/.config-custom" }));
	assert.ok(linux.startsWith("/home/me/.config-custom/DoubaoWork/"));
});

test("scan + import: 补首条用户消息、对回时间戳、聚合 toolCall / toolResult 并写头尾行", async () => {
	const home = mkdtempSync(join(tmpdir(), "doubaowork-home-"));
	try {
		const sessionsRoot = join(home, "User Data", "Default", ".doubaowork", "agent_mode", "workspace", ".sessions");
		const trajectoryPath = writeSession(sessionsRoot);
		// 子代理目录：scan 必须只取 main agent，不重复列出
		writeSession(sessionsRoot, { agentId: "m_sub", role: "sub_agent", assignment: "## [2026-12-16T08:06:00.000Z] 需求\n子任务", trajectory: [{ role: "assistant", content: "sub" }] });

		const { importer, source } = loadImporter(home);
		const instance = new importer(undefined, sessionsRoot);
		const sessions = await instance.scan(PROJECT_PATH);

		assert.equal(sessions.length, 1);
		assert.equal(sessions[0].id, SESSION_ID);
		assert.equal(sessions[0].sourcePath, trajectoryPath);
		assert.equal(sessions[0].title, "帮我整理 SQL");
		assert.equal(sessions[0].preview, "帮我整理 SQL");
		assert.equal(sessions[0].status, "new");
		assert.equal(sessions[0].createdAt, T0);
		assert.equal(sessions[0].updatedAt, T1);
		assert.ok(sessions[0].messageCount > 0);

		const report = await instance.import(PROJECT_PATH, [trajectoryPath]);
		assert.equal(report.imported, 1);
		assert.equal(report.failed, 0);
		const result = report.results[0];
		assert.equal(result.success, true);
		assert.ok(result.targetPath);
		const target = source.getDoubaoWorkTargetPath(join(home, ".pi", "agent", "sessions"), PROJECT_PATH, SESSION_ID);
		assert.equal(result.targetPath, target);

		const lines = readJsonl(target);
		assert.equal(lines[0].type, "session");
		assert.equal(lines[0].id, SESSION_ID);
		assert.equal(lines[0].cwd, PROJECT_PATH);
		assert.equal(lines[1].type, "doubaowork_import");
		assert.equal(lines[1].sourceSessionId, SESSION_ID);
		assert.equal(lines.at(-1).type, "session_info");
		assert.equal(lines.at(-1).name, "帮我整理 SQL");

		const messages = lines.filter((line) => line.type === "message");
		const roles = messages.map((line) => line.message.role);
		assert.deepEqual(roles, ["user", "assistant", "toolResult", "assistant", "toolResult", "user", "assistant"]);
		// 首条用户消息来自 assignment.md，时间戳用需求头里的 ISO
		assert.equal(messages[0].message.content[0].text, "帮我整理 SQL");
		assert.equal(messages[0].message.timestamp, T0);
		// 第一条 assistant 只有 toolCall，参数归一为对象
		const firstAssistant = messages[1].message;
		assert.equal(firstAssistant.stopReason, "toolUse");
		assert.deepEqual(
			firstAssistant.content.find((block) => block.type === "toolCall"),
			{
				type: "toolCall",
				id: "call-1",
				name: "PowerShell",
				arguments: { command: "Get-Date" },
			},
		);
		// 第二条 assistant 同时有正文和 toolCall
		assert.equal(messages[3].message.content[0].type, "text");
		assert.equal(messages[3].message.content[1].type, "toolCall");
		// toolResult 挂在对应 toolCall 之后并带 toolName / isError
		assert.equal(messages[2].message.toolCallId, "call-1");
		assert.equal(messages[2].message.toolName, "PowerShell");
		assert.equal(messages[2].message.isError, false);
		assert.equal(messages[4].message.toolCallId, "call-2");
		assert.equal(messages[4].message.toolName, "Grep");
		assert.equal(messages[4].message.isError, true);
		// 后续用户消息用 assignment 的第二个需求时间戳，不重复补首条
		assert.equal(messages[5].message.content[0].text, "关联订单状态");
		assert.equal(messages[5].message.timestamp, T1);

		// 增量状态：刚导入完成 → current；源文件追加后 → outdated
		const afterImport = await instance.scan(PROJECT_PATH);
		assert.equal(afterImport[0].status, "current");
		writeFileSync(join(sessionsRoot, SESSION_ID, "agents", MAIN_AGENT, "system", "assignment.md"), assignmentText() + "\n## [2026-12-16T09:00:00.000Z] 需求\n再补一条\n", "utf8");
		const outdated = await instance.scan(PROJECT_PATH);
		assert.equal(outdated[0].status, "outdated");
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("路径逃逸与非法源路径被拒绝", async () => {
	const home = mkdtempSync(join(tmpdir(), "doubaowork-home-"));
	try {
		const sessionsRoot = join(home, "sessions");
		const trajectoryPath = writeSession(sessionsRoot);
		const { importer, source } = loadImporter(home);
		const instance = new importer(undefined, sessionsRoot);
		const outside = join(home, "outside.jsonl");
		writeFileSync(outside, "{}\n", "utf8");

		assert.throws(() => source.assertDoubaoWorkSourcePath(sessionsRoot, outside), /outside its source root|Invalid/);
		assert.throws(() => source.assertDoubaoWorkSourcePath(sessionsRoot, join(sessionsRoot, "..", "outside.jsonl")), /outside its source root/);
		assert.throws(() => source.assertDoubaoWorkSourcePath(sessionsRoot, join(sessionsRoot, SESSION_ID, "agents", MAIN_AGENT, "system", "assignment.md")), /Invalid/);

		const report = await instance.import(PROJECT_PATH, [outside]);
		assert.equal(report.imported, 0);
		assert.equal(report.failed, 1);
		assert.equal(report.results[0].success, false);
		assert.ok(source.parseDoubaoWorkSourcePath(sessionsRoot, trajectoryPath).sessionId === SESSION_ID);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
