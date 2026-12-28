#!/usr/bin/env node
/**
 * 单测形态增量门禁：禁止新增「只读源码字符串、零运行时验证」的测试。
 *
 *   node scripts/check-test-shape.mjs                  # 全仓校验（CI）
 *   node scripts/check-test-shape.mjs --files <p...>   # 只校验指定单测（pre-commit 暂存文件）
 *   node scripts/check-test-shape.mjs --update         # 存量变化后刷新基线（需在 PR 里说明理由）
 *
 * 背景：`tests/` 里有一批测试只 `readFileSync` 生产源码再用正则断言「这行代码长什么样」。
 * 它们对行为零验证，却会在任何搬迁/改名/换实现时红掉（2026-10 死代码清理撞了 5 处），
 * 并且能反向掩盖 bug（正则匹配得上、行为已经坏了）。
 *
 * 判定「sourceOnly」需同时满足：
 *   1. 读了生产源码文本（`readFileSync("src/…")`，或先声明 `const root = "src/…"` 再 read）；
 *   2. 没有运行时加载生产模块（`loadTsCommonJs("src/…")`、`from "../src/…"`、`await import("../src/…")`）。
 * 只要跑过真模块（哪怕同时读源码），文件级不算 sourceOnly；但块级仍会逐块检查：
 *   - 覆盖顶格与 `describe()` 内缩进的 `test()` / `it()`；
 *   - 若模块顶层只读源码、没有顶层运行时加载，而某个子块里塞了一句 `loadTsCommonJs`，
 *     其它没自己加载真模块的兄弟块依然会被判为 sourceOnlyBlocks（堵住「一块洗白整文件」漏洞）。
 *
 * 基线是**存量快照**，本次门禁不要求迁移任何现有测试；新增测试走行为断言即可。
 * 正确姿势见 tests/helpers/loadTsCommonJs.mjs（直接加载生产 TS 模块）与
 * tests/helpers/createTsSandbox.mjs（需要 stub 依赖时）。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE_FILE = join(ROOT, "scripts/testShapeBaseline.json");

// `readFileSync(new URL("../src/…", import.meta.url))` 也要算：2026-11 那个「分批扩窗」守卫
// 就是用这个写法躲过门禁的——三条正则都没覆盖它，于是被当成行为测试放行。
const SOURCE_READ = [/readFileSync\(\s*["'`]src\//, /readFileSync\(\s*`\$\{root\}/, /readFileSync\(\s*join\(\s*["'`]src\//, /readFileSync\(\s*new URL\(\s*["'`]\.\.\/src\//];
const SOURCE_ROOT_DECL = /\b(?:const|let)\s+\w*(?:root|Root|SRC|src)\w*\s*=\s*["'`]src\//;
// 2026-11-18：根目录也可能写成 const WEB = path.resolve(here, "../src/main/web")。
const SOURCE_ROOT_RESOLVE = /\b(?:const|let)\s+\w+\s*=\s*(?:path\.)?resolve\([^)]*["'`]\.\.\/src\//;
const RUNTIME_LOAD = [/loadTsCommonJs\(\s*["'\`]src\//, /loadTsCommonJs\(\s*[A-Za-z_$][\w$]*\s*[,)]/, /from\s+["'\`]\.\.\/src\//, /await\s+import\(\s*["'\`]\.\.\/src\//, /require\(\s*["'\`]\.\.\/src\//, /\b\w*[Ll]oad\w*\(\s*["'\`]src\/[^"'\`]*\.[cm]?ts["'\`]/, /loadTsCommonJs\s*\(/];

/** `const loadTs = loadTsCommonJs;` 这类别名：别名调用也是运行时加载真模块。 */
const LOAD_ALIAS = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*loadTsCommonJs\s*;/g;

/** 同时匹配顶格与 `describe()` 内缩进的 `test(...)` / `it(...)` 块。 */
const TEST_BLOCK_RE = /(?:^|\n)[\t ]*(?:test|it)(?:\.(?:only|skip|todo))?\(\s*["'\x60](.+?)["'\x60][\s\S]*?(?=(?:\n[\t ]*(?:test|it)(?:\.(?:only|skip|todo))?\()|$)/g;

export function readsSourceText(source) {
	return SOURCE_READ.some((re) => re.test(source)) || ((SOURCE_ROOT_DECL.test(source) || SOURCE_ROOT_RESOLVE.test(source)) && /readFileSync\(/.test(source));
}

export function hasRuntimeLoad(source) {
	if (RUNTIME_LOAD.some((re) => re.test(source))) return true;
	for (const match of source.matchAll(LOAD_ALIAS)) {
		if (new RegExp(`\\b${match[1]}\\s*\\(`).test(source)) return true;
	}
	return false;
}

export function isSourceOnly(source) {
	if (!readsSourceText(source)) return false;
	return !hasRuntimeLoad(source);
}

/**
 * 找出一个测试文件里的所有「只读源码、无运行时加载」的 test/it 块名。
 *
 * 两种情况都判中：
 * 1. 块内自己读了生产源码且块内无运行时加载；
 * 2. 文件顶层（首个 test/it 之前）读了生产源码且**顶层没有运行时加载**（仅个别块局部调了
 *    loadTsCommonJs），则未在自身块内加载真模块的兄弟块也记入——堵住「一块洗白整文件」。
 */
export function findSourceOnlyBlocks(source) {
	const matches = [...source.matchAll(TEST_BLOCK_RE)];
	if (matches.length === 0) return [];
	const firstIndex = matches[0].index ?? 0;
	const topLevel = source.slice(0, firstIndex);
	const fileTopReadsSourceOnly = readsSourceText(topLevel) && !hasRuntimeLoad(topLevel);
	const names = [];
	for (const match of matches) {
		const block = match[0];
		const title = match[1];
		if (isSourceOnly(block)) {
			names.push(title);
		} else if (fileTopReadsSourceOnly && !hasRuntimeLoad(block)) {
			names.push(title);
		}
	}
	return names;
}

function collectTests(dir, out = []) {
	if (!existsSync(dir)) return out;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) collectTests(path, out);
		else if (/\.test\.mjs$/.test(entry.name)) out.push(path);
	}
	return out;
}

export function parseCliArgs(argv) {
	const update = argv.includes("--update");
	const filesIndex = argv.indexOf("--files");
	let scopedPaths = null;
	if (filesIndex !== -1) {
		scopedPaths = [];
		for (let i = filesIndex + 1; i < argv.length; i += 1) {
			if (argv[i].startsWith("--")) break;
			scopedPaths.push(argv[i]);
		}
	}
	return { update, scopedPaths };
}

function main() {
	const { update, scopedPaths } = parseCliArgs(process.argv.slice(2));
	const relativePath = (file) => relative(ROOT, file).split(sep).join("/");
	const scoped = scopedPaths !== null && !update;
	const testFiles = scoped ? scopedPaths.map((raw) => join(ROOT, raw)).filter((abs) => /\.test\.mjs$/.test(abs) && existsSync(abs)) : collectTests(join(ROOT, "tests"));

	const sourceOnly = [];
	const allBlocks = [];
	for (const file of testFiles) {
		const rel = relativePath(file);
		const content = readFileSync(file, "utf8");
		if (isSourceOnly(content)) sourceOnly.push(rel);
		for (const name of findSourceOnlyBlocks(content)) allBlocks.push(`${rel} → ${name}`);
	}
	sourceOnly.sort();
	allBlocks.sort();

	const baseline = existsSync(BASELINE_FILE) ? JSON.parse(readFileSync(BASELINE_FILE, "utf8")) : { sourceOnly: [], sourceOnlyBlocks: [] };
	const known = new Set(baseline.sourceOnly ?? []);
	const baselineBlocks = new Set(baseline.sourceOnlyBlocks ?? []);

	if (update) {
		writeFileSync(BASELINE_FILE, `${JSON.stringify({ capturedAt: new Date().toISOString().slice(0, 10), total: testFiles.length, sourceOnly, sourceOnlyBlocks: allBlocks }, null, "\t")}\n`, "utf8");
		console.log(`[check-test-shape] 基线已刷新：${sourceOnly.length} / ${testFiles.length} 个测试文件是 sourceOnly，块级存量 ${allBlocks.length}`);
		return;
	}

	const added = sourceOnly.filter((file) => !known.has(file));
	const retired = scoped ? 0 : [...known].filter((file) => !sourceOnly.includes(file)).length;
	const newBlocks = allBlocks.filter((key) => !baselineBlocks.has(key));

	if (added.length > 0 || newBlocks.length > 0) {
		console.error(`[check-test-shape] 新增了 ${added.length} 个「只读源码」的测试文件、${newBlocks.length} 个只读源码的 test 块：`);
		for (const file of added) console.error(`  - ${file}`);
		for (const row of newBlocks) console.error(`  - 块级：${row}`);
		console.error("\n这类测试对行为零验证，却会在搬迁/改名/换实现时红掉。改成运行时断言：\n" + "  - 直接加载生产模块：tests/helpers/loadTsCommonJs.mjs\n" + "  - 需要 stub 依赖：tests/helpers/createTsSandbox.mjs\n" + "若确实无法运行时验证（例如只校验构建产物结构），用 --update 更新基线并在 PR 说明理由。");
		process.exit(1);
	}

	const scopeLabel = scoped ? `暂存 ${testFiles.length} 个测试文件` : `sourceOnly ${sourceOnly.length} / ${testFiles.length} 个测试文件，块级存量 ${allBlocks.length} / 基线 ${baselineBlocks.size}`;
	console.log(`[check-test-shape] ok：${scopeLabel}（新增 0${retired > 0 ? `，存量文件已减 ${retired}` : ""}）`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
