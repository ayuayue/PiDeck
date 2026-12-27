import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTsCommonJs } from "./loadTsCommonJs.mjs";
const { SkillSedimentService } = loadTsCommonJs("src/main/skillSediment/SkillSedimentService.ts");
const msg = (id, parentId, role, content) => ({ type: "message", id, parentId, message: { role, content, ...(role === "assistant" ? { stopReason: "stop" } : {}) } });
const tools = Array.from({ length: 8 }, (_, i) => ({ type: "toolCall", name: i % 2 ? "read" : "edit" }));
const normal = [msg("u", null, "user", "Check release"), msg("a", "u", "assistant", [{ type: "text", text: "Checked" }, ...tools])];
const spec = (name = "release-check", label = "version A") => ({ name, description: "Check release steps", whenToUse: "Before publishing", procedure: [label], verification: ["All steps pass"], pitfalls: [], scope: "project", projectId: "P" });
const stage1 = { ...spec(), decision: "create", confidence: "high", reason: "Reusable process", evidenceQuotes: [] };
function fixture(t, opts = {}) {
	const dir = mkdtempSync(join(tmpdir(), "sediment-review-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const root = join(dir, "data"),
		file = join(dir, "mock.jsonl"),
		home = join(dir, "home"),
		projectRoot = join(dir, "project");
	mkdirSync(projectRoot);
	mkdirSync(home);
	let now = 1_800_000_000_000;
	const calls = [];
	const write = (entries) => writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
	write(normal);
	const deps = {
		root,
		now: () => now,
		getSettings: () => ({ skillSediment: { autoProposeEnabled: true, minToolCalls: 8 } }),
		getProject: (id) => ({ id, name: "sample", path: projectRoot }),
		getSessionRecord: (id) => (id === "ok" ? { id, backend: "pi", projectId: "P", filePath: file } : undefined),
		resolveSessionFile: () => ({ backend: "pi", filePath: file }),
		resolveTargetRoots: () => ({ projectRoot, globalHome: home, globalAgentDir: home }),
		isProjectTrusted: async () => true,
		listExistingSkills: async () => [],
		snapshotSkillRoots: async () => "snap",
		complete: async (id, input) => {
			calls.push(input.text);
			return JSON.stringify(input.systemPrompt.includes("Stage 1：") ? stage1 : spec());
		},
		cancelCompletion() {},
		invalidateSkillCache() {},
		canReloadPiSession: () => false,
		emitChanged() {},
		...opts,
	};
	const svc = new SkillSedimentService(deps);
	const propose = (data = spec()) => {
		const r = svc.proposeFromMcp(data);
		assert.equal(r.ok, true);
		return r.value;
	};
	const approve = (p, extra = {}) => svc.approve({ proposalId: p.id, targetKind: "project-agents", name: p.name, markdown: p.draft.markdown, approvalHash: p.draft.approvalHash, references: p.draft.references, previewId: p.draft.previewId, expectedBaseHash: p.draft.baseHash, ...extra });
	return {
		svc,
		home,
		dir,
		root,
		projectRoot,
		propose,
		approve,
		write,
		calls,
		file,
		deps,
		advance: () => {
			now += 15 * 86400000;
		},
	};
}

export { fixture, msg, tools, normal, spec, stage1 };
