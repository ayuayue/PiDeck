import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { it } from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 聊天会话独立工作区（settings.chatPerSessionWorkspace，默认关闭）。
 *
 * 背景：Chat 是一个内置项目，所有聊天会话共用 chat-workspace 作为 cwd。开启后新会话 cwd
 * 改为 <chat-workspace>/<sessionId>/，侧栏仍是同一个 Chat 项目，文件天然隔离。
 */

const { ensureSessionWorkspace, resolveChatSessionCwd } = loadTsCommonJs("src/main/projects/chatSessionWorkspace.ts");

it("默认关闭：不派生目录，沿用项目根（历史行为不变）", () => {
	assert.equal(resolveChatSessionCwd({ chatRoot: "/tmp/chat-workspace", sessionId: "abc-123", enabled: false }), undefined);
});

it("开启后按会话 id 派生：<chat-workspace>/<sessionId>", () => {
	const cwd = resolveChatSessionCwd({ chatRoot: "/tmp/chat-workspace", sessionId: "abc-123", enabled: true });
	assert.equal(cwd, join(resolve("/tmp/chat-workspace"), "abc-123"));
});

it("拒绝点目录：`.` 与 `..` 会在 Windows 上规范化为 chatRoot 与其父目录（路径穿越）", () => {
	const base = { enabled: true };
	// 用真实 Windows 语义的根验证：chatRoot=C:\chat-root + ".." 不得产出 C:\
	const winRoot = "C:\\chat-root";
	for (const sessionId of [".", "..", "...", ".hidden", "..hidden"]) {
		assert.equal(resolveChatSessionCwd({ ...base, chatRoot: winRoot, sessionId }), undefined, `必须拒绝点目录名：${JSON.stringify(sessionId)}`);
	}
	// 关键回归：.. 不能逃出 chatRoot
	const escaped = resolveChatSessionCwd({ ...base, chatRoot: winRoot, sessionId: ".." });
	assert.notEqual(escaped, resolve("C:\\"));
});

it("拒绝其它不安全 id（路径分隔符 / 中文 / 超长 / 空）", () => {
	const base = { chatRoot: "/tmp/chat-workspace", enabled: true };
	for (const sessionId of ["", "   ", "../escape", "a/b", "a\\b", "名字", "a".repeat(200)]) {
		assert.equal(resolveChatSessionCwd({ ...base, sessionId }), undefined, `应拒绝：${JSON.stringify(sessionId)}`);
	}
});

it("规范化后必须仍是 chatRoot 的直接子目录（纵深防御）", () => {
	const root = resolve("/tmp/chat-workspace");
	for (const sessionId of ["abc-123", "a.b.c", "a_b-c"]) {
		const cwd = resolveChatSessionCwd({ chatRoot: "/tmp/chat-workspace", sessionId, enabled: true });
		assert.equal(resolve(cwd).startsWith(`${root}/`) || resolve(cwd).startsWith(`${root}\\`), true, `不得逃出根：${sessionId}`);
	}
});

it("没有聊天根目录时不派生（避免拼出相对路径）", () => {
	assert.equal(resolveChatSessionCwd({ chatRoot: "", sessionId: "abc-123", enabled: true }), undefined);
});

it("ensureSessionWorkspace 建目录并写说明文件，且重复调用幂等不覆盖", async () => {
	const root = await mkdtemp(join(tmpdir(), "pideck-chat-ws-"));
	try {
		const cwd = join(root, "s1");
		assert.equal(await ensureSessionWorkspace(cwd), true);
		assert.ok((await stat(cwd)).isDirectory());
		assert.match(await readFile(join(cwd, "README.md"), "utf8"), /会话工作区/);

		await writeFile(join(cwd, "README.md"), "custom", "utf8");
		assert.equal(await ensureSessionWorkspace(cwd), true);
		assert.equal(await readFile(join(cwd, "README.md"), "utf8"), "custom", "用户改过的 README 不能被覆盖");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it("目录建不出来时返回 false，调用方据此回退（不能把不存在的 cwd 交给 spawn）", async () => {
	const root = await mkdtemp(join(tmpdir(), "pideck-chat-ws-bad-"));
	try {
		// 拿一个普通文件当父目录：mkdir 必然 ENOTDIR
		const occupied = join(root, "occupied");
		await writeFile(occupied, "x", "utf8");
		assert.equal(await ensureSessionWorkspace(join(occupied, "child")), false, "失败必须显式返回 false");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it("回退契约：调用方在 ensure 失败时把 cwd 退回项目根（源码契约）", () => {
	// 维护者要求：目录准备失败必须回退，而不是继续用那个 cwd 启动。
	const source = readFileSync("src/main/pi/agentFactoryLocal.ts", "utf8");
	assert.match(source, /!\(await ensureSessionWorkspace\(sessionCwd\)\)/, "必须检查 ensure 的返回值");
	assert.match(source, /sessionCwd = project\.path;/, "失败时必须回退到项目根");
});

const { AgentFactoryLocal } = loadTsCommonJs("src/main/pi/agentFactoryLocal.ts");
const { AgentManager } = loadTsCommonJs("src/main/pi/AgentManager.ts");

// 在创建进程前截取真实 cwd，不启动 pi。
async function spawnCwd(root, input, enabled = true) {
	let cwd;
	const stop = new Error("stop before spawn");
	const factory = new AgentFactoryLocal({
		getProject: () => ({ id: "chat", kind: "chat", path: root }),
		getAgentSessionIdentityDefaults: () => ({ environment: "native" }),
		resourceMigrationGate: () => undefined,
		settingsStore: { get: () => ({ chatPerSessionWorkspace: enabled }) },
		sessionKeyFor: () => undefined,
		projectTrust: { ensureProjectTrust: async () => true },
		agents: new Map(),
		createPiProcess: (path) => {
			cwd = path;
			throw stop;
		},
	});
	await assert.rejects(factory.create({ projectId: "chat", deckSessionId: "s1", ...input }), (error) => error === stop);
	return cwd;
}

it("历史会话按原目录恢复，不随开关切换，不采信任意 header 路径", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pideck-history-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const sessionPath = join(root, "history.jsonl");
	const isolated = join(root, "s1");
	for (const cwd of [root, join(root, "other"), resolve(root, "..")]) {
		await writeFile(sessionPath, JSON.stringify({ type: "session", cwd }) + "\n");
		assert.equal(await spawnCwd(root, { sessionPath }), root);
	}
	await assert.rejects(stat(isolated), { code: "ENOENT" });
	assert.equal(await spawnCwd(root, {}), isolated);
	await writeFile(sessionPath, JSON.stringify({ type: "session", cwd: isolated }) + "\n");
	assert.equal(await spawnCwd(root, { sessionPath }, false), isolated);
	assert.equal(await spawnCwd(root, { environment: "wsl" }), root);
	assert.equal(await spawnCwd(root, { standby: true, deckSessionId: undefined }), root);
});

it("独立聊天工作区不预热，也不认领之前的共享进程", async () => {
	const project = { id: "chat", kind: "chat", path: resolve("chat-root") };
	const manager = new AgentManager(
		() => project,
		() => null,
		{ get: () => ({ standbyRuntimeEnabled: true, chatPerSessionWorkspace: true }) },
		{},
	);
	manager.computeStandbyFingerprintFor = () => assert.fail("不应尝试复用共享 cwd 的进程");
	manager.ensureStandbyAgent(project.id);
	assert.equal(await manager.claimStandbyAgent({ projectId: project.id, sessionId: "s1" }), null);
});
