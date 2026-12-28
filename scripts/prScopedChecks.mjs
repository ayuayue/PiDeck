#!/usr/bin/env node
/**
 * Dev Guard 在 pull_request 上的范围检查。
 *
 * push 到 dev 仍跑整树（check:format / check:hooks / check:scroll-containers），
 * 维护者看得到基线债，ci.yml 也仍用整树挡住债进 main。
 * pull_request 的 checkout 是合并提交，整树检查会把 base 上已经存在的问题算到 PR 头上。
 * 2026-12-16 #738/#739 就是这样被 workbench 的格式债和未判定滚动窗打红的，改动本身是绿的。
 *
 * 口径：只看相对 base 的 ACMR diff。格式/hooks 在 head 不合规、且文件是新的或 base 上合规时才失败。
 * 滚动窗只失败于改动文件里 base 没有的未判定指纹；删了基线条目且容器仍未判定，也失败。
 * 读不到 base 时 SKIP 退出 0——基础设施失败不是这个 PR 引入的格式问题。
 *
 * 用法：node scripts/prScopedChecks.mjs <format|hooks|scroll> --base <sha>
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { classify, scan, scanVirtualMeasureCleanup } from "../tests/scrollContainerGuard.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIOME = join(ROOT, "node_modules/@biomejs/biome/bin/biome");
const BASELINE_PATH = "tests/scrollContainerGuard.baseline.json";
const FORMAT_EXT = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx|jsonc)$/;
const HOOK_EXT = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/;
const SCROLL_EXT = /\.(ts|tsx)$/;

/** head 不合规，且文件是新的或 base 上合规，才算本 PR 引入的。两边都不合规是基线债。 */
export function isIntroducedComplianceFailure({ headOk, baseOk }) {
	if (headOk) return false;
	if (baseOk == null) return true;
	return baseOk === true;
}

/** head 有、base 没有的指纹。 */
export function introducedIds(headIds, baseIds) {
	const known = new Set(baseIds);
	return headIds.filter((id) => !known.has(id));
}

/**
 * 改动文件里的新指纹，加上「基线条目被删、容器仍未判定」。
 * headIds 要含为核对删条目而额外扫的未改文件；changedHeadIds 只含本次 diff。
 */
export function scrollFailures({ changedHeadIds, baseIds, removedBaselineIds, headIds }) {
	const known = new Set(headIds);
	const fromBaseline = removedBaselineIds.filter((id) => known.has(id));
	return [...new Set([...introducedIds(changedHeadIds, baseIds), ...fromBaseline])];
}

export function isFormatCandidate(path) {
	const rel = normalize(path);
	if (!/^(src|tests|scripts|e2e)\//.test(rel)) return false;
	// css 被 biome.jsonc 排除；json formatter 关闭，单文件传给 biome format 会误报 exit 1。
	if (rel.endsWith(".css") || rel.endsWith(".json")) return false;
	return FORMAT_EXT.test(rel);
}

export function isHookCandidate(path) {
	const rel = normalize(path);
	if (!rel.startsWith("src/") || rel.endsWith(".css")) return false;
	return HOOK_EXT.test(rel);
}

export function isScrollMaterial(path) {
	const rel = normalize(path);
	return rel.startsWith("src/") && SCROLL_EXT.test(rel);
}

export function parseNameStatus(text) {
	const files = [];
	for (const line of text.split(/\r?\n/)) {
		if (!line.trim()) continue;
		const parts = line.split("\t");
		const status = parts[0] ?? "";
		if (status.startsWith("R") || status.startsWith("C")) {
			files.push({ head: parts[2], base: parts[1] });
		} else if (status.startsWith("A")) {
			files.push({ head: parts[1], base: null });
		} else if (parts[1]) {
			files.push({ head: parts[1], base: parts[1] });
		}
	}
	return files;
}

export function remapPathPrefix(id, from, to) {
	if (!from || !to || from === to) return id;
	const marker = `${from} ::`;
	return id.startsWith(marker) ? to + id.slice(from.length) : id;
}

export function fileOfFingerprint(id) {
	const idx = id.indexOf(" :: ");
	return idx === -1 ? null : id.slice(0, idx);
}

/** 把若干文件放进临时目录，复用滚动守卫的扫描。默认只拦真内存泄漏（measureElement 清理）；`includeContainers: true` 时也包含未判定滚动容器。 */
export function collectScrollIds(files, baseline, options = {}) {
	if (files.length === 0) return [];
	const root = mkdtempSync(join(tmpdir(), "pideck-pr-scroll-"));
	try {
		const ids = [];
		// scan 的目录不存在会抛；空目录等于「这些文件里没有容器」。
		mkdirSync(join(root, "src/renderer/src"), { recursive: true });
		for (const file of files) {
			const abs = join(root, file.rel);
			mkdirSync(dirname(abs), { recursive: true });
			writeFileSync(abs, file.content);
		}
		if (options.includeContainers) {
			ids.push(...classify(scan({ root, dir: join(root, "src/renderer/src") }), baseline).undecided.map((item) => item.fingerprint));
		}
		for (const item of scanVirtualMeasureCleanup({ root })) {
			for (const problem of item.problems) ids.push(`${item.file} :: measure: ${problem}`);
		}
		return ids;
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

function normalize(path) {
	return path.replaceAll("\\", "/");
}

function git(args) {
	return spawnSync("git", ["-c", "core.autocrlf=false", ...args], {
		cwd: ROOT,
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
}

function hasCommit(rev) {
	return git(["cat-file", "-e", `${rev}^{commit}`]).status === 0;
}

function showBlob(rev, path) {
	const result = git(["show", `${rev}:${path}`]);
	return result.status === 0 ? result.stdout : null;
}

function listChanged(base) {
	// 三点 diff 在 PR head 与合并提交上都对。浅克隆算不出 merge-base 时退回两点：
	// Dev Guard 默认 checkout 是合并提交，两点相对 base.sha 就是 PR diff。
	const three = git(["diff", "--name-status", "--find-renames", "--diff-filter=ACMR", `${base}...HEAD`]);
	const result = three.status === 0 ? three : git(["diff", "--name-status", "--find-renames", "--diff-filter=ACMR", base, "HEAD"]);
	if (result.status !== 0) return null;
	return parseNameStatus(result.stdout);
}

function skip(reason) {
	const line = `SKIP: ${reason}`;
	console.log(line);
	if (process.env.GITHUB_ACTIONS) console.log(`::warning::${line}`);
	return 0;
}

function finish(label, failures, ignored, checked) {
	if (failures.length === 0) {
		const extra = ignored > 0 ? `，忽略基线已有问题 ${ignored} 处` : "";
		console.log(`${label}：检查 ${checked} 个改动文件，没有新引入的问题${extra}`);
		return 0;
	}
	console.error(`${label}：本次改动新引入 ${failures.length} 处问题（基线已有的 ${ignored} 处已忽略）`);
	for (const item of failures) {
		const detail = (item.detail || item.path).split("\n")[0];
		console.error(`  ${item.path}${item.detail ? ` — ${detail}` : ""}`);
		if (process.env.GITHUB_ACTIONS) console.log(`::error file=${item.path}::${label}: ${detail}`);
	}
	return 1;
}

function biomeSpawn(args, input) {
	return spawnSync(process.execPath, [BIOME, ...args], {
		cwd: ROOT,
		input,
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
		timeout: 30_000,
	});
}

export function formatProbe(rel, content) {
	const result = biomeSpawn(["format", `--stdin-file-path=${rel}`], content);
	if (result.error) return { ok: false, error: result.error.message };
	const stderr = result.stderr || "";
	// 整树 `biome format` 会跳过禁用的语言；单文件直传却 exit 1。这不是格式漂移。
	if (/formatter is currently disabled/i.test(stderr)) return { ok: true };
	if (result.status !== 0) return { ok: false, error: (stderr || result.stdout || `biome format exit ${result.status}`).trim().slice(0, 400) };
	return { ok: result.stdout === content, error: result.stdout === content ? undefined : "格式与 biome 不一致" };
}

export function hookProbe(rel, content) {
	// stdin lint 分不清「有诊断」和「内容没被 --write 改写」，干净文件也会 exit 1。
	// 把内容和同一份 biome.hooks.jsonc 放进临时目录再 lint：App.tsx 的豁免按相对路径生效，
	// 不会把仓库里的文件改掉。
	const root = mkdtempSync(join(tmpdir(), "pideck-pr-hooks-"));
	try {
		mkdirSync(dirname(join(root, rel)), { recursive: true });
		writeFileSync(join(root, rel), content);
		writeFileSync(join(root, "biome.hooks.jsonc"), readFileSync(join(ROOT, "biome.hooks.jsonc")));
		const result = spawnSync(process.execPath, [BIOME, "lint", "--config-path=biome.hooks.jsonc", "--diagnostic-level=error", rel], {
			cwd: root,
			encoding: "utf8",
			maxBuffer: 64 * 1024 * 1024,
			timeout: 30_000,
		});
		if (result.error) return { ok: false, error: result.error.message };
		if (result.status === 0) return { ok: true };
		const text = `${result.stderr || ""}\n${result.stdout || ""}`.trim();
		return { ok: false, error: text.slice(0, 500) || `biome lint exit ${result.status}` };
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

function baselineFromRev(rev) {
	const content = showBlob(rev, BASELINE_PATH);
	if (content == null) return new Set();
	try {
		const parsed = JSON.parse(content);
		return new Set(parsed.entries ?? []);
	} catch (error) {
		throw new Error(`基线 ${rev}:${BASELINE_PATH} 不是合法 JSON：${error.message}`);
	}
}

function blobs(rev, paths) {
	const files = [];
	for (const path of paths) {
		const content = showBlob(rev, path);
		if (content != null) files.push({ rel: path, content });
	}
	return files;
}

function runCompliance(kind, base) {
	const changed = listChanged(base);
	if (changed == null) return skip(`读不到 ${base} 与 HEAD 的 diff，不把基础设施失败当成 PR 引入的问题`);
	const accept = kind === "format" ? isFormatCandidate : isHookCandidate;
	const probe = kind === "format" ? formatProbe : hookProbe;
	const label = kind === "format" ? "格式" : "hooks";
	const candidates = changed.filter((file) => accept(file.head));
	const failures = [];
	let ignored = 0;
	for (const file of candidates) {
		const head = showBlob("HEAD", file.head);
		if (head == null) continue;
		const headProbe = probe(file.head, head);
		const baseContent = file.base ? showBlob(base, file.base) : null;
		const baseOk = baseContent == null ? null : probe(file.base, baseContent).ok;
		if (isIntroducedComplianceFailure({ headOk: headProbe.ok, baseOk })) failures.push({ path: file.head, detail: headProbe.error });
		else if (!headProbe.ok) ignored += 1;
	}
	return finish(label, failures, ignored, candidates.length);
}

function remapIds(ids, changed) {
	return ids.map((id) => {
		const match = changed.filter((file) => file.base && id.startsWith(`${file.base} ::`)).sort((a, b) => b.base.length - a.base.length)[0];
		return match ? remapPathPrefix(id, match.base, match.head) : id;
	});
}

function runScroll(base) {
	const changed = listChanged(base);
	if (changed == null) return skip(`读不到 ${base} 与 HEAD 的 diff，不把基础设施失败当成 PR 引入的问题`);
	const materials = changed.filter((file) => isScrollMaterial(file.head));
	const headBaseline = baselineFromRev("HEAD");
	const baseBaseline = baselineFromRev(base);
	const removed = [...baseBaseline].filter((id) => !headBaseline.has(id));
	const headPaths = new Set(materials.map((file) => file.head));
	for (const id of removed) {
		const path = fileOfFingerprint(id);
		if (path) headPaths.add(path);
	}
	const headIds = collectScrollIds(blobs("HEAD", headPaths), headBaseline);
	const changedHeadIds = headIds.filter((id) => materials.some((file) => id.startsWith(`${file.head} ::`)));
	const baseIds = remapIds(collectScrollIds(blobs(base, materials.map((file) => file.base).filter(Boolean)), baseBaseline), materials);
	const failures = scrollFailures({ changedHeadIds, baseIds, removedBaselineIds: removed, headIds }).map((id) => ({ path: fileOfFingerprint(id) || id, detail: id }));
	const ignored = changedHeadIds.filter((id) => !failures.some((item) => item.detail === id)).length;
	return finish("滚动窗", failures, ignored, materials.length);
}

function main() {
	const args = process.argv.slice(2);
	const baseFlag = args.indexOf("--base");
	const base = baseFlag >= 0 ? args[baseFlag + 1] : "";
	const command = args.find((arg) => arg === "format" || arg === "hooks" || arg === "scroll");
	if (!command) {
		console.error("用法: node scripts/prScopedChecks.mjs <format|hooks|scroll> --base <sha>");
		return 2;
	}
	if (!base) return skip("没有 --base，PR 范围检查不运行");
	if (!hasCommit(base)) return skip(`读不到 base ${base}，不把基础设施失败当成 PR 引入的问题`);
	try {
		if (command === "scroll") return runScroll(base);
		return runCompliance(command, base);
	} catch (error) {
		console.error(error.message || String(error));
		return 1;
	}
}

const invokedDirectly = process.argv[1] ? process.argv[1].includes("prScopedChecks.mjs") : false;
if (invokedDirectly) process.exit(main());
