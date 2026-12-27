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
	assert.equal(caps.supportsSkillSediment({ backend: "pi", locator: { kind: "ssh", hostId: "h1" } }, localProject), false);
	assert.equal(caps.supportsSkillSediment({ backend: "pi" }, remoteProject), false);
	assert.equal(caps.supportsSkillSediment(null, localProject), false);
});

test("availableSkillTargetKinds excludes project targets for chat/remote/missing project and never includes pideck-global", () => {
	const local = [...caps.availableSkillTargetKinds({ kind: "project" })];
	assert.deepEqual(local, ["project-agents", "project-pi", "global-agents", "global-pi"]);
	const chat = [...caps.availableSkillTargetKinds({ kind: "chat" })];
	assert.deepEqual(chat, ["global-agents", "global-pi"]);
	const none = [...caps.availableSkillTargetKinds(null)];
	assert.deepEqual(none, ["global-agents", "global-pi"]);
	const remote = [...caps.availableSkillTargetKinds({ kind: "project", locator: { kind: "ssh", hostId: "h1", remotePath: "/x" } })];
	assert.deepEqual(remote, ["global-agents", "global-pi"]);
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
});
