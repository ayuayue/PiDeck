import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { groupToolMessages } = loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts");
const { createHistoryProjector } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts");

function message(id, role, text, extra = {}) {
	return { id, role, text, timestamp: 1, ...extra, meta: { entryId: "entry-" + id, ...extra.meta } };
}

test("plain replies, image replies and extension/tool events project into the same visible row tree", () => {
	const facts = groupToolMessages([
		message("u1", "user", "Open a file"),
		message("a1", "assistant", "Reading", { stopReason: "toolUse" }),
		message("tool", "tool", "OK", { meta: { toolName: "read", status: "done" } }),
		message("ext", "system", "Hook notice", { meta: { type: "customEntry", customType: "acp-nudge", data: { note: "x" } } }),
		message("a2", "assistant", "", { stopReason: "stop", images: [{ type: "image", data: "AA==", mimeType: "image/png" }] }),
		message("u2", "user", "Plain follow-up"),
		message("a3", "assistant", "Done", { stopReason: "stop" })
	]);
	const result = createHistoryProjector()(facts, true);
	const row = (id) => result.material.get(result.byEntry.get("entry-" + id));
	assert.equal(row("u1")?.kind, "message");
	assert.equal(row("tool")?.kind, "runtime-tool");
	assert.equal(row("ext")?.kind, "extension");
	assert.equal(row("a2")?.kind, "answer");
	assert.equal(row("a2")?.outcome?.run.items.at(-1).message.images.length, 1);
	assert.equal(row("a3")?.kind, "answer");
	const summaries = Array.from(result.material.values()).filter((value) => value.kind === "execution");
	assert.equal(summaries.length, 1);
	assert.equal(summaries[0].runId, row("a2").outcome.run.id);
	assert.equal(result.tree.parentOf(result.byEntry.get("entry-a3")), null);
});

test("an empty source projects no rows and a streaming reply uses the same outcome renderer model", () => {
	const project = createHistoryProjector();
	assert.equal(project([], true).material.size, 0);
	const facts = groupToolMessages([
		message("u", "user", "Ask"),
		message("a", "assistant", "", { stopReason: "pending" })
	]);
	const run = facts.find((item) => item.kind === "agent-run");
	assert.ok(run);
	const result = project(facts, true, run.id, true);
	const row = result.material.get(result.byEntry.get("entry-a"));
	assert.equal(row?.kind, "live-answer");
	assert.equal(row?.run, run);
});
