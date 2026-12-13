import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

test("session search distinguishes unavailable, pending and a completed search with no hits", async () => {
	const host = quickMessageHookHost();
	const requests = [];
	let timeout;
	const { useSessionContentSearch } = createTsSandbox({
		stubs: {
			react: host.react,
			"../desktopApi": {
				desktopApi: {
					sessions: {
						searchContent: () => {
							const request = Promise.withResolvers();
							requests.push(request);
							return request.promise;
						},
					},
				},
			},
		},
		globals: {
			setTimeout: (callback) => {
				timeout = callback;
			},
			clearTimeout: () => {},
		},
	})("src/renderer/src/hooks/useSessionContentSearch.ts");
	const render = (query) => host.render(() => useSessionContentSearch(query));
	assert.equal(render("a"), undefined);
	assert.equal(timeout, undefined);
	assert.equal(render("first"), undefined);
	timeout();
	requests[0].resolve(null);
	await new Promise(setImmediate);
	assert.equal(render("first"), null);
	assert.equal(render("second"), undefined);
	timeout();
	assert.equal(render("third"), undefined);
	timeout();
	const empty = { sessions: [] };
	requests[2].resolve(empty);
	requests[1].reject(new Error("late failure"));
	await new Promise(setImmediate);
	assert.equal(render("third"), empty);
	host.unmount();
});
