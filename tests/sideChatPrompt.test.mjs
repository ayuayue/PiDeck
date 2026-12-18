import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { atom, createStore } from "jotai";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { buildSideChatContextBlock, resolveSideChatDisplayTitle, resolveSideChatTarget, appendFileRefToDraft, composeSideChatPendingContext, extractCompletedSideChatTurns, buildIncrementalSideChatSummary } = loadTsCommonJs("src/renderer/src/utils/sideChatPrompt.ts");
const { formatSideContextBlock, stripSideContextBlocks, replaceExpandedRefBlocksWithLabels, textForSessionTitle, looksLikeExpandedRefBlockTitle } = loadTsCommonJs("src/shared/expandedRefBlocks.ts");
const { buildBubbleRefSegments, rehydrateDraftFromMessage } = loadTsCommonJs("src/renderer/src/components/session/composer/quoteChip.ts");
const { resolveComposerSendButtonState } = loadTsCommonJs("src/renderer/src/utils/composerSendButton.ts");

test("buildSideChatContextBlock keeps recent user/assistant messages and truncates cleanly", () => {
	assert.equal(buildSideChatContextBlock([]), null);
	assert.equal(buildSideChatContextBlock([{ role: "tool", text: "ignored" }]), null);

	const block = buildSideChatContextBlock(
		[
			{ role: "user", text: "第一句" },
			{ role: "tool", text: "工具输出应跳过" },
			{ role: "assistant", text: "第一答" },
			{ role: "user", text: "第二句" },
		],
		{ maxMessages: 2, title: "背景：", userLabel: "U", assistantLabel: "A" },
	);
	assert.equal(block, "背景：\nA：第一答\nU：第二句");

	const capped = buildSideChatContextBlock(
		[
			{ role: "user", text: "a".repeat(300) },
			{ role: "assistant", text: "b".repeat(300) },
		],
		{ maxChars: 120, userLabel: "U", assistantLabel: "A" },
	);
	assert.ok(capped.startsWith("A："));
	assert.ok(capped.endsWith("…"));
});

test("resolveSideChatDisplayTitle skips default placeholder and dirty quote XML once first user text exists", () => {
	const defaultTitle = "新建侧边提问";
	assert.equal(resolveSideChatDisplayTitle(defaultTitle, [], defaultTitle), defaultTitle);
	assert.equal(resolveSideChatDisplayTitle(defaultTitle, [{ role: "user", text: '<quoted_context label="摘录" message_id="m1">\n原文\n</quoted_context>\n\n展开解释一下' }], defaultTitle), "展开解释一下");
	assert.equal(resolveSideChatDisplayTitle('<quoted_context label="dirty">', [{ role: "user", text: "这里为什么报错？" }], defaultTitle), "这里为什么报错？");
	assert.equal(resolveSideChatDisplayTitle("用户改过的标题", [{ role: "user", text: "原始问题" }], defaultTitle), "用户改过的标题");
});

test("resolveSideChatTarget reuses unsent drafts, opens new tab after conversation starts, and honors in-panel self", () => {
	const sideTaskIds = ["side-1", "side-2"];
	const originBySideTaskId = { "side-1": "main-a", "side-2": "main-a" };

	// Multiple selections while unsent draft exists reuse the draft (preferring activeSideChatId).
	assert.equal(
		resolveSideChatTarget({
			originSessionId: "main-a",
			sideTaskIds,
			originBySideTaskId,
			activeSideChatId: "side-1",
			hasMessagesById: { "side-1": false, "side-2": false },
		}),
		"side-1",
	);
	// If active tab already has messages, fall back to any other unsent draft for that origin.
	assert.equal(
		resolveSideChatTarget({
			originSessionId: "main-a",
			sideTaskIds,
			originBySideTaskId,
			activeSideChatId: "side-1",
			hasMessagesById: { "side-1": true, "side-2": false },
		}),
		"side-2",
	);
	// Once every same-origin side tab has messages, return null so a fresh tab opens.
	assert.equal(
		resolveSideChatTarget({
			originSessionId: "main-a",
			sideTaskIds,
			originBySideTaskId,
			activeSideChatId: "side-2",
			hasMessagesById: { "side-1": true, "side-2": true },
		}),
		null,
	);
	// Selecting inside a side-chat tab still reuses that tab even when it has messages.
	assert.equal(
		resolveSideChatTarget({
			originSessionId: "side-2",
			sideTaskIds,
			originBySideTaskId,
			hasMessagesById: { "side-1": true, "side-2": true },
		}),
		"side-2",
	);
	assert.equal(resolveSideChatTarget({ originSessionId: "main-c", sideTaskIds, originBySideTaskId }), null);
	assert.equal(resolveSideChatTarget({ originSessionId: "main-a", sideTaskIds, originBySideTaskId, forceNew: true }), null);
});

test("appendFileRefToDraft appends @path:range with clean spacing", () => {
	assert.equal(appendFileRefToDraft("", "@src/a.ts:1-5"), "@src/a.ts:1-5 ");
	assert.equal(appendFileRefToDraft("解释一下", "@src/a.ts:1-5"), "解释一下 @src/a.ts:1-5 ");
	assert.equal(appendFileRefToDraft("解释一下 ", "@src/a.ts:1-5"), "解释一下 @src/a.ts:1-5 ");
});

test("composeSideChatPendingContext uses hidden agentMessage for pi and trailing pideck_side_context block for dsh/acp", () => {
	const piResult = composeSideChatPendingContext({
		backend: "pi",
		message: "为什么报错？",
		pendingContext: "主会话上下文：\n用户：之前运行失败",
	});
	assert.equal(piResult.message, "为什么报错？");
	assert.match(piResult.agentMessage, /^为什么报错？\n\n<pideck_side_context>\n主会话上下文：\n用户：之前运行失败\n<\/pideck_side_context>$/);

	for (const backend of ["dsh", "acp"]) {
		const nonPi = composeSideChatPendingContext({
			backend,
			message: "为什么报错？",
			agentMessage: "should-be-dropped",
			pendingContext: "主会话上下文：\n用户：之前运行失败",
		});
		assert.equal("agentMessage" in nonPi, false);
		assert.match(nonPi.message, /^为什么报错？\n\n<pideck_side_context>\n主会话上下文：\n用户：之前运行失败\n<\/pideck_side_context>$/);
	}

	const emptyResult = composeSideChatPendingContext({
		backend: "pi",
		message: "hello",
		pendingContext: "   ",
	});
	assert.deepEqual({ ...emptyResult }, { message: "hello" });
});

test("pideck_side_context is completely hidden in bubbles, previews, titles, and rehydration while explicit quotes stay visible", () => {
	const sideBlock = formatSideContextBlock("主会话上下文（只读背景）：\n用户：之前的讨论\n助手：之前的回答");
	const full = `<quoted_context label="关键摘录" message_id="m1">\n摘录原文\n</quoted_context>\n\n展开解释一下\n\n${sideBlock}`;

	assert.equal(stripSideContextBlocks(full), `<quoted_context label="关键摘录" message_id="m1">\n摘录原文\n</quoted_context>\n\n展开解释一下`);
	assert.equal(replaceExpandedRefBlocksWithLabels(full), "❝关键摘录\n\n展开解释一下");
	assert.equal(textForSessionTitle(full), "展开解释一下");
	assert.equal(looksLikeExpandedRefBlockTitle("<pideck_side_context>\n主会话上下文"), true);

	const segments = buildBubbleRefSegments(full);
	assert.equal(segments.length, 2);
	assert.equal(segments[0].kind, "chip");
	assert.equal(segments[1].kind, "text");
	assert.equal(segments[1].value, "展开解释一下");

	let seq = 0;
	const rehydrated = rehydrateDraftFromMessage(full, () => `q00000${++seq}`);
	assert.equal(rehydrated.quotes.length, 1);
	assert.equal(rehydrated.draft, "#q000001 展开解释一下");
});

test("extractCompletedSideChatTurns & buildIncrementalSideChatSummary track Q&A cursor without repeating or missing turns", () => {
	assert.equal(extractCompletedSideChatTurns([]).length, 0);
	assert.equal(extractCompletedSideChatTurns([{ role: "user", text: "只有提问没有回复" }]).length, 0);

	const sideBlock = formatSideContextBlock("主会话上下文");
	const messages = [
		{ role: "user", text: `<quoted_context label="状态流转" message_id="m1">\n原文\n</quoted_context>\n\n展开解释一下\n\n${sideBlock}` },
		{ role: "tool", text: "tool output ignored" },
		{ role: "assistant", text: "第1轮半段" },
		{ role: "assistant", text: "第1轮补充" },
		{ role: "user", text: "第二问：边界情况？" },
		{ role: "assistant", text: "第2轮答复" },
		{ role: "user", text: "第三问：性能影响？" },
		{ role: "assistant", text: "第3轮答复" },
		{ role: "user", text: "第四问还在流式等待" },
	];

	const turns = extractCompletedSideChatTurns(messages);
	assert.equal(turns.length, 3);
	assert.equal(turns[0].question, "❝状态流转\n\n展开解释一下");
	assert.equal(turns[0].topic, "展开解释一下");
	assert.equal(turns[0].answer, "第1轮半段\n\n第1轮补充");
	assert.equal(turns[1].question, "第二问：边界情况？");
	assert.equal(turns[2].answer, "第3轮答复");

	// Turn 1 only (syncedTurnCount = 0 on single completed turn)
	const firstSync = buildIncrementalSideChatSummary(turns.slice(0, 1), 0, {
		userLabel: "用户",
		assistantLabel: "助手",
	});
	assert.ok(firstSync);
	assert.equal(firstSync.deltaCount, 1);
	assert.equal(firstSync.fromTurn, 1);
	assert.equal(firstSync.toTurn, 1);
	assert.equal(firstSync.nextSyncedCount, 1);
	assert.match(firstSync.text, /^侧边讨论（第1轮）：展开解释一下\n用户：❝状态流转\n\n展开解释一下\n助手：第1轮半段\n\n第1轮补充$/);
	assert.doesNotMatch(firstSync.text, /<pideck_side_context|<quoted_context/);

	// Clicking again without new completed turns returns null (prevents duplicates)
	assert.equal(buildIncrementalSideChatSummary(turns.slice(0, 1), 1), null);

	// After turns 2 & 3 complete, syncing from cursor=1 only includes turns 2-3 (never repeats turn 1)
	const deltaSync = buildIncrementalSideChatSummary(turns, 1, {
		userLabel: "用户",
		assistantLabel: "助手",
	});
	assert.ok(deltaSync);
	assert.equal(deltaSync.deltaCount, 2);
	assert.equal(deltaSync.fromTurn, 2);
	assert.equal(deltaSync.toTurn, 3);
	assert.equal(deltaSync.nextSyncedCount, 3);
	assert.match(deltaSync.text, /^侧边讨论（第2-3轮）：第二问：边界情况？\n/);
	assert.match(deltaSync.text, /第二问：边界情况？[\s\S]*第2轮答复[\s\S]*第三问：性能影响？[\s\S]*第3轮答复/);
	assert.doesNotMatch(deltaSync.text, /展开解释一下|第1轮半段/);

	// Already synced all 3 turns
	assert.equal(buildIncrementalSideChatSummary(turns, 3), null);
});

test("AskPanel and parallel send dead modules stay deleted and send button states stay clean", () => {
	const removedFiles = [
		"src/renderer/src/components/overlays/AskPanelOverlay.tsx",
		"src/renderer/src/hooks/useAskPanel.ts",
		"src/renderer/src/atoms/ask-panel-atoms.ts",
		"src/renderer/src/utils/askPanelGeometry.ts",
		"src/renderer/src/utils/askPanelContext.ts",
		"src/renderer/src/utils/askPanelContextSource.ts",
		"src/renderer/src/components/session/OwnedSessionMessageTimeline.tsx",
	];
	for (const filePath of removedFiles) {
		assert.equal(existsSync(filePath), false, `${filePath} should be deleted`);
	}

	assert.equal(resolveComposerSendButtonState({ isAgentBusy: false, hasContent: false }), "send");
	assert.equal(resolveComposerSendButtonState({ isAgentBusy: true, hasContent: false }), "stop");
	assert.equal(resolveComposerSendButtonState({ isAgentBusy: true, hasContent: true }), "send");
	assert.equal(resolveComposerSendButtonState({ isAgentBusy: false, hasContent: true, isGeneratingImage: true }), "spinner");
});

test("side-chat atoms handle requests, alias-aware sidebar hiding, and disposal cleanup at runtime", () => {
	const sessionRecordsAtom = atom({});
	const registeredDisposal = [];
	const load = createTsSandbox({
		stubs: {
			"./session-atoms": { sessionRecordsAtom },
			"./session-family-registry": {
				registerSessionDisposalAtom: (targetAtom) => registeredDisposal.push(targetAtom),
			},
		},
	});
	const { sideChatIdsAtom, sideChatActiveIdAtom, sideChatOriginByIdAtom, sideChatPendingContextByIdAtom, sideChatSyncedTurnCountByIdAtom, sideChatRequestAtom, openSideChatAtom, clearSideChatRequestAtom, sideChatHiddenIdSetAtom, clearSideChatMetaForSessionAtom } = load("src/renderer/src/atoms/side-chat-atoms.ts");

	assert.ok(registeredDisposal.includes(clearSideChatMetaForSessionAtom));

	const store = createStore();
	assert.equal(store.get(sideChatRequestAtom), null);
	store.set(openSideChatAtom, { originSessionId: "main-1", quoteText: "excerpt" });
	assert.equal(store.get(sideChatRequestAtom)?.originSessionId, "main-1");
	store.set(clearSideChatRequestAtom);
	assert.equal(store.get(sideChatRequestAtom), null);

	store.set(sideChatIdsAtom, ["draft-1", "draft-2"]);
	store.set(sideChatActiveIdAtom, "draft-1");
	store.set(sideChatOriginByIdAtom, { "draft-1": "main-1", "draft-2": "main-1" });
	store.set(sideChatPendingContextByIdAtom, { "draft-1": "context-1" });
	store.set(sideChatSyncedTurnCountByIdAtom, { "draft-1": 2, "draft-2": 1 });
	store.set(sessionRecordsAtom, {
		"canonical-1": { id: "canonical-1", mergedSessionIds: ["draft-1"] },
	});

	const hiddenBefore = store.get(sideChatHiddenIdSetAtom);
	assert.equal(hiddenBefore.has("draft-1"), true);
	assert.equal(hiddenBefore.has("canonical-1"), true);
	assert.equal(hiddenBefore.has("draft-2"), true);

	store.set(clearSideChatMetaForSessionAtom, "draft-1");
	assert.deepEqual([...store.get(sideChatIdsAtom)], ["draft-2"]);
	assert.equal(store.get(sideChatActiveIdAtom), "draft-2");
	assert.deepEqual({ ...store.get(sideChatOriginByIdAtom) }, { "draft-2": "main-1" });
	assert.deepEqual({ ...store.get(sideChatPendingContextByIdAtom) }, {});
	assert.deepEqual({ ...store.get(sideChatSyncedTurnCountByIdAtom) }, { "draft-2": 1 });
});
