import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { readTimelineJumpPage } = loadTsCommonJs("src/renderer/src/components/session/timeline/useJumpPageFetch.ts");

function ports({ page, read, accepted = true, deferPlainToolBodies } = {}) {
	const calls = { read: [], writes: [] };
	const input = {
		sessionId: "session",
		entryId: "target-entry",
		revision: 7,
		isCurrent: () => true,
		deferPlainToolBodies,
		readRecordMessagePage: async (...args) => {
			calls.read.push(args);
			return read ? read() : (page ?? { messages: [{ id: "projected", meta: { entryId: "target-entry" } }], nextBefore: 8 });
		},
		prependHistoryPage: (next) => {
			calls.writes.push(next);
			return accepted;
		},
	};
	return { input, calls };
}

test("remote address limit preserves the page and never masquerades as a local failure", async () => {
	for (const [error, expected] of [
		["REMOTE_TIMELINE_ADDRESS_WINDOW_LIMIT", "remote-limit"],
		["DSH_TIMELINE_ADDRESS_WINDOW_LIMIT", "remote-limit"],
		["local file too large", "unavailable"],
	]) {
		const { input, calls } = ports({
			read: () => {
				throw new Error(error);
			},
		});
		assert.equal(await readTimelineJumpPage(input), expected);
		assert.equal(calls.writes.length, 0);
	}
});
test("exact navigation uses one bounded inclusive source page for either body-read capability", async () => {
	for (const defer of [true, undefined]) {
		const { input, calls } = ports({ deferPlainToolBodies: defer });
		assert.equal(await readTimelineJumpPage(input), "applied");
		assert.equal(calls.read.length, 1);
		const [session, before, count, options] = calls.read[0];
		assert.equal(session, "session");
		assert.equal(before, undefined);
		assert.ok(count > 0 && count <= 64);
		assert.equal(options.beforeEntryId, "target-entry");
		assert.equal(options.includeBeforeEntry, true);
		assert.equal(options.deferPlainToolBodies, defer);
		assert.equal(calls.writes[0].expectedRevision, 7);
		assert.equal(calls.writes[0].targetEntryId, "target-entry");
		assert.equal(calls.writes[0].replace, true);
	}
});

test("missing, unsupported, and failed exact pages do not replace current reading data", async () => {
	for (const options of [{ page: { messages: [{ id: "target-entry" }], nextBefore: null } }, { page: { messages: [], nextBefore: null, unavailable: "dsh-host-stopped" } }, { read: () => Promise.reject(new Error("source error")) }]) {
		const { input, calls } = ports(options);
		assert.equal(await readTimelineJumpPage(input), "unavailable");
		assert.equal(calls.read.length, 1);
		assert.equal(calls.writes.length, 0);
	}
});

test("response from a superseded request does not write and a changed revision never retries", async () => {
	for (const rejectAtCommit of [false, true]) {
		let release;
		let current = true;
		const { input, calls } = ports({ accepted: !rejectAtCommit, read: () => new Promise((resolve) => (release = resolve)) });
		const result = readTimelineJumpPage({ ...input, isCurrent: () => current });
		if (!rejectAtCommit) current = false;
		release({ messages: [{ id: "after", meta: { entryId: "target-entry" } }] });
		assert.equal(await result, "superseded");
		assert.equal(calls.read.length, 1);
		assert.equal(calls.writes.length, Number(rejectAtCommit));
	}
});

test("late DSH limit does not notify after a new jump", async () => {
	let current = true;
	const { input, calls } = ports({
		read: () => {
			current = false;
			throw Error("DSH_TIMELINE_ADDRESS_WINDOW_LIMIT");
		},
	});
	assert.equal(await readTimelineJumpPage({ ...input, isCurrent: () => current }), "superseded");
	assert.equal(calls.writes.length, 0);
});
