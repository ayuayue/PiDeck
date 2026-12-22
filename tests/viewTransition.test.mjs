import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function load(options = {}) {
	const calls = { start: 0, flushed: 0, updated: 0 };
	const root = { dataset: {} };
	const host = Object.hasOwn(options, "host")
		? options.host
		: {
				documentElement: root,
				visibilityState: "visible",
				startViewTransition(callback) {
					calls.start += 1;
					callback();
					return { ready: Promise.resolve(), finished: Promise.resolve() };
				},
			};
	const document = Object.hasOwn(options, "document") ? options.document : host;
	const window = Object.hasOwn(options, "window") ? options.window : { matchMedia: () => ({ matches: false }) };
	const mod = loadTsCommonJs("src/renderer/src/lib/viewTransition.ts", {
		stubs: {
			"react-dom": {
				flushSync(callback) {
					calls.flushed += 1;
					callback();
				},
			},
		},
		globals: { document, window },
	});
	return { mod, calls, root, document };
}

test("runViewTransition falls back to direct update when unsupported or hidden", () => {
	for (const host of [undefined, { documentElement: { dataset: {} }, visibilityState: "visible" }, { documentElement: { dataset: {} }, visibilityState: "hidden", startViewTransition() {} }]) {
		const { mod, calls } = load({ host });
		let updated = 0;
		mod.runViewTransition(() => {
			updated += 1;
		}, "local");
		assert.equal(updated, 1);
		assert.equal(calls.start, 0);
	}
});

test("runViewTransition respects reduced motion from media query and app setting", () => {
	for (const window of [{ matchMedia: () => ({ matches: true }) }, { matchMedia: () => ({ matches: false }) }]) {
		const root = { dataset: window.matchMedia().matches ? {} : { motion: "reduced" } };
		let started = 0;
		const { mod } = load({
			window,
			host: {
				documentElement: root,
				visibilityState: "visible",
				startViewTransition: () => {
					started += 1;
				},
			},
		});
		let updated = 0;
		mod.runViewTransition(() => {
			updated += 1;
		});
		assert.equal(updated, 1);
		assert.equal(started, 0);
	}
});

test("runViewTransition local mode marks root, flushes update and clears mark when finished", async () => {
	let resolveFinished;
	let started = 0;
	const root = { dataset: {} };
	const document = {
		documentElement: root,
		visibilityState: "visible",
		startViewTransition(callback) {
			started += 1;
			assert.equal(root.dataset.vtLocal, "1", "local marker must exist before snapshot");
			callback();
			assert.equal(root.dataset.vtLocal, "1", "marker must survive the update flush until transition finishes");
			return { ready: Promise.resolve(), finished: new Promise((resolve) => (resolveFinished = resolve)) };
		},
	};
	const { mod, calls } = load({ document });
	let updated = 0;
	mod.runViewTransition(() => {
		updated += 1;
	}, "local");
	assert.equal(started, 1);
	assert.equal(calls.flushed, 1);
	assert.equal(updated, 1);
	resolveFinished();
	await Promise.resolve();
	await Promise.resolve();
	assert.equal(root.dataset.vtLocal, undefined);
});

test("runViewTransition swallows ready rejection and cleans up after synchronous throw", async () => {
	const root = { dataset: {} };
	const document = {
		documentElement: root,
		visibilityState: "visible",
		startViewTransition() {
			return { ready: Promise.reject(new Error("Transition was skipped")), finished: Promise.resolve() };
		},
	};
	const { mod } = load({ document });
	mod.runViewTransition(() => {});
	await Promise.resolve();

	const throwingRoot = { dataset: {} };
	const throwingDoc = {
		documentElement: throwingRoot,
		visibilityState: "visible",
		startViewTransition() {
			throw new Error("sync failure");
		},
	};
	const throwing = load({ document: throwingDoc });
	let updated = 0;
	throwing.mod.runViewTransition(() => {
		updated += 1;
	}, "local");
	assert.equal(updated, 1, "sync failure must still apply the update");
	assert.equal(throwingRoot.dataset.vtLocal, undefined, "failed transition must clear local marker");
});

test("runViewTransition global mode keeps root snapshot animated", () => {
	const root = { dataset: {} };
	let started = 0;
	const document = {
		documentElement: root,
		visibilityState: "visible",
		startViewTransition(callback) {
			started += 1;
			callback();
			return { ready: Promise.resolve(), finished: Promise.resolve() };
		},
	};
	const { mod } = load({ document });
	mod.runViewTransition(() => {});
	assert.equal(started, 1);
	assert.equal(root.dataset.vtLocal, undefined);
});
