import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { serialize } from "node:v8";

import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

/**
 * DoubaoWorkSessionImporter 单测。
 *
 * 豆包工作会话目录 fixture：<root>/<sessionId>/agents/<agentId>/system/{assignment.md,trajectory.jsonl}，
 * 与真实安装一致（不触达用户 AppData）。项目归属来自 IndexedDB 项目缓存，用最小 `.log`
 * WriteBatch 夹具（V8 序列化快照）覆盖真实读取链路。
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

function encodeVarint(value) {
	const bytes = [];
	let n = value;
	while (n >= 0x80) {
		bytes.push((n & 0x7f) | 0x80);
		n = Math.floor(n / 128);
	}
	bytes.push(n);
	return Buffer.from(bytes);
}

/** 在真实相对路径放一份最小 LevelDB `.log` 项目缓存，供 scan 的 workspace 过滤读取。 */
function writeProjectCache(home, projects) {
	const dbDir = join(home, "User Data", "Default", "IndexedDB", "chrome_doubaowork-chat_0.indexeddb.leveldb");
	mkdirSync(dbDir, { recursive: true });
	const snapshot = {
		uid: "test",
		schema: "conversation-list-data-project-v4",
		data: {
			projects: projects.map((project) => ({
				projectId: project.projectId,
				name: project.name,
				conversations: project.conversations.map((conversation) => ({
					conversation_id: conversation.id,
					thread_id: conversation.id,
					extra: JSON.stringify({ agent_task_param: JSON.stringify({ workspace: conversation.workspace, folder_name: project.name }) }),
				})),
			})),
		},
	};
	// IndexedDB 值带包装头；扫描器会找 0xFF+version 的 V8 载荷起点。
	const payload = Buffer.concat([Buffer.alloc(17), serialize(snapshot)]);
	const key = Buffer.from("project-cache-key");
	const batchHeader = Buffer.alloc(12);
	batchHeader.writeBigUInt64LE(1n, 0);
	batchHeader.writeUInt32LE(1, 8);
	const entry = Buffer.concat([Buffer.from([1]), encodeVarint(key.length), key, encodeVarint(payload.length), payload]);
	const batch = Buffer.concat([batchHeader, entry]);
	const header = Buffer.alloc(7);
	header.writeUInt16LE(batch.length, 4);
	header[6] = 1;
	writeFileSync(join(dbDir, "000001.log"), Buffer.concat([header, batch]));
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

test("scan + import: 按项目 workspace 过滤、补首条用户消息、对回时间戳、聚合 toolCall / toolResult 并写头尾行", async () => {
	const home = mkdtempSync(join(tmpdir(), "doubaowork-home-"));
	try {
		const sessionsRoot = join(home, "User Data", "Default", ".doubaowork", "agent_mode", "workspace", ".sessions");
		const trajectoryPath = writeSession(sessionsRoot);
		// 子代理目录：scan 必须只取 main agent，不重复列出
		writeSession(sessionsRoot, {
			agentId: "m_sub",
			assignment: "# Assignment\n- Agent ID: m_sub\n- Role: sub_agent\n\n## [2026-12-16T08:06:00.000Z] 需求\n子任务",
			trajectory: [{ role: "assistant", content: "sub" }],
		});
		// 同项目下 workspace 残留旧默认聊天目录的会话：应沿用项目真实 workspace 归属
		const staleId = "38458356401990146";
		writeSession(sessionsRoot, {
			sessionId: staleId,
			agentId: "m_stale",
			assignment: "# Assignment\n- Agent ID: m_stale\n- Role: main\n\n## [2026-12-04T02:58:47.000Z] 需求\n旧任务",
			trajectory: [{ role: "assistant", content: "旧任务答复" }],
		});
		// 其他项目的会话 + 不属于任何项目的独立聊天
		const otherProject = "D:\\work\\other";
		const otherId = "38458373708457474";
		writeSession(sessionsRoot, {
			sessionId: otherId,
			agentId: "m_other",
			assignment: "# Assignment\n- Agent ID: m_other\n- Role: main\n\n## [2026-12-05T02:00:00.000Z] 需求\n别的项目",
			trajectory: [{ role: "assistant", content: "别的项目答复" }],
		});
		writeSession(sessionsRoot, {
			sessionId: "38460670149483599",
			agentId: "m_unmapped",
			assignment: "# Assignment\n- Agent ID: m_unmapped\n- Role: main\n\n## [2026-12-06T02:00:00.000Z] 需求\n独立聊天",
			trajectory: [{ role: "assistant", content: "独立聊天答复" }],
		});
		writeProjectCache(home, [
			{
				projectId: "p1",
				name: "demo",
				conversations: [
					{ id: SESSION_ID, workspace: PROJECT_PATH },
					{ id: staleId, workspace: "C:\\Users\\me\\DoubaoWork\\chats\\2026-12-04\\new-chat-1" },
				],
			},
			{ projectId: "p2", name: "other", conversations: [{ id: otherId, workspace: otherProject }] },
		]);

		const { importer, source } = loadImporter(home);
		const instance = new importer(undefined, sessionsRoot);
		const sessions = await instance.scan(PROJECT_PATH);

		// 只列出当前项目 workspace 的会话；子代理、其他项目、无项目归属的独立聊天都不出现
		assert.deepEqual(Array.from(sessions, (session) => session.id).sort(), [SESSION_ID, staleId].sort());
		const mainSession = sessions.find((session) => session.id === SESSION_ID);
		assert.ok(mainSession);
		assert.equal(mainSession.sourcePath, trajectoryPath);
		assert.equal(mainSession.title, "帮我整理 SQL");
		assert.equal(mainSession.preview, "帮我整理 SQL");
		assert.equal(mainSession.status, "new");
		assert.equal(mainSession.createdAt, T0);
		assert.equal(mainSession.updatedAt, T1);
		assert.ok(mainSession.messageCount > 0);

		// 不同项目只看到自己的会话；没有项目归属的会话不会出现在任何项目
		const otherSessions = await instance.scan(otherProject);
		assert.deepEqual(
			Array.from(otherSessions, (session) => session.id),
			[otherId],
		);
		assert.equal((await instance.scan("D:\\work\\empty")).length, 0);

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
		assert.equal(afterImport.find((session) => session.id === SESSION_ID).status, "current");
		writeFileSync(join(sessionsRoot, SESSION_ID, "agents", MAIN_AGENT, "system", "assignment.md"), assignmentText() + "\n## [2026-12-16T09:00:00.000Z] 需求\n再补一条\n", "utf8");
		const outdated = await instance.scan(PROJECT_PATH);
		assert.equal(outdated.find((session) => session.id === SESSION_ID).status, "outdated");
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
