import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const caps = loadTsCommonJs("src/renderer/src/utils/skillSedimentCapabilities.ts");

test("supportsSkillSediment enforces the 8-row backend x location matrix", () => {
	const localProject = { kind: "project", locator: undefined };
	const chatProject = { kind: "chat", locator: undefined };
	const remoteProject = { kind: "project", locator: { kind: "ssh", hostId: "h1", remotePath: "/repo" } };

	assert.equal(caps.supportsSkillSediment({ backend: "pi" }, localProject), true);
	assert.equal(caps.supportsSkillSediment({ backend: undefined }, localProject), true);
	assert.equal(caps.supportsSkillSediment({ backend: "dsh" }, localProject), true);
	assert.equal(caps.supportsSkillSediment({ backend: "acp" }, localProject), true);
	assert.equal(caps.supportsSkillSediment({ backend: "pi" }, chatProject), true);
	assert.equal(caps.supportsSkillSediment({ backend: "imagegen" }, localProject), false);
	assert.equal(caps.supportsSkillSediment({ backend: "videogen" }, localProject), false);
	assert.equal(caps.supportsSkillSediment({ backend: "pi", noSession: true }, localProject), false);
	assert.equal(caps.supportsSkillSediment({ backend: "pi", locator: { kind: "ssh", hostId: "h1" } }, localProject), true);
	assert.equal(caps.supportsSkillSediment({ backend: "pi" }, remoteProject), true);
	assert.equal(caps.supportsSkillSediment({ backend: "dsh" }, remoteProject), false);
	assert.equal(caps.supportsSkillSediment({ backend: "acp" }, remoteProject), false);
	assert.equal(caps.supportsSkillSediment(null, localProject), false);
});

test("availableSkillTargetKinds excludes project targets for chat/missing project, allows remote SSH projects, and never includes pideck-global", () => {
	const local = [...caps.availableSkillTargetKinds({ kind: "project" })];
	assert.deepEqual(local, ["project-agents", "project-pi", "global-agents", "global-pi"]);
	const chat = [...caps.availableSkillTargetKinds({ kind: "chat" })];
	assert.deepEqual(chat, ["global-agents", "global-pi"]);
	const none = [...caps.availableSkillTargetKinds(null)];
	assert.deepEqual(none, ["global-agents", "global-pi"]);
	const remote = [...caps.availableSkillTargetKinds({ kind: "project", locator: { kind: "ssh", hostId: "h1", remotePath: "/x" } })];
	assert.deepEqual(remote, ["project-agents", "project-pi", "global-agents", "global-pi"]);
	assert.ok(!local.includes("pideck-global"));
});

test("resolveSkillSedimentErrorKey, formatSkillSedimentError, and measureSkillBody", () => {
	assert.equal(caps.resolveSkillSedimentErrorKey("no-model"), "skillSediment.error.noModel");
	assert.equal(caps.resolveSkillSedimentErrorKey("content-secret"), "skillSediment.error.contentSecret");
	assert.equal(caps.resolveSkillSedimentErrorKey("unknown-xyz"), "skillSediment.error.generic");

	const formatted = caps.formatSkillSedimentError("not-worthy", (k) => `[${k}]`, "Too trivial");
	assert.equal(formatted, "[skillSediment.error.notWorthy] Too trivial");

	const size = caps.measureSkillBody("---\nname: test\ndescription: d\n---\n\nline1\r\nline2\n");
	assert.equal(size.lines, 2);
	assert.equal(size.bytes, Buffer.byteLength("line1\nline2", "utf8"));
	assert.equal(caps.resolveSkillSedimentErrorKey("reference-too-large"), "skillSediment.error.referenceTooLarge");
	assert.equal(caps.resolveSkillSedimentErrorKey("invalid-reference-name"), "skillSediment.error.invalidReferenceName");
	assert.equal(caps.resolveSkillSedimentErrorKey("already-archived"), "skillSediment.error.alreadyArchived");
	assert.equal(caps.resolveSkillSedimentErrorKey("memory-insufficient"), "skillSediment.error.memoryInsufficient");
	assert.equal(caps.resolveSkillSedimentErrorKey("remote-references-unsupported"), "skillSediment.error.remoteReferencesUnsupported");
});

test("computeClientApprovalHash matches main computeApprovalHash byte-for-byte", async () => {
	const rules = loadTsCommonJs("src/main/skillSediment/sedimentRules.ts");
	const md = "---\nname: s\ndescription: d\n---\n\nbody\r\n";
	assert.equal(await caps.computeClientApprovalHash(md), rules.computeApprovalHash(md));
	assert.equal(await caps.computeClientApprovalHash(md, []), rules.computeApprovalHash(md, []));
	const refs = [
		{ filename: "z.txt", content: "last\r\n" },
		{ filename: "a.md", content: "first\n" },
	];
	assert.equal(await caps.computeClientApprovalHash(md, refs), rules.computeApprovalHash(md, refs));
});

test("availableSkillTargetKinds never redirects a missing project proposal to a global root", () => {
	const project = { scope: "project", suggestedTargetKind: "project-pi" };
	for (const missing of [null, undefined, { kind: "chat" }, { kind: "project", missing: true }]) {
		assert.deepEqual([...caps.availableSkillTargetKinds(missing, project)], []);
		assert.deepEqual([...caps.availableSkillTargetKinds(missing, { scope: "global", suggestedTargetKind: "global-pi" })], ["global-agents", "global-pi"]);
	}
	assert.deepEqual([...caps.availableSkillTargetKinds({ kind: "project" }, project)], ["project-agents", "project-pi", "global-agents", "global-pi"]);
});

test("syncSkillDraftName follows the template heading through clearing and retyping, preserving all other text", () => {
	const template = (name) => `---\nname: ${name}\ndescription: release-check\n---\n\n# ${name}\n\nMore notes\n\n# release-check\n`;
	const cleared = caps.syncSkillDraftName(template("release-check").replaceAll("\n", "\r\n"), "release-check", "");
	assert.equal(cleared, template(""));
	assert.equal(caps.syncSkillDraftName(cleared, "", "renamed-workflow"), template("renamed-workflow"));
});

test("syncSkillDraftName preserves custom headings, extra metadata and non-template bodies", () => {
	for (const body of ["# release-check notes", "# Other", "# release-check ", "## release-check", "Intro\n\n# release-check", "No title"]) {
		const draft = `---\nname: release-check\ncustom: release-check\n---\n\n${body}\n`;
		assert.equal(caps.syncSkillDraftName(draft, "release-check", "renamed"), draft.replace("name: release-check", "name: renamed"));
	}
	assert.equal(caps.syncSkillDraftName("# release-check", "release-check", "renamed"), "# release-check");
});

test("sediment errors distinguish source, managed identity, reference and registration failures", () => {
	for (const [code, key] of Object.entries({ "source-changed": "sourceChanged", "managed-skill-changed": "managedSkillChanged", "reference-invalid": "referenceInvalid", "remote-registration-failed": "remoteRegistrationFailed", "write-recovery-required": "writeRecoveryRequired" })) {
		assert.equal(caps.resolveSkillSedimentErrorKey(code), `skillSediment.error.${key}`);
	}
});
