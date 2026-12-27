import assert from "node:assert/strict";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { readPiSessionTranscript, SEDIMENT_MAX_SESSION_FILE_BYTES } = loadTsCommonJs("src/main/skillSediment/sessionTranscriptReader.ts");
const large = "x".repeat(525000);
const msg = (id, parentId, role, content, stopReason) => ({ type: "message", id, parentId, message: { role, content, stopReason } });
const text = (value) => ({ type: "text", text: value });
const tool = (name) => ({ type: "toolCall", name });
const edit = (id, parentId, targetId, replacement) => ({ type: "context_edit", id, parentId, targetId, replacement });

function session(t, rows) {
	const dir = mkdtempSync(join(tmpdir(), "sediment-projection-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "test.jsonl");
	writeFileSync(file, rows.map((row) => (typeof row === "string" ? row : JSON.stringify(row))).join("\r\n"));
	return file;
}

test("readPiSessionTranscript keeps oversized edits and ignores malformed rows without leaking replaced text", (t) => {
	const rows = [msg("u", null, "user", "obsolete"), msg("a", "u", "assistant", "done", "stop"), edit("e", "a", "u", { content: [{ type: "image", data: large }, text('修订后的 "内容"')] }), JSON.stringify({ ...edit("bad", "a", "u", null), padding: large }).slice(0, -1)];
	const snap = readPiSessionTranscript(session(t, rows));
	assert.deepEqual(
		Array.from(snap.messages, (m) => [m.messageId, m.content]),
		[
			["u", '修订后的 "内容"'],
			["a", "done"],
		],
	);
	const deleted = readPiSessionTranscript(session(t, [...rows, { padding: large, ...edit("delete", "e", "u", null) }]));
	assert.deepEqual(
		Array.from(deleted.messages, (m) => m.content),
		["done"],
	);
});

test("readPiSessionTranscript keeps replacement text after leading whitespace and across UTF-8 chunks", (t) => {
	const replacement = edit("edit", "u", "u", { content: "" });
	const prefix = JSON.stringify(replacement).split('"content":"')[0] + '"content":"';
	replacement.replacement.content = " ".repeat(1024 * 1024 - prefix.length - 1) + "完成";
	const snap = readPiSessionTranscript(session(t, [msg("u", null, "user", "old"), replacement]));
	assert.equal(snap.messages[0]?.content, "完成");
});

test("readPiSessionTranscript preserves the parent chain and active leaf across large tool results and messages", (t) => {
	const file = session(t, [
		msg("u", null, "user", "start"),
		msg("a", "u", "assistant", [tool("read"), tool("edit")], "toolUse"),
		msg("result", "a", "toolResult", large),
		msg("sibling", "u", "assistant", [text("abandoned"), tool("other")]),
		msg("leaf", "result", "assistant", [text("完成" + large), { ...tool("read"), arguments: { data: large } }], "stop"),
	]);
	const snap = readPiSessionTranscript(file);
	assert.deepEqual(
		Array.from(snap.messages, (m) => m.messageId),
		["u", "a", "leaf"],
	);
	assert.equal(snap.messages.at(-1).content, `完成${"x".repeat(7998)}…`);
	assert.equal(snap.totalToolCalls, 3);
	assert.equal(snap.cumulativeToolCalls, 3);
	assert.equal(snap.distinctToolNames, 2);
	assert.equal(snap.lastAssistantStopReason, "stop");
});

test("readPiSessionTranscript counts edited tool calls on the whole active branch but exposes only model context", (t) => {
	const file = session(t, [
		msg("old", null, "assistant", [tool("obsolete"), tool("obsolete")]),
		msg("removed", "old", "assistant", [tool("removed")]),
		edit("replace", "removed", "old", { content: [tool("historical")] }),
		edit("delete", "replace", "removed", null),
		msg("current", "delete", "assistant", [tool("read"), text("done")], "stop"),
		msg("abandoned", "current", "assistant", [tool("sibling")]),
		{ type: "compaction", summary: large, id: "c", parentId: "current", firstKeptEntryId: "current" },
	]);
	const snap = readPiSessionTranscript(file);
	assert.equal(snap.totalToolCalls, 1);
	assert.equal(snap.distinctToolNames, 1);
	assert.equal(snap.cumulativeToolCalls, 2);
	assert.deepEqual(
		Array.from(snap.messages, (m) => m.messageId),
		["current"],
	);
});

test("readPiSessionTranscript never reuses an earlier assistant role for an empty terminal response", (t) => {
	const rows = [msg("a", null, "assistant", [tool("read")], "toolUse"), msg("end", "a", "assistant", " \n ", "stop")];
	const snap = readPiSessionTranscript(session(t, rows));
	assert.equal(snap.lastRole, undefined);
	assert.equal(snap.totalToolCalls, 1);
	assert.equal(snap.messages.length, 1);
	const edited = readPiSessionTranscript(session(t, [...rows, edit("e", "end", "end", { content: "finished" })]));
	assert.equal(edited.lastRole, "assistant");
	assert.equal(edited.lastAssistantStopReason, "stop");
});

test("readPiSessionTranscript fails closed when the parser cannot safely validate an edit", (t) => {
	const original = msg("u", null, "user", "obsolete");
	const replacement = JSON.stringify(edit("edit", "u", "u", { content: "new" }));
	const nested = `${"[".repeat(1100)}"${large}"${"]".repeat(1100)}`;
	const line = `${replacement.slice(0, -1)},"metadata":${nested}}`;
	assert.equal(readPiSessionTranscript(session(t, [original, line])), null);
});

test("readPiSessionTranscript rejects a file above the 64 MiB bound", (t) => {
	const file = session(t, [msg("u", null, "user", "start")]);
	truncateSync(file, SEDIMENT_MAX_SESSION_FILE_BYTES + 1);
	assert.equal(readPiSessionTranscript(file), null);
});
