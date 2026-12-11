import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sessionIpcSource } from "./helpers/sessionIpcSources.mjs";

const sessionIpc = sessionIpcSource;
const scanner = readFileSync("src/main/sessions/SessionScanner.ts", "utf8");
const projectSync = readFileSync("src/renderer/src/hooks/useProjectSync.ts", "utf8");

// 列表返回/死链/运行时与跨环境边界由 catalogListRuntime.test.mjs 执行真实 IPC 验证。
test("first catalog list schedules full scans rather than awaiting them", () => {
	const handler = sessionIpc.slice(sessionIpc.indexOf("ipcChannels.sessionsCatalogList"), sessionIpc.indexOf("ipcChannels.sessionsCatalogCreateDraft"));
	assert.match(handler, /if \(options\?\.scan === false\) return linkAcpImportedCopies\(cachedRecords\);/);
	assert.doesNotMatch(handler, /return runScanAndMerge\(\);/);
	assert.match(handler, /catalogScanCoordinator\.schedule\(projectId,/);
});

test("catalog list scan avoids parsing full JSONL bodies", () => {
	// 常规列表读 stat；导入头/嵌套父探测是有界附加读取，不是整段历史正文。
	const listBlock = scanner.slice(scanner.indexOf("private async listUnqueued"), scanner.indexOf("private async resolveScanRoots"));
	assert.match(listBlock, /listPathSummary/);
	assert.doesNotMatch(listBlock, /this\.readSummary\(/);
	assert.match(scanner, /listQueue/);
	assert.match(scanner, /mapLimited/);
	assert.match(scanner, /SUMMARY_READ_CONCURRENCY = 4/);
});

test("startup catalog refresh keeps loading until an empty cache scan settles", () => {
	assert.match(projectSync, /if \(records\.length > 0\) \{[\s\S]*status: "ready"/);
	assert.match(projectSync, /onCatalogRefreshed/);
});
