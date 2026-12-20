import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";

const projectSync = readFileSync("src/renderer/src/hooks/useProjectSync.ts", "utf8");
const app = rendererAppSource;
const sessionActions = readFileSync("src/renderer/src/hooks/useSessionActions.ts", "utf8");
const importFlow = readFileSync("src/renderer/src/hooks/useImportFlow.ts", "utf8");
const i18n = [readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8"), readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8")].join("\n");
const scanner = readFileSync("src/main/sessions/SessionScanner.ts", "utf8");

// 块边界不能假设缩进宽度：formatter（biome）统一为 tab 后，原先写死的 `\n  \}`
// 会失配并让整组断言报「implementation should be discoverable」。
// 统一用「行首（缩进后）的 } 结束」+ 下一个函数名做边界，两种缩进都成立。
const BLOCK_END = "\\n[\\t ]*\\}\\s*";

function refreshSessionsBlock() {
	const match = projectSync.match(new RegExp(`async function refreshSessions\\(projectId = activeProjectId\\): Promise<SessionSummary\\[\\]> \\{[\\s\\S]*?${BLOCK_END}async function runProjectSessionRefresh`));
	assert.ok(match, "refreshSessions implementation should be discoverable");
	return match[0];
}

function refreshProjectSessionsBlock() {
	const match = projectSync.match(new RegExp(`function refreshProjectSessions\\(projectId: string, silent = false\\): ProjectSessionRefreshPromise \\{[\\s\\S]*?${BLOCK_END}async function refreshProjectTree`));
	assert.ok(match, "refreshProjectSessions implementation should be discoverable");
	return match[0];
}

function runProjectSessionRefreshBlock() {
	const match = projectSync.match(new RegExp(`async function runProjectSessionRefresh\\([\\s\\S]*?${BLOCK_END}function startProjectSessionRefresh`));
	assert.ok(match, "runProjectSessionRefresh implementation should be discoverable");
	return match[0];
}

function applyCatalogSessionsBlock() {
	const match = projectSync.match(new RegExp(`function applyCatalogSessions\\(projectId: string, records: SessionRecord\\[\\]\\): void \\{[\\s\\S]*?${BLOCK_END}const setCatalogLoadStateGuarded`));
	assert.ok(match, "applyCatalogSessions implementation should be discoverable");
	return match[0];
}

function withTimeoutBlock() {
	const match = projectSync.match(/function withTimeout<T>\([\s\S]*?\n[\t ]*\}\n/);
	assert.ok(match, "withTimeout implementation should be discoverable");
	return match[0];
}

function addProjectBlock() {
	const match = app.match(/^[\t ]*async\s+function\s+addProject\s*\([\s\S]*?(?=\n[\t ]*(?:async\s+)?function\s+[A-Za-z_$])/m);
	assert.ok(match, "addProject implementation should be discoverable");
	return match[0];
}

function assertInOrder(source, fragments, message) {
	let previousIndex = -1;
	for (const fragment of fragments) {
		const index = source.indexOf(fragment, previousIndex + 1);
		assert.notEqual(index, -1, `${message}: missing ${fragment}`);
		assert.ok(index > previousIndex, `${message}: ${fragment} is out of order`);
		previousIndex = index;
	}
}

function rendererSourceFiles(directory) {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = `${directory}/${entry.name}`;
		if (entry.isDirectory()) return rendererSourceFiles(path);
		return /\.tsx?$/.test(entry.name) ? [path] : [];
	});
}

test("keeps one catalog requester and the legacy adapter", () => {
	const adapter = refreshSessionsBlock();
	assert.equal(projectSync.match(/api\.sessions\.listCatalog\(projectId\)/g)?.length ?? 0, 1);
	assertInOrder(
		adapter,
		[
			"if (!projectId) return [];",
			"await refreshProjectSessions(projectId, true)",
			"if (!refreshed) return [];",
			".filter((session): session is SessionSummary => Boolean(session))", // 格式化后链式调用可跨行且末行不带分号：只锁调用顺序，不锁行尾标点。
			".sort((a, b) => b.updatedAt - a.updatedAt)",
		],
		"legacy adapter",
	);
	assert.doesNotMatch(adapter, /api\.sessions\.listCatalog|replaceProjectSessions/);
});

test("routes production catalog callers through the canonical command", () => {
	for (const [name, source] of [
		["App", app],
		["session actions", sessionActions],
		["import flow", importFlow],
	]) {
		assert.doesNotMatch(source, /\brefreshSessions\b/, `${name} still calls the legacy adapter`);
		assert.doesNotMatch(source, /api\.sessions\.listCatalog\(projectId\)/, `${name} bypasses the catalog owner`);
	}
	assert.doesNotMatch(sessionActions, /replaceProjectSessions/);
	assert.doesNotMatch(importFlow, /\bsessionsProjectId\b/);

	const requesters = rendererSourceFiles("src/renderer/src")
		.filter((path) => /\.sessions\.listCatalog\(/.test(readFileSync(path, "utf8")))
		.sort();
	// 工作台对话框是只读列表：结果进本地 sessionsState，不走侧栏 refreshProjectSessions
	// （那会 applyCatalogSessions 并改侧栏 loading）。纯读与 catalog owner 并列，不是绕过 canonical command。
	const readOnlyCatalogReaders = ["src/renderer/src/components/workbench/ConnectedWorkbenchDialog.tsx"];
	assert.deepEqual(requesters, ["src/renderer/src/hooks/useProjectSync.ts", ...readOnlyCatalogReaders].sort());
	for (const path of readOnlyCatalogReaders) {
		const source = readFileSync(path, "utf8");
		assert.match(source, /desktopApi\.sessions\.listCatalog\(projectId\)/);
		assert.doesNotMatch(source, /refreshProjectSessions|applyCatalogSessions|replaceProjectSessions/, `${path} must stay a read-only catalog list`);
	}
});

test("shares one deferred completion across initial, collision, and retry cycles", () => {
	const refreshBlock = refreshProjectSessionsBlock();
	assert.match(projectSync, /const sessionRefreshCompletionByProjectRef = useRef<Record<string, ProjectSessionRefreshCompletion \| undefined>>\(\{\}\);/);
	assertInOrder(
		refreshBlock,
		[
			"const current = sessionRefreshCompletionByProjectRef.current[projectId];",
			"if (current)",
			"sessionRefreshPendingRef.current.add(projectId);",
			"return current.promise;",
			"const completion = createProjectSessionRefreshCompletion();",
			"sessionRefreshCompletionByProjectRef.current[projectId] = completion;",
			"startProjectSessionRefresh(projectId, silent, completion)",
			"return completion.promise;",
		],
		"shared deferred completion",
	);
	assert.doesNotMatch(projectSync, /ProjectSessionRefreshCycle|ProjectSessionRefreshPhase|sessionRefreshPendingRetryRef/);
});

test("bounds catalog requests and retains timeout cleanup", () => {
	const block = runProjectSessionRefreshBlock();
	const timeoutBlock = withTimeoutBlock();
	assert.match(projectSync, /const SESSION_REFRESH_TIMEOUT_MS = 20_000;/);
	assert.match(timeoutBlock, /Promise\.race\(\[promise, timeout\]\)\.finally\(\(\) => \{/);
	assert.match(timeoutBlock, /if \(timer\) clearTimeout\(timer\);/);
	assert.match(block, /withTimeout\(\s*api\.sessions\.listCatalog\(projectId\),\s*SESSION_REFRESH_TIMEOUT_MS,\s*t\("app\.sessionRefreshTimeout"\),?\s*\)/);
	assert.match(i18n, /"app\.sessionRefreshTimeout"/);
	assert.match(scanner, /private scanTimeoutMs = 18_000;/);
	assert.match(scanner, /new AbortController\(\)/);
	assert.match(scanner, /controller\.abort\(new Error\("Session scan timed out"\)\)/);
	assert.match(scanner, /clearTimeout\(scanTimer\)/);
});

test("preserves request gate, stale records, replace ordering, and canonical sorting", () => {
	const block = runProjectSessionRefreshBlock();
	assertInOrder(
		block,
		[
			"const request = (sessionRequestByProjectRef.current[projectId] ?? 0) + 1;",
			"sessionRequestByProjectRef.current[projectId] = request;",
			"if (sessionRequestByProjectRef.current[projectId] !== request)",
			"result = records;",
			"applyCatalogSessions(projectId, records);",
			".map(sessionRecordToSummary)",
			".filter((session): session is SessionSummary => Boolean(session))",
			".sort((a, b) => b.updatedAt - a.updatedAt);",
		],
		"refresh result pipeline",
	);
});

/**
 * 目录写入唯一的入口：替换记录 + 收敛已消失会话的运行时。
 * 先前是本函数体里直接 `replaceProjectSessions(...)`，2027-02 目录对账后改为经
 * `applyCatalogSessions` 统一收口（否则强制刷新会漏掉幽灵行清理）。
 */
test("writes the refreshed catalog once through applyCatalogSessions", () => {
	const block = applyCatalogSessionsBlock();
	assertInOrder(
		block,
		["const previous = lastAppliedSessionIdsByProjectRef.current[projectId] ?? [];", "lastAppliedSessionIdsByProjectRef.current[projectId] = records.map((record) => record.id);", "replaceProjectSessions({ projectId, sessions: records });", "dropSessionRuntimes(previous.filter((sessionId) => !next.has(sessionId)));"],
		"catalog write + vanished runtime reconciliation",
	);
});

test("publishes foreground loading before yielding and clears it in finally", () => {
	const block = runProjectSessionRefreshBlock();
	assertInOrder(
		block,
		[
			"if (!silent)",
			"setSessionLoadingByProject(",
			"[projectId]: true",
			// 2026-09 watchdog 改造后 loading/ready/error 统一经 guarded setter，
			// 便于取消该项目的超时兜底看门狗。
			'setCatalogLoadStateGuarded({ projectId, state: { status: "loading" } });',
			"await new Promise<void>((r) => setTimeout(r, 0));",
			"} finally {",
			"sessionRefreshRunningRef.current.delete(projectId);",
			"if (!silent) setSessionLoadingByProject(",
			"[projectId]: false",
		],
		"foreground loading lifecycle",
	);
});

test("publishes canonical ready and request-scoped error states", () => {
	const block = runProjectSessionRefreshBlock();
	assert.match(projectSync, /setSessionCatalogLoadState\?: \(input: \{ projectId: string; state: SessionLoadState \}\) => void;/);
	assertInOrder(
		block,
		[
			// 2026-09 watchdog 改造：ready/error 均经 guarded setter（取消看门狗兜底）。
			'setCatalogLoadStateGuarded({ projectId, state: { status: "ready" } });',
			"} catch (caughtError) {",
			"failed = true;",
			"error = caughtError;",
			"if (sessionRequestByProjectRef.current[projectId] === request)",
			"const message = caughtError instanceof Error ? caughtError.message : String(caughtError);",
			'state: { status: "error", error: message },',
		],
		"canonical catalog load state",
	);
	assert.match(app, /setSessionCatalogLoadStateAtom/);
	assert.match(app, /const setSessionCatalogLoadState = useSetAtom\(setSessionCatalogLoadStateAtom\);/);
	assert.match(app, /showToast,\s*setSessionCatalogLoadState,\s*t,/);
});

test("defers settlement through silent retries and identity-cleans the shared completion", () => {
	const block = runProjectSessionRefreshBlock();
	assertInOrder(
		block,
		[
			"const isCurrentCompletion = sessionRefreshCompletionByProjectRef.current[projectId] === completion;",
			"if (!isCurrentCompletion)",
			"if (sessionRefreshPendingRef.current.delete(projectId))",
			"startProjectSessionRefresh(projectId, true, completion)",
			"return;",
			"delete sessionRefreshCompletionByProjectRef.current[projectId];",
			"if (failed) completion.reject(error);",
			"else completion.resolve(result);",
		],
		"shared completion lifecycle",
	);
	assert.doesNotMatch(block, /sessionRefreshPendingRetryRef|ProjectSessionRefreshCycle|ProjectSessionRefreshPhase/);
});

test("add project and right-click refresh sync DSH foreign sessions", () => {
	// DSH 会话在 $DSH_HOME，不在项目目录 JSONL；添加/刷新若只扫 pi，侧栏会缺会话。
	assert.match(projectSync, /async function syncDshForeignSessionsIfEnabled\(\)/, "project sync should own the DSH disk import");
	assertInOrder(projectSync, ["async function refreshProjectTree(project: Project) {", "await syncDshForeignSessionsIfEnabled()", "await refreshProjectSessions(latestProject.id)"], "right-click refresh must import DSH before catalog scan");
	assertInOrder(
		addProjectBlock(),
		["const project = await api.projects.add();", "if (!project) return;", "await syncDshForeignSessionsIfEnabled();", "await refreshProjects();", "setActiveProjectId(project.id);", "await refreshProjectSessions(project.id);"],
		"adding a project must import DSH after the path is registered and before catalog scan",
	);
	assert.match(projectSync, /dshAutoImportSessions === false/);
});

test("retains public signatures without assertion casts", () => {
	// listCatalog 签名扩展：options.scan=false 为纯读缓存路径（后台扫描推送回调专用），
	// onCatalogRefreshed 订阅为可选（缺省退化为纯轮询）
	assert.match(projectSync, /listCatalog: \(projectId: string, options\?: \{ scan\?: boolean \}\) => Promise<SessionRecord\[]>/);
	assert.match(projectSync, /onCatalogRefreshed\?: \(listener: \(input: \{ projectId: string \}\) => void\) => \(\) => void/);
	assert.match(projectSync, /async function refreshSessions\(projectId = activeProjectId\): Promise<SessionSummary\[]> \{/);
	assert.match(projectSync, /function refreshProjectSessions\(projectId: string, silent = false\): ProjectSessionRefreshPromise \{/);
	assert.doesNotMatch(projectSync, /\bas (?:SessionRecord|SessionSummary)\b/);
});
