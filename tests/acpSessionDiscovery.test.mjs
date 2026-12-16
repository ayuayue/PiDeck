import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const claude = { id: "claude-local", command: "npx", args: ["-y", "@agentclientprotocol/claude-agent-acp"], enabled: true };
const codexAcp = { id: "codex-acp", command: "npx", args: ["-y", "@agentclientprotocol/codex-acp"], enabled: true };
const codexNative = { id: "codex-native", command: "codex", args: ["app-server"], enabled: true, protocol: "codex-app-server" };
const capabilities = { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } };
const discoveryPath = "src/main/acp/AcpSessionDiscovery.ts";
const emptyCodexStore = {
	async listCodexSessionHeaders() {
		return [];
	},
};
const { acpSessionNamespace, isAcpCwdInsideProject, listAcpSessionMetadata, selectAcpDiscoveryTools } = loadTsCommonJs(discoveryPath, { stubs: { "./AcpProcessHost": {}, "./codexSessionDiscovery": emptyCodexStore } });
const { linkAcpImportedCopies } = loadTsCommonJs("src/shared/acpSessionIdentity.ts");
const { ACP_TOOL_PRESETS } = loadTsCommonJs("src/shared/acpToolPresets.ts");
const { mergeAcpSessions } = loadTsCommonJs("src/main/sessions/catalog/catalogAcpDiscovery.ts");
const { getProjectAgentSessionDisplay } = loadTsCommonJs("src/renderer/src/agentListDisplay.ts");
const { isDisplayableSessionRecord } = loadTsCommonJs("src/renderer/src/utils/sessionRecordDisplay.ts");

function connection(pages, init = capabilities) {
	const calls = [];
	return {
		calls,
		async request(method, params) {
			calls.push({ method, params: { ...params } });
			if (method === "initialize") return init;
			assert.equal(method, "session/list", "discovery must never create, load, or read a session");
			assert.ok(pages.length, "unexpected extra page");
			const page = pages.shift();
			if (page instanceof Error) throw page;
			return page;
		},
	};
}

function plain(value) {
	return JSON.parse(JSON.stringify(value));
}

test("ACP discovery pages metadata without a cwd filter, then keeps only the project and descendants", async () => {
	const conn = connection([
		{
			sessions: [
				{ sessionId: "nested", cwd: "/work/repo/sub", title: "  Native title  ", updatedAt: "2026-10-02T12:30:00Z", extra: "ignored" },
				{ sessionId: "other", cwd: "/work/repo-other" },
			],
			nextCursor: "opaque",
		},
		{
			sessions: [
				{ sessionId: "root", cwd: "/work/repo" },
				{ sessionId: "nested", cwd: "/work/repo/sub" },
				{ sessionId: "relative", cwd: "repo/sub" },
				{ sessionId: "escape", cwd: "/work/repo/../other" },
			],
			nextCursor: null,
		},
	]);
	assert.deepEqual(plain(await listAcpSessionMetadata(conn, claude, "/work/repo")), [
		{ namespace: "claude", toolId: claude.id, sessionId: "nested", cwd: "/work/repo/sub", title: "Native title", updatedAt: Date.parse("2026-10-02T12:30:00Z") },
		{ namespace: "claude", toolId: claude.id, sessionId: "root", cwd: "/work/repo" },
	]);
	assert.deepEqual(plain(conn.calls), [
		{ method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } },
		{ method: "session/list", params: {} },
		{ method: "session/list", params: { cursor: "opaque" } },
	]);
});

test("only listable and loadable ACP agents participate; invalid pages and cursor loops fail closed", async () => {
	for (const agentCapabilities of [{ loadSession: true }, { sessionCapabilities: { list: {} } }]) {
		const conn = connection([], { protocolVersion: 1, agentCapabilities });
		assert.equal((await listAcpSessionMetadata(conn, claude, "/work/repo")).length, 0);
		assert.deepEqual(
			conn.calls.map(({ method }) => method),
			["initialize"],
		);
	}
	const repeated = { sessions: [{ sessionId: "id", cwd: "/work/repo" }], nextCursor: "loop" };
	await assert.rejects(listAcpSessionMetadata(connection([repeated, repeated]), claude, "/work/repo"), /repeated cursor/);
	await assert.rejects(listAcpSessionMetadata(connection([{ sessions: null }]), claude, "/work/repo"), /Invalid ACP session\/list page/);
});

test("path boundaries accept absolute Windows descendants but reject other volumes, sibling prefixes, and drive-relative paths", () => {
	assert.equal(isAcpCwdInsideProject("D:/Work/Repo", "d:\\work\\repo\\src"), true);
	assert.equal(isAcpCwdInsideProject("D:/Work/Repo", "D:/Work/Repo-sibling"), false);
	assert.equal(isAcpCwdInsideProject("D:/Work/Repo", "E:/Work/Repo/src"), false);
	assert.equal(isAcpCwdInsideProject("D:/Work/Repo", "D:Work/Repo/src"), false);
	assert.equal(isAcpCwdInsideProject("D:/Work/Repo", "/Work/Repo/src"), false);
});

test("default Codex discovery uses App Server, without confusing tools on a different data directory", () => {
	const separateCodex = { ...codexAcp, id: "sandbox", env: { CODEX_HOME: "/separate-codex-home" } };
	const disabled = { ...claude, id: "disabled", enabled: false };
	assert.deepEqual(
		Array.from(selectAcpDiscoveryTools([codexAcp, claude, codexNative, separateCodex, disabled]), ({ id }) => id),
		[codexNative.id, claude.id, separateCodex.id],
	);
	assert.equal(acpSessionNamespace(separateCodex), "tool:sandbox");
	assert.equal(acpSessionNamespace(codexNative), "codex");
	assert.deepEqual(
		Array.from(selectAcpDiscoveryTools([codexAcp]), ({ id }) => id),
		[codexAcp.id],
	);
});

test("a configured Codex adapter recognizes a running auto-detected App Server thread without spawning local presets", async () => {
	const spawned = [];
	const { AcpSessionDiscovery } = loadTsCommonJs(discoveryPath, {
		stubs: {
			"./codexSessionDiscovery": { listCodexSessionHeaders: async () => [{ sessionId: "thread", cwd: "/repo", title: "Scanned" }] },
			"./AcpProcessHost": {
				spawnAcpProcess(tool) {
					spawned.push(tool.id);
					throw new Error("offline");
				},
			},
		},
	});
	const scanner = new AcpSessionDiscovery({});
	const local = { id: "local", projectId: "project", backend: "acp", environment: "native", status: "active", acpToolId: "local-acp-codex-app-server", acpSessionId: "thread", title: "Local" };
	const entries = [{ ...local }];
	const changes = [];
	const scan = (tools) =>
		scanner.discover("/repo", { isEnabled: () => true, getTools: () => tools }, async (sessions, namespaces) => {
			changes.push(mergeAcpSessions(entries, "project", sessions, namespaces, (id) => id === local.id));
		});
	await scan([codexAcp]);
	assert.deepEqual(changes, [false]);
	assert.deepEqual(entries, [local]);
	assert.deepEqual(spawned, [codexAcp.id]);
	await scan([codexAcp, { ...codexNative, env: { CODEX_HOME: "/isolated" } }]);
	assert.deepEqual(changes, [false, true]);
	assert.equal(entries.length, 2);
	await scanner.stop();
});

test("discovery retires the metadata process on success and error, and does not publish incomplete pages", async () => {
	const closed = [];
	const shutdown = [];
	const { AcpSessionDiscovery } = loadTsCommonJs(discoveryPath, {
		stubs: {
			"./codexSessionDiscovery": emptyCodexStore,
			"./AcpProcessHost": {
				spawnAcpProcess(tool, cwd, deps) {
					assert.equal(cwd, "/work/repo");
					assert.equal(deps.discoveryOnly, true);
					const incomplete = tool.id === claude.id;
					const page = { sessions: [{ sessionId: tool.id, cwd }] };
					const conn = connection(incomplete ? [{ ...page, nextCursor: "has-more" }, new Error("listing failed")] : [page]);
					conn.close = () => closed.push(tool.id);
					return { proc: tool.id, conn, spawnFailure: new Promise(() => {}) };
				},
				async shutdownAcpProcess(proc) {
					shutdown.push(proc);
				},
			},
		},
	});
	const scanner = new AcpSessionDiscovery({});
	const found = [];
	await scanner.discover("/work/repo", { isEnabled: () => true, getTools: () => [claude, codexNative] }, async (sessions) => found.push(...sessions));
	assert.deepEqual(
		Array.from(found, ({ sessionId }) => sessionId),
		[codexNative.id],
	);
	assert.deepEqual(closed, [codexNative.id, claude.id]);
	assert.deepEqual(shutdown, closed);
	await scanner.stop();
});

test("native Codex batches publish before a slower tool finishes", async () => {
	let releaseSlow;
	let slowStarted;
	const slowGate = new Promise((resolve) => (releaseSlow = resolve));
	const started = new Promise((resolve) => (slowStarted = resolve));
	const { AcpSessionDiscovery } = loadTsCommonJs(discoveryPath, {
		stubs: {
			"./codexSessionDiscovery": emptyCodexStore,
			"./AcpProcessHost": {
				spawnAcpProcess(tool, cwd) {
					return {
						proc: tool.id,
						spawnFailure: new Promise(() => {}),
						conn: {
							async request(method) {
								if (method === "initialize") return capabilities;
								assert.equal(method, "session/list");
								if (tool.id === claude.id) {
									slowStarted();
									await slowGate;
								}
								return { sessions: [{ sessionId: tool.id, cwd }] };
							},
							close() {},
						},
					};
				},
				async shutdownAcpProcess() {},
			},
		},
	});
	const scanner = new AcpSessionDiscovery({});
	const batches = [];
	const listing = scanner.discover("/work/repo", { isEnabled: () => true, getTools: () => [claude, codexNative] }, async (sessions, namespaces) => {
		batches.push(sessions.map(({ sessionId }) => sessionId));
		assert.equal(namespaces.get(codexNative.id), "codex");
	});
	await started;
	assert.deepEqual(plain(batches), [[codexNative.id]], "the first results must reach catalog before the slow tool completes");
	releaseSlow();
	await listing;
	assert.deepEqual(plain(batches), [[codexNative.id], [claude.id]]);
	await scanner.stop();
});

test("CodeBuddy fallback is restricted to loadable default-store known ACP commands", async () => {
	const codebuddy = { id: "cb", command: "codebuddy", args: ["--acp"], enabled: true };
	assert.equal(acpSessionNamespace(codebuddy), "codebuddy");
	assert.equal(acpSessionNamespace({ ...codebuddy, env: { CODEBUDDY_HOME: "/private" } }), "tool:cb");
	assert.equal(acpSessionNamespace({ ...codebuddy, args: ["--acp", "--other"] }), "tool:cb");
	assert.equal(acpSessionNamespace({ ...codebuddy, command: "npx", args: ["-y", "@tencent-ai/codebuddy-code", "--acp"] }), "codebuddy");
	const fallback = [];
	const api = loadTsCommonJs(discoveryPath, {
		stubs: {
			"./codexSessionDiscovery": emptyCodexStore,
			"./AcpProcessHost": {},
			"./codeBuddySessionDiscovery": {
				async listCodeBuddySessionHeaders(root, projectPath, acceptsCwd) {
					fallback.push(projectPath);
					assert.equal(acceptsCwd("/work/repo/sub"), true);
					assert.equal(acceptsCwd("/work/repo-other"), false);
					return [{ sessionId: "native-cb-id", cwd: projectPath }];
				},
			},
		},
	});
	const loadOnly = { protocolVersion: 1, agentCapabilities: { loadSession: true } };
	const result = await api.listAcpSessionMetadata(connection([], loadOnly), codebuddy, "/work/repo");
	assert.deepEqual(plain(result), [{ namespace: "codebuddy", toolId: "cb", sessionId: "native-cb-id", cwd: "/work/repo" }]);
	for (const [tool, init] of [
		[{ ...codebuddy, env: { CODEBUDDY_HOME: "/private" } }, loadOnly],
		[claude, loadOnly],
		[codebuddy, { protocolVersion: 1, agentCapabilities: {} }],
	]) {
		assert.equal((await api.listAcpSessionMetadata(connection([], init), tool, "/work/repo")).length, 0);
	}
	assert.deepEqual(fallback, ["/work/repo"]);
});

for (const preset of ACP_TOOL_PRESETS) {
	test(`${preset.id}: advertised list/load reaches catalog and sidebar; absent capabilities and failures retain local identities`, async () => {
		const tool = { ...preset, enabled: true };
		const namespaces = new Map([[tool.id, acpSessionNamespace(tool)]]);
		const entries = [];
		const found = await listAcpSessionMetadata(
			connection([
				{
					sessions: [
						{ sessionId: "existing", cwd: "c:\\Work\\Repo\\src" },
						{ sessionId: "sibling", cwd: "C:/Work/Repo-other" },
						{ sessionId: "other-volume", cwd: "D:/Work/Repo" },
					],
				},
			]),
			tool,
			"C:/Work/Repo",
		);
		mergeAcpSessions(entries, "p1", found, namespaces, () => false);
		assert.deepEqual(
			Array.from(entries, (entry) => entry.acpSessionId),
			["existing"],
		);
		// Application-created identities do not depend on external history discovery.
		entries.push({ id: "local-new", projectId: "p1", backend: "acp", environment: "native", acpSessionId: "new", acpToolId: tool.id, status: "active", updatedAt: 1 });
		const before = plain(entries);
		for (const agentCapabilities of [{}, { sessionCapabilities: { list: {} } }]) {
			const conn = connection([], { protocolVersion: 1, agentCapabilities });
			mergeAcpSessions(entries, "p1", await listAcpSessionMetadata(conn, tool, "C:/Work/Repo"), namespaces, () => false);
			assert.deepEqual(
				Array.from(conn.calls, ({ method }) => method),
				["initialize"],
			);
		}
		await assert.rejects(listAcpSessionMetadata(connection([new Error("CLI failed")]), tool, "C:/Work/Repo"), /CLI failed/);
		assert.deepEqual(plain(entries), before);
		const display = getProjectAgentSessionDisplay({ agents: [], sessions: entries.filter(isDisplayableSessionRecord).map((entry) => ({ ...entry, filePath: "", name: entry.title, messageCount: 0 })), visibleChildCount: 100 });
		assert.deepEqual(Array.from(display.children, (row) => row.session.acpSessionId).sort(), ["existing", "new"]);
	});
}

test("load-only presets never trigger speculative store scans beyond the known CodeBuddy fallback", async () => {
	const reads = [];
	const api = loadTsCommonJs(discoveryPath, {
		stubs: {
			"./AcpProcessHost": {},
			"./codexSessionDiscovery": {
				async listCodexSessionHeaders() {
					assert.fail("native scans belong to the discovery coordinator");
				},
			},
			"./codeBuddySessionDiscovery": {
				async listCodeBuddySessionHeaders() {
					reads.push("codebuddy");
					return [];
				},
			},
		},
	});
	for (const preset of ACP_TOOL_PRESETS) {
		const conn = connection([], { protocolVersion: 1, agentCapabilities: { loadSession: true } });
		assert.equal((await api.listAcpSessionMetadata(conn, { ...preset, enabled: true }, "C:/Work/Repo")).length, 0);
		assert.deepEqual(
			Array.from(conn.calls, ({ method }) => method),
			["initialize"],
		);
	}
	assert.deepEqual(reads, ["codebuddy"]);
});

test("non-default Codex invocations perform zero default-store reads even when CLI initialization fails", async () => {
	let reads = 0;
	const { AcpSessionDiscovery } = loadTsCommonJs(discoveryPath, {
		stubs: {
			"./codexSessionDiscovery": {
				async listCodexSessionHeaders() {
					reads++;
					return [];
				},
			},
			"./AcpProcessHost": {
				spawnAcpProcess() {
					throw new Error("CLI unavailable");
				},
			},
		},
	});
	const tools = [
		{ ...codexAcp, args: [...codexAcp.args, "--config", "other"] },
		{ ...codexNative, command: "custom-codex-wrapper" },
		{ ...codexNative, args: ["app-server", "--config", "other"] },
	];
	const scanner = new AcpSessionDiscovery({});
	for (const tool of tools) await scanner.discover("C:/Work/Repo", { isEnabled: () => true, getTools: () => [tool] }, async () => assert.fail("no batch expected"));
	assert.equal(reads, 0);
	await scanner.stop();
});

test("default-store identities reject wrappers, extra adapter arguments and inherited store overrides", async () => {
	for (const tool of [
		{ ...codexAcp, args: [...codexAcp.args, "--config", "other"] },
		{ ...claude, args: [...claude.args, "--config", "other"] },
		{ ...codexNative, command: "custom-codex-wrapper" },
		{ ...codexNative, args: ["app-server", "--config", "other"] },
	])
		assert.equal(acpSessionNamespace(tool), `tool:${tool.id}`);
	for (const [key, tool] of [
		["CODEX_HOME", codexNative],
		["CODEX_HOME", codexAcp],
		["CLAUDE_CONFIG_DIR", claude],
	]) {
		const previous = process.env[key];
		try {
			process.env[key] = "C:/isolated-store";
			assert.equal(acpSessionNamespace(tool), `tool:${tool.id}`);
		} finally {
			if (previous === undefined) delete process.env[key];
			else process.env[key] = previous;
		}
	}
});

test("Pi import links require the exact marker ID, never file name, title, or another agent's ID", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-acp-import-link-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const { listPathSummary } = loadTsCommonJs("src/main/sessions/scanner/sessionSummaryRead.ts", { stubs: { electron: {} } });
	const host = { isWslPath: () => false, looksLikeNestedSessionPath: () => false, sessionLocatorForPath: (filePath) => ({ kind: "local", filePath }) };
	const claudePath = join(dir, "claude_real-id.jsonl");
	const codexPath = join(dir, "codex_same-title.jsonl");
	const codebuddyPath = join(dir, "codebuddy_cleaned-id.jsonl");
	await writeFile(claudePath, '{"type":"session"}\n{"type":"claude_import","sourceSessionId":"real/id"}\n');
	await writeFile(codexPath, '{"type":"session"}\n{"type":"codex_import","codexSessionId":"codex/thread"}\n');
	await writeFile(codebuddyPath, '{"type":"session"}\n{"type":"codebuddy_import","codebuddySessionId":"codebuddy/thread"}\n');
	const codebuddySummary = await listPathSummary(host, codebuddyPath);
	assert.equal(codebuddySummary.acpImportedSessionId, "codebuddy/thread");
	const claudeSummary = await listPathSummary(host, claudePath);
	const codexSummary = await listPathSummary(host, codexPath);
	assert.equal(claudeSummary.acpImportedSessionId, "real/id");
	assert.equal(codexSummary.acpImportedSessionId, "codex/thread");
	assert.equal(codexSummary.codexSessionId, "same-title", "the existing Pi origin ID stays unchanged");
	const local = { environment: "native", title: "Same title" };
	const original = (id, namespace, acpSessionId) => ({ ...local, id, backend: "acp", acpOrigin: { namespace, cwd: "/repo" }, acpSessionId });
	const copy = (id, summary) => ({ ...local, id, backend: "pi", source: summary.source, filePath: summary.filePath, acpImportedSessionId: summary.acpImportedSessionId });
	const records = [
		original("claude-native", "claude", "real/id"),
		original("codex-native", "codex", "codex/thread"),
		original("wrong-agent", "codex", "real/id"),
		original("file-derived-id", "claude", "real-id"),
		copy("claude-pi", claudeSummary),
		copy("codex-pi", codexSummary),
		{ ...copy("without-marker", codexSummary), acpImportedSessionId: undefined, importedSourceId: "codex/thread" },
		original("codebuddy-native", "codebuddy", "codebuddy/thread"),
		copy("codebuddy-pi", codebuddySummary),
	];
	const linked = plain(linkAcpImportedCopies(records));
	assert.deepEqual(
		linked.map((record) => record.id),
		records.map((record) => record.id),
	);
	assert.deepEqual(
		linked.map((record) => record.linkedSessionIds),
		[["claude-pi"], ["codex-pi"], undefined, undefined, ["claude-native"], ["codex-native"], undefined, ["codebuddy-pi"], ["codebuddy-native"]],
	);
	assert.deepEqual(
		linked.map((record) => record.backend),
		records.map((record) => record.backend),
	);
});
