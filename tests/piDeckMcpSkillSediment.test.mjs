import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { PiDeckMcpService } = loadTsCommonJs("src/main/mcp/PiDeckMcpService.ts");
const { SkillSedimentService } = loadTsCommonJs("src/main/skillSediment/SkillSedimentService.ts");

function makeFixture(t, allowSkillSedimentPropose) {
	const dir = mkdtempSync(join(tmpdir(), "pideck-mcp-sediment-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const sediment = new SkillSedimentService({
		root: join(dir, "sediment"),
		getSettings: () => ({ liteMode: false, skillSediment: { autoProposeEnabled: false, minToolCalls: 8, model: null } }),
		getSessionRecord: () => undefined,
		getProject: (id) => (id === "p1" ? { id: "p1", name: "Allowed", path: join(dir, "p1") } : undefined),
		resolveSessionFile: () => null,
		resolveTargetRoots: () => ({ globalHome: dir, globalAgentDir: join(dir, ".pi", "agent") }),
		isProjectTrusted: async () => true,
		listExistingSkills: async () => [],
		snapshotSkillRoots: async () => "snap",
		complete: async () => "",
		cancelCompletion: () => undefined,
		invalidateSkillCache: () => undefined,
		canReloadPiSession: () => false,
		emitChanged: () => undefined,
	});
	const service = new PiDeckMcpService({
		configPath: join(dir, "pideck-mcp.json"),
		projects: () => [
			{ id: "p1", name: "Allowed" },
			{ id: "p2", name: "Private" },
		],
		sessions: {
			list: () => ({ sessions: [], nextOffset: null }),
			get: () => {
				throw new Error("nope");
			},
			search: () => [],
			entries: async () => ({ entries: [], nextCursor: null, version: "v", truncated: false }),
		},
		settings: () => null,
		builtInExtensionsVersion: () => null,
		runtimes: () => [],
		abortRuntime: async () => ({ ok: false, error: { code: "NOT_FOUND" } }),
		agents: {
			list: () => [],
			get: () => undefined,
			create: async () => {
				throw new Error("x");
			},
			update: async () => {
				throw new Error("x");
			},
			delete: async () => false,
			bindSession: async () => ({}),
		},
		automation: {
			listTasks: () => [],
			getTask: () => undefined,
			listRuns: () => [],
			getRun: () => undefined,
			createTask: async () => {
				throw new Error("x");
			},
			updateTask: async () => {
				throw new Error("x");
			},
			deleteTask: async () => false,
			runNow: async () => {
				throw new Error("x");
			},
			abortRun: async () => false,
		},
		favorites: {
			list: () => [],
			get: () => undefined,
			add: async () => {
				throw new Error("x");
			},
			remove: async () => false,
		},
		acp: {
			tools: () => ({ acpEnabled: false, tools: [] }),
			create: async () => {
				throw new Error("x");
			},
			send: async () => {
				throw new Error("x");
			},
			wait: async () => {
				throw new Error("x");
			},
			messages: async () => {
				throw new Error("x");
			},
			stop: async () => {
				throw new Error("x");
			},
		},
		skillSediment: () => ({ listProposals: (filter) => sediment.list(filter), listManaged: () => sediment.listManaged(), proposeFromMcp: (input) => sediment.proposeFromMcp(input) }),
		warn: () => undefined,
	});
	t.after(() => service.dispose());
	return { service, sediment, allowSkillSedimentPropose };
}

async function connect(t, service) {
	const cfg = (await service.connection()).mcpServers.pideck;
	const client = new Client({ name: "test", version: "1.0.0" });
	await client.connect(new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } }));
	t.after(() => client.close());
	return client;
}

test("PiDeck MCP hides skill_sediment_* tools when disabled and registers proposal-only tools when enabled", async (t) => {
	const off = makeFixture(t, false);
	await off.service.setAccess({ enabled: true, projectIds: ["p1"], allowSkillSedimentPropose: false });
	const offClient = await connect(t, off.service);
	const offNames = (await offClient.listTools()).tools.map((tool) => tool.name);
	assert.equal(offNames.includes("skill_sediment_list"), false);
	assert.equal(offNames.includes("skill_sediment_propose"), false);

	const on = makeFixture(t, true);
	await on.service.setAccess({ enabled: true, projectIds: ["p1"], allowSkillSedimentPropose: true });
	const onClient = await connect(t, on.service);
	const onNames = (await onClient.listTools()).tools.map((tool) => tool.name);
	assert.equal(onNames.includes("skill_sediment_list"), true);
	assert.equal(onNames.includes("skill_sediment_propose"), true);

	// Unauthorized project refused.
	const denied = await onClient.callTool({
		name: "skill_sediment_propose",
		arguments: { name: "bad-proj", description: "d", whenToUse: "w", procedure: ["step"], projectId: "p2" },
	});
	assert.equal(denied.isError, true);

	// Secret blocked even for proposal queue.
	const secret = await onClient.callTool({
		name: "skill_sediment_propose",
		arguments: { name: "leaky", description: "d", whenToUse: "w", procedure: ["export TOKEN=sk-ant-1234567890abcdefghijklmnop"], projectId: "p1" },
	});
	assert.equal(secret.isError, true);

	// Valid proposal enters ready queue without writing any file to disk.
	const ok = await onClient.callTool({
		name: "skill_sediment_propose",
		arguments: { name: "mcp-skill", description: "Use for MCP check", whenToUse: "When checking MCP.", procedure: ["Run test"], scope: "project", projectId: "p1" },
	});
	assert.equal(ok.isError ?? false, false);
	assert.equal(ok.structuredContent.data.status, "ready");
	assert.equal(on.sediment.list({ status: "active" }).length, 1);
	assert.equal(on.sediment.listManaged().length, 0);

	// List returns metadata only (no path / raw markdown).
	const listed = await onClient.callTool({ name: "skill_sediment_list", arguments: { projectId: "p1" } });
	assert.equal(listed.isError ?? false, false);
	const serialized = JSON.stringify(listed.structuredContent.data);
	assert.ok(!serialized.includes("SKILL.md"));
	assert.ok(!serialized.includes("draft"));
	assert.equal(listed.structuredContent.data.proposals[0].sourceKind, "mcp");
});
