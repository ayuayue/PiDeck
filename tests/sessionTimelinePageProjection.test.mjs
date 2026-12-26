import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { parseIndexTableEntry } = loadTsCommonJs("src/main/pi/sessionReader/sessionEntryParsing.ts");
const { indexToolFieldsOf, readTimelinePageMessageSource } = loadTsCommonJs("src/main/pi/sessionReader/sessionTimelinePageProjection.ts");

const source = (id, role, extra) => ({ id, role, parentId: null, type: "message", offset: 123, byteLength: 42, hasMessage: true, ...extra });
const success = { role: "toolResult", toolName: "read", toolCallId: "call-1", isError: false, content: [{ type: "text", text: "file contents" }] };

test("a cached indexed entry identifies plain text without caching any result payload", () => {
	const fields = indexToolFieldsOf(success);
	assert.deepEqual(structuredClone(fields), { toolName: "read", plainToolCallId: "call-1" });
	assert.equal(parseIndexTableEntry(source("first", "toolResult", fields))?.plainToolCallId, "call-1");
	assert.equal(parseIndexTableEntry(source("first", "assistant", fields))?.plainToolCallId, undefined);
	for (const custom of [{ isError: true }, { details: { image: true } }, { images: [{ data: "sample" }] }, { content: [{ type: "image" }] }]) {
		assert.equal(indexToolFieldsOf({ ...success, ...custom }).plainToolCallId, undefined);
	}
});

test("only eligible tool ranges are omitted, with source order unchanged", async () => {
	const entries = [source("u", "user"), source("t1", "toolResult", indexToolFieldsOf(success)), source("t2", "toolResult", { toolName: "read" }), source("a", "assistant")];
	const reads = [];
	const sourcePage = await readTimelinePageMessageSource(
		entries,
		async (selection) => {
			reads.push(Array.from(selection, ({ id }) => id));
			return selection.map(({ id }) => ({ id }));
		},
		() => true,
	);
	assert.deepEqual(reads, [["u", "t2", "a"]]);
	assert.deepEqual(Array.from(sourcePage.deferredEntryIds), ["t1"]);
	assert.deepEqual(
		Array.from(sourcePage.messages, (message) => message.id ?? message.toolCallId),
		["u", "call-1", "t2", "a"],
	);
	assert.deepEqual(structuredClone(sourcePage.messages[1].content), []);
});

test("a short range response does not shift bodies onto the wrong source id", async () => {
	const entries = [source("u", "user"), source("t1", "toolResult", indexToolFieldsOf(success))];
	const reads = [];
	const sourcePage = await readTimelinePageMessageSource(
		entries,
		async (selection) => {
			reads.push(Array.from(selection, ({ id }) => id));
			return selection.length === 1 ? [] : selection.map(({ id }) => ({ id }));
		},
		() => true,
	);
	assert.deepEqual(reads, [["u"], ["u", "t1"]]);
	assert.equal(sourcePage.deferredEntryIds.size, 0);
	assert.deepEqual(
		Array.from(sourcePage.messages, ({ id }) => id),
		["u", "t1"],
	);
});

test("the opt-in disk pager skips a completed plain tool range and keeps rich and legacy results", async () => {
	const { SessionHistoryReader } = loadTsCommonJs("src/main/pi/SessionHistoryReader.ts");
	const { AgentMessageProjector } = loadTsCommonJs("src/main/pi/AgentMessageProjector.ts");
	const translate = (key) => key;
	const projector = new AgentMessageProjector({ translate, isAskAborted: () => false });
	const reader = new SessionHistoryReader({ toHostPath: (value) => value, convertMessages: (id, rows, entryIds) => projector.convert(id, rows, entryIds), trimMessages: (rows) => rows, translate });
	const paths = [];
	const readRanges = reader.paging.host.readSessionMessages;
	reader.paging.host.readSessionMessages = (path, entries) => {
		paths.push(Array.from(entries, ({ id }) => id));
		return readRanges(path, entries);
	};
	const dir = await mkdtemp(join(tmpdir(), "pideck-timeline-source-"));
	try {
		const path = join(dir, "session.jsonl");
		const text = (value) => [{ type: "text", text: value }];
		const call = (id) => ({ type: "toolCall", id, name: "read", arguments: { path: id } });
		const messages = [
			{ role: "user", content: text("test request") },
			{ role: "assistant", content: [{ type: "thinking", thinking: "hidden reason" }, call("call-1"), call("call-2")], stopReason: "toolUse" },
			success,
			{ ...success, toolCallId: "call-2", details: { type: "example" } },
			{ role: "assistant", content: text("test response"), stopReason: "stop" },
		];
		const records = messages.map((message, i) => ({ type: "message", id: "m" + i, parentId: i > 0 ? "m" + (i - 1) : null, message }));
		await writeFile(path, [{ type: "session", id: "test-session" }, ...records].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
		const lean = await reader.readSessionDisplayTurnPage(path, "agent", undefined, 3, undefined, { deferPlainToolBodies: true });
		assert.deepEqual(paths, [["m0", "m1", "m3", "m4"]]);
		assert.deepEqual(
			Array.from(
				lean.messages.filter((msg) => msg.meta?.timelineBodyDeferred),
				(msg) => msg.meta.entryId,
			),
			["m2"],
		);
		paths.length = 0;
		const normal = await reader.readSessionDisplayTurnPage(path, "agent", undefined, 3);
		assert.deepEqual(paths[0], ["m0", "m1", "m2", "m3", "m4"]);
		assert.deepEqual(
			Array.from(lean.messages, (msg) => msg.id),
			Array.from(normal.messages, (msg) => msg.id),
		);
		assert.equal(
			normal.messages.some((msg) => msg.meta?.timelineBodyDeferred),
			false,
		);
		paths.length = 0;
		const mode = { deferPlainToolBodies: true, deferAssistantBodies: true };
		const mixed = await reader.readSessionDisplayTurnPage(path, "agent", undefined, 3, undefined, mode);
		assert.deepEqual(paths, [["m0", "m1", "m3", "m4"]]);
		assert.equal(
			mixed.messages.some(({ meta }) => meta?.timelineDeferredThinking || meta?.timelineDeferredText),
			false,
		);

		const compactPath = join(dir, "compact.jsonl");
		const supported = records.map((entry) => (entry.id === "m3" ? { ...entry, message: { ...success, toolCallId: "call-2" } } : entry));
		await writeFile(compactPath, [{ type: "session", id: "compact-session" }, ...supported].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
		paths.length = 0;
		const compact = await reader.readSessionDisplayTurnPage(compactPath, "agent", undefined, 3, undefined, mode);
		assert.deepEqual(paths, [["m0"]]);
		assert.deepEqual(
			Array.from(compact.messages, ({ id }) => id),
			Array.from(normal.messages, ({ id }) => id),
		);
		const thinking = compact.messages.find(({ meta }) => meta?.entryId === "m1");
		const answer = compact.messages.find(({ meta }) => meta?.entryId === "m4");
		assert.equal(thinking?.meta?.timelineDeferredThinking, true);
		assert.equal(answer?.meta?.timelineDeferredText, true);
		assert.equal(thinking?.thinking, undefined);
		assert.equal(answer?.text, "");

		const { projectStoredHistory } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts");
		const { groupToolMessages } = loadTsCommonJs("src/renderer/src/components/app/appUtils/groupMessages.ts");
		const projection = projectStoredHistory(groupToolMessages(compact.messages), true);
		const bodies = Array.from(projection.material.values()).filter((row) => row.kind === "answer" && row.body);
		assert.deepEqual(JSON.parse(JSON.stringify(bodies.map(({ body }) => body))), [[{ kind: "indexed", entryId: "m1", part: "thinking" }], [{ kind: "indexed", entryId: "m4", part: "text" }]]);
	} finally {
		await rm(dir, { force: true, recursive: true });
	}
});

test("assistant body reads use just the mounted entry from the active index", async () => {
	const { SessionTimelineNodeReader } = loadTsCommonJs("src/main/pi/sessionReader/sessionTimelineNodeReads.ts");
	const entry = source("assistant-entry", "assistant");
	const dropped = source("other-branch", "assistant");
	const reads = [];
	let index = { activeMessageEntries: [entry], activeMessagePositionById: new Map([[entry.id, 0]]) };
	const reader = new SessionTimelineNodeReader({
		getSessionDisplayIndex: async () => index,
		readSessionFactLines: async (_path, entries) => {
			reads.push(...entries.map((node) => node.id));
			const content = [
				{ type: "thinking", thinking: "reason" },
				{ type: "text", text: "answer" },
			];
			return [JSON.stringify({ id: entry.id, message: { role: "assistant", content } })];
		},
	});
	const read = (id, part) => reader.readTimelineAssistantBody("/test-session", id, part);
	assert.deepEqual(structuredClone(await read(entry.id, "thinking")), { status: "ok", value: { text: "reason" } });
	assert.deepEqual(structuredClone(await read(entry.id, "text")), { status: "ok", value: { text: "answer" } });
	assert.equal((await read(dropped.id, "text")).status, "not-found");
	assert.deepEqual(reads, [entry.id, entry.id]);
	const request = read(entry.id, "text");
	await Promise.resolve();
	index = { activeMessageEntries: [dropped], activeMessagePositionById: new Map([[dropped.id, 0]]) };
	assert.equal((await request).status, "stale");
});

test("a stream can start after a tool placeholder: only its active run subscribes outside the folded group", () => {
	const { groupToolMessages } = loadTsCommonJs("src/renderer/src/components/app/appUtils/groupMessages.ts");
	const { createHistoryProjector } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts");
	const items = groupToolMessages(
		[
			{ id: "q", role: "user", text: "question" },
			{ id: "a", role: "assistant", text: "", stopReason: "pending" },
			{ id: "t", role: "tool", toolName: "read", toolCallId: "t", text: "result" },
		],
		{ agentBusy: true },
	);
	const run = items.at(-1);
	assert.equal(run.kind, "agent-run");
	const project = createHistoryProjector();
	const live = project(items, true, run.id, true);
	const roots = live.tree.children(null).map((slot) => live.material.get(slot.id).kind);
	assert.deepEqual(Array.from(roots).slice(-2), ["execution", "live-answer"]);
	const toolsOnly = project(items, true, run.id, false);
	const process = toolsOnly.tree.children(null).find((slot) => toolsOnly.material.get(slot.id).kind === "execution");
	assert.ok(process);
	assert.deepEqual(
		Array.from(toolsOnly.tree.children(process.id), (slot) => toolsOnly.material.get(slot.id).kind),
		["runtime-group"],
		"空骨架不应占用正文预估高度",
	);
	assert.equal(toolsOnly.byEntry.get("a"), process.id);
	const countLive = (view, parent = null) => view.tree.children(parent).reduce((sum, slot) => sum + Number(view.material.get(slot.id).kind === "live-answer") + countLive(view, slot.id), 0);
	assert.equal(countLive(live), 1);
	for (const inactive of [project(items, true, run.id, false), project(items, true, undefined, true)]) assert.equal(countLive(inactive), 0);
});
