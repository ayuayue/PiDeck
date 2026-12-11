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
