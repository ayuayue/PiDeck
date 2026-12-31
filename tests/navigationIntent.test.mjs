import assert from "node:assert/strict";
import test from "node:test";
import { atom, createStore } from "jotai/vanilla";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

const SESSION_ID = "session-a";
/** 确定性宿主：mock React 槽位 + 真实 Jotai store（读走 store.get，写走 store.set）。 */
function harness() {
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
					readRecordMessagePage: (...args) => new Promise((resolve) => reads.push({ args, resolve })),
				},
			},
		},
	};
	const load = createTsSandbox({ stubs, globals: { window: {} } });
	const atoms = load("src/renderer/src/atoms/session-atoms.ts");
	const selectors = load("src/renderer/src/atoms/session-selectors.ts");
	stubs["../atoms"] = { ...atoms, ...selectors };
	const { useSessionTimelineController } = load("src/renderer/src/hooks/useSessionTimelineController.ts");
	store.set(atoms.sessionRecordsAtom, {
		[SESSION_ID]: { id: SESSION_ID, projectId: "project-a", title: "History", source: "pi", backend: "pi", environment: "native", status: "active", filePath: "C:/project/session.jsonl", messageCount: 1, createdAt: 1, updatedAt: 1 },
	});
	store.set(atoms.sessionTabIdsAtom, [SESSION_ID]);
	const render = () => host.render(() => useSessionTimelineController({ sessionId: SESSION_ID }));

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
