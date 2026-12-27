import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { matchesRemoteSkill, buildTranscriptFromChatMessages, listRemoteExistingSkills, remoteSkillCanonicalPath, writeRemoteSedimentSkill } = loadTsCommonJs("src/main/skillSediment/remoteSkillSediment.ts");
const { computeApprovalHash, computeSha256 } = loadTsCommonJs("src/main/skillSediment/sedimentRules.ts");
const { REMOTE_RESOURCE_CODES } = loadTsCommonJs("src/shared/types/remotePiManagement.ts");

function makeMd(name = "remote-check", desc = "Remote skill.") {
	return `---\nname: ${name}\ndescription: ${desc}\n---\n\n# ${name}\n\n## Procedure\n\n1. Run check.\n`;
}

test("empty visible response does not fall back to the unfiltered remote message", () => {
	const snap = buildTranscriptFromChatMessages([
		{ id: "u", role: "user", text: "prompt" },
		{ id: "a", role: "assistant", textWithoutThinking: "", text: "private notes", stopReason: "stop" },
	]);
	assert.equal(snap.lastRole, undefined);
	assert.equal(snap.messages.length, 1);
});

test("an SSH brief keeps the original ending if the history window moves", () => {
	const messages = Array.from({ length: 2001 }, (_, i) => ({ id: String(i), role: "assistant", text: "row" + i }));
	const before = buildTranscriptFromChatMessages(messages.slice(0, -1));
	const after = buildTranscriptFromChatMessages(messages, "1999");
	assert.deepEqual(after.messages, before.messages);
});

test("buildTranscriptFromChatMessages converts history messages and extracts tool calls", () => {
	const snap = buildTranscriptFromChatMessages([
		{ id: "1", role: "system", content: "ignored" },
		{ id: "2", role: "user", content: [{ type: "text", text: "Deploy service" }] },
		{
			id: "3",
			role: "assistant",
			stopReason: "stop",
			content: [
				{ type: "text", text: "Done" },
				{ type: "toolCall", name: "bash" },
			],
			toolCalls: [{ name: "read" }],
		},
	]);
	assert.equal(snap.messages.length, 2);
	assert.equal(snap.totalToolCalls, 2);
	assert.equal(snap.distinctToolNames, 2);
	assert.equal(snap.lastRole, "assistant");
	assert.equal(snap.lastAssistantStopReason, "stop");
});

test("listRemoteExistingSkills tolerates one failing scope and marks managed entries", async () => {
	const md = makeMd("managed-r");
	const canonical = remoteSkillCanonicalPath("host-1", "project-agents", "managed-r");
	const res = await listRemoteExistingSkills({
		hostId: "host-1",
		projectId: "p-1",
		registry: [{ id: "m1", name: "managed-r", path: canonical, hostId: "host-1", scope: "project", projectId: "p-1", targetKind: "project-agents", contentHash: computeSha256(md), createdAt: 1, updatedAt: 1 }],
		backend: {
			execute: async (_hostId, input) => {
				if (input.scope === "global") throw new Error(REMOTE_RESOURCE_CODES.unavailable);
				return { files: [{ root: "agents-skills", path: "managed-r/SKILL.md", content: md, version: "v1" }] };
			},
		},
	});
	assert.equal(res.length, 1);
	assert.equal(res[0].name, "managed-r");
	assert.equal(res[0].managed, true);
	assert.equal(res[0].version, "v1");
});

test("legacy SSH project entries with missing project identity are protected, global entries share only on the same host", () => {
	const path = remoteSkillCanonicalPath("H", "project-pi", "check");
	assert.equal(matchesRemoteSkill({ path, hostId: "H", scope: "project" }, "H", "P", "project", path), false);
	const global = remoteSkillCanonicalPath("H", "global-pi", "check");
	const entry = { path: global, hostId: "H", scope: "global" };
	assert.equal(matchesRemoteSkill(entry, "H", "A", "global", global), true);
	assert.equal(matchesRemoteSkill(entry, "H", "B", "global", global), true);
	assert.equal(matchesRemoteSkill(entry, "other", "B", "global", global), false);
});

test("writeRemoteSedimentSkill enforces hash, rejects references, protects unmanaged, and maps conflicts", async () => {
	const md = makeMd("remote-check");
	const calls = [];
	const backend = {
		execute: async (_hostId, input) => {
			calls.push(input);
			if (input.action === "create") return { root: "agents-skills", path: "remote-check/SKILL.md", content: md, version: "v1" };
			if (input.action === "read") return { root: "agents-skills", path: "remote-check/SKILL.md", content: md, version: "v1" };
			if (input.action === "write") throw new Error(REMOTE_RESOURCE_CODES.conflict);
			return { applied: true };
		},
	};

	const refsBlocked = await writeRemoteSedimentSkill({
		backend,
		hostId: "host-1",
		projectId: "p-1",
		action: "create",
		targetKind: "project-agents",
		name: "remote-check",
		markdown: md,
		references: [{ filename: "a.md", content: "hi" }],
		approvalHash: computeApprovalHash(md, [{ filename: "a.md", content: "hi" }]),
		registry: [],
	});
	assert.equal(refsBlocked.ok, false);
	assert.equal(refsBlocked.code, "remote-references-unsupported");

	const created = await writeRemoteSedimentSkill({
		backend,
		hostId: "host-1",
		projectId: "p-1",
		action: "create",
		targetKind: "project-agents",
		name: "remote-check",
		markdown: md,
		approvalHash: computeSha256(md),
		registry: [],
	});
	assert.equal(created.ok, true);
	assert.equal(created.path, "ssh://host-1/project/agents-skills/remote-check/SKILL.md");

	const unmanaged = await writeRemoteSedimentSkill({
		backend,
		hostId: "host-1",
		projectId: "p-1",
		action: "update",
		targetKind: "project-agents",
		name: "remote-check",
		markdown: md,
		approvalHash: computeSha256(md),
		registry: [],
	});
	assert.equal(unmanaged.ok, false);
	assert.equal(unmanaged.code, "unmanaged-skill-protected");

	const canonical = remoteSkillCanonicalPath("host-1", "project-agents", "remote-check");
	const conflict = await writeRemoteSedimentSkill({
		backend,
		hostId: "host-1",
		projectId: "p-1",
		action: "update",
		targetKind: "project-agents",
		name: "remote-check",
		markdown: md,
		approvalHash: computeSha256(md),
		expectedBaseHash: computeSha256(md),
		registry: [{ id: "m1", name: "remote-check", path: canonical, hostId: "host-1", scope: "project", projectId: "p-1", targetKind: "project-agents", contentHash: computeSha256(md), createdAt: 1, updatedAt: 1 }],
	});
	assert.equal(conflict.ok, false);
	assert.equal(conflict.code, "base-content-changed");
	assert.ok(calls.some((c) => c.action === "write" && c.expectedVersion === "v1"));
});
