import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmdirSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { MEMORY_RENDERER_SOURCES, assertRendererBuildFresh, findModuleEntryScript, formatPreflightAbortMessage, inspectRendererBuild, resolveInside } = loadTsCommonJs("e2e/renderer-build-freshness.ts");

const BASE = Date.parse("2026-01-01T00:00:00.000Z");
const ENTRY = "out/renderer/assets/index-abc.js";
const ENTRY_SRC = "./assets/index-abc.js";

function iso(ms) {
	return new Date(ms).toISOString();
}

function writeFixtureFile(root, relativePath, content) {
	const file = join(root, relativePath);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, content);
	return file;
}

function setMtime(file, ms) {
	utimesSync(file, new Date(ms), new Date(ms));
}

/**
 * 纯虚拟 fixture：临时目录里只有 out/renderer、out/main 与清单源码，不读真实 out。
 * 默认 fresh（产物 5000，源码 1000）；需要 stale 时只把指定源码拨到产物之后。
 * out/main/index.js 始终比 renderer 新，用来证明预检不会拿 main 时间冒充 renderer。
 */
function makeFixture(options = {}) {
	const { entrySrc = ENTRY_SRC, html = `<!doctype html><html><body><script type="module" crossorigin src="${entrySrc}"></script></body></html>`, htmlMtime = BASE + 5_000, entryMtime = BASE + 5_000, omitHtml = false, omitEntry = false, sourceMtimes = {}, sourcePaths = MEMORY_RENDERER_SOURCES } = options;
	const root = mkdtempSync(join(tmpdir(), "pideck-renderer-freshness-"));
	if (!omitHtml) {
		setMtime(writeFixtureFile(root, "out/renderer/index.html", html), htmlMtime);
	}
	if (!omitEntry) {
		setMtime(writeFixtureFile(root, ENTRY, "console.log('entry');\n"), entryMtime);
	}
	for (const sourcePath of sourcePaths) {
		const file = writeFixtureFile(root, sourcePath, `// fixture: ${sourcePath}\n`);
		setMtime(file, sourceMtimes[sourcePath] ?? BASE + 1_000);
	}
	// 干扰项：main 产物更新不代表 renderer 更新。
	setMtime(writeFixtureFile(root, "out/main/index.js", "// main\n"), BASE + 99_000);
	return root;
}

function cleanup(t, ...roots) {
	t.after(() => {
		for (const root of roots) rmSync(root, { recursive: true, force: true });
	});
}

test("清单覆盖本轮关键渲染内存源码", () => {
	assert.deepEqual(
		[...MEMORY_RENDERER_SOURCES],
		["src/renderer/src/hooks/useIdleSessionReclaim.ts", "src/renderer/src/components/agents/agentCodeTokenCache.ts", "src/renderer/src/hooks/session/sessionProcessFactsCache.ts", "src/renderer/src/components/session/SessionView.tsx", "src/renderer/src/hooks/session/timeline/timelineSurfacePolicy.ts"],
	);
});

test("产物不早于全部关键源码时判 fresh，并记录入口哈希/时间", (t) => {
	const root = makeFixture();
	cleanup(t, root);

	const evidence = inspectRendererBuild({
		repoRoot: root,
		now: new Date(BASE + 10_000),
	});

	assert.equal(evidence.kind, "pideck-renderer-build-preflight");
	assert.equal(evidence.status, "fresh");
	assert.equal(evidence.ok, true);
	assert.equal(evidence.verifiedFresh, true);
	assert.equal(evidence.buildMode, "local-dev-out");
	assert.equal(evidence.outDir, "out");
	assert.equal(evidence.indexHtml.path, "out/renderer/index.html");
	assert.equal(evidence.indexHtml.exists, true);
	assert.equal(evidence.indexHtml.mtime, iso(BASE + 5_000));
	assert.equal(evidence.entrySpecifier, ENTRY_SRC);
	assert.equal(evidence.entryScript.path, ENTRY);
	assert.equal(evidence.entryScript.exists, true);
	assert.equal(evidence.entryScript.mtime, iso(BASE + 5_000));
	assert.match(evidence.entryScript.sha256, /^[a-f0-9]{64}$/);
	assert.ok(evidence.entryScript.bytes > 0);
	assert.equal(evidence.artifactMtime, iso(BASE + 5_000));
	assert.equal(evidence.artifactBasis, "min(index.html mtime, entry script mtime)");
	assert.equal(evidence.sources.length, MEMORY_RENDERER_SOURCES.length);
	assert.equal(evidence.staleSources.length, 0);
	assert.equal(evidence.missingSources.length, 0);
	assert.equal(evidence.newestSource.mtime, iso(BASE + 1_000));
	assert.ok(evidence.limitations.some((line) => line.includes("不能证明")));
	assert.doesNotThrow(() => assertRendererBuildFresh(evidence));
});

test("任一关键源码比产物新时判 stale，即使 out/main 更新也不能放行", (t) => {
	const newer = [MEMORY_RENDERER_SOURCES[0], MEMORY_RENDERER_SOURCES[1], MEMORY_RENDERER_SOURCES[2]];
	const sourceMtimes = Object.fromEntries(newer.map((path) => [path, BASE + 6_000]));
	const root = makeFixture({ sourceMtimes });
	cleanup(t, root);

	const evidence = inspectRendererBuild({ repoRoot: root });

	assert.equal(evidence.status, "stale");
	assert.equal(evidence.ok, false);
	assert.equal(evidence.verifiedFresh, false);
	assert.equal(evidence.artifactMtime, iso(BASE + 5_000));
	assert.equal(evidence.staleSources.length, 3);
	assert.deepEqual([...evidence.staleSources].sort(), [...newer].sort());
	assert.match(evidence.problem, /3 个/);
	assert.match(evidence.message, /stale/);

	const abort = formatPreflightAbortMessage(evidence);
	assert.match(abort, /renderer 预检失败/);
	assert.match(abort, /源码更新/);
	assert.match(abort, /npm run build:main/);
	assert.match(abort, /electron-vite build/);
	assert.match(abort, /不能证明/);
	assert.throws(() => assertRendererBuildFresh(evidence), /renderer 预检失败/);
});

test("入口自身早于源码时，较新的 index.html 不能掩盖 stale", (t) => {
	// html 被重新 touch 到 9000，但入口仍是 5000；源码 6000 晚于入口，必须判 stale。
	const root = makeFixture({
		htmlMtime: BASE + 9_000,
		entryMtime: BASE + 5_000,
		sourceMtimes: { [MEMORY_RENDERER_SOURCES[0]]: BASE + 6_000 },
	});
	cleanup(t, root);

	const evidence = inspectRendererBuild({ repoRoot: root });

	assert.equal(evidence.status, "stale");
	assert.equal(evidence.artifactMtime, iso(BASE + 5_000));
	assert.deepEqual([...evidence.staleSources], [MEMORY_RENDERER_SOURCES[0]]);
});

test("index.html 或入口 js 缺失时明确失败", (t) => {
	const noHtml = makeFixture({ omitHtml: true });
	const noEntry = makeFixture({ omitEntry: true });
	cleanup(t, noHtml, noEntry);

	const missingHtml = inspectRendererBuild({ repoRoot: noHtml });
	assert.equal(missingHtml.status, "missing-entry-html");
	assert.equal(missingHtml.ok, false);
	assert.equal(missingHtml.indexHtml.exists, false);
	assert.match(missingHtml.problem, /index\.html/);

	const missingEntry = inspectRendererBuild({ repoRoot: noEntry });
	assert.equal(missingEntry.status, "missing-entry-script");
	assert.equal(missingEntry.ok, false);
	assert.equal(missingEntry.entrySpecifier, ENTRY_SRC);
	assert.equal(missingEntry.entryScript.path, ENTRY);
	assert.equal(missingEntry.entryScript.exists, false);
	assert.match(missingEntry.problem, /入口 js 不存在/);
});

test("关键源码缺失时明确失败，不把缺失当 fresh", (t) => {
	const root = makeFixture();
	cleanup(t, root);
	rmSync(join(root, MEMORY_RENDERER_SOURCES[3]));

	const evidence = inspectRendererBuild({ repoRoot: root });

	assert.equal(evidence.status, "missing-source");
	assert.equal(evidence.ok, false);
	assert.deepEqual([...evidence.missingSources], [MEMORY_RENDERER_SOURCES[3]]);
	assert.match(evidence.problem, /关键渲染内存源码缺失/);
});

test("入口 src 越界用 invalid-entry-path 中止，不读取 out/renderer 之外", (t) => {
	const root = makeFixture({ entrySrc: "../../outside.js" });
	cleanup(t, root);

	const evidence = inspectRendererBuild({ repoRoot: root });

	assert.equal(evidence.status, "invalid-entry-path");
	assert.equal(evidence.ok, false);
	assert.equal(evidence.entrySpecifier, "../../outside.js");
	assert.equal(evidence.entryScript.exists, false);
	assert.match(evidence.problem, /越界或非法/);
	assert.match(formatPreflightAbortMessage(evidence), /越界或非法/);
});

test("关键源码路径越界同样中止", (t) => {
	const root = makeFixture();
	cleanup(t, root);

	const evidence = inspectRendererBuild({
		repoRoot: root,
		sourcePaths: ["../outside.ts"],
	});

	assert.equal(evidence.status, "invalid-source-path");
	assert.equal(evidence.ok, false);
	assert.match(evidence.problem, /路径越界/);
	assert.match(evidence.sources[0].path, /<invalid:outside>/);
});

test("resolveInside 拒绝绝对路径、协议 URL、父目录与空 src", (t) => {
	const root = makeFixture();
	cleanup(t, root);

	assert.equal(resolveInside(root, "assets/index-abc.js").ok, true);
	assert.equal(resolveInside(root, "../outside.js").ok, false);
	assert.equal(resolveInside(root, "../outside.js").reason, "outside");
	assert.equal(resolveInside(root, "/absolute.js").ok, false);
	if (process.platform === "win32") assert.equal(resolveInside(root, "C:\\Windows\\win.ini").ok, false);
	assert.equal(resolveInside(root, "https://example.com/a.js").ok, false);
	assert.equal(resolveInside(root, "//server/share/a.js").ok, false);
	assert.equal(resolveInside(root, "").ok, false);
});

test("resolveInside 对已存在的符号链接逃逸再检查 realpath", (t) => {
	const root = makeFixture();
	const outside = mkdtempSync(join(tmpdir(), "pideck-renderer-outside-"));
	cleanup(t, outside);
	writeFixtureFile(outside, "secret.js", "secret");
	const link = join(root, "out", "renderer", "linked");
	let created = false;
	for (const type of process.platform === "win32" ? ["junction", "dir"] : ["dir"]) {
		try {
			symlinkSync(outside, link, type);
			created = true;
			break;
		} catch {
			// Windows 无 Developer Mode 时 dir 会 EPERM；junction 通常仍可用。
		}
	}
	t.after(() => {
		try {
			unlinkSync(link);
		} catch {
			try {
				rmdirSync(link);
			} catch {
				// 链接已不存在。
			}
		}
		rmSync(root, { recursive: true, force: true });
	});
	if (!created) {
		t.skip("当前环境不允许创建符号链接/junction");
		return;
	}

	const result = resolveInside(join(root, "out", "renderer"), "linked/secret.js");

	assert.equal(result.ok, false);
	assert.equal(result.reason, "outside");
});

test("findModuleEntryScript 优先 module，忽略注释与 JSON script", () => {
	assert.equal(findModuleEntryScript('<script src="./classic.js"></script><script type="module" src="./module.js"></script>'), "./module.js");
	assert.equal(findModuleEntryScript('<script type="module" src="./first.js"></script><script type="module" src="./second.js"></script>'), "./first.js");
	assert.equal(findModuleEntryScript('<!-- <script type="module" src="./commented.js"></script> --><script type="module" crossorigin src="./real.js"></script>'), "./real.js");
	assert.equal(findModuleEntryScript('<script type="application/json" src="./data.js"></script>'), null);
	assert.equal(findModuleEntryScript('<script type="module"></script>'), null);
});

test("packaged executable 显式跳过，绝不标成本地 verified fresh", () => {
	const evidence = inspectRendererBuild({
		repoRoot: join(tmpdir(), "pideck-does-not-exist"),
		packaged: true,
	});

	assert.equal(evidence.status, "packaged-skipped");
	assert.equal(evidence.ok, true);
	assert.equal(evidence.verifiedFresh, false);
	assert.equal(evidence.buildMode, "packaged-executable");
	assert.equal(evidence.indexHtml.exists, false);
	assert.equal(evidence.sources.length, 0);
	assert.match(evidence.message, /packaged/);
	assert.doesNotThrow(() => assertRendererBuildFresh(evidence));
});

test("进度检查点透传 renderer 证据，未启用时保持旧格式", (t) => {
	const root = makeFixture();
	cleanup(t, root);
	const evidence = inspectRendererBuild({ repoRoot: root });
	const { buildProgressCheckpoint, createProgressPeaks } = loadTsCommonJs("e2e/memory-benchmark-report.ts");
	const peaks = createProgressPeaks();

	const withRenderer = buildProgressCheckpoint(
		{
			label: "soak",
			status: "running",
			startedAt: "2026-01-01T00:00:00.000Z",
			now: Date.parse("2026-01-01T01:00:00.000Z"),
			platform: "linux",
			versions: { electron: "43.8.7", node: "24.13.0" },
			outMtime: "2025-12-31T23:00:00.000Z",
			configuredMinutes: 4320,
			completedSwitches: 0,
			completedLoops: 0,
			gateBasis: "pss",
			idleTargetMiB: 400,
			activeTargetMiB: 1024,
			pageErrors: [],
			rendererBundle: evidence,
		},
		peaks,
	);
	const legacy = buildProgressCheckpoint(
		{
			label: "soak",
			status: "running",
			startedAt: "2026-01-01T00:00:00.000Z",
			now: Date.parse("2026-01-01T01:00:00.000Z"),
			platform: "linux",
			versions: { electron: "43.8.7", node: "24.13.0" },
			outMtime: "2025-12-31T23:00:00.000Z",
			configuredMinutes: 4320,
			completedSwitches: 0,
			completedLoops: 0,
			gateBasis: "pss",
			idleTargetMiB: 400,
			activeTargetMiB: 1024,
			pageErrors: [],
		},
		peaks,
	);

	assert.equal(withRenderer.rendererBundle.status, "fresh");
	assert.equal(withRenderer.rendererBundle.entryScript.path, ENTRY);
	assert.equal(withRenderer.rendererBundle.entryScript.sha256, evidence.entryScript.sha256);
	assert.match(JSON.stringify(withRenderer), /不能证明/);
	assert.equal("rendererBundle" in legacy, false);
});
