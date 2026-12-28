#!/usr/bin/env node
/**
 * 巨文件门禁（机械落地 `docs/architecture.md` §文件体量 与 `docs/mega-file-split-plan.md`）。
 *
 *   node scripts/check-file-size.mjs                  # 全仓校验（CI）
 *   node scripts/check-file-size.mjs --files <p...>   # 只校验指定路径（pre-commit 暂存文件）
 *   node scripts/check-file-size.mjs --verbose        # 附带打印「可收紧 / >400」提示
 *   node scripts/check-file-size.mjs --update         # 拆完之后收紧基线（额度只降不升，清理 <=600 与失效项）
 *
 * 规则：
 * 1. `hard` 基线（现存 >600 行的存量巨文件）：
 *    - `行数 <= 基线` → 绿；
 *    - `基线 < 行数 <= 基线 + 40` → 黄（缓冲提示、退出码 0）：允许小修补而不逼出违背自然边界的伪拆分；
 *      但基线本身不会自动上调，连续几次小增累加超 40 行仍会触红，防止慢炖式回涨；
 *    - `行数 > 基线 + 40` → 红：拆出独立模块，或确无自然切分点时在 PR 中显式更新基线并说明理由
 *      （`scripts/fileSizeBaseline.json` 受 `prGate.mjs` R6 保护，AI/外部 PR 不能静默放宽）。
 * 2. 不在 `hard` 里的文件 **> 600 行 → 红**（新增或从 <=400 长大：先写拆分计划再合入）。
 * 3. 不在 `hard`/`soft` 里的文件 400–600 行 → 仅 `--verbose` 提示（默认静默，避免刷屏淹没真正报错）。
 *
 * 豁免：`/i18n/` 下的词典与生成物（`rendererCopy.*`、`*.zh-TW.ts`、manifest）。
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCAN_ROOT = join(ROOT, "src");
const BASELINE_FILE = join(ROOT, "scripts/fileSizeBaseline.json");

/** 巨文件硬线：非基线文件超过就必须有拆分计划。 */
export const MAX_NEW = 600;
/** 单文件目标上限：仅 `--verbose` 提示。 */
export const SOFT_NEW = 400;
/** 存量巨文件的软缓冲行数：小修补不强拆，但累加超过即红，基线不自动放宽。 */
export const HARD_GRACE_LINES = 40;

const EXEMPT_DIR = /(^|\/)i18n\//;
const SOURCE_FILE = /\.(ts|tsx|mjs|cjs|js)$/;

export function isCheckedSourcePath(relPath) {
	const normalized = relPath.split("\\").join("/");
	return normalized.startsWith("src/") && SOURCE_FILE.test(normalized) && !EXEMPT_DIR.test(normalized);
}

function* walk(dir) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === "node_modules" || entry.name === "dist") continue;
			yield* walk(path);
		} else if (SOURCE_FILE.test(entry.name)) {
			yield path;
		}
	}
}

export function countLines(source) {
	if (source.length === 0) return 0;
	const newlines = source.match(/\n/g)?.length ?? 0;
	return source.endsWith("\n") ? newlines : newlines + 1;
}

function collectFiles(rootDir, scopedPaths) {
	const files = new Map();
	if (scopedPaths) {
		for (const raw of scopedPaths) {
			const rel = raw.split("\\").join("/");
			if (!isCheckedSourcePath(rel)) continue;
			const abs = join(rootDir, rel);
			if (!existsSync(abs) || !statSync(abs).isFile()) continue;
			files.set(rel, countLines(readFileSync(abs, "utf8")));
		}
		return files;
	}
	const scanDir = join(rootDir, "src");
	if (!existsSync(scanDir)) return files;
	for (const path of walk(scanDir)) {
		if (!statSync(path).isFile()) continue;
		const rel = relative(rootDir, path).split("\\").join("/");
		if (!isCheckedSourcePath(rel)) continue;
		files.set(rel, countLines(readFileSync(path, "utf8")));
	}
	return files;
}

/**
 * 纯函数评估：`files` 为 Map<relPath, lineCount>，`baseline` 为 `{ hard, soft }`。
 * `scoped` 为 true 时不报告全仓级的 `releasable` / `stale`（只查传入文件）。
 */
export function evaluateFileSizes(files, baseline, options = {}) {
	const hard = baseline.hard ?? {};
	const soft = new Set(baseline.soft ?? []);
	const grace = options.grace ?? HARD_GRACE_LINES;
	const scoped = options.scoped ?? false;
	const failures = [];
	const warnings = [];
	const hints = [];

	for (const [path, lines] of [...files.entries()].sort((a, b) => b[1] - a[1])) {
		const ceiling = hard[path];
		if (ceiling !== undefined) {
			const delta = lines - ceiling;
			if (delta > grace) {
				failures.push(`${path}：${lines} 行 > 基线 ${ceiling} + 缓冲 ${grace}（净增长 ${delta} 行，拆出独立模块或显式更新基线并说明理由）`);
			} else if (delta > 0) {
				warnings.push(`${path}：${lines} 行（基线 ${ceiling}，已用缓冲 +${delta}/${grace} 行）`);
			}
			continue;
		}
		if (lines > MAX_NEW) {
			failures.push(`${path}：${lines} 行 > ${MAX_NEW}，先写拆分计划（docs/mega-file-split-plan.md）再合入`);
		} else if (lines > SOFT_NEW && !soft.has(path)) {
			hints.push(`${path}：${lines} 行 > ${SOFT_NEW}（单文件目标 ≤${SOFT_NEW}）`);
		}
	}

	const releasable = scoped ? [] : Object.entries(hard).filter(([path, ceiling]) => files.has(path) && files.get(path) < ceiling);
	const stale = scoped ? [] : Object.keys(hard).filter((path) => !files.has(path));
	return { failures, warnings, hints, releasable, stale };
}

/** 纯函数计算 `--update` 后的基线：额度只降不升，跌破 MAX_NEW 的条目自动移出 hard。 */
export function computeUpdatedBaseline(files, baseline) {
	const hard = baseline.hard ?? {};
	const nextHard = {};
	const nextSoft = [];
	for (const [path, lines] of [...files.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
		const previous = hard[path];
		const ceiling = previous === undefined ? lines : Math.min(previous, lines);
		if (ceiling > MAX_NEW) nextHard[path] = ceiling;
		else if (lines > SOFT_NEW) nextSoft.push(path);
	}
	const tightened = Object.entries(nextHard).filter(([path, lines]) => hard[path] !== undefined && lines < hard[path]);
	const dropped = Object.keys(hard).filter((path) => nextHard[path] === undefined);
	return { nextBaseline: { hard: nextHard, soft: nextSoft }, tightened, dropped };
}

export function parseCliArgs(argv) {
	const update = argv.includes("--update");
	const verbose = argv.includes("--verbose");
	const filesIndex = argv.indexOf("--files");
	let scopedPaths = null;
	if (filesIndex !== -1) {
		scopedPaths = [];
		for (let i = filesIndex + 1; i < argv.length; i += 1) {
			if (argv[i].startsWith("--")) break;
			scopedPaths.push(argv[i]);
		}
	}
	return { update, verbose, scopedPaths };
}

function main() {
	const { update, verbose, scopedPaths } = parseCliArgs(process.argv.slice(2));
	const baseline = existsSync(BASELINE_FILE) ? JSON.parse(readFileSync(BASELINE_FILE, "utf8")) : {};
	const hard = baseline.hard ?? {};
	const soft = new Set(baseline.soft ?? []);

	if (update) {
		const files = collectFiles(ROOT, null);
		const { nextBaseline, tightened, dropped } = computeUpdatedBaseline(files, baseline);
		writeFileSync(BASELINE_FILE, `${JSON.stringify(nextBaseline, null, "\t")}\n`);
		console.log(`[check-file-size] 基线更新：hard ${Object.keys(hard).length} → ${Object.keys(nextBaseline.hard).length} 条，soft ${soft.size} → ${nextBaseline.soft.length} 条`);
		for (const [path, lines] of tightened) console.log(`  ↓ 收紧 ${path}：${hard[path]} → ${lines}`);
		for (const path of dropped) console.log(`  ✓ 出基线 ${path}（已 ≤${MAX_NEW} 行或已删除）`);
		return;
	}

	const files = collectFiles(ROOT, scopedPaths);
	const scoped = scopedPaths !== null;
	const result = evaluateFileSizes(files, baseline, { scoped });

	if (verbose) {
		for (const [path, ceiling] of result.releasable.slice(0, 20)) {
			console.log(`[check-file-size] 可收紧 ${path}：${files.get(path)} < 基线 ${ceiling}`);
		}
		if (result.releasable.length > 20) console.log(`[check-file-size] 另有 ${result.releasable.length - 20} 个文件可收紧`);
		for (const path of result.stale) console.warn(`[check-file-size] 提示 ${path}：基线条目已不存在，跑 --update 清理`);
		for (const line of result.hints) console.warn(`[check-file-size] 提示 ${line}`);
	}

	for (const line of result.warnings) console.warn(`[check-file-size] 缓冲提醒 ${line}`);

	if (result.failures.length > 0) {
		console.error(`[check-file-size] ${result.failures.length} 处违规：`);
		for (const line of result.failures) console.error(`  - ${line}`);
		console.error(`\n口径：存量巨文件（>600 行）允许 +${HARD_GRACE_LINES} 行小修补缓冲，超过必须拆出独立模块（或在 PR 中显式更新基线并说明理由）；非基线文件 >${MAX_NEW} 行需先写拆分计划。` + "\n拆完一波跑 `node scripts/check-file-size.mjs --update` 收紧基线。");
		process.exit(1);
	}

	const scopeLabel = scoped ? `暂存 ${files.size} 个源文件` : `${files.size} 个源文件`;
	const extras = [];
	if (result.warnings.length > 0) extras.push(`${result.warnings.length} 个在缓冲内`);
	if (!scoped && result.releasable.length > 0) extras.push(`${result.releasable.length} 个可收紧`);
	if (!scoped && result.hints.length > 0) extras.push(`${result.hints.length} 个 >${SOFT_NEW} 行（--verbose 查看）`);
	console.log(`[check-file-size] ok：${scopeLabel}，hard 基线 ${Object.keys(hard).length} 条（+${HARD_GRACE_LINES} 缓冲）${extras.length > 0 ? `，${extras.join("，")}` : ""}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
