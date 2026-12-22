/**
 * 文件回退的安全性（真实 git，不 mock）：
 * - 回退只恢复文件，不移动分支，检查点之后的提交必须还在；
 * - 回退前自动留 before-restore 快照，备份失败则工作区原样不动；
 * - 没能进备份的文件不会被清理。
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCheckpoint, listCheckpointRefs, loadCheckpointFromRef, pruneOldSessions, restoreCheckpoint } from "../src/main/rewind/checkpointCore.ts";
import { MAX_UNTRACKED_FILE_SIZE } from "../src/main/rewind/checkpointConstants.ts";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const UUID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const UUID_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DAY_MS = 24 * 60 * 60 * 1000;

function makeRepo(t) {
	const dir = mkdtempSync(join(tmpdir(), "rewind-safety-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString().trim();
	const write = (name, content) => writeFileSync(join(dir, name), content);
	const read = (name) => readFileSync(join(dir, name), "utf8");
	const has = (name) => existsSync(join(dir, name));
	git("init", "-q", "-b", "main");
	git("config", "user.name", "test");
	git("config", "user.email", "test@example.com");
	git("config", "core.autocrlf", "false");
	git("config", "commit.gpgsign", "false");
	write("a.txt", "v1\n");
	git("add", "-A");
	git("commit", "-qm", "c1");
	return { dir, git, write, read, has };
}

function toolCheckpoint(root, turnIndex = 1) {
	return createCheckpoint({ root, id: `tool-${UUID_A}-${turnIndex}-${Date.now()}`, sessionId: UUID_A, trigger: "tool", turnIndex, toolName: "write" });
}

const safetyRefs = async (dir) => (await listCheckpointRefs(dir)).filter((ref) => ref.startsWith("before-restore-"));
const loadSafeRestore = () => import("../src/main/rewind/checkpointSafeRestore.ts");

test("回退不移动分支：检查点之后的提交保留，文件内容回到检查点", async (t) => {
	const { dir, git, write, read, has } = makeRepo(t);
	const cp = await toolCheckpoint(dir);
	write("a.txt", "v2\n");
	write("b.txt", "later\n");
	git("add", "-A");
	git("commit", "-qm", "c2");
	const head = git("rev-parse", "HEAD");

	await restoreCheckpoint(dir, cp);

	assert.equal(git("rev-parse", "HEAD"), head, "HEAD 不得回到检查点时的提交");
	assert.equal(read("a.txt"), "v1\n");
	assert.equal(has("b.txt"), false);
	git("reset", "-q", "--hard");
	assert.equal(read("b.txt"), "later\n", "提交里的内容可以直接取回");
});

test("合并冲突中回退：仍清掉未完成的合并，避免下次提交变成错误的合并提交", async (t) => {
	const { dir, git, write } = makeRepo(t);
	git("checkout", "-qb", "side");
	write("a.txt", "side\n");
	git("commit", "-qam", "side");
	git("checkout", "-q", "main");
	write("a.txt", "main\n");
	git("commit", "-qam", "main");
	const cp = await toolCheckpoint(dir);
	assert.throws(() => git("merge", "side"));
	assert.ok(existsSync(join(dir, ".git", "MERGE_HEAD")), "fixture 必须处于合并中");

	await restoreCheckpoint(dir, cp);

	assert.equal(existsSync(join(dir, ".git", "MERGE_HEAD")), false);
	assert.equal(git("status", "--porcelain"), "");
});

test("回退前自动备份：未提交的改动可以从 before-restore 检查点找回", async (t) => {
	const { restoreCheckpointWithBackup } = await loadSafeRestore();
	const { dir, write, read, has } = makeRepo(t);
	const cp = await toolCheckpoint(dir);
	write("a.txt", "uncommitted\n");
	write("new.txt", "untracked\n");

	await restoreCheckpointWithBackup(dir, cp);
	assert.equal(read("a.txt"), "v1\n");
	assert.equal(has("new.txt"), false);

	const [ref] = await safetyRefs(dir);
	const backup = await loadCheckpointFromRef(dir, ref);
	assert.equal(backup.trigger, "before-restore");
	assert.equal(backup.sessionId, UUID_A, "必须归属原会话，否则列表里看不到");
	await restoreCheckpointWithBackup(dir, backup);
	assert.equal(read("a.txt"), "uncommitted\n");
	assert.equal(read("new.txt"), "untracked\n");
});

test("备份失败：拒绝回退，工作区原样不动", async (t) => {
	const { dir, write, read } = makeRepo(t);
	const cp = await toolCheckpoint(dir);
	write("a.txt", "uncommitted\n");
	let restored = false;
	const { restoreCheckpointWithBackup } = loadTsCommonJs("src/main/rewind/checkpointSafeRestore.ts", {
		stubs: {
			"./checkpointCore.ts": {
				createCheckpoint: async () => {
					throw new Error("disk full");
				},
				restoreCheckpoint: async () => {
					restored = true;
				},
			},
		},
	});
	await assert.rejects(restoreCheckpointWithBackup(dir, cp), /backup failed.*disk full/i);
	assert.equal(restored, false);
	assert.equal(read("a.txt"), "uncommitted\n");
});

test("超过快照上限、没能进备份的新文件不会被清理", async (t) => {
	const { restoreCheckpointWithBackup } = await loadSafeRestore();
	const { dir, write, has } = makeRepo(t);
	const cp = await toolCheckpoint(dir);
	write("big.bin", Buffer.alloc(MAX_UNTRACKED_FILE_SIZE + 1, 0x61));
	write("small.txt", "x\n");

	await restoreCheckpointWithBackup(dir, cp);

	assert.equal(has("big.bin"), true, "备份里没有它，删了就找不回来");
	assert.equal(has("small.txt"), false);
});

test("分支不匹配：拒绝回退，也不留下无用的备份", async (t) => {
	const { restoreCheckpointWithBackup } = await loadSafeRestore();
	const { dir, git } = makeRepo(t);
	const cp = await toolCheckpoint(dir);
	git("checkout", "-qb", "feature");
	await assert.rejects(restoreCheckpointWithBackup(dir, cp), /Branch mismatch/);
	assert.deepEqual(await safetyRefs(dir), []);
});

test("旧会话清理：保留 7 天内的 before-restore 备份，过期的照常清理", async (t) => {
	const { dir } = makeRepo(t);
	const create = (id, trigger) => createCheckpoint({ root: dir, id, sessionId: UUID_B, trigger, turnIndex: 1 });
	const recent = `before-restore-${UUID_B}-1-${Date.now() - DAY_MS}`;
	await create(recent, "before-restore");
	await create(`before-restore-${UUID_B}-1-${Date.now() - 8 * DAY_MS}`, "before-restore");
	await create(`tool-${UUID_B}-1-${Date.now()}`, "tool");

	assert.equal(await pruneOldSessions(dir, UUID_A), 2);
	assert.deepEqual(await listCheckpointRefs(dir), [recent]);
});

test("AgentManager 的文件回退入口会先备份", async (t) => {
	const { AgentManager } = loadTsCommonJs("src/main/pi/AgentManager.ts", { stubs: { electron: { app: { getPath: () => tmpdir(), isPackaged: false } } } });
	const { dir, write, read } = makeRepo(t);
	const cp = await toolCheckpoint(dir);
	write("a.txt", "uncommitted\n");
	const host = {
		requireRuntime: () => ({ tab: { cwd: dir, sessionId: UUID_A } }),
		assertLocalRuntimeOperation: () => undefined,
		rewindHostRoot: (cwd) => cwd,
	};
	const result = await AgentManager.prototype.restoreCheckpoint.call(host, "agent-1", cp.id, "files");
	assert.equal(result.filesRestored, true);
	assert.equal(read("a.txt"), "v1\n");
	assert.equal((await safetyRefs(dir)).length, 1);
});

test("「回退到此消息」不会自动选中 before-restore 备份", () => {
	const { pickCheckpointForMessage } = loadTsCommonJs("src/renderer/src/components/session/rewindCheckpointPick.ts");
	const cp = (id, trigger, timestamp) => ({ id, trigger, timestamp });
	const list = [cp("first", "tool", 100), cp("backup", "before-restore", 200), cp("later", "tool", 300)];
	assert.equal(pickCheckpointForMessage(list, 250)?.id, "first");
	assert.equal(pickCheckpointForMessage(list, 300)?.id, "later");
	assert.equal(pickCheckpointForMessage(list, 50), undefined);
});
