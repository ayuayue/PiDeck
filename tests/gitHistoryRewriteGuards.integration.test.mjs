import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";

/**
 * 本机提交图谱改写（drop / cherry-pick / revert）的真实 git 回归：
 * - drop 只能删当前分支上、其后无合并的非合并提交（否则会嫁接分支 / 压平合并 / 丢合入侧）；
 * - 冲突时自动 --abort，仓库回到操作前；
 * - 启动前已有用户自己的未完成操作时拒绝，且不动它。
 */
const require = createRequire(import.meta.url);
const buildDir = mkdtempSync(join(tmpdir(), "pideck-git-history-build-"));
const repos = [];
let GitService;

before(() => {
	execFileSync(process.execPath, [resolve("node_modules/typescript/bin/tsc"), "src/main/git/GitService.ts", "src/shared/types.ts", "--module", "commonjs", "--target", "es2022", "--moduleResolution", "node", "--esModuleInterop", "--skipLibCheck", "--rewriteRelativeImportExtensions", "--outDir", buildDir], {
		cwd: resolve("."),
		stdio: "pipe",
	});
	// GitService → ../fs/trash 懒加载 electron；本测试不走 discard，给个空壳即可。
	const stubElectronDir = join(buildDir, "node_modules", "electron");
	mkdirSync(stubElectronDir, { recursive: true });
	writeFileSync(join(stubElectronDir, "package.json"), JSON.stringify({ name: "electron", main: "index.js" }));
	writeFileSync(join(stubElectronDir, "index.js"), "exports.shell = {};");
	({ GitService } = require(join(buildDir, "main/git/GitService.js")));
});

after(() => {
	rmSync(buildDir, { recursive: true, force: true });
	for (const dir of repos) rmSync(dir, { recursive: true, force: true });
});

function createRepo() {
	const dir = mkdtempSync(join(tmpdir(), "pideck-git-history-"));
	repos.push(dir);
	const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
	const tryGit = (...args) => {
		try {
			git(...args);
		} catch {
			// 预期失败（制造冲突中间态）
		}
	};
	git("init", "-b", "main");
	git("config", "core.autocrlf", "false");
	git("config", "user.name", "PiDeck Test");
	git("config", "user.email", "test@example.com");
	const commit = (file, content, message = `${file}: ${content}`) => {
		writeFileSync(join(dir, file), content);
		git("add", "--", file);
		git("commit", "-m", message);
		return git("rev-parse", "HEAD");
	};
	const subjects = () => git("log", "--format=%s").split("\n");
	return { dir, git, tryGit, commit, subjects, head: () => git("rev-parse", "HEAD") };
}

function rejectsWith(code) {
	return (error) => {
		assert.equal(error?.message, code);
		return true;
	};
}

describe("GitService history rewrite guards (real git)", () => {
	test("drop 删除当前分支中间的提交，其余提交保留", async () => {
		const repo = createRepo();
		repo.commit("a.txt", "a");
		const middle = repo.commit("b.txt", "b");
		repo.commit("c.txt", "c");
		await new GitService().dropCommit(repo.dir, middle);
		assert.deepEqual(repo.subjects(), ["c.txt: c", "a.txt: a"]);
	});

	test("drop 拒绝不在当前分支上的提交，HEAD 不动", async () => {
		const repo = createRepo();
		repo.commit("a.txt", "a");
		repo.git("switch", "-c", "other");
		repo.commit("o1.txt", "o1");
		const otherCommit = repo.commit("o2.txt", "o2");
		repo.git("switch", "main");
		repo.commit("m.txt", "m");
		const head = repo.head();
		await assert.rejects(new GitService().dropCommit(repo.dir, otherCommit), rejectsWith("GIT_DROP_NOT_ON_BRANCH"));
		assert.equal(repo.head(), head);
	});

	test("drop 拒绝根提交", async () => {
		const repo = createRepo();
		const root = repo.commit("a.txt", "a");
		repo.commit("b.txt", "b");
		await assert.rejects(new GitService().dropCommit(repo.dir, root), rejectsWith("GIT_DROP_ROOT_COMMIT"));
	});

	test("drop 拒绝其后有合并的提交与合并提交本身，历史不变", async () => {
		const repo = createRepo();
		repo.commit("a.txt", "a");
		const beforeMerge = repo.commit("b.txt", "b");
		repo.git("switch", "-c", "feature");
		repo.commit("f.txt", "f");
		repo.git("switch", "main");
		repo.commit("m.txt", "m");
		repo.git("merge", "--no-ff", "-m", "merge feature", "feature");
		const mergeCommit = repo.head();
		const service = new GitService();
		await assert.rejects(service.dropCommit(repo.dir, beforeMerge), rejectsWith("GIT_DROP_MERGES"));
		await assert.rejects(service.dropCommit(repo.dir, mergeCommit), rejectsWith("GIT_DROP_MERGES"));
		assert.equal(repo.head(), mergeCommit);
	});

	test("drop 冲突时自动 abort，仓库回到操作前", async () => {
		const repo = createRepo();
		repo.commit("a.txt", "1\n");
		const target = repo.commit("a.txt", "2\n");
		repo.commit("a.txt", "3\n");
		const head = repo.head();
		await assert.rejects(new GitService().dropCommit(repo.dir, target), rejectsWith("GIT_HISTORY_ABORTED"));
		assert.equal(repo.head(), head);
		assert.equal(existsSync(join(repo.dir, ".git", "rebase-merge")), false);
		assert.equal(existsSync(join(repo.dir, ".git", "rebase-apply")), false);
		assert.equal(repo.git("status", "--porcelain"), "");
	});

	test("cherry-pick 冲突时自动 abort，不留 CHERRY_PICK_HEAD", async () => {
		const repo = createRepo();
		repo.commit("a.txt", "base\n");
		repo.git("switch", "-c", "other");
		const picked = repo.commit("a.txt", "other\n");
		repo.git("switch", "main");
		repo.commit("a.txt", "main\n");
		const head = repo.head();
		await assert.rejects(new GitService().cherryPick(repo.dir, picked), rejectsWith("GIT_HISTORY_ABORTED"));
		assert.equal(repo.head(), head);
		assert.equal(existsSync(join(repo.dir, ".git", "CHERRY_PICK_HEAD")), false);
		assert.equal(repo.git("status", "--porcelain"), "");
	});

	test("已有用户自己未完成的 cherry-pick 时拒绝 revert，且不撤销用户的中间态", async () => {
		const repo = createRepo();
		const base = repo.commit("a.txt", "base\n");
		repo.git("switch", "-c", "other");
		const picked = repo.commit("a.txt", "other\n");
		repo.git("switch", "main");
		repo.commit("a.txt", "main\n");
		repo.tryGit("cherry-pick", picked);
		assert.equal(existsSync(join(repo.dir, ".git", "CHERRY_PICK_HEAD")), true);
		await assert.rejects(new GitService().revertCommit(repo.dir, base), rejectsWith("GIT_SEQUENCER_IN_PROGRESS"));
		assert.equal(existsSync(join(repo.dir, ".git", "CHERRY_PICK_HEAD")), true);
	});
});
