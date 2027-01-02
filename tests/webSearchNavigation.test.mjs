import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { navigateWebSearch, shareOlderRead } = loadTsCommonJs("src/renderer/src/web/webSearchNavigation.ts");
for (const kind of ["control", "switch", "new-target", "failure", "empty-progress", "empty-stuck", "stale-error"]) {
	test("web search " + kind, async () => {
		let release;
		const gate = new Promise((r) => (release = r));
		let calls = 0,
			active = true,
			cursor = 100;
		const seen = [],
			errors = [],
			loaded = new Set(["B"]),
			intent = { current: 0 };
		const jump = (id) =>
			navigateWebSearch({
				intent,
				limit: 5,
				active: () => active,
				cursor: () => cursor,
				jump: () => {
					if (!loaded.has(id)) return false;
					seen.push(id);
					return true;
				},
				load: async () => {
					calls++;
					await gate;
					if (kind === "failure" || kind === "stale-error") return false;
					if (kind === "empty-stuck") return true;
					if (kind === "empty-progress" && calls === 1) {
						cursor = 50;
						return true;
					}
					cursor = null;
					loaded.add("A");
					return true;
				},
				frame: async () => {},
				failed: () => errors.push(id),
			});
		const a = jump("A");
		if (kind === "switch") active = false;
		const newer = kind === "new-target" || kind === "stale-error";
		if (newer) await jump("B");
		release();
		await a;
		const failed = ["failure", "empty-stuck"].includes(kind);
		assert.equal(calls, kind === "empty-progress" ? 2 : 1);
		assert.deepEqual(seen, newer ? ["B"] : failed || kind === "switch" ? [] : ["A"]);
		assert.deepEqual(errors, failed ? ["A"] : []);
	});
}

test("only consumers of the same session, snapshot and cursor share an in-flight read", async () => {
	let reads = 0;
	const slot = { current: undefined },
		snapshot = {};
	const read = async () => ++reads;
	const initial = shareOlderRead(slot, "one", snapshot, 30, read);
	assert.equal(shareOlderRead(slot, "one", snapshot, 30, read), initial);
	assert.notEqual(shareOlderRead(slot, "two", snapshot, 30, read), initial);
	assert.equal(await shareOlderRead(slot, "two", snapshot, 20, read).result, 3);
	assert.equal(await shareOlderRead(slot, "two", {}, 20, read).result, 4);
});

test("search feedback is settled by its current owner only, including a resident hit", async () => {
	const intent = { current: 0 },
		events = [];
	let release;
	const gate = new Promise((r) => (release = r));
	const opts = { intent, active: () => true, limit: 1, jump: () => false, cursor: () => null, load: async () => false, frame: async () => {}, failed: () => events.push("retry"), settled: (state) => events.push(state) };
	await navigateWebSearch(opts);
	let cursor = 3;
	await navigateWebSearch({
		...opts,
		cursor: () => cursor,
		load: async () => {
			cursor--;
			return true;
		},
	});
	await navigateWebSearch({ ...opts, cursor: () => 1 });
	const stale = navigateWebSearch({ ...opts, cursor: () => 2, load: () => gate });
	await navigateWebSearch({ ...opts, jump: () => true });
	release(false);
	await stale;
	assert.deepEqual(events, ["exhausted", "limit", "retry", "found"]);
});

test("older cursors must move backwards or explicitly exhaust the page", () => {
	const { olderCursorAdvanced } = loadTsCommonJs("src/renderer/src/web/webSearchNavigation.ts");
	for (const value of [null, 0, 3]) assert.equal(olderCursorAdvanced(4, value), true);
	for (const value of [undefined, 4, 5, -1, NaN, 1.5]) assert.equal(olderCursorAdvanced(4, value), false);
});
