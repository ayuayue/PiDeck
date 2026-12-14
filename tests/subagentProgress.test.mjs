import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { ToolMessageAssembler } = loadTsCommonJs("src/main/pi/toolMessageAssembler.ts");
const { AgentMessageProjector } = loadTsCommonJs("src/main/pi/AgentMessageProjector.ts");
const { parseSubagentAsyncSnapshot, applyAsyncSnapshotEntries } = loadTsCommonJs("src/renderer/src/hooks/useSessionSubagents.ts", { stubs: { "../atoms": {}, "../desktopApi": {} } });
const i18n = loadTsCommonJs("src/renderer/src/i18n.ts");
i18n.setI18nLocale("zh-CN");
const stubs = { "../../i18n": i18n, "../../desktopApi": {}, "../../atoms": {} };
const { ToolCard } = loadTsCommonJs("src/renderer/src/components/session/ToolCallComponents.tsx", {
	stubs: {
		...stubs,
		"../app/AppUtils": { parseToolArgs: JSON.parse, getToolFilePath: () => undefined },
		"./timeline/toolPhrase": { getToolPhraseFromArgs: (verb) => ({ verb }) },
		"./turn/useProcessEntryStickyHeader": { useProcessEntryStickyHeader: () => ({}) },
		"./LinkedSessionToolCard": {},
		"./ImageLightbox": {},
		"./imageActions": {},
		"../agents/tool-result": {},
		"../agents/file-diff": {},
		"../../utils/clipboardNotice": {},
	},
});
const { PiSubagentEntryRow } = loadTsCommonJs("src/renderer/src/components/session/SessionSubagentsStrip.tsx", {
	stubs: {
		...stubs,
		"../../hooks/useSessionSubagents": {},
		"../../hooks/useToolDerivedActivity": {},
		"./ComposerWidgetLayout": { useComposerWidgetCollapsed: () => ({ collapsed: true }) },
		"./MarkdownStream": {},
	},
});

// 只读折叠按钮可见文字，避免 title 或展开区 details JSON 让断言假绿。
function foldedText(component, props) {
	const html = renderToStaticMarkup(createElement(component, props));
	const button = html.match(/<button[^>]*aria-expanded="false"[^>]*>([\s\S]*?)<\/button>/);
	assert.ok(button, "expected collapsed row");
	return button[1].replace(/<[^>]+>/g, "");
}

function foreground(toolName = "subagent") {
	const messages = new Map();
	const assembler = new ToolMessageAssembler({
		messages,
		toolMessageIds: new Map(),
		messageProjector: new AgentMessageProjector({ translate: (key) => key }),
		findSameMessageIndex: () => -1,
		markMessagesDirtyFrom() {},
		scheduleMessageEmit() {},
		consumeAskWaitMs: () => 0,
	});
	const toolCallId = "call";
	assembler.upsertToolMessage("parent", { toolCallId, toolName, args: { agent: "researcher" } }, "running");
	return (progress, status = "running") => {
		const result = { content: [{ type: "text", text: "(running...)" }], details: { progress } };
		assembler.upsertToolMessage("parent", { toolCallId, [status === "running" ? "partialResult" : "result"]: result }, status);
		assert.equal(messages.get("parent").length, 1);
		return messages.get("parent")[0];
	};
}

const activity = { currentTool: " web_search ", turnCount: 36, toolCount: 58, currentToolArgs: "private query" };

test("#670 前台正文不变时，折叠工具卡跟随 partialResult 更新工具和次数，停止/终态不再展示", () => {
	const update = foreground();
	const message = update([activity]);
	const text = foldedText(ToolCard, { message });
	assert.match(text, /web_search.*36 轮.*工具调用 58/);
	assert.doesNotMatch(text, /private query/);
	assert.deepEqual({ ...message.meta.subagentActivity }, { currentTool: "web_search", turnCount: 36, toolCount: 58 });
	assert.doesNotMatch(foldedText(ToolCard, { message, stopped: true }), /web_search|36 轮/);
	const next = foldedText(ToolCard, { message: update([{ currentTool: "fetch_content", turnCount: 37, toolCount: 59 }]) });
	assert.match(next, /fetch_content.*37 轮.*工具调用 59/);
	assert.doesNotMatch(next, /web_search/);
	assert.doesNotMatch(foldedText(ToolCard, { message: update([activity], "done") }), /web_search|36 轮/);
	assert.equal(message.meta.subagentActivity, undefined);
});

test("#670 新快照可清除旧工具名，零计数有效；损坏进度和其他工具不展示", () => {
	const update = foreground();
	update([activity]);
	const idle = foldedText(ToolCard, { message: update([{ currentTool: " ", turnCount: 0, toolCount: -1 }]) });
	assert.match(idle, /0 轮/);
	assert.doesNotMatch(idle, /web_search|工具调用/);
	for (const progress of [null, [], [null], [{ currentTool: {}, toolCount: "1", turnCount: 0.5 }]]) {
		update([activity]);
		assert.equal(update(progress).meta.subagentActivity, undefined);
	}
	assert.doesNotMatch(foldedText(ToolCard, { message: foreground("bash")([activity]) }), /web_search|36 轮/);
});

test("#670 async widget 叠加保留任务描述，折叠行仅在运行时显示对应活动", () => {
	const run = { id: "a", label: "worker", state: "running", activity };
	const snapshot = { kind: "pi-subagents.async-status-snapshot", runs: [run, { ...run, id: "b", state: "complete" }, { ...run, id: "c", activity: [] }] };
	const entries = parseSubagentAsyncSnapshot([`PI_SUBAGENT_ASYNC_JSON:${JSON.stringify(snapshot)}`]);
	const [active, done, malformed] = applyAsyncSnapshotEntries([{ ...entries[0], description: "research", toolUses: 3 }], entries);
	const row = (entry) => foldedText(PiSubagentEntryRow, { entry, sessionId: "parent" });
	assert.match(row(active), /web_search.*36 轮.*工具调用 58/);
	assert.match(row(active), /research/);
	assert.equal(active.toolUses, 3);
	assert.doesNotMatch(row(done), /web_search|36 轮/);
	assert.doesNotMatch(row(malformed), /web_search|工具调用/);
	assert.doesNotMatch(row({ ...active, startedAt: Date.now() - 3 * 3600000 }), /web_search|36 轮/);
});
