import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { SessionDisplayPaging, indexActiveMessages } = loadTsCommonJs("src/main/pi/sessionReader/sessionDisplayPaging.ts");

/** 200 轮 × 2 条 = 400 条消息，role 交替。 */
const buildIndex = (rounds) => {
	const entries = [];
	for (let i = 0; i < rounds; i += 1) {
		entries.push({ id: "u" + i, parentId: i === 0 ? null : "a" + (i - 1), type: "message", offset: 0, byteLength: 1, hasMessage: true, role: "user" });
		entries.push({ id: "a" + i, parentId: "u" + i, type: "message", offset: 0, byteLength: 1, hasMessage: true, role: "assistant" });
	}
	const messages = entries.map((entry, position) => ({ id: "m" + position, role: entry.role, text: "t" + position, meta: { entryId: entry.id } }));
	return {
		index: {
			hostPath: "s.jsonl",
			size: 1,
			mtimeMs: 1,
			hasCompaction: false,
			entries: new Map(entries.map((entry) => [entry.id, entry])),
			activeBranch: entries,
			...indexActiveMessages(entries),
			metadata: {},
			contextEdits: { excludedEntryIds: [], replacedEntryIds: [], replacementText: new Map() },
		},
		messages,
	};
};

const makePaging = (index, messages) => {
	const host = {
		getDisplayIndex: async () => index,
		convertMessages: (_agentId, raw) => raw,
		readSessionMessages: async (_path, entries) => entries.map((entry) => messages[index.activeMessageEntries.indexOf(entry)]).filter(Boolean),
		scanCompactions: async () => ({ cards: [] }),
		cards: {
			buildCustomMessageCards: async () => [],
			applyCustomMessageCards: (list) => list,
			convertCompactionPageMessages: async (_i, _a, raw) => raw,
			resolveCompactionInsertOffset: () => undefined,
		},
		translate: () => "",
		maxPageWindowEntries: 8000,
		maxTurnPageSize: 200,
	};
	return new SessionDisplayPaging(host);
};

test("directory turn 90 is anchored by its entry, not the raw message rank", async () => {
	const { index, messages } = buildIndex(200);
	const paging = makePaging(index, messages);
	for (const [beforeEntryId, beforeTurnRank] of [
		[undefined, 89],
		["u89", 99],
	]) {
		const page = await paging.readSessionDisplayTurnPage("s.jsonl", "_viewer", 1, 40, beforeEntryId, { beforeTurnRank, includeBeforeEntry: true });
		assert.equal(page.messages[0].meta.entryId, "u50");
		assert.equal(page.messages.at(-2).meta.entryId, "u89");
		assert.equal(page.messages.at(-2).meta._piDeckTurnIndex, 90);
		assert.equal(page.nextAfterRank, 180);
	}
});

test("entry and message aliases share a rank without adding skip-list nodes", () => {
	const entries = ["a", "b", "c"].map((id, i) => ({ id, type: "message", hasMessage: true, messageId: ["b", "same", "same"][i] }));
	const { activeMessageList: list, activeMessagePositionById: lookup } = indexActiveMessages(entries);
	assert.equal(list.size, 3);
	assert.equal(lookup.get("e:b"), 1);
	assert.equal(lookup.get("m:b"), 0);
	assert.equal(lookup.get("m:same"), 2);
	assert.ok(!lookup.has("b"));
	assert.equal(lookup.size, 5);
	assert.equal(
		lookup
			.toEntries()
			.map((x) => x.member)
			.join(","),
		"e:a,m:b,e:b,e:c,m:same",
	);
});

test("beforeRank 与 before 同时给时，名次优先（跳转不被旧游标带回开头）", async () => {
	const { index, messages } = buildIndex(200);
	const paging = makePaging(index, messages);
	const page = await paging.readSessionDisplayTurnPage("s.jsonl", "_viewer", 1, 40, undefined, { beforeTurnRank: 200 });
	const startIndex = Number(String(page.messages[0]?.meta?.entryId ?? "").replace(/^[ua]/, ""));
	assert.ok(startIndex >= 160, "超出尾部范围的轮次名次没有钳到会话末尾：" + startIndex);
});
