import { mkdtempSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { atom, createStore } from "jotai/vanilla";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

const SESSION_ID = "session-a";
/** 确定性宿主：mock React 槽位 + 真实 Jotai store（读走 store.get，写走 store.set）。 */
function harness(panel, backend = "pi") {
	const store = createStore();
	const host = quickMessageHookHost();
	const setters = new Map();
	const reads = [];
	const stubs = {
		// 被动 effect 关闭：只跑 layout effect（初始读盘决策就在 layout effect 里）。
		react: { ...host.react, useEffect: () => {}, useLayoutEffect: host.react.useEffect, useMemo: (factory, deps) => host.react.useCallback(factory, deps)() },
		jotai: {
			atom,
			useAtomValue: (value) => store.get(value),
			useStore: () => store,
			useSetAtom: (value) => {
				if (!setters.has(value)) setters.set(value, (...args) => store.set(value, ...args));
				return setters.get(value);
			},
		},
		"../atoms": {},
		"../i18n": { t: (key) => key },
		"../desktopApi": {
			desktopApi: {
				sessions: {
					readRecordMessagePage: (...args) => new Promise((resolve, reject) => reads.push({ args, resolve, reject })),
				},
			},
		},
	};
	const load = createTsSandbox({ stubs, globals: { window: { setTimeout, clearTimeout } } });
	const atoms = load("src/renderer/src/atoms/session-atoms.ts");
	const selectors = load("src/renderer/src/atoms/session-selectors.ts");
	stubs["../atoms"] = { ...atoms, ...selectors };
	const { useSessionTimelineController } = load("src/renderer/src/hooks/useSessionTimelineController.ts");
	store.set(atoms.sessionRecordsAtom, {
		[SESSION_ID]: { id: SESSION_ID, projectId: "project-a", title: "History", source: "pi", backend, filePath: backend === "pi" ? "C:/project/session.jsonl" : undefined, environment: "native", status: "active", messageCount: 1, createdAt: 1, updatedAt: 1 },
	});
	store.set(atoms.sessionTabIdsAtom, [SESSION_ID]);
	const { useSessionTrajectorySource } = load("src/renderer/src/hooks/useSessionTrajectorySource.ts");

	const render = (id = SESSION_ID) => host.render(() => (panel ? useSessionTrajectorySource(id) : useSessionTimelineController({ sessionId: SESSION_ID })));

	return { atoms, store, host, reads, render };
}

/** 等 IPC 读盘的 promise 链结算（真实 hook 不在本进程变更调度）。 */
const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve));
const row = (n) => ({ id: "message-" + n, role: "assistant", text: "sample", meta: { entryId: "entry-" + n } });
function streamingHistory({ store, atoms }) {
	const sessionId = SESSION_ID;
	const get = () => store.get(atoms.sessionMessagesCacheAtom)[sessionId];
	const send = (payload = {}, runtimeGeneration = 1) => store.set(atoms.applySessionRuntimeEventAtom, { sessionId, agentId: "agent", runtimeGeneration, sourceChannel: "agents:message", payload: { agentId: "agent", windowStart: 10, totalLength: 12, messages: [row(10), row(11)], fileVersion: "1:500", ...payload } });

	send();
	const page = { messages: [row(8), row(9)], total: 12, nextBefore: 8, indexVersion: "1:500" };
	const prepend = (expectedRevision, extra = {}) => store.set(atoms.prependSessionHistoryPageAtom, { sessionId, expectedRevision, page, ...extra });
	return { store, get, send, prepend };
}

test("a rejected newer page must be read again, not replayed from prefetch", async () => {
	for (const kind of ["stopped", "no-progress", "changed", "same-size", "healthy"])
		for (const warm of [false, true]) {
			const h = harness(),
				cache = h.atoms.sessionMessagesCacheAtom;
			h.store.set(cache, { [SESSION_ID]: { source: "disk", messages: [row(10), row(11)], revision: 1, updatedAt: 1, page: { total: 15, nextBefore: 10, nextAfterEntryId: "entry-11", indexVersion: "1:500" } } });
			const load = () => h.render().loadTimelinePage("newer", () => ["message-11"]);
			if (warm) h.render().warmTimelinePage("newer");
			load();
			const good = { messages: [row(12)], total: 13, nextBefore: 12, indexVersion: "1:500" };
			h.reads[0].resolve(kind === "stopped" ? { messages: [], total: 0, nextBefore: null, unavailable: "dsh-host-stopped" } : kind === "no-progress" ? { ...good, nextAfterEntryId: "entry-11" } : kind === "healthy" ? good : { ...good, indexVersion: kind === "changed" ? "2:400" : "2:500" });
			await flushMicrotasks();

			if (kind !== "healthy") {
				assert.ok(h.render().loadMoreError);
				load();
				assert.equal(h.reads.length, 2, kind);
				h.reads[1].resolve(good);
				await flushMicrotasks();
			}
			const view = h.render();
			assert.ok(!view.loadMoreError);
			assert.deepEqual(
				Array.from(view.visibleMessages, (x) => x.id),
				["message-10", "message-11", "message-12"],
			);
			assert.ok(!h.store.get(cache)[SESSION_ID].page.nextAfterEntryId);
			h.host.unmount();
		}
});
test("ACP uses the array offset only without an explicit file position", () => {
	for (const panel of [false, true])
		for (const offset of [0, 10])
			for (const filePos of [undefined, 0, 10]) {
				const h = harness(panel, "acp"),
					{ send } = streamingHistory(h);
				send({
					windowStart: offset,
					windowStartFilePos: filePos,
					totalLength: offset + 2,
					fileVersion: undefined,
					messages: [
						{ id: "a", role: "user", text: "x" },
						{ id: "b", role: "assistant", text: "y" },
					],
				});
				const v = h.render();
				if (v.hasMoreMessages) {
					if (panel) v.loadMore();
					else v.loadMoreMessages("button");
				}
				const expected = (filePos ?? offset) > 0;

				assert.equal(v.hasMoreMessages, expected);
				assert.equal(h.reads.length, Number(expected));
				if (expected) assert.equal(h.reads[0].args[1], filePos ?? offset);
				h.host.unmount();
			}
});
test("trajectory reads survive an append but not a change of session", async () => {
	for (const prefix of ["none", "same", "older"])
		for (const delayed of [false, true]) {
			const h = harness(true),
				{ get, send, prepend } = streamingHistory(h);
			if (prefix !== "none") assert.ok(prepend(get().revision));
			if (prefix === "older") send({ fileVersion: "2:1000" });
			const version = get().historyBoundary.fileVersion;
			const v = h.render();
			assert.ok(v.hasMoreMessages);
			v.loadMore();
			const req = h.reads.at(-1);
			assert.ok(req);
			const n = req.args[1] ?? 10;
			const append = () => send({ fileVersion: "3:1100", messages: [row(10), row(11), row(12)], totalLength: 13 });
			if (delayed) append();
			req.resolve({ messages: [row(n - 2), row(n - 1)], nextBefore: n - 2, total: 12, indexVersion: version });
			await flushMicrotasks();
			if (!delayed) append();
			const ids = Array.from(h.render().messages, (x) => x.id);

			assert.ok(ids.includes("message-" + (n - 2)));
			assert.equal(ids.at(-1), "message-12");
			h.host.unmount();
		}
	const h = harness(true);
	const { get } = streamingHistory(h);
	h.render().loadMore();
	h.render("other");
	h.render();
	h.reads[0].resolve({ messages: [row(9)], total: 12, nextBefore: 9, indexVersion: "1:500" });
	await flushMicrotasks();
	assert.ok(!get().history);
	h.host.unmount();
});

test("a rejected flight releases its look-ahead and a late reply cannot overwrite the retry", async () => {
	const h = harness(),
		cache = h.atoms.sessionMessagesCacheAtom;
	h.store.set(cache, { [SESSION_ID]: { source: "disk", messages: [row(10), row(11)], revision: 1, updatedAt: 1, page: { total: 14, nextBefore: 10, nextAfterEntryId: "entry-11", indexVersion: "1:500" } } });
	const load = () => h.render().loadTimelinePage("newer", () => ["message-11"]);
	const page = { messages: [row(12)], total: 14, nextBefore: 12, nextAfterEntryId: "entry-12", indexVersion: "1:500" };
	load();
	h.reads[0].resolve({ ...page, indexVersion: "2:400" });
	await flushMicrotasks();
	assert.equal(h.reads[1].args[3].afterEntryId, "entry-12");
	assert.equal(h.store.get(cache)[SESSION_ID].page.nextAfterEntryId, "entry-11");
	load();
	assert.equal(h.reads[2].args[3].afterEntryId, "entry-11");
	h.reads[2].resolve(page);
	await flushMicrotasks();
	assert.equal(h.reads[3].args[3].afterEntryId, "entry-12");
	h.reads[1].resolve({ ...page, messages: [row(99)] });
	await flushMicrotasks();
	assert.deepEqual(
		Array.from(h.render().visibleMessages, (x) => x.id),
		["message-10", "message-11", "message-12"],
	);
	assert.ok(!h.render().loadMoreError);
	assert.equal(h.store.get(cache)[SESSION_ID].page.nextAfterEntryId, "entry-12");
	h.host.unmount();
});

test("a disk page crossing the live seam stays ordered through partial and complete catch-up", async () => {
	for (const jump of [true, false]) {
		const h = harness(),
			{ send, get, prepend } = streamingHistory(h);
		const page = { messages: [8, 9, 10, 11, 12, 13].map(row), total: 14, nextBefore: 8, indexVersion: "2:700" };
		if (jump) {
			const status = h.render().loadTimelineEntryPage("entry-13", new AbortController().signal);
			h.reads[0].resolve(page);
			assert.equal(await status, "applied");
		} else {
			assert.ok(prepend(get().revision, { replace: true, targetEntryId: "entry-7", page: { messages: [row(6), row(7)], total: 12, nextBefore: 6, nextAfterEntryId: "entry-7", indexVersion: "1:500" } }));
			h.render().loadTimelinePage("newer", () => ["message-7"]);
			h.reads[0].resolve(page);
			await flushMicrotasks();
		}
		const expected = (jump ? [8, 9] : [6, 7, 8, 9]).concat([10, 11, 12, 13]).map((i) => row(i).id);
		const check = () =>
			assert.deepEqual(
				Array.from(h.render().visibleMessages, (m) => m.id),
				expected,
			);
		check();
		send({ upsertFrom: 12, totalLength: 13, messages: [row(12)] });
		check();
		send({ messages: [10, 11, 12, 13].map(row), totalLength: 14, fileVersion: "2:700" });
		check();
		assert.ok(!h.render().hasNewerMessages);
		h.host.unmount();
	}
});
test("a file fork or rewrite invalidates the prefix for full and incremental deliveries", () => {
	for (const change of ["fork", "truncate", "same size", "append"])
		for (const delta of [true, false]) {
			const h = harness(),
				{ send, get, prepend } = streamingHistory(h);
			send({ windowStartFilePos: 10 });
			assert.ok(prepend(get().revision));
			send({ windowStartFilePos: 10, fileVersion: "2:1000" });
			const fork = change === "fork";
			const rows = (fork ? [14, 15, 16] : [10, 11, 12]).map(row);
			const payload = { windowStartFilePos: 10, messages: rows, totalLength: 13, fileVersion: change === "truncate" ? "3:700" : change === "same size" ? "3:1000" : "3:1100" };
			if (delta && !fork) send({ ...payload, upsertFrom: 12, messages: [row(12)] });
			else send(payload);
			const check = () =>
				assert.deepEqual(
					Array.from(h.render().visibleMessages, (m) => m.id),
					[...(change === "append" ? [row(8), row(9)] : []), ...rows].map((m) => m.id),
				);
			check();
			send(payload);
			check();
			h.host.unmount();
		}
});
test("real JSONL: a lost anchor or regrowth after a rewrite rebuilds the disk window, not the old prefix", async (t) => {
	const { SessionHistoryReader } = loadTsCommonJs("src/main/pi/SessionHistoryReader.ts");
	const dir = mkdtempSync(join(tmpdir(), "history-seam-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	for (const mode of ["rewrite", "older", "newer", "append"]) {
		const reader = new SessionHistoryReader({ toHostPath: (x) => x, convertMessages: (_, msgs, ids) => msgs.map((m, i) => ({ id: ids[i], role: m.role, text: m.content[0].text, meta: { entryId: ids[i] } })), trimMessages: (m) => m, translate: () => "" });
		const file = join(dir, mode + ".jsonl");
		const raw = (i) => ({ type: "message", id: "entry-" + i, parentId: i ? "entry-" + (i - 1) : "session", message: { role: i % 2 ? "assistant" : "user", content: [{ type: "text", text: "row " + i }], timestamp: 1700000000000 + i } });
		const lines = Array.from({ length: 16 }, (_, i) => raw(i));
		let stamp = 1700000000;
		const write = () => {
			writeFileSync(file, [{ type: "session", id: "session" }, ...lines].map((x) => JSON.stringify(x)).join("\n") + "\n");
			utimesSync(file, stamp, ++stamp);
		};
		write();
		const h = harness(),
			cache = h.atoms.sessionMessagesCacheAtom;
		const { messages, ...page } = await reader.readSessionDisplayTurnPage(file, "viewer", undefined, 1, "entry-11", { beforeEntryId: "entry-11", includeBeforeEntry: true });
		h.store.set(cache, { [SESSION_ID]: { source: "disk", messages, revision: 1, updatedAt: 1, page } });
		const reply = async (req) => {
			const [, b, c, o = {}] = req.args;
			const res = await reader.readSessionDisplayTurnPage(file, "viewer", b, c, o.beforeEntryId, o);
			req.resolve(res);
			await flushMicrotasks();
			return res;
		};
		const load = async () => {
			const n = h.reads.length;
			h.render().loadTimelinePage(mode === "older" ? "older" : "newer", () => messages.map((m) => m.id));
			return reply(h.reads[n]);
		};
		if (mode === "rewrite")
			for (const text of ["X", "Y"]) {
				lines[10].message.content[0].text = text;
				write();
				await load();
				assert.ok(h.render().loadMoreError);
			}
		const fork = mode === "older" || mode === "newer";
		lines.push(raw(16), raw(17));
		if (fork) lines[16].parentId = "entry-3";
		write();
		const first = await load();
		if (fork) assert.equal(first.anchorLost, true);
		if (mode !== "append") {
			const req = h.reads.at(-1);
			assert.equal(req.args[3]?.afterEntryId, undefined);
			assert.equal(req.args[3]?.beforeEntryId, undefined);
			await reply(req);
		}
		const view = h.render();
		assert.ok(!view.loadMoreError);
		const expected = (fork ? [...lines.slice(0, 4), ...lines.slice(16)] : lines).map((x) => x.message.content[0].text);
		const actual = Array.from(view.visibleMessages, (x) => x.text);
		assert.deepEqual(actual, expected.slice(-actual.length));
		assert.equal(actual.at(-1), "row 17");
		if (mode === "rewrite") assert.ok(actual.includes("Y"));
		h.host.unmount();
	}
});

test("loader stamps distinguish repeated emission from an unproven longer replacement", () => {
	const { buildMessageFlushPayload } = loadTsCommonJs("src/main/pi/agentUtils.ts");
	for (const mode of ["repeat", "append", "replacement"]) {
		const h = harness(),
			{ get, send, prepend } = streamingHistory(h);
		const all = Array.from({ length: 12 }, (_, i) => row(i));
		const emit = (stamp) => send(buildMessageFlushPayload("agent", all, undefined, 10, stamp, 10));
		emit("1:500");
		assert.ok(prepend(get().revision, { page: { messages: [row(8), row(9)], total: 12, nextBefore: 8, indexVersion: "2:600" } }));
		if (mode === "append") all.push(row(12));
		emit(mode === "repeat" ? "1:500" : "3:700");
		assert.equal(!!get().history, mode !== "replacement");
		assert.equal(get().historyBoundary.fileVersion, mode === "repeat" ? "2:600" : "3:700");
		h.host.unmount();
	}
});

test("a lost-cursor rebuild still belongs to the original navigation and cannot publish a stopped page", async () => {
	for (const cancel of [true, false]) {
		const h = harness(),
			cache = h.atoms.sessionMessagesCacheAtom;
		h.store.set(cache, { [SESSION_ID]: { source: "disk", messages: [row(10), row(11)], revision: 1, updatedAt: 1, page: { total: 15, nextBefore: 10, nextAfterEntryId: "entry-11", indexVersion: "1:500" } } });
		h.render().loadTimelinePage("newer", () => ["message-11"]);
		h.reads[0].resolve({ messages: [], total: 15, nextBefore: null, anchorLost: true, indexVersion: "2:700" });
		await flushMicrotasks();
		assert.equal(h.reads.length, 2);
		if (cancel) h.render().noteScrollDirection("older");
		h.reads[1].resolve(cancel ? { messages: [row(99)], total: 1, nextBefore: null, indexVersion: "2:700" } : { messages: [], total: 0, nextBefore: null, unavailable: "dsh-host-stopped" });
		await flushMicrotasks();
		assert.deepEqual(
			Array.from(h.render().visibleMessages, (x) => x.id),
			["message-10", "message-11"],
		);
		assert.equal(!!h.render().loadMoreError, !cancel);
		h.host.unmount();
	}
});

test("a simultaneous edit and append never displays the old body beside the new tail", async () => {
	const { buildMessageFlushPayload } = loadTsCommonJs("src/main/pi/agentUtils.ts");
	for (const text of ["row 8", "ROW 8", "x", "corrected eight"]) {
		const h = harness(),
			{ send, get, prepend } = streamingHistory(h);
		const all = Array.from({ length: 12 }, (_, i) => ({ ...row(i), text: "row " + i }));
		const emit = (stamp) => send(buildMessageFlushPayload("agent", all, undefined, 10, stamp, 10));
		emit("1:1869");
		assert.ok(prepend(get().revision, { page: { messages: all.slice(8, 10), total: 12, nextBefore: 8, indexVersion: "1:1869" } }));
		all[8] = { ...all[8], text };
		all.push({ ...row(12), text: "row 12" });
		emit("2:2022");
		const value = () => h.render().visibleMessages.find((m) => m.meta?.entryId === "entry-8")?.text;
		if (text === "row 8") assert.equal(value(), text);
		if (value() === undefined) {
			h.render().loadMoreMessages("button");
			h.reads.at(-1).resolve({ messages: all.slice(8, 10), total: 13, nextBefore: 8, indexVersion: "2:2022" });
			await flushMicrotasks();
		}
		assert.equal(value(), text);
		assert.equal(h.render().visibleMessages.at(-1).text, "row 12");
		h.host.unmount();
	}
});
test("runtime lost anchors: recover in an isolated window, ignore stale flushes, rejoin on confirmation", async () => {
	for (const mode of ["older", "newer", "trajectory", "cancel"]) {
		const h = harness(mode === "trajectory"),
			{ get, send, prepend } = streamingHistory(h);
		if (mode === "newer") assert.ok(prepend(get().revision, { replace: true, targetEntryId: "entry-8", page: { messages: [row(8), row(9)], nextBefore: 8, nextAfterEntryId: "entry-9", total: 12, indexVersion: "1:500" } }));
		const v = h.render();
		if (mode === "trajectory") v.loadMore();
		else v.loadTimelinePage(mode === "newer" ? "newer" : "older", () => ["message-10"]);
		h.reads[0].resolve({ anchorLost: true, total: 6, nextBefore: null, messages: [], indexVersion: "2:800" });
		await flushMicrotasks();
		assert.equal(h.reads.length, 2);
		const latest = h.reads[1];
		assert.equal(latest.args[1], undefined);
		assert.ok(!latest.args[3]?.beforeEntryId && !latest.args[3]?.afterEntryId);
		if (mode === "cancel") h.render().noteScrollDirection("newer");
		const branch = [0, 1, 2, 3, 12, 13].map(row);
		latest.resolve({ messages: branch, nextBefore: null, total: 6, indexVersion: "2:800" });
		await flushMicrotasks();
		const ids = () => {
			const view = h.render();
			return Array.from(mode === "trajectory" ? view.messages : view.visibleMessages, (m) => m.id);
		};
		if (mode === "cancel") {
			assert.deepEqual(ids(), ["message-10", "message-11"]);
			h.host.unmount();
			continue;
		}
		const truth = branch.map((x) => x.id);
		assert.deepEqual(ids(), truth);
		assert.equal(h.store.set(h.atoms.clearSessionHistoryAtom, SESSION_ID), false);
		send();
		assert.deepEqual(ids(), truth);
		send({ upsertFrom: 12, totalLength: 13, messages: [row(99)] });
		assert.deepEqual(ids(), truth);
		send({ windowStart: 4, totalLength: 6, messages: branch.slice(4), fileVersion: "2:800" });
		assert.deepEqual(ids(), truth);
		assert.ok(!get().history?.isolated);
		h.host.unmount();
	}
});

test("isolated latest: skipped versions, conflicting text, cancellation and an unpersisted live suffix", async () => {
	for (const mode of ["near", "far", "edit", "cancel", "generation", "live"]) {
		const h = harness(),
			{ get, send, prepend } = streamingHistory(h);
		const branch = [0, 1, 2, 3, 20, 21].map(row);
		assert.ok(prepend(get().revision, { isolate: true, replace: true, page: { messages: branch, total: 6, nextBefore: null, indexVersion: "2:800" } }));
		const ids = () => Array.from(h.render().visibleMessages, (m) => m.id);
		const emit = (messages, version, generation = 1) => send({ windowStart: 4, totalLength: 4 + messages.length, windowStartFilePos: 4, messages, fileVersion: version }, generation);
		if (mode === "live") {
			emit([row(20), row(21), { ...row(22), meta: {} }], "2:800");
			assert.equal(ids().at(-1), "message-22");
			assert.ok(!get().history?.isolated);
			h.host.unmount();
			continue;
		}
		const edit = mode === "edit";
		const live = mode === "far" ? [36, 37].map(row) : [row(20), { ...row(21), text: edit ? "different" : "sample" }, row(22), row(23)];
		emit(live, edit ? "2:800" : "3:1100");
		assert.deepEqual(
			ids(),
			branch.map((m) => m.id),
		);
		assert.ok(h.render().hasNewerMessages);
		assert.equal(h.reads.length, 0);
		h.render().loadLatestTimelinePage();
		assert.equal(h.reads.length, 1);
		assert.equal(h.reads[0].args[1], undefined);
		assert.ok(!h.reads[0].args[3]?.afterEntryId);
		if (mode === "cancel") h.render().noteScrollDirection("older");
		if (mode === "generation") emit([row(70), row(71)], "4:1300", 2);
		const disk = edit ? [{ ...row(21), text: "corrected" }, row(22), row(23)] : live;
		h.reads[0].resolve({ messages: disk, total: 20, nextBefore: 20 - disk.length, indexVersion: "3:1100" });
		await flushMicrotasks();
		if (mode === "cancel" || mode === "generation")
			assert.deepEqual(
				ids(),
				branch.map((m) => m.id),
			);
		else {
			assert.deepEqual(
				ids(),
				disk.map((m) => m.id),
			);
			assert.equal(h.render().visibleMessages[0].text, disk[0].text);
			assert.ok(!h.render().hasNewerMessages);
			send();
			assert.deepEqual(
				ids(),
				disk.map((m) => m.id),
			);
		}
		h.host.unmount();
	}
});

test("latest read verifies a skipped runtime version without losing its unpersisted suffix or reopening the rejected branch", async () => {
	const h = harness(),
		{ get, send, prepend } = streamingHistory(h);
	const disk = [20, 21, 22, 23].map(row);
	const live = { ...row(24), meta: {}, text: "still streaming" };
	assert.ok(prepend(get().revision, { isolate: true, replace: true, page: { messages: disk.slice(0, 2), total: 2, nextBefore: null, indexVersion: "2:800" } }));
	send({ messages: [...disk.slice(-2), live], totalLength: 5, windowStart: 2, fileVersion: "3:1000" });
	h.render().loadLatestTimelinePage();
	assert.equal(h.reads.length, 1);
	h.reads[0].resolve({ messages: disk, total: 4, nextBefore: null, indexVersion: "3:1000" });
	await flushMicrotasks();
	const check = () =>
		assert.deepEqual(
			Array.from(h.render().visibleMessages, (x) => x.id),
			[...disk, live].map((x) => x.id),
		);
	check();
	send();
	check();
	assert.ok(!h.render().hasNewerMessages);
	h.host.unmount();
});

test("latest revalidates a continuous isolated window against the returned page during delivery", async () => {
	for (const mode of ["repeat", "delta", "full", "edit", "reverse", "detach", "rebind", "window"]) {
		const h = harness(),
			{ get, send, prepend } = streamingHistory(h);
		const disk = [20, 21, 22, 23].map(row);
		assert.ok(prepend(get().revision, { isolate: true, replace: true, page: { messages: disk.slice(0, 2), total: 2, nextBefore: null, indexVersion: "2:800" } }));
		const live = { ...row(24), meta: {}, text: "live" };
		const frame = { messages: [...disk.slice(2), live], windowStart: 2, windowStartFilePos: 2, totalLength: 5, fileVersion: "3:1000" };
		send(frame);
		h.render().loadLatestTimelinePage();
		for (let i = 0; i < 12; i++) send(frame);
		const extra = { ...row(25), meta: {}, text: "extra" };
		if (mode === "delta") send({ ...frame, messages: [extra], totalLength: 6, upsertFrom: 5 });
		if (mode === "full") send({ ...frame, messages: [...frame.messages, extra], totalLength: 6 });
		if (mode === "edit") send({ ...frame, messages: [row(22), { ...row(23), text: "wrong" }, live] });
		if (mode === "reverse") h.render().noteScrollDirection("older");
		if (mode === "window") send({ ...frame, windowStartFilePos: 1 });
		if (mode === "detach" || mode === "rebind")
			h.store.set(h.atoms.applySessionRuntimeEventAtom, { sessionId: SESSION_ID, agentId: "agent", runtimeGeneration: mode === "detach" ? 1 : 2, kind: mode === "detach" ? "detach" : "event", sourceChannel: mode === "detach" ? "sessions:runtime-detach" : "agents:state", payload: { status: "running" } });
		h.reads[0].resolve({ messages: disk, total: 4, nextBefore: null, indexVersion: "3:1000" });
		await flushMicrotasks();
		const view = h.render(),
			ids = Array.from(view.visibleMessages, (m) => m.id);
		if (["repeat", "delta", "full"].includes(mode)) {
			assert.deepEqual(
				ids,
				[...disk, live, ...(mode === "repeat" ? [] : [extra])].map((m) => m.id),
				mode,
			);
			assert.ok(!view.loadMoreError, mode);
		} else
			assert.deepEqual(
				ids,
				disk.slice(0, 2).map((m) => m.id),
				mode,
			);
		assert.equal(h.reads.length, 1);
		h.host.unmount();
	}
});

test("Pi snapshot order distinguishes replay from fresh rollback across generations", () => {
	const { buildMessageFlushPayload } = loadTsCommonJs("src/main/pi/agentUtils.ts");
	const h = harness(),
		{ send, get } = streamingHistory(h);
	const frame = (n) => buildMessageFlushPayload("agent", [row(0), row(n)], undefined, 1, n + ":800", 1);
	const delta = buildMessageFlushPayload("agent", [row(0), row(2), row(3)], 2, 1, "2:800", 1);
	assert.equal(delta.windowStartFilePos, 1);
	const prior = frame(2);
	send(prior);
	for (let n = 3; n <= 12; n++) send(frame(n));
	send(structuredClone(prior));
	assert.equal(get().messages[0].id, row(12).id);
	send(frame(2));
	assert.equal(get().messages[0].id, row(2).id);
	send(frame(14));
	send(prior, 2);
	assert.equal(get().messages[0].id, row(2).id);
	send(frame(15), 1);
	assert.equal(get().messages[0].id, row(2).id);
	h.host.unmount();
});

test("failed newer speculation stops for this cursor while manual retry and a new revision can read", async () => {
	for (const retry of ["button", "revision"]) {
		const h = harness(),
			cache = h.atoms.sessionMessagesCacheAtom;
		const seed = (revision) => h.store.set(cache, { [SESSION_ID]: { source: "disk", messages: [row(10), row(11)], revision, updatedAt: 1, page: { total: 15, nextBefore: 10, nextAfterEntryId: "entry-11", indexVersion: "1:500" } } });
		seed(1);
		h.render().warmTimelinePage("newer");
		h.reads[0].reject(new Error("temporary"));
		await flushMicrotasks();
		for (let i = 0; i < 18; i++) h.render().warmTimelinePage("newer");
		assert.equal(h.reads.length, 1);
		if (retry === "revision") {
			seed(2);
			h.render().warmTimelinePage("newer");
			assert.equal(h.reads.length, 2);
		}
		h.render().loadNewerMessages();
		assert.equal(h.reads.length, 2);
		h.reads[1].resolve({ messages: [row(12)], total: 13, nextBefore: 12, indexVersion: "1:500" });
		await flushMicrotasks();
		assert.equal(h.render().visibleMessages.at(-1)?.id, "message-12");
		h.host.unmount();
	}
});

test("older pages keep a transient runtime row at the trim edge and resume on a real disk entry", async () => {
	for (const position of [331, 332, 333, 334, 335]) {
		const h = harness();
		const { get, send } = streamingHistory(h);
		const slideOut = Array.from({ length: 500 }, (_, i) => row(1000 + i));
		slideOut[position] = { id: "pending-output", role: "assistant", text: "streamed" };
		send({ windowStart: 500, windowStartFilePos: 510, totalLength: 502, slideOut });
		h.render().loadTimelinePage("older", () => [slideOut[0].id]);
		const earlier = Array.from({ length: 180 }, (_, i) => row(820 + i));
		h.reads[0].resolve({ messages: earlier, total: 1600, nextBefore: 820, indexVersion: "1:500" });
		await flushMicrotasks();
		assert.equal(h.render().loadMoreError, null);
		const prefix = get().history;
		assert.equal(prefix.messages[0].id, earlier[0].id);
		assert.equal(prefix.nextAfterEntryId, prefix.messages.at(-1).meta.entryId);
		assert.equal(prefix.messages.filter((m) => m.id === "pending-output").length, 1);
		h.host.unmount();
	}
});
