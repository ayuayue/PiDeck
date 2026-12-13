import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { mergeRenderMessages } = loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts", {
	stubs: { "../../session/composer/chips": { formatFilePathRef: (path) => path } },
});

function message(id, entryId, text = id) {
	return { id, agentId: "agent", role: "assistant", text, timestamp: 1, meta: { entryId } };
}

function run(id, items) {
	return { kind: "agent-run", id, items: items.map((item) => ({ kind: "message", message: item })), startedAt: 1, endedAt: 2, askWaitMs: 0, askPending: false };
}

test("overlapping live run bridges history runs and preserves history-only entries across the next update", () => {
	const history = [run("history-1", [message("a", "a")]), run("history-2", [message("history-only", "history-only"), message("b", "b")])];
	const firstWindow = [run("live-1", [message("a", "a", "updated a"), message("b", "b", "updated b")])];
	const first = mergeRenderMessages(history, firstWindow);

	assert.equal(first.length, 1);
	assert.equal(first[0].id, "history-1");
	assert.deepEqual(
		Array.from(first[0].items, (item) => item.message.meta.entryId),
		["a", "history-only", "b"],
	);
	assert.equal(first[0].items[0].message.text, "updated a");
	assert.equal(first[0].items[2].message.text, "updated b");

	const second = mergeRenderMessages(first, [run("live-2", [message("a", "a", "updated a again"), message("b", "b", "updated b again"), message("c", "c")])]);
	assert.equal(second.length, 1);
	assert.deepEqual(
		Array.from(second[0].items, (item) => item.message.meta.entryId),
		["a", "history-only", "b", "c"],
	);
	assert.equal(second[0].items[0].message.text, "updated a again");
	assert.equal(second[0].items[2].message.text, "updated b again");
});

test("overlapping runs preserve hidden file messages used by the run summary", () => {
	const history = [{ ...run("history", [message("visible", "visible")]), hiddenFileMessages: [message("file-a", "file-a")] }];
	const window = [{ ...run("live", [message("visible", "visible", "updated")]), hiddenFileMessages: [message("file-a", "file-a", "updated file-a"), message("file-b", "file-b")] }];
	const merged = mergeRenderMessages(history, window);

	assert.equal(merged.length, 1);
	assert.deepEqual(
		Array.from(merged[0].hiddenFileMessages, (message) => message.meta.entryId),
		["file-a", "file-b"],
	);
	assert.equal(merged[0].hiddenFileMessages[0].text, "updated file-a");
});

test("non-overlapping historical and live runs retain their original order", () => {
	// 位置判据：history 覆盖位置 0，live 覆盖位置 5 —— 2..4 没加载，必须插断层。
	const at = (id, seq) => ({ ...message(id + "-message", id + "-entry"), meta: { entryId: id + "-entry", _piDeckMsgSeq: seq } });
	const history = [run("old", [at("old", 0)])];
	const live = run("new", [at("new", 5)]);
	// 2026-12 起：两段没有任何共同身份 = 中间那段没加载，界面必须插断层占位
	// （用户反馈「跳转到很早的轮之后，前后文接不上」）。这条断言守的是「谁在前谁在后」，
	// 所以先把断层滤掉再比顺序，不把断层当成乱序。
	const order = Array.from(mergeRenderMessages(history, [live]))
		.filter((item) => item.kind !== "gap")
		.map((item) => item.id);
	assert.deepEqual(order, ["old", "new"]);
	// 也守一下断层确实在：两段不相接却没占位，就是另一种「乱」。
	assert.ok(
		Array.from(mergeRenderMessages(history, [live])).some((item) => item.kind === "gap"),
		"两段没有共同消息时应插入断层占位",
	);
});

test("local message sequences do not reorder separate runs", () => {
	const sequenced = (id) => ({ ...message(id, id), meta: { entryId: id, _piDeckMsgSeq: 0 } });
	const history = [run("earlier", [sequenced("earlier-message")])];
	const live = run("later", [sequenced("later-message")]);

	const order = Array.from(mergeRenderMessages(history, [live]))
		.filter((item) => item.kind !== "gap")
		.map((item) => item.id);
	assert.deepEqual(order, ["earlier", "later"]);
});

test("sequence metadata restores an omitted historical item between overlapping live items", () => {
	const sequenced = (id, sequence) => ({ ...message(id, id), meta: { entryId: id, _piDeckMsgSeq: sequence } });
	const history = [run("history", [sequenced("a", 1), sequenced("c", 3)])];
	const window = [run("live", [sequenced("a", 1), sequenced("b", 2), sequenced("c", 3)])];
	const merged = mergeRenderMessages(history, window);

	assert.deepEqual(
		Array.from(merged[0].items, (item) => item.message.meta.entryId),
		["a", "b", "c"],
	);
});

test("messages without sequence metadata retain their input order", () => {
	const withoutSequence = (id) => ({ ...message(id, id), meta: { entryId: id } });
	const history = [run("history", [withoutSequence("c")])];
	const window = [run("live", [withoutSequence("a"), withoutSequence("b"), withoutSequence("c")])];
	const merged = mergeRenderMessages(history, window);

	assert.deepEqual(
		Array.from(merged[0].items, (item) => item.message.meta.entryId),
		["c", "a", "b"],
	);
});
