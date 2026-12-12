import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { listCodexSessionHeaders } = loadTsCommonJs("src/main/acp/codexSessionDiscovery.ts");
const { isAcpCwdInsideProject } = loadTsCommonJs("src/main/acp/AcpSessionDiscovery.ts", { stubs: { "./AcpProcessHost": {} } });
const { mergeAcpSessions } = loadTsCommonJs("src/main/sessions/catalog/catalogAcpDiscovery.ts");
const { isDisplayableSessionRecord } = loadTsCommonJs("src/renderer/src/utils/sessionRecordDisplay.ts");
const { getProjectAgentSessionDisplay } = loadTsCommonJs("src/renderer/src/agentListDisplay.ts");
const tool = { id: "native-codex", command: "codex", args: ["app-server"], protocol: "codex-app-server", enabled: true };

function transcript(id, cwd, extra = {}) {
	return JSON.stringify({ type: "session_meta", payload: { id, cwd, timestamp: "2026-12-01T12:00:00Z", ...extra } }) + "\n";
}

function sidebarIds(entries) {
	const summaries = entries.filter(isDisplayableSessionRecord).map((entry) => ({ ...entry, filePath: "", name: entry.title, preview: "", messageCount: 0 }));
	const display = getProjectAgentSessionDisplay({ agents: [], sessions: summaries, visibleChildCount: 100 });
	return Array.from(display.visibleChildren, (child) => child.session.acpSessionId).sort();
}

test("existing and newly written native Codex identities reach the sidebar even when CLI discovery fails", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pideck-codex-native-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const day = join(root, "2026", "12", "01");
	await mkdir(day, { recursive: true });
	const oldPath = join(day, "old.jsonl");
	const oldText = transcript("existing", "C:\\Users\\Dev\\Repo", { instructions: "x".repeat(22_000), source: "vscode" }) + JSON.stringify({ type: "response_item", payload: { text: "private body, not a title" } }) + "\n";
	await writeFile(oldPath, oldText);
	await writeFile(join(day, "other.jsonl"), transcript("other", "C:/Users/Dev/Repo-sibling"));
	await writeFile(join(day, "child.jsonl"), transcript("child", "C:/Users/Dev/Repo", { source: { subagent: { thread_spawn: { parent_thread_id: "existing" } } } }));
	await writeFile(join(day, "ephemeral.jsonl"), transcript("ephemeral", "C:/Users/Dev/Repo", { ephemeral: true }));
	await writeFile(join(day, "broken.jsonl"), '{"type":"session_meta",');
	await mkdir(join(day, "rollouts"));
	await writeFile(join(day, "rollouts", "trajectory.jsonl"), transcript("trajectory", "C:/Users/Dev/Repo"));
	const entries = [];
	let calls = 0;
	const { AcpSessionDiscovery } = loadTsCommonJs("src/main/acp/AcpSessionDiscovery.ts", {
		stubs: {
			"./codexSessionDiscovery": { listCodexSessionHeaders: (_root, acceptsCwd, signal) => listCodexSessionHeaders(root, acceptsCwd, signal) },
			"./AcpProcessHost": {
				spawnAcpProcess() {
					calls++;
					throw new Error("CLI unavailable");
				},
			},
		},
	});
	const discovery = new AcpSessionDiscovery({});
	const config = { isEnabled: () => true, getTools: () => [tool] };
	const publish = async (sessions, namespaces) => {
		mergeAcpSessions(entries, "p1", sessions, namespaces, () => false);
	};
	await discovery.discover("c:/users/dev/repo", config, publish);
	assert.deepEqual(sidebarIds(entries), ["existing"]);
	assert.equal(entries[0].backend, "acp");
	assert.equal(entries[0].title, "Untitled", "body content must not become metadata");
	const stableId = entries[0].id;
	await writeFile(join(day, "new.jsonl"), transcript("new", "\\\\?\\C:\\Users\\Dev\\Repo\\src"));
	await discovery.discover("C:/Users/Dev/Repo", config, publish);
	assert.deepEqual(sidebarIds(entries), ["existing", "new"]);
	assert.equal(entries[0].id, stableId, "rescans must retain durable catalog identity");
	assert.equal(calls, 2);
	assert.equal(await readFile(oldPath, "utf8"), oldText, "discovery must not rewrite the source transcript");
	await discovery.stop();
});

test("Windows verbatim drive and UNC paths match without admitting siblings or POSIX collisions", () => {
	assert.equal(isAcpCwdInsideProject("C:/Work/Repo", "\\\\?\\c:\\work\\repo\\src"), true);
	assert.equal(isAcpCwdInsideProject("\\\\?\\C:\\Work\\Repo", "c:/work/repo"), true);
	assert.equal(isAcpCwdInsideProject("\\\\server\\share\\Repo", "\\\\?\\UNC\\SERVER\\share\\repo\\src"), true);
	assert.equal(isAcpCwdInsideProject("C:/Work/Repo", "\\\\?\\C:\\Work\\Repo-other"), false);
	assert.equal(isAcpCwdInsideProject("C:/Work/Repo", "C:Work/Repo"), false);
	assert.equal(isAcpCwdInsideProject("/work/Repo", "/work/repo"), false);
});

test("disabled or isolated Codex tools never scan the default user store", async () => {
	let reads = 0;
	const { AcpSessionDiscovery } = loadTsCommonJs("src/main/acp/AcpSessionDiscovery.ts", {
		stubs: {
			"./codexSessionDiscovery": {
				async listCodexSessionHeaders() {
					reads++;
					return [];
				},
			},
			"./AcpProcessHost": {
				spawnAcpProcess() {
					throw new Error("unavailable");
				},
			},
		},
	});
	const discovery = new AcpSessionDiscovery({});
	await discovery.discover(
		"C:/repo",
		{
			isEnabled: () => true,
			getTools: () => [
				{ ...tool, enabled: false },
				{ ...tool, id: "isolated", env: { CODEX_HOME: "C:/separate" } },
			],
		},
		async () => assert.fail("no batch expected"),
	);
	assert.equal(reads, 0);
	await discovery.stop();
});
