/**
 * Web 端数据转换单测：chatMessagesToUiMessages（历史 ChatMessage → useChat UIMessage）。
 * 验证：角色映射（user/assistant，其它角色兜底 assistant）、thinking 注入
 * reasoning part、正文注入 text part、空消息/无 thinking 的边界。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { chatMessagesToUiMessages } = loadTsCommonJs("src/renderer/src/web/webApi.ts");

function message(overrides = {}) {
	return {
		id: "m1",
		agentId: "a1",
		role: "assistant",
		text: "hello",
		timestamp: 1,
		...overrides,
	};
}

test("maps user role to user and text part", () => {
	const result = chatMessagesToUiMessages([message({ role: "user", text: "hi" })]);
	assert.equal(result.length, 1);
	assert.equal(result[0].role, "user");
	assert.equal(result[0].parts.length, 1);
	assert.equal(result[0].parts[0].type, "text");
	assert.equal(result[0].parts[0].text, "hi");
});

test("maps assistant role to assistant and text part", () => {
	const result = chatMessagesToUiMessages([message({ role: "assistant", text: "hi" })]);
	assert.equal(result[0].role, "assistant");
	assert.equal(result[0].parts[0].type, "text");
});

test("falls back non-user roles to assistant", () => {
	for (const role of ["system", "tool", "error"]) {
		const result = chatMessagesToUiMessages([message({ role })]);
		assert.equal(result[0].role, "assistant", `role ${role} should map to assistant`);
	}
});

test("injects reasoning part before text when thinking present", () => {
	const result = chatMessagesToUiMessages([message({ thinking: "推理内容", text: "正文" })]);
	assert.equal(result[0].parts.length, 2);
	assert.equal(result[0].parts[0].type, "reasoning");
	assert.equal(result[0].parts[0].text, "推理内容");
	assert.equal(result[0].parts[1].type, "text");
	assert.equal(result[0].parts[1].text, "正文");
});

test("omits text part when text empty", () => {
	const result = chatMessagesToUiMessages([message({ text: "" })]);
	assert.equal(result[0].parts.length, 0);
});

test("keeps stable ids from message", () => {
	const result = chatMessagesToUiMessages([message({ id: "stable-id" })]);
	assert.equal(result[0].id, "stable-id");
});

test("maps tool messages with meta to expandable tool parts (P2)", () => {
	const result = chatMessagesToUiMessages([message({ id: "t1", role: "tool", text: "done", meta: { toolName: "bash", args: { command: "ls" }, result: { code: 0 } } })]);
	assert.equal(result.length, 1);
	// 工具回合归入 assistant 轮次，供时间线展开工具卡
	assert.equal(result[0].role, "assistant");
	const part = result[0].parts[0];
	assert.equal(part.type, "tool-bash");
	assert.equal(part.state, "output-available");
	assert.equal(part.toolCallId, "hist-t1");
	assert.deepEqual(part.input, { command: "ls" });
	assert.deepEqual(part.output, { code: 0 });
});

test("parses stringified tool args and flags error tools (P2)", () => {
	const parsed = chatMessagesToUiMessages([message({ id: "t2", role: "tool", text: "done", meta: { toolName: "bash", args: '{"command":"git status"}' } })]);
	// JSON.parse 在 vm realm 里执行，deepEqual 前先 JSON 归一到宿主对象
	assert.deepEqual(JSON.parse(JSON.stringify(parsed[0].parts[0].input)), { command: "git status" });

	// 非 JSON 字符串的 args 原样保留（截断的 args 不丢）
	const raw = chatMessagesToUiMessages([message({ id: "t3", role: "tool", text: "done", meta: { toolName: "bash", args: "truncated…" } })]);
	assert.equal(raw[0].parts[0].input, "truncated…");

	const failed = chatMessagesToUiMessages([message({ id: "t4", role: "tool", text: "✗ boom", meta: { toolName: "bash", isError: true, detailText: "exit 1" } })]);
	assert.equal(failed[0].parts[0].state, "output-error");
	assert.equal(failed[0].parts[0].errorText, "exit 1");
});

test("tool messages without a tool name fall back to plain text", () => {
	const result = chatMessagesToUiMessages([message({ id: "t5", role: "tool", text: "无名工具", meta: {} })]);
	assert.equal(result[0].parts.length, 1);
	assert.equal(result[0].parts[0].type, "text");
	assert.equal(result[0].parts[0].text, "无名工具");
});

test("maps historical user images to file parts and skips oversized ones (P2)", () => {
	const result = chatMessagesToUiMessages([
		message({
			role: "user",
			text: "看图",
			images: [{ type: "image", mimeType: "image/png", data: "abc" }, { type: "image", mimeType: "image/png", data: "x".repeat(4 * 1024 * 1024 + 1) }, { type: "image", mimeType: "image/jpeg" }, { type: "file" }],
		}),
	]);
	const fileParts = result[0].parts.filter((part) => part.type === "file");
	assert.equal(fileParts.length, 1);
	assert.equal(fileParts[0].mediaType, "image/png");
	assert.equal(fileParts[0].data, "data:image/png;base64,abc");
});

test("carries timestamp/endedAt/model in UIMessage metadata for the timeline", () => {
	const result = chatMessagesToUiMessages([
		message({ id: "u1", role: "user", text: "问题", timestamp: 1000, meta: { entryId: "e-user" } }),
		message({ id: "a1", role: "assistant", text: "回答", timestamp: 1100, meta: { entryId: "e-a", endedAt: 2600 }, model: { provider: "anthropic", modelId: "claude-sonnet-4-5" } }),
		message({ id: "t1", role: "tool", text: "bash", timestamp: 1300, meta: { toolName: "bash" } }),
	]);
	const [userMessage, assistantMessage, toolMessage] = result;
	// 用户提问时间 + 原 meta（entryId 供 fork/编辑）
	assert.equal(userMessage.metadata.timestamp, 1000);
	assert.equal(userMessage.metadata.entryId, "e-user");
	// 助手回复时间 / 结束点（耗时）/ 本轮模型
	assert.equal(assistantMessage.metadata.timestamp, 1100);
	assert.equal(assistantMessage.metadata.endedAt, 2600);
	assert.deepEqual(JSON.parse(JSON.stringify(assistantMessage.metadata.model)), { provider: "anthropic", modelId: "claude-sonnet-4-5" });
	// 工具条目也带时间戳：轮末耗时要把工具动作算进结束点
	assert.equal(toolMessage.metadata.timestamp, 1300);
	assert.equal("model" in toolMessage.metadata, false);
});

function acpToolSnapshots() {
	const { initialAcpProjection, projectAcpSessionUpdate } = loadTsCommonJs("src/main/acp/AcpEventProjector.ts");
	let s = initialAcpProjection();
	return [
		{ sessionUpdate: "user_message_chunk", content: { type: "text", text: "question" } },
		{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "checking" } },
		{ sessionUpdate: "tool_call", title: "read", toolCallId: "call", status: "in_progress", rawInput: { path: "test" } },
		{ sessionUpdate: "tool_call_update", toolCallId: "call", status: "completed", content: [{ type: "content", content: { type: "text", text: "result body" } }] },
		{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } },
	].map((update) => {
		s = projectAcpSessionUpdate(s, update, "agent");
		return s.messages;
	});
}
test("ACP history keeps pending tool calls open", () => {
	const rows = chatMessagesToUiMessages(acpToolSnapshots()[2]);
	assert.equal(rows.at(-1).parts[0].state, "input-available");
});
test("ACP history retains content-only output after the live tool loop settles", () => {
	const { AcpChannelToPiEvents } = loadTsCommonJs("src/main/web/AcpChannelToPiEvents.ts");
	const { PiEventToUiMessageStream } = loadTsCommonJs("src/main/web/WebEventStream.ts");
	const { ExternalReplyMerger } = loadTsCommonJs("src/renderer/src/web/webExternalStream.ts");
	const { withExternalReply, historyContainsReply } = loadTsCommonJs("src/renderer/src/web/webHistoryLoad.ts");
	const translator = new AcpChannelToPiEvents(),
		adapter = new PiEventToUiMessageStream(),
		merger = new ExternalReplyMerger();
	const snapshots = acpToolSnapshots();
	for (const messages of snapshots) for (const event of translator.push("agents:message", { agentId: "agent", deckSessionId: "session", messages, totalLength: messages.length })) for (const frame of adapter.push(event)) merger.applyFrame(frame);
	const live = merger.finish().message;
	const rows = chatMessagesToUiMessages(snapshots.at(-1));
	assert.equal(live.id, rows[1].id);
	assert.equal(live.parts.find((p) => p.toolCallId === "call").output.text, "result body");
	const pending = chatMessagesToUiMessages(snapshots[2]);
	assert.equal(historyContainsReply(pending, live, rows[0].id), false);
	assert.equal(withExternalReply(pending, live, rows[0].id)[2].parts[0].output.text, "result body");
	assert.equal(historyContainsReply(rows, live, rows[0].id), true);
	const merged = withExternalReply(rows, live, rows[0].id);
	assert.equal(
		Array.from(merged, (r) =>
			r.parts
				.filter((p) => p.type === "text")
				.map((p) => p.text)
				.join(""),
		).join(""),
		"questioncheckingdone",
	);
	assert.equal(merged[2].parts[0].output, "result body");
});

test("ACP history keeps explicit output and errors ahead of text fallback", () => {
	for (const result of [0, false, "", { ok: true }]) {
		const [row] = chatMessagesToUiMessages([message({ role: "tool", meta: { toolName: "read", status: "completed", result, fullText: "fallback" } })]);
		assert.equal(row.parts[0].output, result);
	}
	const [row] = chatMessagesToUiMessages([message({ role: "tool", meta: { toolName: "read", status: "error", fullText: "failed" } })]);
	assert.equal(row.parts[0].state, "output-error");
	assert.equal(row.parts[0].output, "failed");
});

function archivedEdit() {
	const id = "call:diff:src/b.ts";
	return message({ id, role: "tool", text: "edit", meta: { toolName: "edit", toolCallId: id, status: "completed", ptcNested: true, args: { filePath: "src/b.ts", oldText: "old", newText: "new" } } });
}
for (const isStreaming of [false, true])
	test("archived ACP diff keeps the answer visible and the page addressable: " + isStreaming, () => {
		const { materializedTimelinePage } = loadTsCommonJs("src/main/sessions/materializedTimelinePage.ts");
		const { groupTimelineEntries } = loadTsCommonJs("src/renderer/src/web/webTimelineGrouping.ts");
		const { collectSessionFileChanges } = loadTsCommonJs("src/shared/fileChanges.ts");
		const edit = archivedEdit();
		const rows = [message({ id: "old", role: "user" }), message({ id: "old-answer", stopReason: "stop" }), message({ id: "q", role: "user" }), message({ id: "visible", role: "tool", text: "edit", meta: { toolCallId: "call", toolName: "edit" } }), message({ id: "a", text: "answer" }), edit];
		const page = materializedTimelinePage(rows, undefined, 1);
		const ui = chatMessagesToUiMessages(page.messages);
		assert.equal(page.nextBefore, 2);
		assert.equal(ui.length, page.total - page.nextBefore);
		const turn = groupTimelineEntries(ui, { isStreaming })[1].turn;
		assert.equal(turn.toolCount, 1);
		if (isStreaming) assert.ok(turn.liveTextId);
		else assert.equal(turn.finalText, "answer");
		assert.equal(turn.messageIds.at(-1), edit.id);
		assert.equal(ui.at(-1).metadata.entryId, edit.id);
		assert.equal(collectSessionFileChanges(page.messages)[0].path, "src/b.ts");
	});
test("archived ACP diff detection preserves DSH subcalls and ordinary edits", () => {
	const edit = archivedEdit();
	const rows = chatMessagesToUiMessages([
		{ ...edit, id: "dsh:ptc:" + edit.id, meta: { ...edit.meta, ptcParentCallId: "outer" } },
		{ ...edit, meta: { ...edit.meta, ptcNested: false } },
	]);
	for (const row of rows) assert.equal(row.parts[0].toolCallId, edit.id);
});

for (const reason of ["stop", "toolUse", undefined])
	test("Web answer boundary before the next user arrives: " + reason, () => {
		const { groupTimelineEntries } = loadTsCommonJs("src/renderer/src/web/webTimelineGrouping.ts");
		const { withExternalReply, webKey } = loadTsCommonJs("src/renderer/src/web/webHistoryLoad.ts");
		const disk = chatMessagesToUiMessages([message({ role: "user", id: "q", text: "question" }), message({ id: "old", text: "previous", stopReason: reason, timestamp: 10, meta: { entryId: "first" } }), archivedEdit()]);
		const live = { id: "stream", role: "assistant", parts: [{ type: "text", text: "next" }], metadata: { timestamp: 30 } };
		for (const isStreaming of [true, false]) {
			const grouped = groupTimelineEntries(withExternalReply(disk, live, { key: webKey(disk.at(-1)) }), { isStreaming });
			assert.equal(grouped.length, reason === "stop" ? 3 : 2);
			if (reason === "stop") {
				assert.equal(grouped[1].turn.finalText, "previous");
				assert.equal(grouped.at(-1).turn.startedAt, 30);
				assert.equal(grouped[1].turn.messageIds.at(-1), archivedEdit().id);
			} else assert.equal(grouped[1].turn.segments[0].text, "previous");
			if (isStreaming) assert.ok(grouped.at(-1).turn.liveTextId);
			else assert.equal(grouped.at(-1).turn.finalText, "next");
		}
	});
test("Web answer boundary separates consecutive persisted Pi turns with no visible prompt", () => {
	const { groupTimelineEntries } = loadTsCommonJs("src/renderer/src/web/webTimelineGrouping.ts");
	const { AgentMessageProjector } = loadTsCommonJs("src/main/pi/AgentMessageProjector.ts");
	const projector = new AgentMessageProjector({ translate: (key) => key, isAskAborted: () => false });
	const rows = projector.convert(
		"agent",
		[1, 2].map((timestamp) => ({ role: "assistant", timestamp, content: [{ type: "text", text: "same" }], stopReason: "stop" })),
		["a", "b"],
	);
	const turns = groupTimelineEntries(chatMessagesToUiMessages(rows));
	assert.deepEqual(
		Array.from(turns, (r) => [r.turn.historyKey, r.turn.finalText]),
		[
			["e:a", "same"],
			["e:b", "same"],
		],
	);
});

for (const partial of [false, true])
	test("DSH terminal errors stay addressable outside reply text: " + partial, () => {
		const { projectDshEvent } = loadTsCommonJs("src/main/dsh/dshEventProjector.ts");
		const { groupTimelineEntries, sliceEntriesToBoundary } = loadTsCommonJs("src/renderer/src/web/webTimelineGrouping.ts");
		const { projectWebTimelineRows } = loadTsCommonJs("src/renderer/src/web/webTimelineRows.ts");
		const { historyContainsReply, withExternalReply } = loadTsCommonJs("src/renderer/src/web/webHistoryLoad.ts");
		let state;
		const push = (type, seq, data) => (state = projectDshEvent(state, { type, seq, time: seq, data }, "sim"));
		push("user/message", 1, { content: [{ type: "text", text: "question" }] });
		if (partial) push("assistant/chunk", 2, { chunk: { type: "text-delta", text: "partial" } });
		push("turn/end", 3, { reason: { kind: "error", error: { message: "failure" } } });
		const rows = chatMessagesToUiMessages(state.messages);
		const entries = groupTimelineEntries(rows);
		assert.deepEqual(
			Array.from(entries, (e) => e.kind),
			partial ? ["user", "turn", "error"] : ["user", "error"],
		);
		if (partial) assert.equal(entries[1].turn.finalText, "partial");
		assert.equal(entries.at(-1).message.parts[0].text, "failure");
		assert.equal(sliceEntriesToBoundary(entries, rows.length).length, entries.length);
		const projection = projectWebTimelineRows(entries, {});
		assert.equal(projection.rowByMessage.get("dsh:3"), "web:entry:m:dsh:3");
		for (const id of ["sse", "dsh:3"]) {
			const live = { role: "assistant", id, parts: [{ type: "text", text: "failure" }] };
			assert.equal(historyContainsReply(rows, live, rows[0].id), false);
			assert.equal(withExternalReply(rows, live, rows[0].id).at(-2), rows.at(-1));
		}
	});
