/**
 * 内存基准的 renderer 产物预检（只读，不构建）。
 *
 * 背景：`electron.vite.main.mjs` 只重建 main/preload，不写 out/renderer；上一轮
 * retry3 的 `out/main/index.js` 比 renderer 新，但 renderer 入口仍早于本轮缓存源码，
 * 结果整树内存数字不能用于证明新渲染内存收益。main 的 mtime 不能代表 renderer。
 *
 * 这里只做最小判定：读取 out/renderer/index.html，找出真正的 module 入口 js，
 * 比较入口与 index.html 的 mtime（取较早者，保守）是否早于关键渲染内存源码；
 * 同时记录入口 sha256/大小/时间。入口或源码缺失、路径越界都会明确失败。
 *
 * 局限（必须随报告一起读）：
 * - mtime 只证明「产物时间不早于所列源码」，不证明产物确实包含这些代码；
 *   时钟回拨、手工 touch、缓存构建都可能让 mtime 好看但内容仍旧。
 * - 入口 sha256 只标识主入口脚本，不覆盖动态导入的 chunk；源码可能被打进别的 chunk。
 * - 预检通过不等于构建正确，仍需看完整 electron-vite 构建日志与产物。
 *
 * 该文件不依赖 Electron/Playwright，tests/rendererBuildFreshness.test.mjs
 * 用临时目录 fixture 直接验证 fresh/stale/missing/traversal 判断。
 */

import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/** 本轮需要确认已进入 renderer 产物的关键内存源码；改清单时同步更新单测。 */
export const MEMORY_RENDERER_SOURCES = [
	"src/renderer/src/hooks/useIdleSessionReclaim.ts",
	"src/renderer/src/components/agents/agentCodeTokenCache.ts",
	"src/renderer/src/hooks/session/sessionProcessFactsCache.ts",
	"src/renderer/src/components/session/SessionView.tsx",
	"src/renderer/src/hooks/session/timeline/timelineSurfacePolicy.ts",
] as const;

export type RendererBuildStatus = "fresh" | "stale" | "missing-entry-html" | "missing-entry-script" | "invalid-entry-path" | "missing-source" | "invalid-source-path" | "unreadable-artifact" | "packaged-skipped";

export type RendererFileEvidence = {
	/** 仓库相对路径，统一使用正斜杠；不写绝对路径，避免报告泄露本机布局。 */
	path: string;
	exists: boolean;
	mtimeMs: number | null;
	mtime: string | null;
	bytes: number | null;
	sha256: string | null;
};

export type RendererSourceEvidence = RendererFileEvidence;

export type RendererBuildEvidence = {
	kind: "pideck-renderer-build-preflight";
	version: 1;
	status: RendererBuildStatus;
	/** true = 预检通过或按设计跳过；packaged-skipped 也不算失败。 */
	ok: boolean;
	/** true 仅表示本地 out/renderer 的时间检查通过，不代表代码包含证明。 */
	verifiedFresh: boolean;
	buildMode: "local-dev-out" | "packaged-executable";
	checkedAt: string;
	outDir: string;
	indexHtml: RendererFileEvidence;
	entryScript: RendererFileEvidence;
	/** index.html 里声明的原始 src；解析失败时保留原文便于排查。 */
	entrySpecifier: string | null;
	/** 比较基准时间 = min(index.html mtime, entry script mtime)，保守取较早者。 */
	artifactMtime: string | null;
	artifactMtimeMs: number | null;
	artifactBasis: string;
	sources: RendererSourceEvidence[];
	newestSource: { path: string; mtimeMs: number; mtime: string } | null;
	staleSources: string[];
	missingSources: string[];
	problem: string | null;
	limitations: string[];
	message: string;
};

export type InsidePathResult = { ok: true; absolutePath: string; relativePath: string } | { ok: false; reason: "empty" | "absolute" | "outside" };

export type RendererPreflightOptions = {
	repoRoot: string;
	/** 默认 <repoRoot>/out；单测用临时目录时可以显式传。 */
	outDir?: string;
	sourcePaths?: readonly string[];
	/** PIDEK_E2E_EXECUTABLE_PATH 等打包运行时置 true：out/renderer 不是运行时资源。 */
	packaged?: boolean;
	/** 便于单测固定时间；生产不传。 */
	now?: Date;
};

const LIMITATIONS = [
	"mtime 只说明产物时间不早于所列源码，不能证明产物确实包含这些代码；时钟回拨、手工 touch 或缓存构建都可能让时间看起来正常。",
	"入口 sha256 只覆盖 index.html 引用的主入口脚本，不覆盖动态导入 chunk；某段源码可能被打进别的文件。",
	"out/main/index.js 的 mtime 不能代表 renderer 构建时间；main-only 构建不会更新 out/renderer。",
	"预检只适用于不带 ELECTRON_RENDERER_URL 的本地 out/ 运行；dev server 模式下运行时资源不是 out/renderer。",
	"只接受 out/renderer 内的相对入口 src；若把 Vite base 改成 / 导致 src 变成 /assets/...，预检会按非法路径中止，不猜测 URL 到文件系统的映射。",
];

function emptyEvidence(path: string): RendererFileEvidence {
	return {
		path,
		exists: false,
		mtimeMs: null,
		mtime: null,
		bytes: null,
		sha256: null,
	};
}

function posixPath(...parts: string[]): string {
	return parts
		.filter((part) => part.length > 0)
		.join("/")
		.replace(/\\/g, "/")
		.replace(/\/+/g, "/");
}

function displayPath(root: string, absolutePath: string): string {
	const rel = relative(root, absolutePath);
	if (rel === "") return ".";
	if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return "<outside-repo>";
	return rel.split(sep).join("/");
}

function statEvidence(absolutePath: string, display: string): RendererFileEvidence {
	try {
		const stat = statSync(absolutePath);
		return {
			path: display,
			exists: true,
			mtimeMs: stat.mtimeMs,
			mtime: new Date(stat.mtimeMs).toISOString(),
			bytes: stat.isFile() ? stat.size : null,
			sha256: null,
		};
	} catch {
		return emptyEvidence(display);
	}
}

function hashFile(absolutePath: string): { sha256: string; bytes: number } | null {
	try {
		const content = readFileSync(absolutePath);
		return {
			sha256: createHash("sha256").update(content).digest("hex"),
			bytes: content.byteLength,
		};
	} catch {
		return null;
	}
}

/** 从 index.html 选择真实入口：优先 type=module，其次无 type 的 script；注释不参与。 */
export function findModuleEntryScript(html: string): string | null {
	const withoutComments = html.replace(/<!--[\s\S]*?-->/g, "");
	const scripts = [...withoutComments.matchAll(/<script\b([^>]*)>/gi)].map((match) => match[1] ?? "");
	for (const attrs of scripts) {
		if (readAttribute(attrs, "type")?.trim().toLowerCase() !== "module") continue;
		const src = readAttribute(attrs, "src");
		if (src) return src;
	}
	for (const attrs of scripts) {
		if (readAttribute(attrs, "type") !== null) continue;
		const src = readAttribute(attrs, "src");
		if (src) return src;
	}
	return null;
}

function readAttribute(attrs: string, name: string): string | null {
	const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(attrs);
	if (!match) return null;
	return match[1] ?? match[2] ?? match[3] ?? null;
}

/**
 * 把 index.html 的 src 限制在 root 内。拒绝绝对路径、协议 URL、`..` 越界，
 * 并在目标存在时用 realpath 再检查一次符号链接逃逸。
 */
export function resolveInside(root: string, specifier: string): InsidePathResult {
	// Vite 产物可能带 query/hash（例如 ?v=）；Path 只取文件部分。
	const cleaned = specifier.split(/[?#]/, 1)[0] ?? "";
	if (cleaned.length === 0) return { ok: false, reason: "empty" };
	if (cleaned.startsWith("//") || cleaned.startsWith("\\\\") || isAbsolute(cleaned) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned)) {
		return { ok: false, reason: "absolute" };
	}
	const rootAbs = resolve(root);
	const targetAbs = resolve(rootAbs, cleaned);
	const rel = relative(rootAbs, targetAbs);
	if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
		return { ok: false, reason: "outside" };
	}
	try {
		const realRoot = realpathSync(rootAbs);
		const realTarget = realpathSync(targetAbs);
		const realRel = relative(realRoot, realTarget);
		if (realRel === ".." || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
			return { ok: false, reason: "outside" };
		}
	} catch (error) {
		// 目标还不存在时 realpath 会失败；词法 containment 已足够让调用方报 missing。
		// 其他错误（例如 EACCES）一律 fail closed，不能因为读不到 realpath 就放行。
		if (!isMissingPathError(error)) return { ok: false, reason: "outside" };
	}
	return {
		ok: true,
		absolutePath: targetAbs,
		relativePath: rel.split(sep).join("/"),
	};
}

function isMissingPathError(error: unknown): boolean {
	return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "ENOENT";
}

function computeArtifactMtime(indexHtml: RendererFileEvidence, entryScript: RendererFileEvidence): number | null {
	if (indexHtml.mtimeMs === null || entryScript.mtimeMs === null) return null;
	return Math.min(indexHtml.mtimeMs, entryScript.mtimeMs);
}

function result(options: {
	status: RendererBuildStatus;
	buildMode: RendererBuildEvidence["buildMode"];
	checkedAt: string;
	outDir: string;
	indexHtml: RendererFileEvidence;
	entryScript: RendererFileEvidence;
	entrySpecifier: string | null;
	sources: RendererSourceEvidence[];
	problem: string | null;
	message: string;
}): RendererBuildEvidence {
	const artifactMtimeMs = computeArtifactMtime(options.indexHtml, options.entryScript);
	const existingSources = options.sources.filter((source) => source.exists && source.mtimeMs !== null);
	const newestSource = existingSources.reduce<RendererBuildEvidence["newestSource"]>((newest, source) => {
		if (!newest || (source.mtimeMs ?? 0) > newest.mtimeMs)
			return {
				path: source.path,
				mtimeMs: source.mtimeMs ?? 0,
				mtime: source.mtime ?? "",
			};
		return newest;
	}, null);
	const staleSources = artifactMtimeMs === null ? [] : existingSources.filter((source) => (source.mtimeMs ?? 0) > artifactMtimeMs).map((source) => source.path);
	const missingSources = options.sources.filter((source) => !source.exists || source.mtimeMs === null).map((source) => source.path);
	const verifiedFresh = options.status === "fresh";
	return {
		kind: "pideck-renderer-build-preflight",
		version: 1,
		status: options.status,
		ok: verifiedFresh || options.status === "packaged-skipped",
		verifiedFresh,
		buildMode: options.buildMode,
		checkedAt: options.checkedAt,
		outDir: options.outDir,
		indexHtml: options.indexHtml,
		entryScript: options.entryScript,
		entrySpecifier: options.entrySpecifier,
		artifactMtime: artifactMtimeMs === null ? null : new Date(artifactMtimeMs).toISOString(),
		artifactMtimeMs,
		artifactBasis: "min(index.html mtime, entry script mtime)",
		sources: options.sources,
		newestSource,
		staleSources,
		missingSources,
		problem: options.problem,
		limitations: LIMITATIONS,
		message: options.message,
	};
}

export function inspectRendererBuild(options: RendererPreflightOptions): RendererBuildEvidence {
	const checkedAt = (options.now ?? new Date()).toISOString();
	const outDir = options.outDir ?? join(options.repoRoot, "out");
	const outDisplay = displayPath(options.repoRoot, outDir);

	if (options.packaged) {
		return result({
			status: "packaged-skipped",
			buildMode: "packaged-executable",
			checkedAt,
			outDir: outDisplay,
			indexHtml: emptyEvidence(posixPath(outDisplay, "renderer/index.html")),
			entryScript: emptyEvidence(posixPath(outDisplay, "renderer/<entry-script>")),
			entrySpecifier: null,
			sources: [],
			problem: null,
			message: "packaged E2E executable: out/renderer freshness preflight skipped (packaged renderer is not out/renderer).",
		});
	}

	const htmlPath = join(outDir, "renderer", "index.html");
	const htmlDisplay = posixPath(outDisplay, "renderer/index.html");
	const indexHtml = statEvidence(htmlPath, htmlDisplay);
	if (!indexHtml.exists) {
		return result({
			status: "missing-entry-html",
			buildMode: "local-dev-out",
			checkedAt,
			outDir: outDisplay,
			indexHtml,
			entryScript: emptyEvidence(posixPath(outDisplay, "renderer/<entry-script>")),
			entrySpecifier: null,
			sources: [],
			problem: `${htmlDisplay} 不存在`,
			message: "renderer preflight failed: index.html missing",
		});
	}

	let html: string;
	try {
		html = readFileSync(htmlPath, "utf8");
	} catch (error) {
		return result({
			status: "unreadable-artifact",
			buildMode: "local-dev-out",
			checkedAt,
			outDir: outDisplay,
			indexHtml,
			entryScript: emptyEvidence(posixPath(outDisplay, "renderer/<entry-script>")),
			entrySpecifier: null,
			sources: [],
			problem: `无法读取 ${htmlDisplay}: ${error instanceof Error ? error.message : String(error)}`,
			message: "renderer preflight failed: index.html unreadable",
		});
	}

	const entrySpecifier = findModuleEntryScript(html);
	if (!entrySpecifier) {
		return result({
			status: "missing-entry-script",
			buildMode: "local-dev-out",
			checkedAt,
			outDir: outDisplay,
			indexHtml,
			entryScript: emptyEvidence(posixPath(outDisplay, "renderer/<entry-script>")),
			entrySpecifier: null,
			sources: [],
			problem: `${htmlDisplay} 中没有带 src 的 module script`,
			message: "renderer preflight failed: entry script reference missing",
		});
	}

	const entryTarget = resolveInside(join(outDir, "renderer"), entrySpecifier);
	if (!entryTarget.ok) {
		return result({
			status: "invalid-entry-path",
			buildMode: "local-dev-out",
			checkedAt,
			outDir: outDisplay,
			indexHtml,
			entryScript: emptyEvidence(posixPath(outDisplay, "renderer/<entry-script>")),
			entrySpecifier,
			sources: [],
			problem: `${htmlDisplay} 的入口 src 越界或非法（${entryTarget.reason}）：${entrySpecifier}`,
			message: "renderer preflight failed: entry script path escapes out/renderer",
		});
	}

	const entryScript = statEvidence(entryTarget.absolutePath, posixPath(outDisplay, "renderer", entryTarget.relativePath));
	if (!entryScript.exists) {
		return result({
			status: "missing-entry-script",
			buildMode: "local-dev-out",
			checkedAt,
			outDir: outDisplay,
			indexHtml,
			entryScript,
			entrySpecifier,
			sources: [],
			problem: `入口 js 不存在：${entryScript.path}（html src=${entrySpecifier}）`,
			message: "renderer preflight failed: entry script missing",
		});
	}
	const entryHash = hashFile(entryTarget.absolutePath);
	if (!entryHash) {
		return result({
			status: "unreadable-artifact",
			buildMode: "local-dev-out",
			checkedAt,
			outDir: outDisplay,
			indexHtml,
			entryScript,
			entrySpecifier,
			sources: [],
			problem: `无法读取入口 js：${entryScript.path}`,
			message: "renderer preflight failed: entry script unreadable",
		});
	}
	entryScript.sha256 = entryHash.sha256;
	entryScript.bytes = entryHash.bytes;
	const htmlHash = hashFile(htmlPath);
	if (htmlHash) indexHtml.sha256 = htmlHash.sha256;

	const sourcePaths = options.sourcePaths ?? MEMORY_RENDERER_SOURCES;
	const sources: RendererSourceEvidence[] = sourcePaths.map((sourcePath) => {
		const target = resolveInside(options.repoRoot, sourcePath);
		if (!target.ok) {
			return {
				...emptyEvidence(sourcePath),
				path: `<invalid:${target.reason}>${sourcePath}`,
			};
		}
		const evidence = statEvidence(target.absolutePath, displayPath(options.repoRoot, target.absolutePath));
		if (evidence.exists) {
			const hash = hashFile(target.absolutePath);
			evidence.sha256 = hash?.sha256 ?? null;
			if (hash) evidence.bytes = hash.bytes;
		}
		return evidence;
	});

	const invalidSources = sources.filter((source) => source.path.startsWith("<invalid:"));
	if (invalidSources.length > 0) {
		return result({
			status: "invalid-source-path",
			buildMode: "local-dev-out",
			checkedAt,
			outDir: outDisplay,
			indexHtml,
			entryScript,
			entrySpecifier,
			sources,
			problem: `关键源码路径越界：${invalidSources.map((source) => source.path).join(", ")}`,
			message: "renderer preflight failed: source path escapes repo root",
		});
	}

	const missingSources = sources.filter((source) => !source.exists || source.mtimeMs === null);
	if (missingSources.length > 0) {
		return result({
			status: "missing-source",
			buildMode: "local-dev-out",
			checkedAt,
			outDir: outDisplay,
			indexHtml,
			entryScript,
			entrySpecifier,
			sources,
			problem: `关键渲染内存源码缺失：${missingSources.map((source) => source.path).join(", ")}`,
			message: "renderer preflight failed: listed memory source missing",
		});
	}

	const artifactMtimeMs = computeArtifactMtime(indexHtml, entryScript);
	const stale = sources.filter((source) => (source.mtimeMs ?? 0) > (artifactMtimeMs ?? 0));
	return result({
		status: stale.length > 0 ? "stale" : "fresh",
		buildMode: "local-dev-out",
		checkedAt,
		outDir: outDisplay,
		indexHtml,
		entryScript,
		entrySpecifier,
		sources,
		problem: stale.length > 0 ? `renderer 产物早于 ${stale.length} 个关键渲染内存源码（${stale.map((source) => source.path).join(", ")}）` : null,
		message: stale.length > 0 ? `renderer preflight failed: stale (${stale.length} source(s) newer than ${entryScript.path})` : `renderer preflight OK: entry=${entryScript.path} sha256=${entryScript.sha256} mtime=${entryScript.mtime}`,
	});
}

export function formatPreflightAbortMessage(evidence: RendererBuildEvidence): string {
	const lines: string[] = [];
	lines.push(`[memory-benchmark] renderer 预检失败：${evidence.problem ?? evidence.status}`);
	if (evidence.status === "stale") {
		lines.push(`  比较基准时间（${evidence.artifactBasis}）：${evidence.artifactMtime ?? "unknown"}`);
		lines.push(`  index.html：${evidence.indexHtml.mtime ?? "missing"}（${evidence.indexHtml.path}）`);
		lines.push(`  入口脚本：${evidence.entryScript.mtime ?? "missing"} sha256=${evidence.entryScript.sha256 ?? "unknown"}（${evidence.entryScript.path}）`);
		for (const path of evidence.staleSources) {
			const source = evidence.sources.find((item) => item.path === path);
			lines.push(`  - 源码更新：${path} mtime=${source?.mtime ?? "unknown"}`);
		}
	}
	if (evidence.missingSources.length > 0) lines.push(`  缺失关键源码：${evidence.missingSources.join(", ")}`);
	if (evidence.status === "missing-entry-html") lines.push(`  ${evidence.indexHtml.path} 不存在。`);
	if (evidence.status === "missing-entry-script" || evidence.status === "invalid-entry-path") {
		lines.push(`  index.html 入口 src=${evidence.entrySpecifier ?? "unknown"}；解析后的入口=${evidence.entryScript.path}`);
	}
	lines.push("修复：运行完整 electron-vite build（例如 npm run build:fast 或 npx electron-vite build）重建 out/renderer 后再跑基准。");
	lines.push("npm run build:main 只重建 main/preload，不会更新 out/renderer；不能用 out/main/index.js 的时间判断 renderer 是否最新。");
	lines.push("判定局限：mtime 只说明产物时间不早于所列源码，不能证明产物确实包含这些代码；入口 sha256 只覆盖主入口脚本，不覆盖动态导入 chunk。");
	return lines.join("\n");
}

/** 只在本地 out/renderer 运行时调用；packaged-skipped 视为按设计跳过，不抛错。 */
export function assertRendererBuildFresh(evidence: RendererBuildEvidence): void {
	if (evidence.ok) return;
	throw new Error(formatPreflightAbortMessage(evidence));
}
