import assert from "node:assert/strict";
import test from "node:test";
import { retainMountedSessionIds, SOLO_PANE_KEEP_ALIVE } from "../src/renderer/src/components/session/soloPaneKeepAlive.ts";

test("keeps open tabs up to the cap, newest first", () => {
	assert.equal(SOLO_PANE_KEEP_ALIVE, 6);
	assert.deepEqual(retainMountedSessionIds(["b", "a"], "c", ["a", "b", "c"]), ["c", "b", "a"]);
	assert.deepEqual(retainMountedSessionIds(["f", "e", "d", "c", "b", "a"], "g", ["a", "b", "c", "d", "e", "f", "g"]), ["g", "f", "e", "d", "c", "b"]);
});

test("drops a closed tab and still keeps a session that is not in the tab list yet", () => {
	assert.deepEqual(retainMountedSessionIds(["b", "a"], "a", ["a"]), ["a"]);
	assert.deepEqual(retainMountedSessionIds([], "new", []), ["new"]);
	assert.deepEqual(retainMountedSessionIds(["a"], "", ["a"]), []);
});
