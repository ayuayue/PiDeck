import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 判据：按名次取一页，主进程返回的消息必须来自**该名次附近**，而不是会话开头。
 *
 * 背景（实测 2026-12-11）：目录输入 10/50/90/…/500 跳转后，DOM 里 data-turn-index 恒为 1、2；
 * 但渲染层探针显示 jumpToRank 收到并传出了正确名次。所以断层在主进程这一侧：
 * beforeRank 有没有真正变成页边界。
 *
 * 这里用最小 host 直接调 SessionDisplayPaging，把这条链路钉住。
 * 反面样本（能红）：忽略 options.beforeRank、只认 before；或把 beforeRank 当「页首下标」。
 */
const { SessionDisplayPaging } = loadTsCommonJs("src/main/pi/sessionReader/sessionDisplayPaging.ts");
const { SkipListIndex } = loadTsCommonJs("src/shared/indexing/skipList.ts");

/** 200 轮 × 2 条 = 400 条消息，role 交替。 */
const buildIndex = (rounds) => {
	const entries = [];
	for (let i = 0; i < rounds; i += 1) {
		entries.push({ id: "u" + i, parentId: i === 0 ? null : "a" + (i - 1), type: "message", offset: 0, byteLength: 1, hasMessage: true, role: "user" });
		entries.push({ id: "a" + i, parentId: "u" + i, type: "message", offset: 0, byteLength: 1, hasMessage: true, role: "assistant" });
	}
	const positions = new SkipListIndex();
	entries.forEach((entry, position) => positions.add("e:" + entry.id, position));
	const messages = entries.map((entry, position) => ({ id: "m" + position, role: entry.role, text: "t" + position, meta: { entryId: entry.id } }));
	return {
		index: {
			hostPath: "s.jsonl",
			size: 1,
			mtimeMs: 1,
			hasCompaction: false,
			entries: new Map(entries.map((entry) => [entry.id, entry])),
			activeBranch: entries,
			activeMessageEntries: entries,
			activeMessagePositionById: positions.asLookup(),
			metadata: {},
			contextEdits: new Map(),
			activeMessageList: positions,
		},
		messages,
	};
};

const makePaging = (index, messages) => {
	const host = {
		getDisplayIndex: async () => index,
		convertMessages: (_agentId, raw) => raw,
		readSessionMessages: async () => messages,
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

test("beforeRank=90 取回的消息必须靠近第 45 轮，而不是会话开头", async () => {
	const { index, messages } = buildIndex(200);
	const paging = makePaging(index, messages);
	try {
		var page = await paging.readSessionDisplayTurnPage("s.jsonl", "_viewer", 90, 40, undefined, { beforeRank: 90 });
	} catch (error) {
		console.log("THROW " + String(error).slice(0, 300));
		throw error;
	}
	assert.ok(page.messages.length > 0, "返回空页");
	// 每轮 2 条：名次 90 ≈ 第 45 轮。允许一整页的偏差。
	const first = page.messages[0];
	const startIndex = Number(String(first.meta?.entryId ?? "").replace(/^[ua]/, ""));
	assert.ok(startIndex >= 40, "起点仍在会话开头（名次没生效）：" + startIndex);
});

test("beforeRank 与 before 同时给时，名次优先（跳转不被旧游标带回开头）", async () => {
	const { index, messages } = buildIndex(200);
	const paging = makePaging(index, messages);
	const page = await paging.readSessionDisplayTurnPage("s.jsonl", "_viewer", 1, 40, undefined, { beforeRank: 300 });
	const startIndex = Number(String(page.messages[0]?.meta?.entryId ?? "").replace(/^[ua]/, ""));
	assert.ok(startIndex >= 200, "before 抢走了名次：" + startIndex);
});
