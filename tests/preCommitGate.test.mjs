import assert from "node:assert/strict";
import test from "node:test";
import { pickFormattableStagedFiles, pickStagedSourceFiles, pickStagedTestFiles } from "../scripts/preCommitGate.mjs";

/**
 * 本地提交守卫（.githooks/pre-commit → scripts/preCommitGate.mjs）的纯函数契约。
 * 全部三项本地检查（file-size / test-shape / biome format）只针对本次暂存文件运行，
 * 避免并行 agent 工作区里的未提交改动卡死本次提交。
 */
test("只把存在的可格式化源文件交给 biome", () => {
	const staged = ["src/main/index.ts", "src/renderer/src/App.tsx", "scripts/preCommitGate.mjs", "src/shared/ipc.ts", "package.json", "src/renderer/src/styles/surfaces.css", "AGENTS.md", "docs/mega-file-split-plan.md", ".github/workflows/ci.yml", "src/main/pi/removed-file.ts"];
	assert.deepEqual(pickFormattableStagedFiles(staged), ["src/main/index.ts", "src/renderer/src/App.tsx", "scripts/preCommitGate.mjs", "src/shared/ipc.ts", "package.json", "src/renderer/src/styles/surfaces.css"]);
});

test("空输入返回空数组（没有暂存文件时钩子不该调 biome）", () => {
	assert.deepEqual(pickFormattableStagedFiles([]), []);
});

test("只把暂存的 src 源文件与 tests 单测分别送进 file-size 与 test-shape 局部检查", () => {
	const staged = ["src/main/index.ts", "src/renderer/src/styles.css", "tests/fileSizeGate.test.mjs", "tests/helpers/loadTsCommonJs.mjs", "docs/architecture.md"];
	const alwaysExists = () => true;
	assert.deepEqual(pickStagedSourceFiles(staged, alwaysExists), ["src/main/index.ts"]);
	assert.deepEqual(pickStagedTestFiles(staged, alwaysExists), ["tests/fileSizeGate.test.mjs"]);
});
