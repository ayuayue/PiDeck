import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { buildMcpSkillProposal, validateModelProposal, buildReadyProposalFromStages } = loadTsCommonJs("src/main/skillSediment/sedimentProposals.ts");
const project = { id: "p", name: "Project", path: "/project" };
const reference = { filename: "verify.md", content: "Verify tags" };
const input = { name: "verify-release", description: "Verify release tags", whenToUse: "After tagging", procedure: ["Check"], now: 10 };
const header = "-----BEGIN PRIVATE KEY-----";

test("buildMcpSkillProposal requires a resolved, matching project for explicit project scope or ID", () => {
	for (const patch of [{ scope: "project" }, { scope: "project", project }, { projectId: "missing" }, { projectId: project.id, project: { ...project, missing: true } }, { projectId: "other", project }, { projectId: " " }, { projectId: 42 }]) {
		assert.equal(buildMcpSkillProposal({ ...input, ...patch }).code, "project-missing");
	}
	assert.equal(buildMcpSkillProposal({ ...input, scope: "project", projectId: project.id, project: { ...project, kind: "chat" } }).code, "chat-project-unsupported");
	assert.equal(buildMcpSkillProposal(input).value.scope, "global");
	assert.equal(buildMcpSkillProposal({ ...input, scope: "project", projectId: project.id, project }).value.scope, "project");
});

test("remote proposals never lose attachments or retain an approval hash for an omitted file", () => {
	const remote = { id: project.id, name: "remote", locator: { kind: "ssh", hostId: "host", remotePath: "/remote" } };
	const request = { ...input, scope: "project", projectId: project.id, project: remote };
	assert.equal(buildMcpSkillProposal({ ...request, references: [reference] }).code, "remote-references-unsupported");
	assert.equal(buildMcpSkillProposal(request).value.remoteHostId, "host");
	assert.throws(() => buildReadyProposalFromStages({ remoteHostId: "host", stage1: { decision: "create", scope: "project" }, stage2: { ...input, pitfalls: [], verification: [], references: [reference] } }), { message: "remote-references-unsupported" });
});

test("validateModelProposal checks pending evidence, structured fields, rendered drafts and references before persistence", () => {
	const proposal = buildMcpSkillProposal({ ...input, references: [reference] }).value;
	const brief = { ...proposal, draft: undefined };
	assert.doesNotThrow(() => validateModelProposal(proposal));
	assert.doesNotThrow(() => validateModelProposal(brief));
	for (const patch of [{ reason: header }, { description: header }, { evidenceQuotes: [{ quote: header }] }]) {
		assert.throws(() => validateModelProposal({ ...brief, ...patch }), { message: "content-secret" });
	}
	for (const patch of [{ markdown: header }, { procedure: [header] }, { baseContent: header }, { references: [{ ...reference, content: header }] }]) {
		assert.throws(() => validateModelProposal({ ...proposal, draft: { ...proposal.draft, ...patch } }), { message: "content-secret" });
	}
	assert.throws(() => validateModelProposal({ ...proposal, draft: { ...proposal.draft, references: [reference, reference] } }), { message: "reference-invalid" });
});

test("buildMcpSkillProposal checks fields before slug normalization or YAML escaping can obscure a sensitive value", () => {
	for (const patch of [{ name: header }, { description: 'password="abcdefghijklmnop"', reason: "Needed for releases" }]) {
		const result = buildMcpSkillProposal({ ...input, ...patch });
		assert.deepEqual({ ...result }, { ok: false, code: "content-secret" });
	}
});
