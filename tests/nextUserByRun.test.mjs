import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { buildNextUserMessageByRunId } = loadTsCommonJs("src/renderer/src/components/session/timeline/nextUserByRun.ts");

function userItem(id) {
	return { kind: "message", id, message: { id, role: "user", text: `user-${id}`, timestamp: 1 } };
}
function run(id) {
	return { kind: "agent-run", id, items: [], startedAt: 1, endedAt: 2 };
}

test("maps each run to the nearest following user message; last run has no anchor (clone path)", () => {
	const u1 = userItem("u1");
	const u2 = userItem("u2");
	const map = buildNextUserMessageByRunId([u1, run("r1"), u2, run("r2")]);
	assert.equal(map.get("r1"), u2.message);
	assert.equal(map.has("r2"), false);
});

test("ignores non-user items between run and next user, and picks the immediate next user when several users are adjacent", () => {
	const uC = userItem("uC");
	const uD = userItem("uD");
	const toolLike = { kind: "tool-group", id: "g1" };
	// r1 与后续用户之间隔着非用户条目，且后面紧挨着两条 user：取紧邻 run 之后的第一条 user（uC）
	const map = buildNextUserMessageByRunId([run("r1"), toolLike, uC, uD]);
	assert.equal(map.get("r1"), uC.message);
});

test("empty or user-only timeline yields empty map", () => {
	assert.equal(buildNextUserMessageByRunId([]).size, 0);
	assert.equal(buildNextUserMessageByRunId([userItem("u1")]).size, 0);
});

test("a page tail cannot clone the session before the next user is loaded", () => {
	const { replyForkProps } = loadTsCommonJs("src/renderer/src/components/session/timeline/nextUserByRun.ts");
	const fork = () => {},
		r = run("r"),
		next = userItem("u2");
	const action = (items, more) => replyForkProps(buildNextUserMessageByRunId(items).get(r.id), more, fork);
	assert.equal(action([r], true).onForkAssistantTurn, undefined);
	assert.equal(action([r], false).onForkAssistantTurn, fork);
	for (const more of [true, false]) {
		const ready = action([r, next], more);
		assert.equal(ready.onForkAssistantTurn, fork);
		assert.equal(ready.forkNextUserMessage, next.message);
	}
	assert.equal(replyForkProps(next.message, false, undefined).onForkAssistantTurn, undefined);
});

test("isTailUserMessageInCacheEntry treats older pages and isolated windows as non-tail", () => {
	const { isTailUserMessageInCacheEntry } = loadTsCommonJs("src/renderer/src/components/session/timeline/nextUserByRun.ts");
	const messages = [
		{ id: "u1", role: "user", text: "first", timestamp: 1 },
		{ id: "a1", role: "assistant", text: "ok", timestamp: 2 },
		{ id: "u2", role: "user", text: "second", timestamp: 3 },
		{ id: "a2", role: "assistant", text: "done", timestamp: 4 },
	];
	assert.equal(isTailUserMessageInCacheEntry(undefined, "u2"), false);
	assert.equal(isTailUserMessageInCacheEntry({ messages: [] }, "u2"), false);
	assert.equal(isTailUserMessageInCacheEntry({ messages }, "missing"), false);
	assert.equal(isTailUserMessageInCacheEntry({ messages }, "u1"), false);
	assert.equal(isTailUserMessageInCacheEntry({ messages }, "u2"), true);
	assert.equal(isTailUserMessageInCacheEntry({ messages, page: { nextAfterEntryId: "e-next" } }, "u2"), false);
	assert.equal(isTailUserMessageInCacheEntry({ messages, history: { nextAfterEntryId: "h-next" } }, "u2"), false);
	assert.equal(isTailUserMessageInCacheEntry({ messages, history: { isolated: true } }, "u2"), false);
});

test("resolveTailUserActions suppresses tail resend markers when newer pages exist", () => {
	const { resolveTailUserActions } = loadTsCommonJs("src/renderer/src/components/session/timeline/nextUserByRun.ts");
	const normal = [
		{ id: "u1", role: "user", text: "first", timestamp: 1 },
		{ id: "a1", role: "assistant", text: "ok", timestamp: 2, meta: { done: true } },
		{ id: "u2", role: "user", text: "second", timestamp: 3 },
		{ id: "a2", role: "assistant", text: "done", timestamp: 4, meta: { stopReason: "stop" } },
	];
	const failed = [
		{ id: "u1", role: "user", text: "first", timestamp: 1 },
		{ id: "u2", role: "user", text: "second", timestamp: 3 },
		{ id: "e1", role: "error", text: "boom", timestamp: 4 },
	];
	const aborted = [
		{ id: "u1", role: "user", text: "first", timestamp: 1 },
		{ id: "u2", role: "user", text: "second", timestamp: 3 },
		{ id: "a2", role: "assistant", text: "partial", timestamp: 4 },
		{ id: "s1", role: "system", text: "aborted", timestamp: 5, meta: { i18nKey: "app.abortRequested" } },
	];

	const tailNormal = resolveTailUserActions(normal, false);
	assert.equal(tailNormal.lastUserMessageId, "u2");
	assert.equal(tailNormal.resendableMessageIds.size, 0);

	const tailFailed = resolveTailUserActions(failed, false);
	assert.equal(tailFailed.lastUserMessageId, "u2");
	assert.deepEqual([...tailFailed.resendableMessageIds], ["u2"]);

	const tailAborted = resolveTailUserActions(aborted, false);
	assert.equal(tailAborted.lastUserMessageId, "u2");
	assert.deepEqual([...tailAborted.resendableMessageIds], ["u2"]);

	for (const sample of [normal, failed, aborted]) {
		const paged = resolveTailUserActions(sample, true);
		assert.equal(paged.lastUserMessageId, undefined);
		assert.equal(paged.resendableMessageIds.size, 0);
	}
});
