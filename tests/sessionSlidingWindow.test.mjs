import assert from "node:assert/strict";
import { mkdtemp, writeFile, readdir, stat, rm } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { SessionHistoryReader } = loadTsCommonJs("src/main/pi/SessionHistoryReader.ts");
const { boundHistoryWindow, messagePayloadBytes, HISTORY_WINDOW_BYTE_BUDGET, HISTORY_WINDOW_MESSAGE_LIMIT } = loadTsCommonJs("src/renderer/src/atoms/session-history-window.ts");
const { sessionDiskPageCursor } = loadTsCommonJs("src/renderer/src/utils/sessionDiskPageCursor.ts");
const { AgentMessageProjector } = loadTsCommonJs("src/main/pi/AgentMessageProjector.ts");
const projector = new AgentMessageProjector({ translate: (key) => key, isAskAborted: () => false });
const reader = () => new SessionHistoryReader({ toHostPath: (path) => path, convertMessages: (agent, raw, ids) => projector.convert(agent, raw, ids), trimMessages: (m) => m, translate: () => "Summary" });
const ids = (messages) => Array.from(messages, (m) => m.meta?.entryId ?? m.id);
/** 每次读取后仅保留当前载荷窗口与轻量身份列表，验证驻留预算。 */
async function traverse(path, t) {
	const host = reader();
	let page = await host.readSessionDisplayTurnPage(path, "test", undefined, 32);
	let window = boundHistoryWindow(page.messages, sessionDiskPageCursor(page), "newer");
	let peakCount = 0,
		peakBytes = 0,
		evictions = 0,
		reads = 1;
	const check = () => {
		const bytes = window.messages.reduce((sum, m) => sum + messagePayloadBytes(m), 0);
		peakCount = Math.max(peakCount, window.messages.length);
		peakBytes = Math.max(peakBytes, bytes);
		const rows = window.messages.filter((m, i, list) => m.role !== "tool" || list[i - 1]?.role !== "tool" || !m.meta?.historyGroupId || m.meta.historyGroupId !== list[i - 1].meta?.historyGroupId);
		assert.ok(rows.length <= HISTORY_WINDOW_MESSAGE_LIMIT);
		assert.ok(window.messages.length <= 2 * HISTORY_WINDOW_MESSAGE_LIMIT);
		assert.ok(bytes <= HISTORY_WINDOW_BYTE_BUDGET || window.messages.length === 1);
		assert.equal(new Set(ids(window.messages)).size, window.messages.length);
	};
	check();
	const reversePages = [ids(page.messages)];
	while (window.page.nextBefore !== null) {
		assert.ok(reads++ < 2000, "older cursor terminates");
		const anchor = window.page.nextBeforeEntryId,
			before = window.page.nextBefore;
		page = await host.readSessionDisplayTurnPage(path, "test", before, 32, anchor);
		assert.ok(page.nextBefore === null || page.nextBefore < before, "older cursor strictly advances");
		reversePages.push(ids(page.messages));
		const merged = [...page.messages, ...window.messages.filter((m) => !new Set(ids(page.messages)).has(m.meta.entryId))];
		window = boundHistoryWindow(merged, { ...page, nextAfterEntryId: window.page.nextAfterEntryId }, "older");
		if (window.messages.length < merged.length) evictions++;
		check();
	}
	const expected = [...new Set(reversePages.reverse().flat())];
	assert.equal(new Set(expected).size, expected.length, "backward file pages do not duplicate entries");
	const forward = ids(window.messages);
	while (window.page.nextAfterEntryId) {
		assert.ok(reads++ < 4000, "newer cursor terminates");
		const anchor = window.page.nextAfterEntryId;
		page = await host.readSessionDisplayTurnPage(path, "test", undefined, 32, undefined, { afterEntryId: anchor });
		assert.notEqual(page.nextAfterEntryId, anchor, "newer cursor must not repeat");
		const known = new Set(forward);
		forward.push(...ids(page.messages).filter((id) => !known.has(id)));
		const retainedIds = new Set(ids(window.messages));
		const merged = [...window.messages, ...page.messages.filter((m) => !retainedIds.has(m.meta?.entryId ?? m.id))];
		window = boundHistoryWindow(merged, { ...page, nextBefore: window.page.nextBefore, nextBeforeEntryId: window.page.nextBeforeEntryId }, "newer");
		check();
	}
	const mismatch = forward.findIndex((id, i) => id !== expected[i]);
	if (mismatch >= 0) {
		for (const id of new Set([...forward.slice(mismatch - 2, mismatch + 5), ...expected.slice(mismatch - 2, mismatch + 5)])) t.diagnostic(JSON.stringify({ mismatch, id, position: await host.resolveEntryPosition(path, id) }));
	}
	assert.deepEqual(forward, expected, "both directions cover exactly the same ordered file identities");
	assert.ok(evictions > 0, "fixture actually exceeded residency budget");
	t.diagnostic(JSON.stringify({ path, messages: expected.length, reads, evictions, peakCount, peakUtf16JsonBytes: peakBytes }));
}
test("large local tool images do not evict the turns around them; original payload remains available", () => {
	const page = { total: 4, nextBefore: null };
	const images = [{ type: "image", mimeType: "image/png", data: "x".repeat(HISTORY_WINDOW_BYTE_BUDGET / 4) }];
	const messages = ["user", "tool", "tool", "user"].map((role, i) => ({ role, id: String(i), meta: { entryId: String(i) }, ...(role === "tool" ? { images } : {}) }));
	for (const direction of ["older", "newer"]) {
		const result = boundHistoryWindow(messages, page, direction);
		assert.deepEqual(ids(result.messages), ["0", "1", "2", "3"]);
		assert.equal(result.messages[1].images, undefined);
		assert.equal(result.messages[1].meta.deferredImageCount, 1);
		assert.equal(result.page, page);
	}
	assert.equal(messages[1].images, images);
	assert.equal(boundHistoryWindow([messages[1]], page, "older", undefined, false, Infinity).messages[0].images, images);
});
test("jump retains the first message of an oversized turn and can resume after eviction", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-long-turn-"));
	try {
		const path = join(dir, "history.jsonl");
		const entries = [{ type: "session", id: "header", version: 3 }];
		for (let i = 0; i < 840; i++) {
			entries.push({ type: "message", id: "e" + i, parentId: i ? "e" + (i - 1) : "header", message: { role: i === 0 || i === 838 ? "user" : "assistant", content: [{ type: "text", text: "body " + i }] } });
		}
		await writeFile(path, entries.map((entry) => JSON.stringify(entry)).join("\n"));
		const host = reader();
		const page = await host.readSessionDisplayTurnPage(path, "test", undefined, 32, "e0", { includeBeforeEntry: true });
		const retained = boundHistoryWindow(page.messages, sessionDiskPageCursor(page), "newer", "e0");
		assert.equal(ids(retained.messages)[0], "e0");
		assert.ok(retained.messages.length <= HISTORY_WINDOW_MESSAGE_LIMIT);
		assert.equal(retained.page.nextAfterEntryId, ids(retained.messages).at(-1));
		const next = await host.readSessionDisplayTurnPage(path, "test", undefined, 32, undefined, { afterEntryId: retained.page.nextAfterEntryId });
		assert.equal(ids(next.messages)[0], "e" + retained.messages.length);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
test("file reader and renderer budget traverse 1500 turns in both directions", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pideck-slide-")),
		path = join(dir, "history.jsonl");
	try {
		const entries = [{ type: "session", id: "header", version: 3 }];
		for (let i = 0; i < 3000; i++) entries.push({ type: "message", id: "e" + i, parentId: i ? "e" + (i - 1) : "header", message: { role: i % 2 ? "assistant" : "user", content: [{ type: "text", text: "body " + i + "x".repeat(2000) }] } });
		await writeFile(path, entries.map((e) => JSON.stringify(e)).join("\n"));
		const targetPage = await reader().readSessionDisplayTurnPage(path, "test", undefined, 32, "e198", { includeBeforeEntry: true });
		assert.ok(ids(targetPage.messages).includes("e198"), "jump page contains user turn 100");
		assert.ok(ids(targetPage.messages).includes("e199"), "jump page must not cut off the requested answer");
		// 跳转保留下一轮填满短回答后的视口，后续游标须恰好接上。
		assert.deepEqual(ids(targetPage.messages).slice(-4), ["e198", "e199", "e200", "e201"]);
		assert.equal(targetPage.nextAfterEntryId, "e201");
		const next = await reader().readSessionDisplayTurnPage(path, "test", undefined, 32, undefined, { afterEntryId: targetPage.nextAfterEntryId });
		assert.equal(ids(next.messages)[0], "e202");
		const single = await reader().readSessionDisplayTurnPage(path, "test", undefined, 1, "e198", { includeBeforeEntry: true });
		assert.deepEqual(ids(single.messages), ["e198", "e199"]);
		await traverse(path, t);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
test("连续 user 消息（含夹在其中的系统项）在历史窗口中属于同一轮", () => {
	const messages = Array.from({ length: 19 }, (_, i) => ({ id: "u" + i, role: "user", text: "question", meta: { entryId: "u" + i } }));
	messages.splice(1, 0, { id: "system", role: "system", text: "marker", meta: { entryId: "system" } });
	const page = { total: messages.length, nextBefore: null };
	const result = boundHistoryWindow(messages, page, "newer");
	assert.deepEqual(ids(result.messages), ids(messages));
	assert.equal(result.page, page);
});

test("连续工具结果不挤掉短窗口中仍在阅读的正文，原始条数和字节仍受限", () => {
	const tool = (i, group) => ({ role: "tool", text: "ok", meta: { entryId: "t" + i, historyGroupId: group } });
	const results = Array.from({ length: 1200 }, (_, i) => tool(i, "batch"));
	const page = { nextBefore: null, total: 1201 };
	const tail = { role: "assistant", text: "answer", meta: { entryId: "tail" } };
	const short = [...results.slice(0, 720), tail];
	for (const direction of ["older", "newer"]) {
		const retained = boundHistoryWindow(short, page, direction);
		assert.equal(retained.messages, short);
		assert.equal(retained.page.nextAfterEntryId, undefined);
		assert.equal(boundHistoryWindow(results, page, direction).messages.length, 1024);
		assert.equal(boundHistoryWindow(results, page, direction, undefined, true).messages.length, 512);
		const different = results.map((_, i) => tool(i, i % 2 ? "a" : "b"));
		assert.equal(boundHistoryWindow(different, page, direction).messages.length, 512);
		const large = results.slice(0, 12).map((m) => ({ ...m, text: "x".repeat(500_000) }));
		assert.equal(boundHistoryWindow(large, page, direction).messages.length, 8);
	}
});

test("an oversized collapsed group can slide in either direction without losing the seam or skipping entries", () => {
	const messages = Array.from({ length: 54 }, (_, i) => ({
		id: "tool-" + i,
		role: "tool",
		text: "x".repeat(400_000),
		meta: { entryId: "entry-" + i, historyGroupId: "collapsed" },
	}));
	const page = { total: messages.length, nextBefore: 10, nextBeforeEntryId: "before", nextAfterEntryId: "after" };
	for (const direction of ["older", "newer"]) {
		const split = direction === "older" ? 5 : messages.length - 5;
		const { messages: resident, page: cursors } = boundHistoryWindow(messages, page, direction, undefined, false, Infinity, { visibleMessageIds: ["collapsed"], split });
		assert.ok(resident.includes(messages[split - 1]));
		assert.ok(resident.includes(messages[split]));
		const start = messages.indexOf(resident[0]);
		const end = start + resident.length;
		assert.deepEqual(resident, messages.slice(start, end));
		assert.ok(resident.reduce((bytes, message) => bytes + messagePayloadBytes(message), 0) <= HISTORY_WINDOW_BYTE_BUDGET * 2);
		assert.equal(cursors.nextBeforeEntryId, start > 0 ? messages[start].meta.entryId : "before");
		assert.equal(cursors.nextAfterEntryId, end < messages.length ? messages[end - 1].meta.entryId : "after");
	}
});
test("a visible collapsed reply retains its earlier fragments when they fit", () => {
	const messages = Array.from({ length: 18 }, (_, i) => ({
		id: "tool-" + i,
		role: "tool",
		text: "x".repeat(300_000),
		meta: { entryId: "entry-" + i, historyReplyId: i < 12 ? "reply" : "other" },
	}));
	const page = { total: messages.length, nextBefore: 10, nextBeforeEntryId: "before", nextAfterEntryId: "after" };
	const { messages: retained } = boundHistoryWindow(messages, page, "newer", undefined, false, Infinity, { visibleMessageIds: ["tool-9", "history-reply:reply", "tool-13"], split: 16 });
	assert.equal(retained[0], messages[0]);
	assert.ok(retained.includes(messages[13]));
	assert.ok(retained.includes(messages[16]));
	assert.deepEqual(retained, messages.slice(0, retained.length));
});

test("window budget rejects three broken implementations", () => {
	// 多轮短消息先触发轮数限制；同一轮的大量消息仍须独立触发条数限制。
	const makeMessage = (id, role) => ({ id, role, text: "x", meta: { entryId: id } });
	const consecutiveUsers = Array.from({ length: 5 }, (_, i) => makeMessage("e" + i, "user"));
	const turnMessages = Array.from({ length: 512 }, (_, i) => [makeMessage("e" + i * 2, "user"), makeMessage("e" + (i * 2 + 1), "assistant")]).flat();
	const all = Array.from({ length: 1024 }, (_, i) => makeMessage("e" + i, i === 0 ? "user" : "assistant"));
	const cursor = { total: 1024, nextBefore: null };
	const fragment = [{ ...consecutiveUsers[0], role: "assistant" }, ...consecutiveUsers.slice(1, 5)];
	const located = boundHistoryWindow(fragment, { ...cursor, nextBefore: 15 }, "newer", "e3");
	assert.equal(located.messages[0].id, "e1");
	assert.equal(located.page.nextBeforeEntryId, "e1");
	assert.equal(boundHistoryWindow(fragment, { ...cursor, nextBefore: 15 }, "newer", "e0").messages[0].id, "e0");
	const previous = all.slice(256, 768);
	for (const direction of ["older", "newer"]) {
		const older = direction === "older";
		const overlap = boundHistoryWindow(turnMessages, cursor, direction, undefined, true);
		assert.equal(overlap.messages.length, 18);
		assert.equal(older ? overlap.page.nextAfterEntryId : overlap.page.nextBeforeEntryId, older ? "e17" : "e1006");
		const incoming = boundHistoryWindow(older ? all.slice(0, 768) : all.slice(256), cursor, older ? "newer" : "older", undefined, true);
		assert.equal(incoming.messages.length, HISTORY_WINDOW_MESSAGE_LIMIT / 2);
		assert.equal(older ? incoming.page.nextBeforeEntryId : incoming.page.nextAfterEntryId, older ? "e512" : "e511");
	}
	const pinned = boundHistoryWindow(all, cursor, "newer", previous[0].meta.entryId);
	assert.equal(pinned.messages[0], previous[0]);
	assert.equal(pinned.messages.at(-1), previous.at(-1));
	const verify = (result) => {
		assert.ok(result.messages.length <= 512, "unbounded cache");
		assert.equal(result.page.nextAfterEntryId, result.messages.at(-1).meta.entryId, "nonadvancing recovery edge");
		const values = ids(result.messages).map((id) => Number(id.slice(1)));
		values.forEach((n, i) => {
			if (i) assert.equal(n, values[i - 1] + 1, "duplicate or missing entry");
		});
	};
	const good = boundHistoryWindow(all, cursor, "older");
	verify(good);
	for (const bad of [
		{ messages: all, page: cursor },
		{ ...good, page: { ...good.page, nextAfterEntryId: "e0" } },
		{ ...good, messages: [good.messages[0], ...good.messages.slice(0, -1)] },
	])
		assert.throws(() => verify(bad));
	const huge = { ...all[0], text: "x".repeat(HISTORY_WINDOW_BYTE_BUDGET) };
	assert.equal(boundHistoryWindow([huge, all[1]], cursor, "older").messages.length, 1);
	assert.throws(
		() =>
			boundHistoryWindow(
				all.map((m) => ({ ...m, meta: {} })),
				cursor,
				"older",
			),
		/IDENTITY_MISSING/,
	);
});
/** 显式开启的只读扫描：不输出或提交私人会话正文。 */
test("largest real session passes the same bidirectional residency contract", { skip: !process.env.PIDECK_REAL_SESSION_ROOT }, async (t) => {
	const root = process.env.PIDECK_REAL_SESSION_ROOT;
	let largest;
	for (const file of await readdir(root, { recursive: true })) {
		if (!file.endsWith(".jsonl")) continue;
		const path = join(root, file),
			info = await stat(path);
		if (!largest || info.size > largest.bytes) largest = { path, bytes: info.size };
	}
	assert.ok(largest);
	let records = 0,
		user = 0,
		assistant = 0;
	for await (const line of createInterface({ input: createReadStream(largest.path), crlfDelay: Infinity })) {
		records++;
		try {
			const e = JSON.parse(line);
			user += Number(e.message?.role === "user");
			assistant += Number(e.message?.role === "assistant");
		} catch {}
	}
	t.diagnostic(JSON.stringify({ ...largest, records, user, assistant }));
	await traverse(largest.path, t);
});
