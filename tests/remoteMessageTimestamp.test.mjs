import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { bindUserEvent, bindRemoteUserMessageTimestamp } = loadTsCommonJs("src/main/pi/remoteMessageTimestamp.ts");
const { StoppedMessageIdentityCache } = loadTsCommonJs("src/main/pi/stoppedMessageIdentity.ts");
const live = (id = "request-1") => ({ id, role: "user", text: "hello", timestamp: 1_700_000_010_000, meta: { requestId: id } });
const persisted = { id: "viewer-history-u1", role: "user", text: "hello", timestamp: 1_700_000_000_000, meta: { entryId: "u1" } };

test("remote event timestamps survive stop despite clock skew while UI identity/time remain unchanged", () => {
	const messages = [live()];
	assert.equal(bindRemoteUserMessageTimestamp(messages, persisted), 0);
	assert.equal(messages[0].timestamp, 1_700_000_010_000);
	assert.equal(messages[0].id, "request-1");
	assert.equal(messages[0].meta.requestId, "request-1");
	const cache = new StoppedMessageIdentityCache();
	cache.capture("remote-key", messages);
	const identity = cache.get("remote-key", "request-1");
	assert.equal(identity.timestamp, persisted.timestamp);
	assert.equal("text" in identity, false);
});

test("duplicate pending messages, mismatched images and invalid events cannot claim a timestamp", () => {
	for (const messages of [[live("one"), live("two")], [{ ...live(), images: [{ type: "image", mimeType: "image/png", data: "AAAA" }] }]]) {
		assert.equal(bindRemoteUserMessageTimestamp(messages, persisted), undefined);
		assert.equal(messages[0].meta.persistedTimestamp, undefined);
	}
	for (const message of [undefined, { ...persisted, role: "assistant" }, { ...persisted, timestamp: NaN }, { ...persisted, text: "different" }]) {
		const messages = [live()];
		assert.equal(bindRemoteUserMessageTimestamp(messages, message), undefined);
		assert.equal(messages[0].meta.persistedTimestamp, undefined);
	}
});

test("a claimed previous prompt and projected history cannot absorb the next identical prompt event", () => {
	const messages = [live("old")];
	assert.equal(bindRemoteUserMessageTimestamp(messages, persisted), 0);
	messages.push({ ...persisted }, live("new"));
	assert.equal(bindRemoteUserMessageTimestamp(messages, { ...persisted, timestamp: persisted.timestamp + 1000 }), 2);
	assert.equal(messages[0].meta.persistedTimestamp, persisted.timestamp);
	assert.equal(messages[2].meta.persistedTimestamp, persisted.timestamp + 1000);
	assert.equal(bindRemoteUserMessageTimestamp(messages, persisted), undefined);
});

test("invalid persisted meta timestamps do not poison local identity capture", () => {
	for (const timestamp of [undefined, NaN, Infinity, "not a number"]) {
		const cache = new StoppedMessageIdentityCache();
		const message = { ...live(), meta: { persistedTimestamp: timestamp } };
		cache.capture("local", [message]);
		assert.equal(cache.get("local", message.id).timestamp, message.timestamp);
	}
});

test("interleaved user events correct their own original rows", () => {
	const { bindUserEvent } = loadTsCommonJs("src/main/pi/remoteMessageTimestamp.ts");
	const owner = {},
		a = live("one"),
		b = { ...live("two"), text: "other" },
		rows = [a, b];
	bindUserEvent(owner, rows, "message_start", a, 11);
	bindUserEvent(owner, rows, "message_start", b, 12);
	bindUserEvent(owner, rows, "message_end", a, 21);
	bindUserEvent(owner, rows, "message_end", b, 22);
	assert.deepEqual(
		rows.map((r) => r.meta.persistedTimestamp),
		[21, 22],
	);
});

for (const outcome of ["both", "reverse", "reject", "handled"]) {
	test("an unacknowledged same-text event cannot be stolen by the next start: " + outcome, () => {
		const {
			bindUserEvent,
			trackPromptHistory,
			mergeHistoryWithPreservedMessages: merge,
			stabilizeReloadedMessageIds: stable,
			StoppedMessageIdentityCache: Cache,
		} = loadTsCommonJs("src/main/pi/remoteMessageTimestamp.ts", {
			rewriteSource: (s, p) => (p.endsWith("remoteMessageTimestamp.ts") ? s + '\nexport {trackPromptHistory,mergeHistoryWithPreservedMessages,stabilizeReloadedMessageIds} from "./historyMessages"; export {StoppedMessageIdentityCache} from "./stoppedMessageIdentity";' : s),
		});
		const runtime = {},
			a = live("A"),
			b = live("B"),
			rows = [a, b],
			ackA = trackPromptHistory(a),
			ackB = trackPromptHistory(b);
		const history = [0, 1].map((i) => ({ ...persisted, id: "disk" + i, timestamp: a.timestamp + 100 + i, meta: { entryId: "e" + i } }));
		const emit = (i) => {
			for (const phase of ["message_start", "message_end"]) bindUserEvent(runtime, rows, phase, history[i], history[i].timestamp);
		};
		emit(0);
		if (outcome === "reject" || outcome === "handled") {
			ackA(outcome === "handled", { disposition: "handled" });
			rows.shift();
			ackB(true, { disposition: "queued" });
			const retry = live("A");
			rows.push(retry);
			trackPromptHistory(retry)(true, { disposition: "queued" });
			emit(1);
			assert.deepEqual(
				rows.map((r) => r.meta.persistedTimestamp),
				history.map((r) => r.timestamp),
			);
			assert.deepEqual(
				Array.from(stable(rows, merge(history, rows, 1)), (r) => r.id),
				["B", "A"],
			);
		} else {
			const [first, last] = outcome === "both" ? [ackA, ackB] : [ackB, ackA];
			first(true, { disposition: "started" });
			emit(1);
			last(true, { disposition: "started" });
			assert.deepEqual(
				rows.map((r) => r.meta.persistedTimestamp),
				[undefined, undefined],
			);
			assert.deepEqual(
				Array.from(stable(rows, merge(history, rows, 1)), (r) => r.id),
				["disk0", "disk1"],
			);
			const cache = new Cache();
			cache.capture("session", rows);
			assert.equal(cache.list("session").length, 0);
		}
	});
}

test("elimination between start and end corrects only the surviving request", () => {
	const { bindUserEvent, trackPromptHistory } = loadTsCommonJs("src/main/pi/remoteMessageTimestamp.ts", { rewriteSource: (s, p) => (p.endsWith("remoteMessageTimestamp.ts") ? s + '\nexport {trackPromptHistory} from "./historyMessages";' : s) });
	const owner = {},
		a = live("A"),
		b = live("B"),
		rows = [a, b],
		ackA = trackPromptHistory(a),
		ackB = trackPromptHistory(b);
	bindUserEvent(owner, rows, "message_start", persisted, 100);
	ackB(true, { disposition: "queued" });
	ackA(true, { disposition: "handled" });
	bindUserEvent(owner, rows, "message_end", persisted, 101);
	assert.equal(a.meta.persistedTimestamp, undefined);
	assert.equal(b.meta.persistedTimestamp, 101);
});

for (const mode of ["same", "reverse", "tied", "steer overtakes", "unknown", "reload", "between", "between reverse"]) {
	test("an unresolved earlier delivery reserves queue capacity across prefixes: " + mode, () => {
		const {
			bindUserEvent,
			trackPromptHistory,
			mergeHistoryWithPreservedMessages: merge,
			stabilizeReloadedMessageIds: stable,
		} = loadTsCommonJs("src/main/pi/remoteMessageTimestamp.ts", { rewriteSource: (s, p) => (p.endsWith("remoteMessageTimestamp.ts") ? s + '\nexport {trackPromptHistory,mergeHistoryWithPreservedMessages,stabilizeReloadedMessageIds} from "./historyMessages";' : s) });
		const runtime = {},
			a = live("A"),
			b = live("B"),
			c = live("C");
		const overtakes = mode === "steer overtakes";
		a.meta.streamingBehavior = b.meta.streamingBehavior = overtakes ? "followUp" : "steer";
		c.meta.streamingBehavior = "steer";
		let rows = [a, b];
		const accept = rows.map((row) => trackPromptHistory(row));
		const history = [0, 1, 2].map((i) => ({ ...persisted, id: "disk" + i, timestamp: a.timestamp + 100 + (mode === "tied" ? 0 : i), meta: { entryId: "e" + i } }));
		const emit = (i) => {
			for (const phase of ["message_start", "message_end"]) bindUserEvent(runtime, rows, phase, history[i], history[i].timestamp);
		};
		const snapshot = (n) => {
			const page = history.slice(0, n);
			const next = stable(rows, merge(page, rows, 1, page));
			assert.equal(next.length, 3);
			const third = next.find((r) => r.id === "C");
			if (n === 1 || (!overtakes && n === 2)) {
				assert.ok(third, "C must remain live");
				assert.equal(third.meta.entryId, undefined);
			} else if (!mode.startsWith("between") && mode !== "unknown") assert.equal(third?.meta.entryId, overtakes ? "e1" : "e2");
			else assert.equal(third, undefined);
			assert.equal(next[0].id, "disk0");
			if (mode === "reload") rows = next;
		};
		emit(0);
		if (mode.endsWith("reverse")) accept.reverse();
		const between = mode.startsWith("between");
		const receipt = mode === "unknown" ? {} : { disposition: "queued" };
		accept[0](true, receipt);
		if (!between) accept[1](true, receipt);
		rows.push(c);
		trackPromptHistory(c)(true, receipt);
		if (between) accept[1](true, receipt);
		snapshot(1);
		emit(1);
		snapshot(2);
		emit(2);
		if (mode !== "reload") snapshot(2);
		snapshot(3);
		assert.equal(c.meta.persistedTimestamp, between || mode === "unknown" ? undefined : history[overtakes ? 1 : 2].timestamp);
		assert.deepEqual([a.meta.persistedTimestamp, b.meta.persistedTimestamp], [undefined, undefined]);
	});
}

test("a timestamp-less user start releases only a uniquely identified queued prompt", () => {
	const pending = () => ({ ...live(), meta: { queuedDuringRun: true } });
	const rows = [pending(), pending()];
	assert.equal(bindUserEvent({}, rows, "message_start", persisted, undefined), undefined);
	assert.ok(rows.every((row) => row.meta.queuedDuringRun));
	rows.pop();
	assert.equal(bindUserEvent({}, rows, "message_start", persisted, undefined), 0);
	assert.equal(rows[0].meta.queuedDuringRun, false);
	assert.equal(rows[0].meta.persistedTimestamp, undefined);
});
