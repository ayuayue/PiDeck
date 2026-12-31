import assert from "node:assert/strict";
import test from "node:test";
import { atom, createStore } from "jotai/vanilla";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

const SESSION_ID = "session-a";
/** 确定性宿主：mock React 槽位 + 真实 Jotai store（读走 store.get，写走 store.set）。 */
function harness(disableAvailability = false) {
	const store = createStore();
	const host = quickMessageHookHost();
	const setters = new Map();
	const reads = [];
	const stubs = {
		...(disableAvailability ? { "../../../utils/sessionHistoryAvailability": { sessionHistoryUnavailableState: () => null } } : {}),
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
					readRecordMessagePage: (...args) => new Promise((resolve) => reads.push({ args, resolve })),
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
		[SESSION_ID]: { id: SESSION_ID, projectId: "project-a", title: "History", source: "pi", backend: "pi", environment: "native", status: "active", filePath: "C:/project/session.jsonl", messageCount: 1, createdAt: 1, updatedAt: 1 },
	});
	store.set(atoms.sessionTabIdsAtom, [SESSION_ID]);
	const render = (sessionId = SESSION_ID) => host.render(() => useSessionTimelineController({ sessionId }));

	return { atoms, store, host, reads, render };
}

/** 等 IPC 读盘的 promise 链结算（真实 hook 不在本进程变更调度）。 */
const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve));
const row = (id) => ({ id, role: "user", text: id, timestamp: 1, meta: { entryId: id } });
const page = (id, more = true) => ({ messages: [row(id)], nextBefore: 10, total: 100, ...(more ? { nextAfterEntryId: id } : {}) });

async function replay(events) {
	const h = harness();
	h.store.set(h.atoms.sessionMessagesCacheAtom, { [SESSION_ID]: { messages: [row("current")], source: "disk", revision: 5, updatedAt: 1, page: { total: 100, nextBefore: 35, nextAfterEntryId: "current" } } });
	let v = h.render();
	v.onViewportFollowChange(false);
	v = h.render();
	const pending = new Map();
	let expected = "current",
		owner;
	try {
		for (const action of events) {
			const [kind, id] = action.split(":");
			if (kind === "reply") {
				const read = pending.get(id);
				if (!read) return "invalid";
				pending.delete(id);
				read.resolve(page(id, id !== "tail"));
				if (id === owner) expected = id;
				await flushMicrotasks();
			} else if (kind === "wheel") {
				v.noteScrollDirection("older");
				owner = undefined;
			} else {
				if (pending.has(id)) return "invalid";
				const count = h.reads.length;
				if (kind === "jump") void v.loadTimelineEntryPage(id, new AbortController().signal);
				else {
					v.loadLatestTimelinePage();
					v.onViewportFollowChange(true);
				}
				if (count + 1 !== h.reads.length) return "invalid";
				pending.set(id, h.reads.at(-1));
				owner = id;
			}
			v = h.render();
			if (v.visibleMessages[0]?.id !== expected) return kind === "reply" && owner !== id ? "stale " + id + " over " + (owner ?? "wheel") : "lost " + expected;
			if (v.loadMoreError) return "retry " + owner;
		}
		return pending.size ? "unfinished" : "ok";
	} finally {
		h.host.unmount();
	}
}
for (const seq of [
	["jump:old", "latest:tail", "reply:old", "reply:tail"],
	["jump:old", "latest:tail", "reply:tail", "reply:old"],
	["jump:old", "wheel", "reply:old"],
	["jump:old", "reply:old"],
]) {
	test("navigation " + seq.join(" "), async () => assert.equal(await replay(seq), "ok"));
}
test("independent jump replies respect the last intent across renders", async () => {
	let seed = 811;
	const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32;
	for (let i = 0; i < 12; i++) {
		const ids = ["a", "b", "c"];
		const seq = ids.map((x) => "jump:" + x);
		if (random() < 0.65) {
			seq.push("latest:tail");
			ids.push("tail");
		}
		if (random() < 0.4) seq.push("wheel");
		while (ids.length) seq.push("reply:" + ids.splice(Math.floor(random() * ids.length), 1)[0]);
		const result = await replay(seq);
		if (result === "ok") continue;
		let small = seq;
		for (let k = 0; k < small.length; ) {
			const reduced = small.filter((_, n) => k !== n);
			if ((await replay(reduced)) === result) {
				small = reduced;
				k = 0;
			} else k++;
		}
		assert.fail(JSON.stringify({ seed: 811, i, result, small }));
	}
});

function streamingHistory({ store, atoms }) {
	const sessionId = SESSION_ID;
	const row = (n) => ({ id: "message-" + n, role: "assistant", text: "sample", meta: { entryId: "entry-" + n } });
	const get = () => store.get(atoms.sessionMessagesCacheAtom)[sessionId];
	const send = (payload = {}, runtimeGeneration = 1) =>
		store.set(atoms.applySessionRuntimeEventAtom, { sessionId, agentId: "agent", runtimeGeneration, sourceChannel: "agents:message", payload: { agentId: "agent", windowStart: 10, windowStartFilePos: 10, totalLength: 12, messages: [row(10), row(11)], fileVersion: "1:500", ...payload } });
	send();
	const page = { messages: [row(8), row(9)], total: 12, nextBefore: 8, indexVersion: "1:500" };
	const prepend = (expectedRevision, extra = {}) => store.set(atoms.prependSessionHistoryPageAtom, { sessionId, expectedRevision, page, ...extra });
	return { store, get, send, prepend };
}

for (const source of ["scroll", "button"]) {
	for (const [grow, version, retain] of [
		[false, "3:700", true],
		[true, "3:700", false],
		[true, "3:1000", false],
		[true, "3:1100", true],
	]) {
		test(`older ${source}: after growth=${grow}, page ${version}`, async () => {
			const h = harness();
			try {
				const { get, send, prepend } = streamingHistory(h);
				assert.equal(prepend(get().revision), true);
				if (grow) send({ fileVersion: "2:1000" });
				const revision = get().revision;
				const v = h.render();
				if (source === "scroll") v.loadTimelinePage("older", () => ["message-8", "message-9"]);
				else v.loadMoreMessages("button");
				assert.equal(h.reads.at(-1).args[1], 8);
				const older = (n) => ({ id: "message-" + n, role: "assistant", text: "sample", meta: { entryId: "entry-" + n } });
				h.reads.at(-1).resolve({ messages: [older(6), older(7)], total: 12, nextBefore: 6, indexVersion: version });
				await flushMicrotasks();
				const ids = h.render().visibleMessages.map((m) => m.id);
				assert.deepEqual(
					Array.from(ids),
					(retain ? [6, 7, 8, 9, 10, 11] : [6, 7, 10, 11]).map((n) => "message-" + n),
				);
				assert.equal(prepend(revision), false);
				const next = get().revision;
				assert.equal(prepend(next, { before: 6, page: { messages: [older(5)], total: 12, nextBefore: 5, indexVersion: version } }), true);
				assert.deepEqual(
					Array.from(get().history.messages, (m) => m.id),
					(retain ? [5, 6, 7, 8, 9] : [5, 6, 7]).map((n) => "message-" + n),
				);
			} finally {
				h.host.unmount();
			}
		});
	}
}
for (const source of ["prefetch", "scroll", "button"]) {
	async function verifyStopped(disableAvailability = false) {
		const h = harness(disableAvailability);
		try {
			const read = () => h.store.get(h.atoms.sessionMessagesCacheAtom)[SESSION_ID];
			h.store.set(h.atoms.sessionMessagesCacheAtom, { [SESSION_ID]: { messages: [row("current")], source: "disk", revision: 5, updatedAt: 1, page: { total: 100, nextBefore: 35 } } });
			const cached = read();
			let v = h.render();
			if (source === "prefetch") {
				v.warmTimelinePage("older");
				assert.equal(h.reads.length, 1);
			}
			const request = () => (source === "button" ? v.loadMoreMessages("button") : v.loadTimelinePage("older", () => ["current"]));
			request();
			assert.equal(h.reads.length, 1);
			h.reads[0].resolve({ messages: [], total: 0, nextBefore: null, unavailable: "dsh-host-stopped" });
			await flushMicrotasks();
			v = h.render();
			assert.equal(read(), cached, "stopped page replaced the cache");
			assert.equal(v.loadMoreError?.reason, "timeline.dshHostStopped");
			request();
			assert.equal(h.reads.length, 2);
			h.reads[1].resolve({ messages: [row("earlier")], total: 100, nextBefore: 34 });
			await flushMicrotasks();
			v = h.render();
			assert.equal(v.loadMoreError, null);
			assert.deepEqual(
				Array.from(v.visibleMessages, (m) => m.id),
				["earlier", "current"],
			);
		} finally {
			h.host.unmount();
		}
	}
	test("DSH stopped " + source + " keeps the existing page and permits retry", async () => verifyStopped());
	test("stopped-page assertion detects a missing availability check: " + source, async () => {
		await assert.rejects(verifyStopped(true), /stopped page replaced the cache/);
	});
}
test("a runtime rewrite after growth also drops the prefix and rejects late pages", () => {
	const h = harness();
	try {
		const { get, send, prepend } = streamingHistory(h);
		assert.equal(prepend(get().revision), true);
		send({ fileVersion: "2:1000" });
		const rev = get().revision;
		assert.equal(get().history.messages.length, 2);
		send({ fileVersion: "3:700" });
		assert.equal(get().history, undefined);
		assert.equal(prepend(rev), false);
	} finally {
		h.host.unmount();
	}
});

for (const source of ["scroll", "button"])
	for (const prefix of ["none", "same", "older"])
		for (const delayed of [false, true]) {
			test(`older ${source} across append: prefix=${prefix}, delayed=${delayed}`, async () => {
				const h = harness();
				try {
					const { get, send, prepend } = streamingHistory(h);
					const item = (n) => ({ id: "message-" + n, role: "assistant", text: "sample", meta: { entryId: "entry-" + n } });
					if (prefix !== "none") assert.ok(prepend(get().revision));
					if (prefix === "older") send({ fileVersion: "2:1000" });
					const version = get().historyBoundary.fileVersion;
					const n = prefix === "none" ? 10 : 8;
					const v = h.render();
					if (source === "scroll") v.loadTimelinePage("older", () => ["message-" + n]);
					else v.loadMoreMessages("button");
					const req = h.reads.at(-1);
					if (n === 10) assert.equal(req.args[3].beforeEntryId, "entry-10");
					else assert.equal(req.args[1], 8);
					const append = () => send({ fileVersion: "3:1100", messages: [item(10), item(11), item(12)], totalLength: 13 });
					if (delayed) append();
					req.resolve({ messages: [item(n - 2), item(n - 1)], total: 12, nextBefore: n - 2, indexVersion: version });
					await flushMicrotasks();
					if (!delayed) append();
					const view = h.render();
					assert.deepEqual(
						Array.from(view.visibleMessages, (m) => m.id),
						Array.from({ length: 15 - n }, (_, i) => "message-" + (n - 2 + i)),
					);
					assert.equal(get().historyBoundary.fileVersion, "3:1100");
					assert.equal(view.loadMoreError, null);
				} finally {
					h.host.unmount();
				}
			});
		}

for (const [name, change, returned] of [
	["truncate", { fileVersion: "3:700" }, "2:1000"],
	["same-size rewrite", { fileVersion: "3:1000" }, "2:1000"],
	["obsolete prefix version", { fileVersion: "3:1100" }, "1:500"],
	["unknown smaller page", { fileVersion: "3:1100" }, "2:800"],
	["window moved", { fileVersion: "3:1100", windowStartFilePos: 11 }, "2:1000"],
]) {
	test("in-flight prefix cannot cross " + name, async () => {
		const h = harness();
		try {
			const { get, send, prepend } = streamingHistory(h);
			assert.ok(prepend(get().revision));
			send({ fileVersion: "2:1000" });
			h.render().loadMoreMessages("button");
			const request = h.reads.at(-1);
			send(change);
			request.resolve({ messages: [row("stale")], nextBefore: 6, total: 12, indexVersion: returned });
			await flushMicrotasks();
			assert.equal(
				h.render().visibleMessages.some((m) => m.id === "stale"),
				false,
			);
			assert.equal(get().historyBoundary.fileVersion, change.fileVersion);
		} finally {
			h.host.unmount();
		}
	});
}

const sampleRow = (n) => ({ id: "message-" + n, role: "assistant", text: "sample", meta: { entryId: "entry-" + n } });
for (const source of ["jump", "button", "scroll"])
	for (const prefix of ["none", "same", "older"]) {
		test(`${source}: observed versions survive multiple appends (${prefix})`, async () => {
			for (const [observed, release] of [
				[0, 0],
				[0, 1],
				[1, 1],
				[1, 2],
				[2, 5],
				[1, 70],
			]) {
				const h = harness();
				try {
					const { get, send, prepend } = streamingHistory(h);
					if (prefix !== "none") assert.ok(prepend(get().revision));
					if (prefix === "older") send({ fileVersion: "2:1000" });
					const versions = [get().historyBoundary.fileVersion];
					const append = (i) => {
						const fileVersion = 2 + i + ":" + (1000 + i * 100);
						versions.push(fileVersion);
						send({ fileVersion, totalLength: 12 + i, messages: Array.from({ length: i + 2 }, (_, n) => sampleRow(n + 10)) });
					};
					const n = source === "jump" ? 6 : prefix === "none" ? 10 : 8;
					const v = h.render();
					let op;
					if (source === "jump") op = v.loadTimelineEntryPage("entry-4", new AbortController().signal);
					else if (source === "scroll") v.loadTimelinePage("older", () => ["message-" + n]);
					else v.loadMoreMessages("button");
					assert.equal(h.reads.length, 1);
					for (let i = 1; i <= release; i++) append(i);
					h.reads[0].resolve({ messages: [sampleRow(n - 2), sampleRow(n - 1)], total: 12 + observed, nextBefore: n - 2, indexVersion: versions[observed], ...(op ? { nextAfterEntryId: "entry-5" } : {}) });
					if (op) assert.equal(await op, "applied");
					await flushMicrotasks();
					if (release < 2) for (let i = release + 1; i <= 2; i++) append(i);
					const after = h.render();
					assert.equal(after.visibleMessages[0].id, "message-" + (n - 2));
					assert.equal(get().historyBoundary.fileVersion, versions.at(-1));
					assert.equal(get().messages.at(-1).id, "message-" + (11 + Math.max(release, 2)));
					assert.equal(after.loadMoreError, null);
				} finally {
					h.host.unmount();
				}
			}
		});
	}
for (const action of ["abort", "wheel", "rewrite", "truncate", "seam", "unknown", "stale", "replace"]) {
	test("jump cannot cross " + action, async () => {
		const h = harness();
		try {
			const { get, send, prepend } = streamingHistory(h);
			assert.ok(prepend(get().revision));
			send({ fileVersion: "2:1000" });
			const controller = new AbortController(),
				v = h.render();
			const op = v.loadTimelineEntryPage("entry-4", controller.signal);
			if (action === "abort") controller.abort();
			if (action === "wheel") v.noteScrollDirection("older");
			send({ fileVersion: action === "truncate" ? "3:700" : action === "rewrite" ? "3:1000" : "3:1100", ...(action === "seam" ? { windowStartFilePos: 11 } : {}) }, action === "replace" ? 2 : 1);
			h.reads[0].resolve({ messages: [sampleRow(4)], total: 12, nextBefore: 4, nextAfterEntryId: "entry-4", indexVersion: action === "unknown" ? "2:1050" : action === "stale" ? "1:500" : "2:1000" });
			assert.equal(await op, "superseded");
			assert.equal(
				h.render().visibleMessages.some((m) => m.id === "message-4"),
				false,
			);
		} finally {
			h.host.unmount();
		}
	});
}

for (const action of ["restore", "cancel", "switch", "reverse"]) {
	test("late reading after continuous appends: " + action, async () => {
		const h = harness();
		try {
			const { get, send } = streamingHistory(h);
			const ac = new AbortController();
			const view = h.render();
			// SessionMessageTimeline supplies this handler to the saved-reading restore path.
			let pending;
			if (action === "reverse") view.loadTimelinePage("older", () => ["message-10"]);
			else pending = view.loadTimelineEntryPage("entry-4", ac.signal);
			const req = h.reads[0];
			send({ fileVersion: "2:750", messages: [10, 11, 12].map(sampleRow), totalLength: 13 });
			if (action === "cancel") ac.abort();
			if (action === "switch") {
				h.render("other");
				h.render();
			}
			if (action === "reverse") h.render().noteScrollDirection("newer");
			send({ fileVersion: "3:1100", messages: [10, 11, 12, 13].map(sampleRow), totalLength: 14 });
			req.resolve({ indexVersion: "2:750", messages: [sampleRow(4), sampleRow(5)], nextAfterEntryId: "entry-5", nextBefore: 4, total: 13 });
			if (pending) assert.equal(await pending, action === "restore" ? "applied" : "superseded");
			await flushMicrotasks();
			assert.equal(
				h.render().visibleMessages.some((m) => m.id === "message-4"),
				action === "restore",
			);
			assert.equal(get().messages.at(-1).id, "message-13");
			assert.equal(get().historyBoundary.fileVersion, "3:1100");
		} finally {
			h.host.unmount();
		}
	});
}
