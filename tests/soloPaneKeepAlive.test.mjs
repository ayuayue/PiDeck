import assert from "node:assert/strict";
import test from "node:test";
import { retainMountedSessionIds, SOLO_PANE_KEEP_ALIVE } from "../src/renderer/src/components/session/soloPaneKeepAlive.ts";

test("keeps the active session and the previous one", () => {
	assert.equal(SOLO_PANE_KEEP_ALIVE, 2);
	assert.deepEqual(retainMountedSessionIds(["b", "a"], "a", ["a", "b", "c"]), ["a", "b"]);
	assert.deepEqual(retainMountedSessionIds(["b", "a"], "c", ["a", "b", "c"]), ["c", "b"]);
});

test("drops a closed tab and still keeps a session that is not in the tab list yet", () => {
	assert.deepEqual(retainMountedSessionIds(["b", "a"], "a", ["a"]), ["a"]);
	assert.deepEqual(retainMountedSessionIds([], "new", []), ["new"]);
	assert.deepEqual(retainMountedSessionIds(["a"], "", ["a"]), []);
});
