import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { isAcpEntryVisible } = loadTsCommonJs("src/shared/acpSessionVisibility.ts");
const { SessionCatalog } = loadTsCommonJs("src/main/sessions/SessionCatalog.ts");
const { acpSessionArchiveFilePath } = loadTsCommonJs("src/main/acp/AcpSessionArchive.ts");
const { ipcChannels } = loadTsCommonJs("src/shared/ipc.ts");

test("isAcpEntryVisible hides only discovered ACP entries when auto-show is off", () => {
	assert.equal(isAcpEntryVisible({ backend: "pi" }, false), true);
	assert.equal(isAcpEntryVisible({ backend: "acp", acpProvenance: "pideck" }, false), true);
	assert.equal(isAcpEntryVisible({ backend: "acp", acpProvenance: "imported" }, false), true);
	assert.equal(isAcpEntryVisible({ backend: "acp", acpProvenance: "discovered" }, false), false);
	assert.equal(isAcpEntryVisible({ backend: "acp", acpProvenance: "discovered" }, true), true);
});

test("catalog migration preserves PiDeck-owned ACP history via titleOrigin or deck archive and heals misclassified entries", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-acp-migration-"));
	const catalogPath = join(dir, "session-catalog.json");
	const archivePath = acpSessionArchiveFilePath(dir, "archived-thread");
	await mkdir(join(dir, "acp-sessions"), { recursive: true });
	await writeFile(archivePath, JSON.stringify({ version: 1, acpSessionId: "archived-thread", updatedAt: 1, messages: [] }), "utf8");

	const now = Date.now();
	await writeFile(
		catalogPath,
		JSON.stringify({
			version: 1,
			sessions: [
				{
					id: "renamed-pideck",
					projectId: "p1",
					title: "User Renamed",
					titleLocked: true,
					titleOrigin: "manual",
					source: "pi",
					environment: "native",
					backend: "acp",
					status: "active",
					acpSessionId: "manual-thread",
					acpOrigin: { namespace: "codex", cwd: "/repo" },
					acpProvenance: "discovered",
					createdAt: now,
					updatedAt: now,
				},
				{
					id: "archived-pideck",
					projectId: "p1",
					title: "Old Thread",
					titleLocked: true,
					titleOrigin: "fallback",
					source: "pi",
					environment: "native",
					backend: "acp",
					status: "active",
					acpSessionId: "archived-thread",
					acpOrigin: { namespace: "codex", cwd: "/repo" },
					createdAt: now,
					updatedAt: now,
				},
				{
					id: "pure-external",
					projectId: "p1",
					title: "External Thread",
					titleLocked: true,
					titleOrigin: "fallback",
					source: "pi",
					environment: "native",
					backend: "acp",
					status: "active",
					acpSessionId: "external-thread",
					acpOrigin: { namespace: "codex", cwd: "/repo" },
					createdAt: now,
					updatedAt: now,
				},
			],
		}),
		"utf8",
	);

	const catalog = new SessionCatalog(catalogPath);
	await catalog.load();
	assert.equal(catalog.get("renamed-pideck").acpProvenance, "pideck");
	assert.equal(catalog.get("archived-pideck").acpProvenance, "pideck");
	assert.equal(catalog.get("pure-external").acpProvenance, "discovered");
});

test("ACP dismissal tombstone blocks rediscovery until explicitly imported, and send promotes discovered to imported", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-acp-import-"));
	const catalogPath = join(dir, "session-catalog.json");
	const namespaces = new Map([["codex-tool", "codex"]]);
	const extSession = { namespace: "codex", toolId: "codex-tool", sessionId: "thr-1", cwd: "/repo", title: "CLI Thread", createdAt: 100, updatedAt: 200 };

	const catalog = new SessionCatalog(catalogPath);
	await catalog.load();
	assert.equal(await catalog.mergeDiscoveredAcpSessions("p1", [extSession], namespaces), true);
	const discoveredEntry = catalog.listEntries().find((item) => item.acpSessionId === "thr-1");
	assert.equal(discoveredEntry.acpProvenance, "discovered");

	// 删除并记录墓碑后，后台发现不得复活该会话（跨重启持久有效）
	await catalog.rememberDismissedAcpSession({ namespace: "codex", acpSessionId: "thr-1" });
	await catalog.remove(discoveredEntry.id);
	assert.equal(await catalog.mergeDiscoveredAcpSessions("p1", [extSession], namespaces), false);

	const reloaded = new SessionCatalog(catalogPath);
	await reloaded.load();
	assert.equal(await reloaded.mergeDiscoveredAcpSessions("p1", [extSession], namespaces), false);

	// 显式按需导入会清除墓碑并写入 imported 来源，二次导入幂等跳过
	const firstImport = await reloaded.importAcpSessions("p1", [extSession], namespaces);
	assert.equal(firstImport.imported, 1);
	assert.equal(firstImport.skipped, 0);
	assert.equal(reloaded.get(firstImport.sessionIds[0]).acpProvenance, "imported");
	const secondImport = await reloaded.importAcpSessions("p1", [extSession], namespaces);
	assert.equal(secondImport.imported, 0);
	assert.equal(secondImport.skipped, 1);

	// 在 discovered 会话上发送消息（promoteToActive）将其晋升为 imported
	const ext2 = { namespace: "codex", toolId: "codex-tool", sessionId: "thr-2", cwd: "/repo", title: "CLI Thread 2", createdAt: 100, updatedAt: 250 };
	assert.equal(await reloaded.mergeDiscoveredAcpSessions("p1", [ext2], namespaces), true);
	const discovered2 = reloaded.listEntries().find((item) => item.acpSessionId === "thr-2");
	assert.equal(discovered2.acpProvenance, "discovered");
	await reloaded.attachRuntime({ sessionId: discovered2.id, acpSessionId: "thr-2", promoteToActive: true });
	assert.equal(reloaded.get(discovered2.id).acpProvenance, "imported");
});

test("acpSessionImportIpc scans external sessions with status annotations, rejects outside cwd, and broadcasts on import", async () => {
	const handlers = new Map();
	const { registerAcpSessionImportIpc } = loadTsCommonJs("src/main/ipc/acpSessionImportIpc.ts", {
		stubs: {
			electron: {
				ipcMain: {
					handle: (channel, fn) => handlers.set(channel, fn),
				},
			},
		},
	});
	const dir = await mkdtemp(join(tmpdir(), "pideck-acp-ipc-"));
	const catalog = new SessionCatalog(join(dir, "session-catalog.json"));
	await catalog.load();
	const namespaces = new Map([["codex-tool", "codex"]]);
	await catalog.importAcpSessions("p1", [{ namespace: "codex", toolId: "codex-tool", sessionId: "already-linked", cwd: "/repo", title: "Linked" }], namespaces);

	const refreshed = [];
	const tool = { id: "codex-tool", name: "Codex", command: "codex", args: ["app-server"], protocol: "codex-app-server", enabled: true };
	registerAcpSessionImportIpc({
		projectStore: { get: (id) => (id === "p1" ? { id: "p1", name: "Repo", path: "/repo", environment: "native" } : undefined) },
		settingsStore: { get: () => ({ acpEnabled: true, acpTools: [tool] }) },
		sessionCatalog: catalog,
		acpAgentManager: {
			localTools: { available: () => [tool] },
			async scanProjectSessions() {
				return {
					sessions: [
						{ namespace: "codex", toolId: "codex-tool", sessionId: "already-linked", cwd: "/repo", title: "Linked", updatedAt: 200 },
						{ namespace: "codex", toolId: "codex-tool", sessionId: "new-thread", cwd: "/repo/sub", title: "New CLI Work", updatedAt: 300 },
					],
					tools: [tool],
					errors: [],
				};
			},
		},
		notifyCatalogRefreshed: (ids) => refreshed.push(...ids),
		appLogger: { info() {}, warn() {} },
	});

	const scanHandler = handlers.get(ipcChannels.acpSessionsScan);
	const importHandler = handlers.get(ipcChannels.acpSessionsImport);
	const scanResult = await scanHandler({}, "p1");
	assert.equal(scanResult.sessions.length, 2);
	assert.equal(scanResult.sessions.find((item) => item.sessionId === "already-linked").status, "imported");
	assert.equal(scanResult.sessions.find((item) => item.sessionId === "new-thread").status, "available");

	// cwd 越界项被静默滤除，合法项导入成功并广播刷新
	const importResult = await importHandler({}, "p1", [
		{ namespace: "codex", toolId: "codex-tool", sessionId: "escape-thread", cwd: "/other-repo", title: "Bad" },
		{ namespace: "codex", toolId: "codex-tool", sessionId: "new-thread", cwd: "/repo/sub", title: "New CLI Work", updatedAt: 300 },
	]);
	assert.equal(importResult.imported, 1);
	assert.deepEqual(refreshed, ["p1"]);
	assert.equal(
		catalog.listEntries().some((item) => item.acpSessionId === "escape-thread"),
		false,
	);
	assert.equal(catalog.listEntries().find((item) => item.acpSessionId === "new-thread").acpProvenance, "imported");
});
