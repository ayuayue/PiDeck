#!/usr/bin/env node
/**
 * 本地提交前守卫（`.githooks/pre-commit` 的唯一实现，sh 只负责找 node 与仓库根）。
 *
 * 挡三件「几秒内能判、且一旦进主干就要再开一个 PR 才能修」的事，且**全部只查本次暂存的文件**
 * （不因并行 agent 工作区里未提交的改动卡死本次提交，逼出 `PI_DECK_SKIP_PRECOMMIT=1`）：
 *   1. `scripts/check-file-size.mjs --files …`  存量巨文件超缓冲（+40 行）或新文件 >600 行
 *   2. `scripts/check-test-shape.mjs --files …` 禁止新增「只读源码字符串、零运行时验证」的测试
 *   3. biome format                             本次暂存的可格式化文件
 *
 * 全仓扫描留给 CI（`ci.yml` / `dev-guard.yml`），本地提交只对自己暂存的改动负责。
 * 跳过：`PI_DECK_SKIP_PRECOMMIT=1 git commit ...`（确有正当理由时用，CI 仍会再挡一次）。
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** 只有这些扩展名交给 biome；`.md`/`.yml` 等不在 `npm run check:format` 的检查范围里。 */
const FORMATTABLE = /\.(ts|tsx|mjs|cjs|js|json|css)$/;
const SOURCE_FILE = /\.(ts|tsx|mjs|cjs|js)$/;
const TEST_FILE = /\.test\.mjs$/;

/**
 * 从 `git diff --cached --name-only` 的输出里挑出「本次暂存 + 仍存在于工作区」的可格式化文件。
 * 纯函数，便于单测：删除文件（D）已被 git 排除，这里再挡一道 existsSync 兜底。
 */
export function pickFormattableStagedFiles(paths, checkExists = existsSync) {
	return paths.filter((path) => FORMATTABLE.test(path) && checkExists(path));
}

/** 挑出本次暂存的 `src/` 源文件（传给 `check-file-size.mjs --files`）。 */
export function pickStagedSourceFiles(paths, checkExists = existsSync) {
	return paths.filter((path) => path.startsWith("src/") && SOURCE_FILE.test(path) && checkExists(path));
}

/** 挑出本次暂存的 `tests/` 单测文件（传给 `check-test-shape.mjs --files`）。 */
export function pickStagedTestFiles(paths, checkExists = existsSync) {
	return paths.filter((path) => path.startsWith("tests/") && TEST_FILE.test(path) && checkExists(path));
}

function run(label, command, args) {
	try {
		execFileSync(command, args, { stdio: "inherit" });
		return { label, ok: true };
	} catch {
		return { label, ok: false };
	}
}

function main() {
	if (process.env.PI_DECK_SKIP_PRECOMMIT === "1") {
		console.log("[preCommitGate] PI_DECK_SKIP_PRECOMMIT=1，跳过本地守卫");
		return;
	}

	const staged = execFileSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACM"], { encoding: "utf8" })
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);

	const failures = [];

	const stagedSources = pickStagedSourceFiles(staged);
	if (stagedSources.length > 0) {
		const fileSize = run("check:file-size(staged)", process.execPath, ["scripts/check-file-size.mjs", "--files", ...stagedSources]);
		if (!fileSize.ok) failures.push({ ...fileSize, hint: "存量巨文件超出 +40 行缓冲或新文件 >600 行：拆出独立模块，或显式更新基线并说明理由" });
	}

	const stagedTests = pickStagedTestFiles(staged);
	if (stagedTests.length > 0) {
		const testShape = run("check:test-shape(staged)", process.execPath, ["scripts/check-test-shape.mjs", "--files", ...stagedTests]);
		if (!testShape.ok) failures.push({ ...testShape, hint: "新增测试要有运行时验证；确实只能读源码就把理由写进 PR 并跑 --update" });
	}

	// 直接走包内 JS 入口：`node_modules/.bin/biome` 在 Windows 是 sh 包装脚本，execFileSync 起不来。
	const biome = "node_modules/@biomejs/biome/bin/biome";
	if (existsSync(biome)) {
		const targets = pickFormattableStagedFiles(staged);
		if (targets.length > 0) {
			const format = run("format(staged)", process.execPath, [biome, "format", "--no-errors-on-unmatched", ...targets]);
			if (!format.ok) failures.push({ ...format, hint: "跑 `npm run format`（或对这几个文件跑 node_modules/.bin/biome format --write）" });
		}
	} else {
		console.warn(`[preCommitGate] 未找到 ${biome}，跳过格式检查（先 npm ci）`);
	}

	if (failures.length === 0) {
		console.log("[preCommitGate] ok");
		return;
	}

	console.error(`\n[preCommitGate] ${failures.length} 项没过：`);
	for (const failure of failures) console.error(`  - ${failure.label}：${failure.hint}`);
	console.error("\n修完再提交；确有正当理由时可用 `PI_DECK_SKIP_PRECOMMIT=1 git commit ...` 跳过（CI 仍会再挡一次）。");
	process.exit(1);
}

// 只有被直接执行时才跑检查；被测试 import 时只暴露纯函数。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
