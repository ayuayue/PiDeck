import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { SessionHistoryReader } = loadTsCommonJs("src/main/pi/SessionHistoryReader.ts");

const message = (id, parentId, value) => ({ type: "message", id, parentId, message: value });
const tool = (id, parentId) =>
	message(id, parentId, {
		role: "toolResult",
		toolName: "read",
		toolCallId: "call-" + id,
		content: [{ type: "text", text: "body of " + id }],
	});
const jsonl = (entries) => entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";

test("expanded tool group pages share IDs without reading any tool body until explicitly requested", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-node-window-"));
	try {
		const path = join(directory, "history.jsonl");
		const entries = [
			{ id: "session", type: "session" },
			message("user", "session", { role: "user", content: "question" }),
			message("reply", "user", { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "call-0" }] }),
			...Array.from({ length: 150 }, (_, i) => tool("tool-" + i, i === 0 ? "reply" : "tool-" + (i - 1))),
		];
		await writeFile(path, jsonl(entries));
		const reader = new SessionHistoryReader({
			toHostPath: (hostPath) => hostPath,
			convertMessages() {
				assert.fail("node reads must not call whole-page projection");
			},
			trimMessages: (rows) => rows,
			translate: () => "",
		});
		const read = reader.readSessionFactLines.bind(reader);
		const payloadReads = [];
		reader.readSessionFactLines = (source, input) => {
			payloadReads.push(...input.map((entry) => entry.id));
			return read(source, input);
		};

		const [head] = await reader.timelineNodes.readTimelineProcessGroups(path, "reply");
		assert.equal(head.groupId, "reply");
		assert.equal(head.childCount, 150);
		assert.equal(Object.hasOwn(head, "tools"), false);
		const newer = await reader.timelineNodes.readTimelineProcessChildren(path, head, 126, 22);
		const older = await reader.timelineNodes.readTimelineProcessChildren(path, head, newer.value.before, 22);
		assert.equal(older.value.after, newer.value.start);
		assert.equal(newer.value.after, 148);
		assert.deepEqual(structuredClone(newer.value.slots[0]), { entryId: "tool-126", order: 128 });
		assert.equal(older.value.slots.at(-1).order + 1, newer.value.slots[0].order);
		const all = await reader.timelineNodes.readTimelineProcessChildren(path, head, 0, 10_000);
		assert.equal(all.value.slots.length, 128);
		assert.equal(all.value.after, 128);

		const target = { ...head, entryId: "tool-126" };
		const title = await reader.timelineNodes.readTimelineToolHeader(path, target);
		assert.deepEqual(structuredClone(title.value), { entryId: "tool-126", order: 128, toolName: "read" });
		assert.deepEqual(payloadReads, []);
		const forged = await reader.timelineNodes.readTimelineToolBody(path, { ...target, groupId: "not-the-parent" });
		assert.equal(forged.status, "not-found");
		assert.deepEqual(payloadReads, []);
		const body = await reader.timelineNodes.readTimelineToolBody(path, target);
		assert.deepEqual(structuredClone(body), { status: "ok", value: { text: "body of tool-126" } });
		assert.deepEqual(payloadReads, ["tool-126"]);

		await appendFile(path, jsonl([tool("tool-150", "tool-149")]));
		assert.equal((await reader.timelineNodes.readTimelineProcessChildren(path, head, 0, 1)).status, "stale");
		assert.equal((await reader.timelineNodes.readTimelineToolBody(path, target)).status, "stale");
		assert.deepEqual(payloadReads, ["tool-126"]);
		const [updated] = await reader.timelineNodes.readTimelineProcessGroups(path, "reply");
		assert.equal(updated.groupId, head.groupId);
		assert.equal(updated.childCount, 151);
		const repeated = await reader.timelineNodes.readTimelineToolHeader(path, { ...target, revision: updated.revision });
		assert.deepEqual(structuredClone(repeated.value), structuredClone(title.value));
		await appendFile(path, jsonl([message("finished", "tool-150", { role: "assistant", stopReason: "stop", content: "done" })]));
		const [completed] = await reader.timelineNodes.readTimelineProcessGroups(path, "reply");
		await appendFile(path, jsonl([message("q2", "finished", { role: "user", content: "new live question" }), tool("new-tool", "q2")]));
		assert.equal((await reader.timelineNodes.readTimelineProcessChildren(path, completed, 0, 1)).status, "ok");
		assert.equal((await reader.timelineNodes.readTimelineToolBody(path, { ...target, revision: completed.revision })).status, "ok");
		await writeFile(path, jsonl(entries));
		assert.equal((await reader.timelineNodes.readTimelineProcessChildren(path, completed, 0, 1)).status, "stale");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

for (const type of ["compaction", "context_edit"]) {
	test("an existing " + type + " does not invalidate a settled tool on a plain append, but a new one does", async (t) => {
		const directory = await mkdtemp(join(tmpdir(), "pideck-node-revision-"));
		t.after(() => rm(directory, { recursive: true, force: true }));
		const path = join(directory, "history.jsonl");
		const marker = (id, parentId) => (type === "compaction" ? { type, id, parentId, summary: id, firstKeptEntryId: "old" } : { type, id, parentId, targetId: "old", replacement: { role: "user", content: id } });
		await writeFile(
			path,
			jsonl([
				{ id: "session", type: "session" },
				message("old", "session", { role: "user", content: "earlier" }),
				marker("before", "old"),
				message("q", "before", { role: "user", content: "q" }),
				message("reply", "q", { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "call-result" }] }),
				tool("result", "reply"),
				message("end", "result", { role: "assistant", stopReason: "stop", content: "done" }),
			]),
		);
		const reader = new SessionHistoryReader({ toHostPath: (p) => p, trimMessages: (rows) => rows, convertMessages: () => [], translate: () => "" });
		const nodes = reader.timelineNodes;
		const [head] = await nodes.readTimelineProcessGroups(path, "reply");
		const target = { ...head, entryId: "result" };
		const read = reader.readSessionFactLines.bind(reader);
		reader.readSessionFactLines = async (...args) => {
			const lines = await read(...args);
			await appendFile(path, jsonl([message("q2", "end", { role: "user", content: "live" })]));
			return lines;
		};
		const body = await nodes.readTimelineToolBody(path, target);
		reader.readSessionFactLines = read;
		assert.equal(body.status, "ok");
		assert.equal(body.value.text, "body of result");
		assert.equal((await nodes.readTimelineToolHeader(path, target)).status, "ok");
		assert.equal((await nodes.readTimelineProcessChildren(path, head, 0, 1)).status, "ok");
		await appendFile(path, jsonl([marker("after", "q2")]));
		assert.equal((await nodes.readTimelineToolHeader(path, target)).status, "stale");
		assert.equal((await nodes.readTimelineToolBody(path, target)).status, "stale");
	});
}
