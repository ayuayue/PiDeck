import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { collectMemoryClusterDigest, buildMemoryStage1UserPrompt } = loadTsCommonJs("src/main/skillSediment/memoryCluster.ts");
const { SkillSedimentService } = loadTsCommonJs("src/main/skillSediment/SkillSedimentService.ts");

test("collectMemoryClusterDigest excludes user/standing, prioritizes failure, and filters by project key", () => {
	const list = {
		root: "/mem",
		total: 5,
		groups: [
			{
				target: "user",
				scope: "global",
				projectId: "",
				projectName: "",
				file: "USER.md",
				bytes: 1,
				budget: null,
				chars: 1,
				overBudget: false,
				entries: [{ index: 1, target: "user", exportId: "e1", file: "USER.md", scope: "global", projectId: "", projectName: "", key: "k1", content: "Prefer terse replies", chars: 20, category: "" }],
			},
			{
				target: "standing",
				scope: "global",
				projectId: "",
				projectName: "",
				file: "STANDING.md",
				bytes: 1,
				budget: null,
				chars: 1,
				overBudget: false,
				entries: [{ index: 1, target: "standing", exportId: "e2", file: "STANDING.md", scope: "global", projectId: "", projectName: "", key: "k2", content: "Always check tests", chars: 18, category: "" }],
			},
			{
				target: "memory",
				scope: "project",
				projectId: "proj-a",
				projectName: "Alpha",
				file: "projects/proj-a/MEMORY.md",
				bytes: 1,
				budget: null,
				chars: 1,
				overBudget: false,
				entries: [{ index: 1, target: "memory", exportId: "e3", file: "MEMORY.md", scope: "project", projectId: "proj-a", projectName: "Alpha", key: "k3", content: "Run codegen before build", chars: 24, category: "" }],
			},
			{
				target: "memory",
				scope: "project",
				projectId: "proj-b",
				projectName: "Beta",
				file: "projects/proj-b/MEMORY.md",
				bytes: 1,
				budget: null,
				chars: 1,
				overBudget: false,
				entries: [{ index: 1, target: "memory", exportId: "e4", file: "MEMORY.md", scope: "project", projectId: "proj-b", projectName: "Beta", key: "k4", content: "Unrelated Beta note", chars: 19, category: "" }],
			},
			{
				target: "failure",
				scope: "global",
				projectId: "",
				projectName: "",
				file: "failures.md",
				bytes: 1,
				budget: null,
				chars: 1,
				overBudget: false,
				entries: [{ index: 1, target: "failure", exportId: "e5", file: "failures.md", scope: "global", projectId: "", projectName: "", key: "k5", content: "Build failed when codegen skipped", chars: 33, category: "build" }],
			},
		],
	};

	const filtered = collectMemoryClusterDigest(list, "proj-a");
	assert.equal(filtered.entryCount, 2);
	assert.equal(filtered.failureCount, 1);
	assert.ok(!filtered.digest.includes("Prefer terse replies"));
	assert.ok(!filtered.digest.includes("Always check tests"));
	assert.ok(!filtered.digest.includes("Unrelated Beta note"));
	assert.ok(filtered.digest.indexOf("failure|global|build") < filtered.digest.indexOf("memory|project:Alpha"));

	const userPrompt = buildMemoryStage1UserPrompt({ digest: filtered.digest, existingSkills: [{ name: "s1", description: "d1", managed: true }], projectName: "Alpha" });
	assert.ok(userPrompt.includes("Alpha"));
	assert.ok(userPrompt.includes("s1 | managed=true"));
});

test("SkillSedimentService.proposeFromMemory enforces minimum entries and creates ready memory proposal", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pideck-sediment-mem-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));

	let memoryList = {
		root,
		total: 1,
		groups: [
			{
				target: "failure",
				scope: "global",
				projectId: "",
				projectName: "",
				file: "failures.md",
				bytes: 1,
				budget: null,
				chars: 1,
				overBudget: false,
				entries: [{ index: 1, target: "failure", exportId: "e1", file: "failures.md", scope: "global", projectId: "", projectName: "", key: "k1", content: "Only one", chars: 8, category: "" }],
			},
		],
	};
	const events = [];
	const service = new SkillSedimentService({
		root,
		getSettings: () => ({ liteMode: false, skillSediment: { autoProposeEnabled: false, minToolCalls: 8, model: null } }),
		getSessionRecord: () => undefined,
		getProject: () => undefined,
		resolveSessionFile: () => null,
		resolveTargetRoots: () => ({ globalHome: root, globalAgentDir: join(root, ".pi", "agent") }),
		isProjectTrusted: async () => true,
		listExistingSkills: async () => [],
		snapshotSkillRoots: async () => "snap",
		readMemoryEntries: () => memoryList,
		complete: async (_sessionId, input) => {
			if (input.systemPrompt.includes("Stage 1：记忆→技能升维")) {
				return JSON.stringify({ decision: "create", reason: "Recurring build fix", confidence: "high", scope: "global", name: "build-codegen", description: "Run codegen before build.", evidenceQuotes: [{ quote: "codegen skipped" }] });
			}
			return JSON.stringify({ name: "build-codegen", description: "Run codegen before build.", whenToUse: "When build fails due to missing generated files.", procedure: ["Run codegen", "Run build"], pitfalls: ["Do not skip codegen"], verification: ["Build exits 0"] });
		},
		cancelCompletion: () => undefined,
		invalidateSkillCache: () => undefined,
		canReloadPiSession: () => false,
		emitChanged: (event) => events.push(event),
	});

	const tooFew = await service.proposeFromMemory();
	assert.equal(tooFew.ok, false);
	assert.equal(tooFew.code, "memory-insufficient");

	memoryList = {
		root,
		total: 2,
		groups: [
			{
				target: "failure",
				scope: "global",
				projectId: "",
				projectName: "",
				file: "failures.md",
				bytes: 1,
				budget: null,
				chars: 1,
				overBudget: false,
				entries: [
					{ index: 1, target: "failure", exportId: "e1", file: "failures.md", scope: "global", projectId: "", projectName: "", key: "k1", content: "Forgot codegen", chars: 14, category: "build" },
					{ index: 2, target: "failure", exportId: "e2", file: "failures.md", scope: "global", projectId: "", projectName: "", key: "k2", content: "Still forgot codegen", chars: 20, category: "build" },
				],
			},
		],
	};

	const created = await service.proposeFromMemory();
	assert.equal(created.ok, true);
	assert.equal(created.value.backend, "memory");
	assert.equal(created.value.sourceKind, "memory");
	assert.equal(created.value.sessionId, "memory:global");
	assert.equal(created.value.status, "ready");
	assert.ok(events.some((ev) => ev.reason === "proposal-created"));
});
