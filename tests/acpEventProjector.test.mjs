/**
 * ACP 投影器状态机单测(纯函数,不依赖真实 CLI):
 * user 回显、assistant 流式聚合(thought 与 message 分流)、tool 卡片按
 * toolCallId 精确回写状态、plan/available_commands_update 投影、settleAcpTurn
 * 回合收口、未知 update 前向兼容忽略。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { initialAcpProjection, projectAcpSessionUpdate, settleAcpTurn, appendAcpUserPrompt, rollbackAcpUserPrompt, acpPromptBlocks, ACP_TOOL_RESULT_MAX_CHARS, upsertAcpRetryStatus, settleAcpRetrySuccess } = loadTsCommonJs("src/main/acp/AcpEventProjector.ts");

const AGENT = "agent-1";

function step(state, update) {
	return projectAcpSessionUpdate(state, update, AGENT);
}

/** 注入时钟的变体：ACP wire 不带每帧时间戳，思考区间由投影器本地计时，
 * 断言区间必须显式控制到达时刻（否则同毫秒内的两个 chunk 仍然是 0ms）。 */
function stepAt(state, update, now) {
	return projectAcpSessionUpdate(state, update, AGENT, now);
}

test("user_message_chunk merges the blocks of one replayed prompt into a single message", () => {
	// 规范一次只携带一个 content block;同一 prompt 的文本+图片分多条 update 回放,
	// 必须并回同一条消息,否则图文 prompt 恢复后被拆成多个气泡。
	let state = step(initialAcpProjection(), { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hello " } });
	state = step(state, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "world" } });
	state = step(state, { sessionUpdate: "user_message_chunk", content: { type: "image", data: "abcd", mimeType: "image/png" } });
	assert.equal(state.messages.length, 1);
	assert.equal(state.messages[0].role, "user");
	assert.equal(state.messages[0].text, "hello world");
	assert.equal(state.messages[0].images[0].mimeType, "image/png");
	assert.equal(state.replayed, true);
});

test("agent_message_chunk aggregates into one streaming assistant message per turn", () => {
	let state = initialAcpProjection();
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hel" } });
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "lo world" } });
	assert.equal(state.messages.length, 1);
	assert.equal(state.messages[0].text, "Hello world");
	assert.equal(state.activeAssistantIndex, 0);
	state = settleAcpTurn(state, "end_turn");
	// 新回合由本地 seed 的用户消息开启,助手正文另起一条
	state = appendAcpUserPrompt(state, "next prompt", null, AGENT);
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "second turn" } });
	assert.equal(state.messages.length, 3);
	assert.equal(state.messages[2].text, "second turn");
});

test("late chunk after turn settle merges back into the same assistant bubble", () => {
	// 实测(opencode):session/prompt 响应先返回,末尾几个 chunk 随后才到。
	// 收口时若按「新回合」另起气泡,一条回复会被拆成两处渲染(用户截图:词中间断开)。
	let state = appendAcpUserPrompt(initialAcpProjection(), "你好", null, AGENT);
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "我是 opencode,底层模型是 zui/deep" } });
	state = settleAcpTurn(state, "end_turn");
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "seek-v4.1-flash)。" } });
	assert.equal(state.messages.length, 2, "用户消息 + 一条完整助手消息");
	assert.equal(state.messages[1].text, "我是 opencode,底层模型是 zui/deepseek-v4.1-flash)。");
	assert.equal(state.messages[1].stopReason, "pending", "仍在续写:恢复流式态,等真正结束时再 settle");
});

test("late chunk does not merge when a new turn has already seeded its user message", () => {
	let state = appendAcpUserPrompt(initialAcpProjection(), "第一问", null, AGENT);
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "第一答" } });
	state = settleAcpTurn(state, "end_turn");
	state = appendAcpUserPrompt(state, "第二问", null, AGENT);
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "第二答" } });
	assert.equal(state.messages.length, 4);
	assert.equal(state.messages[1].text, "第一答");
	assert.equal(state.messages[3].text, "第二答");
});

test("deduped prompt echo does not break the streaming bubble", () => {
	// 回显不是轮次边界:去重命中若清空流式指针,后续 chunk 会另起气泡
	let state = appendAcpUserPrompt(initialAcpProjection(), "你好", null, AGENT);
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "前半" } });
	assert.equal(state.activeAssistantIndex, 1);
	state = step(state, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "你好" } });
	assert.equal(state.activeAssistantIndex, 1, "去重命中的回显不得清空流式指针");
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "后半" } });
	assert.equal(state.messages.length, 2);
	assert.equal(state.messages[1].text, "前半后半");
});

test("thought chunks stream into thinking field, not message text", () => {
	let state = initialAcpProjection();
	state = step(state, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking..." } });
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "answer" } });
	assert.equal(state.messages.length, 1);
	assert.equal(state.messages[0].text, "answer");
	assert.equal(state.messages[0].thinking, "thinking...");
});

test("thought → text closes the thinking interval at the first non-thought chunk", () => {
	// 回归：ACP 曾只写 thinkingStartedAt 不写 thinkingEndedAt，渲染层回落到 message.timestamp
	// 与起点同值 → 用户看到「思考了 0ms」（Antigravity / Codex CLI 实测）。
	let state = stepAt(initialAcpProjection(), { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "想" } }, 1_000);
	state = stepAt(state, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "一下" } }, 1_400);
	assert.equal(state.messages[0].thinkingStartedAt, 1_000, "起点是首帧 thought 到达时刻");
	assert.equal(state.messages[0].thinkingEndedAt, undefined, "思考仍在进行时不得封口");
	state = stepAt(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "答案" } }, 3_500);
	assert.equal(state.messages[0].thinkingStartedAt, 1_000);
	assert.equal(state.messages[0].thinkingEndedAt, 3_500, "正文到达 = 思考终点");
});

test("thought → tool_call closes the interval at the tool card arrival", () => {
	// 工具调用之间没有正文时，终点只能由工具卡封口（思考行与工具行之交错的实际顺序）。
	let state = stepAt(initialAcpProjection(), { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "先看文件" } }, 2_000);
	state = stepAt(state, { sessionUpdate: "tool_call", toolCallId: "tc1", title: "Read", kind: "read", status: "in_progress" }, 2_800);
	assert.equal(state.messages[0].thinkingEndedAt, 2_800);
	// 下一段思考另起一条 assistant，起点是新段首帧而不是沿用上段
	state = stepAt(state, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "再看一处" } }, 3_000);
	const second = state.messages[state.messages.length - 1];
	assert.equal(second.thinkingStartedAt, 3_000);
	assert.equal(second.thinkingEndedAt, undefined);
	assert.equal(state.messages[0].thinkingEndedAt, 2_800, "封口后不再被新段改写");
});

test("settle closes a still-running thinking interval (abort included)", () => {
	let state = stepAt(initialAcpProjection(), { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "思考中被打断" } }, 5_000);
	assert.equal(state.messages[0].thinkingEndedAt, undefined);
	state = settleAcpTurn(state, "cancelled", 5_700);
	assert.equal(state.messages[0].thinkingEndedAt, 5_700);
	assert.equal(state.messages[0].stopReason, "aborted");
	// 已封口的回合再结算不重叠改写
	const again = settleAcpTurn(state, "end_turn", 9_999);
	assert.equal(again.messages[0].thinkingEndedAt, 5_700);
});

test("thinking start is the first thought arrival, not the message timestamp", () => {
	// 正文先到、思考后到（部分 agent 先吐 preamble）：起点不能回落到 message.timestamp，
	// 否则区间被拉长到「正文开始 → 思考结束」。
	let state = stepAt(initialAcpProjection(), { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "先说明一句" } }, 1_000);
	state = stepAt(state, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "然后思考" } }, 2_200);
	assert.equal(state.messages[0].timestamp, 1_000);
	assert.equal(state.messages[0].thinkingStartedAt, 2_200);
	state = stepAt(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "继续" } }, 2_900);
	assert.equal(state.messages[0].thinkingEndedAt, 2_900);
});

test("tool_call updates the same card by toolCallId across status transitions", () => {
	let state = initialAcpProjection();
	state = step(state, { sessionUpdate: "tool_call", toolCallId: "tc1", title: "Read file", kind: "read", status: "in_progress" });
	assert.equal(state.messages.length, 1);
	assert.equal(state.messages[0].meta.status, "running");
	state = step(state, { sessionUpdate: "tool_call", toolCallId: "tc1", title: "Read file", kind: "read", status: "completed", content: [{ type: "text", text: "file body" }] });
	// 同一 callId 更新原卡片,不新增消息
	assert.equal(state.messages.length, 1);
	assert.equal(state.messages[0].meta.status, "completed");
	assert.equal(state.messages[0].meta.fullText, "file body");
	// 第二个工具追加新卡片
	state = step(state, { sessionUpdate: "tool_call", toolCallId: "tc2", title: "Run build", kind: "execute", status: "in_progress", locations: [{ path: "src/a.ts", line: 3 }] });
	assert.equal(state.messages.length, 2);
	assert.equal(state.messages[1].meta.locations.length, 1);
	// 流式 assistant 消息不会被工具卡切断:消息后仍可继续聚合
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } });
	const last = state.messages[state.messages.length - 1];
	assert.equal(last.role, "assistant");
	assert.equal(last.text, "done");
});

test("tool content truncates beyond cap and keeps fullText", () => {
	const long = "x".repeat(ACP_TOOL_RESULT_MAX_CHARS + 100);
	let state = initialAcpProjection();
	state = step(state, { sessionUpdate: "tool_call", toolCallId: "tc1", title: "T", status: "completed", content: [{ type: "text", text: long }] });
	assert.equal(state.messages[0].meta.fullText.length, ACP_TOOL_RESULT_MAX_CHARS + 100);
	assert.ok(state.messages[0].text === undefined || state.messages[0].text.length <= 4);
	// 特殊块占位
	state = step(state, { sessionUpdate: "tool_call", toolCallId: "tc2", title: "T2", status: "completed", content: [{ type: "diff", path: "a.ts" }, { type: "terminal" }] });
	assert.match(state.messages[1].meta.fullText, /\[diff a\.ts\]/);
	assert.match(state.messages[1].meta.fullText, /\[terminal\]/);
});

test("plan and available_commands_update project last-wins", () => {
	let state = initialAcpProjection();
	state = step(state, {
		sessionUpdate: "plan",
		plan: [
			{ content: "a", status: "in_progress" },
			{ content: "b", status: "pending" },
		],
	});
	assert.equal(state.todos.length, 2);
	assert.equal(state.todos[0].status, "in_progress");
	state = step(state, { sessionUpdate: "plan", plan: [{ content: "only", status: "completed" }] });
	assert.equal(state.todos.length, 1);
	assert.equal(state.todos[0].status, "completed");
	// 规范字段是 availableCommands（ACP v1 schema）；命令名不带前导 `/`。
	state = step(state, { sessionUpdate: "available_commands_update", availableCommands: [{ name: "run", description: "run it" }] });
	assert.equal(state.commands.length, 1);
	assert.equal(state.commands[0].name, "run");
	assert.equal(state.commands[0].source, "acp");
	// 旧实现/草稿的 commands 键仍宽容读；个别实现带前导 `/` 时归一掉（菜单统一拼 `/`，否则出现 `//name`）。
	state = step(state, { sessionUpdate: "available_commands_update", commands: [{ name: "/review", description: "review changes" }] });
	assert.equal(state.commands.length, 1);
	assert.equal(state.commands[0].name, "review");
	// 两个键同时出现时规范字段优先
	state = step(state, { sessionUpdate: "available_commands_update", availableCommands: [{ name: "standard" }], commands: [{ name: "legacy" }] });
	assert.equal(state.commands.length, 1);
	assert.equal(state.commands[0].name, "standard");
});

test("usage_update 投影为 runtime 上下文仪表数据源（opencode 顶层形态 + usage 嵌套形态）", () => {
	let state = initialAcpProjection();
	// 顶层形态：opencode 实测帧 {"sessionUpdate":"usage_update","used":25528,"size":1000000,"cost":{"amount":0,"currency":"USD"}}
	state = step(state, { sessionUpdate: "usage_update", used: 25528, size: 1_000_000, cost: { amount: 1.23, currency: "USD" } });
	assert.equal(state.usage?.used, 25528);
	assert.equal(state.usage?.size, 1_000_000);
	assert.equal(state.usage?.costAmount, 1.23);
	assert.equal(state.usage?.costCurrency, "USD");
	// usage 嵌套形态：部分实现把指标放进 usage 子对象；cost 是裸数字；缺字段不抹掉旧值。
	state = step(state, { sessionUpdate: "usage_update", usage: { used: 41000, size: 200_000, cost: 0.5 } });
	assert.equal(state.usage?.used, 41000);
	assert.equal(state.usage?.size, 200_000);
	assert.equal(state.usage?.costAmount, 0.5);
	// 空载荷/全部缺失：保留上一份 usage（last-wins 只对有值字段生效）
	state = step(state, { sessionUpdate: "usage_update" });
	assert.equal(state.usage?.used, 41000);
});

test("session_info_update records title and unknown updates are ignored", () => {
	let state = initialAcpProjection();
	state = step(state, { sessionUpdate: "session_info_update", sessionTitle: "My session" });
	assert.equal(state.title, "My session");
	const before = state.messages.length;
	state = step(state, { sessionUpdate: "some_future_update", anything: true });
	assert.equal(state.messages.length, before);
	assert.equal(state.replayed, true);
});

test("standard tool_call_update patches retain omitted fields and unwrap content", () => {
	let state = step(initialAcpProjection(), { sessionUpdate: "tool_call", toolCallId: "tc-standard", title: "Read file", kind: "read", status: "pending", rawInput: { path: "src/a.ts" } });
	state = step(state, { sessionUpdate: "tool_call_update", toolCallId: "tc-standard", status: "completed", content: [{ type: "content", content: { type: "text", text: "file body" } }] });
	assert.equal(state.messages.length, 1);
	assert.equal(state.messages[0].meta.status, "completed");
	assert.equal(state.messages[0].meta.toolName, "Read file");
	assert.equal(state.messages[0].meta.kind, "read");
	assert.equal(state.messages[0].meta.fullText, "file body");
	assert.equal(state.messages[0].meta.args.path, "src/a.ts");
	assert.match(state.messages[0].meta.detailText, /file body/);
	state = step(state, { sessionUpdate: "tool_call_update", toolCallId: "tc-standard", title: "Read src/a.ts", locations: [] });
	assert.equal(state.messages[0].meta.status, "completed", "omitted status must not reset a completed card to running");
	assert.equal(state.messages[0].meta.toolName, "Read src/a.ts");
	assert.equal(state.messages[0].meta.fullText, "file body");
	assert.equal(state.messages[0].text, "Read src/a.ts");
	assert.equal(state.messages[0].meta.locations.length, 0);
	state = step(state, { sessionUpdate: "tool_call_update", toolCallId: "tc-standard", content: [] });
	assert.equal(state.messages[0].meta.fullText, "", "an empty replacement must clear the previous result");
	assert.doesNotMatch(state.messages[0].meta.detailText, /file body/);
});

test("failed tool patches use the existing error-card contract and retain scalar input/output", () => {
	let state = step(initialAcpProjection(), { sessionUpdate: "tool_call", toolCallId: "tc-error", title: "Run command", kind: "execute", status: "in_progress", rawInput: "git status" });
	state = step(state, { sessionUpdate: "tool_call_update", toolCallId: "tc-error", status: "failed", rawOutput: "permission denied" });
	assert.equal(state.messages[0].meta.status, "error");
	assert.equal(state.messages[0].meta.isError, true);
	assert.equal(state.messages[0].meta.args, "git status");
	assert.match(state.messages[0].meta.detailText, /permission denied/);
	state = step(state, { sessionUpdate: "tool_call_update", toolCallId: "tc-error", title: "Failed command" });
	assert.equal(state.messages[0].meta.status, "error");
	assert.match(state.messages[0].meta.detailText, /permission denied/);
});

test("standard plan entries replace todos, including an empty plan", () => {
	let state = step(initialAcpProjection(), { sessionUpdate: "plan", entries: [{ content: "Inspect", priority: "high", status: "in_progress" }] });
	assert.equal(state.todos.length, 1);
	assert.equal(state.todos[0].content, "Inspect");
	assert.equal(state.todos[0].status, "in_progress");
	state = step(state, { sessionUpdate: "plan", entries: [] });
	assert.equal(state.todos.length, 0);
});

test("tool content images attach to the card and follow the content table on later patches", () => {
	let state = step(initialAcpProjection(), {
		sessionUpdate: "tool_call",
		toolCallId: "shot",
		title: "screenshot",
		kind: "execute",
		status: "completed",
		content: [
			{ type: "content", content: { type: "text", text: "captured" } },
			{ type: "content", content: { type: "image", data: "abcd", mimeType: "image/png" } },
		],
	});
	assert.equal(state.messages[0].images?.length, 1, "image results must survive projection instead of becoming a lost placeholder");
	assert.equal(state.messages[0].images[0].data, "abcd");
	assert.ok(state.messages[0].meta.fullText.includes("captured"));
	assert.ok(state.messages[0].meta.fullText.includes("[image]"));
	state = step(state, { sessionUpdate: "tool_call_update", toolCallId: "shot", status: "completed" });
	assert.equal(state.messages[0].images?.length, 1, "a patch without content keeps the previous result images");
	state = step(state, { sessionUpdate: "tool_call_update", toolCallId: "shot", content: [{ type: "content", content: { type: "text", text: "text only" } }] });
	assert.equal(state.messages[0].images, undefined, "replacing the content table clears stale images");
});

test("history replay separates assistant turns at the next user message", () => {
	let state = step(initialAcpProjection(), { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Question one" } });
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Answer one" } });
	state = step(state, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Question two" } });
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Answer two" } });
	assert.equal(state.messages.length, 4);
	assert.equal(state.messages[1].text, "Answer one");
	assert.equal(state.messages[1].stopReason, "stop");
	assert.equal(state.messages[3].text, "Answer two");
});

test("settleAcpTurn maps max_tokens to a length stop instead of error", () => {
	const state = step(initialAcpProjection(), { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "partial" } });
	assert.equal(settleAcpTurn(state, "max_tokens").messages[0].stopReason, "length");
	assert.equal(settleAcpTurn(state, "max_turn_requests").messages[0].stopReason, "length");
	assert.equal(settleAcpTurn(state, "refusal").messages[0].stopReason, "stop");
});

test("settleAcpTurn marks stop reason and clears active index", () => {
	let state = initialAcpProjection();
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "partial" } });
	state = settleAcpTurn(state, "cancelled");
	assert.equal(state.messages.length, 1);
	// cancelled/aborted 归一为渲染层 aborted 语义
	assert.equal(state.messages[0].stopReason, "aborted");
	assert.equal(state.activeAssistantIndex, undefined);
});

test("agent_message_chunk image blocks accumulate into assistant images (generation results survive)", () => {
	// 首个块是图片(无文本):不能因 text 为空而丢弃,必须创建带 images 的 assistant 消息
	let state = step(initialAcpProjection(), { sessionUpdate: "agent_message_chunk", content: { type: "image", data: "img1", mimeType: "image/png" } });
	assert.equal(state.messages.length, 1);
	assert.equal(state.messages[0].role, "assistant");
	assert.equal(state.messages[0].images.length, 1);
	assert.equal(state.messages[0].images[0].data, "img1");
	// 同回合后续文本与第二张图都归并进同一条消息
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "here you go" } });
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "image", data: "img2", mimeType: "image/jpeg" } });
	assert.equal(state.messages.length, 1);
	assert.equal(state.messages[0].text, "here you go");
	assert.equal(state.messages[0].images.map((image) => image.data).join(","), "img1,img2");
});

test("agent_thought_chunk image blocks are dropped (thought stream is text-only)", () => {
	let state = step(initialAcpProjection(), { sessionUpdate: "agent_thought_chunk", content: { type: "image", data: "nope", mimeType: "image/png" } });
	assert.equal(state.messages.length, 0);
});

test("lastTouched reports the message indices touched by this update (materialization side channel)", () => {
	let state = initialAcpProjection();
	// user 文本/图片:新消息下标
	state = step(state, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } });
	assert.deepEqual([...state.lastTouched], [0]);
	// assistant 新建:下标
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "a" } });
	assert.deepEqual([...state.lastTouched], [1]);
	// assistant 归并:同一回合内重复指向同一条消息
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "image", data: "x", mimeType: "image/png" } });
	assert.deepEqual([...state.lastTouched], [1]);
	// tool 卡新建与更新:各自报下标
	state = settleAcpTurn(state, "end_turn");
	state = step(state, { sessionUpdate: "tool_call", toolCallId: "call-1", title: "bash", status: "running", content: [] });
	assert.deepEqual([...state.lastTouched], [2]);
	state = step(state, { sessionUpdate: "tool_call", toolCallId: "call-1", title: "bash", status: "completed", content: [{ type: "text", text: "done" }] });
	assert.deepEqual([...state.lastTouched], [2]);
	// 与消息无关的 update:不报 touched
	state = step(state, { sessionUpdate: "session_info_update", sessionTitle: "t" });
	assert.equal(state.lastTouched, undefined);
});

/**
 * 本地 prompt 回显（2026-10 用户反馈：ACP 时间线只有 AI 回复，用户消息不见了）。
 * ACP 的 user_message_chunk 是 agent 的可选回显，OpenCode 等不发；条目必须由主进程
 * 在 prompt 派发处落下，否则渲染层的乐观气泡会被 agents:message 全量替换抹掉。
 */
test("appendAcpUserPrompt seeds the user message and a fallback title", () => {
	const state = appendAcpUserPrompt(initialAcpProjection(), "帮我修复登录页面的 bug", null, AGENT);
	assert.equal(state.messages.length, 1);
	assert.equal(state.messages[0].role, "user");
	assert.equal(state.messages[0].text, "帮我修复登录页面的 bug");
	assert.equal(state.messages[0].agentId, AGENT);
	assert.equal(state.replayed, true);
	assert.ok(state.title && state.title.length > 0, "首条 prompt 必须兜底一个标题，否则 ACP 会话标题永远不变");
	assert.deepEqual([...state.lastTouched], [0], "图片物化需要知道新条目下标");
});

test("appendAcpUserPrompt keeps image blocks and skips empty prompts", () => {
	const empty = appendAcpUserPrompt(initialAcpProjection(), "", [], AGENT);
	assert.equal(empty.messages.length, 0, "空 prompt 不落条目");
	assert.equal(empty.title, undefined, "空 prompt 不产生标题");
	const withImage = appendAcpUserPrompt(initialAcpProjection(), "看图", [{ type: "image", mimeType: "image/png", data: "abcd" }], AGENT);
	assert.equal(withImage.messages[0].images[0].mimeType, "image/png");
});

test("empty image data is dropped from ACP user projections and prompt blocks", () => {
	const state = appendAcpUserPrompt(initialAcpProjection(), "看图", [{ type: "image", mimeType: "image/png", data: "" }], AGENT);
	assert.equal(state.messages[0].images, undefined);
	const textOnly = acpPromptBlocks("看图", [{ type: "image", mimeType: "image/png", data: "" }]);
	assert.equal(textOnly.length, 1);
	assert.equal(textOnly[0].type, "text");
	assert.equal(textOnly[0].text, "看图");
	const withImage = acpPromptBlocks("看图", [{ type: "image", mimeType: "image/png", data: "abcd" }]);
	assert.equal(withImage.length, 2);
	assert.equal(withImage[1].type, "image");
	assert.equal(withImage[1].data, "abcd");
	assert.equal(withImage[1].mimeType, "image/png");
});

test("un-echoed prompts do not accumulate pending echo entries", () => {
	let state = appendAcpUserPrompt(initialAcpProjection(), "first", null, AGENT);
	state = appendAcpUserPrompt(state, "second", null, AGENT);
	state = appendAcpUserPrompt(state, "third", null, AGENT);
	assert.equal(state.messages.length, 3);
	assert.equal(state.localUserEchoes.length, 1, "全程不回显的 agent 不应每条 prompt 留一个永不消费的条目");
	assert.equal(state.localUserEchoes[0].text, "third");
});

test("agent echo of the seeded prompt is deduped by prefix, not appended twice", () => {
	let state = appendAcpUserPrompt(initialAcpProjection(), "hello world", null, AGENT);
	// 流式回显：分片也要能被前缀消费（否则每条分片都会变成一条新用户消息）
	state = step(state, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hello" } });
	state = step(state, { sessionUpdate: "user_message_chunk", content: { type: "text", text: " world" } });
	assert.equal(state.messages.length, 1, "agent 回显同文不得追加第二条");
	assert.equal(state.messages[0].text, "hello world");
	assert.equal(state.localUserEchoes.length, 0, "消费完的回显条目必须出队");
});

test("user_message_chunk with different text stays a separate message", () => {
	let state = appendAcpUserPrompt(initialAcpProjection(), "my prompt", null, AGENT);
	// agent 自己注入的用户侧消息（如上下文拼接）：不能误吞
	state = step(state, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "[injected context]" } });
	assert.equal(state.messages.length, 2);
	assert.equal(state.messages[1].text, "[injected context]");
	assert.equal(state.localUserEchoes.length, 0, "不同文说明 agent 不回显，不再等待同文回显");
});

test("agent-provided title overrides the prompt fallback (last wins)", () => {
	let state = appendAcpUserPrompt(initialAcpProjection(), "first prompt here", null, AGENT);
	const fallback = state.title;
	state = step(state, { sessionUpdate: "session_info_update", sessionTitle: "Agent Title" });
	assert.equal(state.title, "Agent Title");
	// 第二条 prompt 不得把 agent 给的标题改回去
	state = appendAcpUserPrompt(state, "second prompt", null, AGENT);
	assert.equal(state.title, "Agent Title");
	assert.notEqual(fallback, "Agent Title");
});

test("rollbackAcpUserPrompt drops the seeded message only when nothing was produced", () => {
	// 派发失败（JSON-RPC 拒绝）且 agent 未产出：撤回，避免幽灵用户消息
	let failed = appendAcpUserPrompt(initialAcpProjection(), "rejected", null, AGENT);
	failed = rollbackAcpUserPrompt(failed, 0);
	assert.equal(failed.messages.length, 0);
	assert.equal(failed.localUserEchoes.length, 0);
	// agent 已回复：保留现场
	let answered = appendAcpUserPrompt(initialAcpProjection(), "answered", null, AGENT);
	answered = step(answered, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } });
	answered = rollbackAcpUserPrompt(answered, 0);
	assert.equal(answered.messages.length, 2, "已产生回复时不得抽掉用户消息");
	// agent 回显到一半（已收到 prompt，还没回完）：不得撤回
	let echoed = appendAcpUserPrompt(initialAcpProjection(), "hello world", null, AGENT);
	echoed = step(echoed, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hello" } });
	echoed = rollbackAcpUserPrompt(echoed, 0);
	assert.equal(echoed.messages.length, 1, "agent 已开始回显时不得撤回");
	assert.equal(echoed.localUserEchoes[0].echoed, 5, "回显进度不得被回滚清掉");
	// 空 prompt（未落条目，index -1）：不动任何已有消息
	let untouched = step(initialAcpProjection(), { sessionUpdate: "user_message_chunk", content: { type: "text", text: "old" } });
	untouched = rollbackAcpUserPrompt(untouched, -1);
	assert.equal(untouched.messages.length, 1);
});

/**
 * Issue #413：ACP 回合的最终结果文本被渲染在「执行过程」工具卡上方，与实际时序相反。
 * CLI 侧 wire 顺序已实测正确（tool_call → tool_call_update completed → thought chunks →
 * final message chunks）；投影层原先无条件并回 activeAssistantIndex 指向的 assistant——
 * 那是回合内第一条（思考流建出的），工具卡追加在它后面，最终文本再并回时就被渲染到
 * 工具卡上方。判据必须收紧为「目标 assistant 仍是 messages 末条才并回」，否则末尾新开一段。
 */
test("final text after a tool card opens a new assistant bubble below the tool", () => {
	let state = step(initialAcpProjection(), { sessionUpdate: "user_message_chunk", content: { type: "text", text: "帮我检查" } });
	state = step(state, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "让我先检查一下…" } });
	assert.equal(state.activeAssistantIndex, 1, "思考流建出本回合第一条 assistant 并成为活动段");
	state = step(state, { sessionUpdate: "tool_call", toolCallId: "tc-A", title: "Read file", kind: "read", status: "pending" });
	state = step(state, { sessionUpdate: "tool_call_update", toolCallId: "tc-A", status: "completed", content: [{ type: "text", text: "file body" }] });
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "检查结果：全部 PASS。" } });
	assert.deepEqual([...state.messages.map((message) => message.role)], ["user", "assistant", "tool", "assistant"], "最终正文必须落在工具卡下方的新气泡，而不是并回工具卡上方的旧 assistant");
	assert.equal(state.messages[1].thinking, "让我先检查一下…");
	assert.equal(state.messages[1].text, "");
	// 切段旧段收口为 toolUse（中间回复），不是 stop：渲染层只把 stop 当「回合已收尾」，
	// 标 stop 会在工具卡到达时把同一用户回合拆成多个 agent-run（DSH 2026-09-17 同款回归）；
	// stop/aborted/error 只能由 settleAcpTurn 产出（回合真终态）。
	assert.equal(state.messages[1].stopReason, "toolUse", "旧流式段必须收口为中间回复，不能永远停在 pending，也不能冒充回合终态");
	assert.equal(state.messages[2].meta.toolName, "Read file");
	assert.equal(state.messages[3].text, "检查结果：全部 PASS。");
	assert.equal(state.messages[3].thinking, undefined);
	assert.equal(state.messages[3].stopReason, "pending", "新段仍是流式态，等 settleAcpTurn 收口");
	assert.equal(state.activeAssistantIndex, 3);
	assert.deepEqual([...state.lastTouched], [3], "新开消息时 lastTouched 指向新下标，图片物化只看新段");
	// 结算只收口活动段（settleAcpTurn 维持原语义）；旧段已在切段时收口
	state = settleAcpTurn(state, "end_turn");
	assert.equal(state.messages[3].stopReason, "stop");
	// settle 只收口活动段（最后一段）；被工具卡隔断的旧段保持 toolUse，不被误标成回合终态。
	assert.equal(state.messages[1].stopReason, "toolUse");
	assert.equal(state.activeAssistantIndex, undefined);
});

test("assistant text split by a tool call becomes two bubbles and keeps streaming into the newest", () => {
	let state = appendAcpUserPrompt(initialAcpProjection(), "run it", null, AGENT);
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "先看一下" } });
	state = step(state, { sessionUpdate: "tool_call", toolCallId: "tc-1", title: "bash", status: "in_progress" });
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "结果：" } });
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "PASS" } });
	assert.deepEqual([...state.messages.map((message) => message.role)], ["user", "assistant", "tool", "assistant"]);
	assert.equal(state.messages[1].text, "先看一下");
	assert.equal(state.messages[1].stopReason, "toolUse", "切段旧段是中间回复（toolUse），stop 只能由 settleAcpTurn 产出");
	assert.equal(state.messages[3].text, "结果：PASS", "切段后的连续 chunk 仍并回同一段");
	assert.equal(state.activeAssistantIndex, 3);
});

test("thought chunks after a tool card also open a new bubble (same order-first rule)", () => {
	let state = step(initialAcpProjection(), { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "plan" } });
	state = step(state, { sessionUpdate: "tool_call", toolCallId: "tc-2", title: "bash", status: "completed" });
	state = step(state, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "now verify" } });
	assert.deepEqual([...state.messages.map((message) => message.role)], ["assistant", "tool", "assistant"], "工具卡之后的思考块同样新开一段：时序优先于合并");
	assert.equal(state.messages[0].thinking, "plan");
	assert.equal(state.messages[0].stopReason, "toolUse", "工具卡之后的思考段同样按中间回复收口");
	assert.equal(state.messages[2].thinking, "now verify");
	assert.equal(state.messages[2].text, "");
	assert.equal(state.messages[2].stopReason, "pending");
});

test("splitting after a tool card does not overturn an aborted segment", () => {
	let state = appendAcpUserPrompt(initialAcpProjection(), "stop please", null, AGENT);
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "partial" } });
	state = settleAcpTurn(state, "cancelled");
	assert.equal(state.messages[1].stopReason, "aborted");
	// 迟到 chunk：末尾仍是该 assistant，并回同一气泡但不得把 aborted 翻回 pending
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: " tail" } });
	assert.equal(state.messages[1].text, "partial tail");
	assert.equal(state.messages[1].stopReason, "aborted");
	// 工具卡把旧段与本段隔开：新开一段时旧段仍是 aborted，不能被收口成 stop
	state = step(state, { sessionUpdate: "tool_call", toolCallId: "tc-3", title: "bash", status: "completed" });
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "after abort" } });
	assert.equal(state.messages.length, 4);
	assert.equal(state.messages[1].stopReason, "aborted", "aborted 是终态，切段收口不得改写");
	assert.equal(state.messages[3].text, "after abort");
	assert.equal(state.messages[3].stopReason, "pending");
});

test("prompt response between tool and final chunks still splits correctly", () => {
	// opencode 实测：session/prompt 响应可能先于末尾 chunk 到达。工具卡已把旧段隔开，
	// settle 只收口活动段；末尾 chunk 到达时末尾是工具卡，必须在它之后新开一段。
	let state = appendAcpUserPrompt(initialAcpProjection(), "检查", null, AGENT);
	state = step(state, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "先看看" } });
	state = step(state, { sessionUpdate: "tool_call", toolCallId: "tc-4", title: "bash", status: "completed" });
	state = settleAcpTurn(state, "end_turn");
	assert.equal(state.messages[1].stopReason, "stop");
	assert.equal(state.activeAssistantIndex, undefined);
	state = step(state, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "全部 PASS。" } });
	assert.deepEqual([...state.messages.map((message) => message.role)], ["user", "assistant", "tool", "assistant"]);
	assert.equal(state.messages[3].text, "全部 PASS。");
	assert.equal(state.messages[3].stopReason, "pending");
});

test("content diff 归一成 pi/DSH 同形的 meta.args（SDK 与 draft 两种字段名都吃）", () => {
	let state = step(initialAcpProjection(), {
		sessionUpdate: "tool_call",
		toolCallId: "tc-diff",
		// 标题不是英文 edit/write：归一后仍要能被 shared/fileChanges 命中
		title: "修改文件",
		status: "completed",
		content: [{ type: "diff", path: "src/a.ts", oldText: "a", newText: "b" }],
	});
	let card = state.messages[0];
	assert.equal(card.meta.toolName, "edit");
	assert.equal(card.meta.args.filePath, "src/a.ts");
	assert.equal(card.meta.args.oldText, "a");
	assert.equal(card.meta.args.newText, "b");

	// v1 draft 字段名 + 新建文件（oldValue:null）
	state = step(state, {
		sessionUpdate: "tool_call",
		toolCallId: "tc-new",
		title: "Write",
		status: "completed",
		content: [{ type: "diff", path: "src/new.ts", oldValue: null, newValue: "fresh" }],
	});
	card = state.messages[1];
	assert.equal(card.meta.toolName, "edit");
	assert.equal(card.meta.args.filePath, "src/new.ts");
	assert.equal(card.meta.args.oldText, "");
	assert.equal(card.meta.args.newText, "fresh");
});

test("多文件 diff：一个工具对应一张卡，重复更新不重复计数", () => {
	const update = {
		sessionUpdate: "tool_call",
		toolCallId: "tc-multi",
		title: "Apply patch",
		status: "completed",
		content: [
			{ type: "diff", path: "a.ts", oldValue: "1", newValue: "2" },
			{ type: "diff", path: "b.ts", oldValue: "", newValue: "new" },
		],
	};
	let state = step(initialAcpProjection(), update);
	const { collectSessionFileChanges } = loadTsCommonJs("src/shared/fileChanges.ts");
	const { sameChatMessageForRender } = loadTsCommonJs("src/renderer/src/components/app/appUtils/renderEquality.ts");
	const paths = (s) => Array.from(collectSessionFileChanges(s.messages), (f) => [f.path, f.count, f.content]);
	assert.equal(state.messages.length, 1);
	assert.equal(state.messages[0].meta.args.filePath, "a.ts");
	assert.deepEqual(paths(state), [
		["a.ts", 1, "2"],
		["b.ts", 1, "new"],
	]);
	const repeat = step(state, update);
	assert.equal(repeat.messages.length, 1);
	assert.deepEqual(paths(repeat), paths(state));
	assert.equal(sameChatMessageForRender(state.messages[0], repeat.messages[0]), true);
	const patch = { sessionUpdate: "tool_call_update", toolCallId: update.toolCallId };
	const changed = step(repeat, { ...patch, content: [update.content[0], { ...update.content[1], newValue: "changed" }] });
	assert.equal(sameChatMessageForRender(state.messages[0], changed.messages[0]), false);
	assert.deepEqual(paths(changed), [
		["a.ts", 1, "2"],
		["b.ts", 1, "changed"],
	]);
	const raw = step(changed, { ...patch, rawInput: { filePath: "source.ts", oldText: "", newText: "source" } });
	assert.deepEqual(paths(raw), paths(changed));
	assert.deepEqual(paths(step(raw, { ...patch, content: [] })), [["source.ts", 1, "source"]]);
	assert.deepEqual(paths(step(changed, { ...patch, content: [update.content[1]] })), [["b.ts", 1, "new"]]);
});

test("replayed /compact and following user message stay separate bubbles", () => {
	// 实测（Antigravity ACP v1.5.31 session/load）：/compact 是零输出原生命令且 user_message_chunk 不带 messageId，
	// 重放时 /compact 与下一条用户消息紧挨到达，不得拼成 "/compact下一条消息"。
	let state = step(initialAcpProjection(), { sessionUpdate: "user_message_chunk", content: { type: "text", text: "/compact" } });
	state = step(state, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "先同步远程，然后检查历史记录" } });
	assert.equal(state.messages.length, 2);
	assert.equal(state.messages[0].text, "/compact");
	assert.equal(state.messages[1].text, "先同步远程，然后检查历史记录");

	// 带参数的 /compact 与英文续问同样断开
	let withArgs = step(initialAcpProjection(), { sessionUpdate: "user_message_chunk", content: { type: "text", text: "/compact 保留最近两轮" } });
	withArgs = step(withArgs, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "continue" } });
	assert.equal(withArgs.messages.length, 2);
	assert.equal(withArgs.messages[0].text, "/compact 保留最近两轮");
	assert.equal(withArgs.messages[1].text, "continue");

	// /compact 后紧跟纯图消息也断开，不把图片挂到 /compact 上
	let withImage = step(initialAcpProjection(), { sessionUpdate: "user_message_chunk", content: { type: "text", text: "/compact" } });
	withImage = step(withImage, { sessionUpdate: "user_message_chunk", content: { type: "image", data: "abcd", mimeType: "image/png" } });
	assert.equal(withImage.messages.length, 2);
	assert.equal(withImage.messages[0].text, "/compact");
	assert.equal(withImage.messages[0].images, undefined);
	assert.equal(withImage.messages[1].images?.[0].mimeType, "image/png");

	// /compress、/clear 与「普通消息中止后紧跟 /compact」同样不粘连
	let misc = step(initialAcpProjection(), { sessionUpdate: "user_message_chunk", content: { type: "text", text: "排查构建报错" } });
	misc = step(misc, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "/compact" } });
	misc = step(misc, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "/clear" } });
	misc = step(misc, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "新问题" } });
	assert.deepEqual([...misc.messages.map((message) => message.text)], ["排查构建报错", "/compact", "/clear", "新问题"]);
});

test("user_message_chunk respects protocol messageId and preserves path/image-command merging", () => {
	// 协议携带不同 messageId 时，连续两条普通用户消息必须拆成两条气泡
	let byId = step(initialAcpProjection(), { sessionUpdate: "user_message_chunk", messageId: "u-1", content: { type: "text", text: "第一条" } });
	byId = step(byId, { sessionUpdate: "user_message_chunk", messageId: "u-2", content: { type: "text", text: "继续" } });
	assert.deepEqual([...byId.messages.map((message) => message.text)], ["第一条", "继续"]);

	// 相同 messageId 的分片照常合并
	let sameId = step(initialAcpProjection(), { sessionUpdate: "user_message_chunk", messageId: "u-1", content: { type: "text", text: "/compact " } });
	sameId = step(sameId, { sessionUpdate: "user_message_chunk", messageId: "u-1", content: { type: "text", text: "focus" } });
	assert.equal(sameId.messages.length, 1);
	assert.equal(sameId.messages[0].text, "/compact focus");

	// Unix 路径分片与非零输出斜杠命令带截图不得被误拆
	let pathChunks = step(initialAcpProjection(), { sessionUpdate: "user_message_chunk", content: { type: "text", text: "/usr/local/bin " } });
	pathChunks = step(pathChunks, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "not found" } });
	assert.equal(pathChunks.messages.length, 1);
	assert.equal(pathChunks.messages[0].text, "/usr/local/bin not found");

	let slashWithImage = step(initialAcpProjection(), { sessionUpdate: "user_message_chunk", content: { type: "text", text: "/review 这张图" } });
	slashWithImage = step(slashWithImage, { sessionUpdate: "user_message_chunk", content: { type: "image", data: "abcd", mimeType: "image/png" } });
	assert.equal(slashWithImage.messages.length, 1);
	assert.equal(slashWithImage.messages[0].text, "/review 这张图");
	assert.equal(slashWithImage.messages[0].images?.[0].mimeType, "image/png");
});

test("重试尝试产出首帧即把进行中的重试卡收口为成功", () => {
	let state = upsertAcpRetryStatus(initialAcpProjection(), { agentId: AGENT, status: "running", attempt: 2, maxAttempts: 2, delayMs: 2000, errorMessage: "network: read ECONNRESET" });
	assert.equal(state.messages[0].meta.status, "running");
	const cardId = state.messages[0].id;

	state = settleAcpRetrySuccess(state, AGENT);
	assert.equal(state.messages.length, 1, "原地改写同一张卡，不新建");
	assert.equal(state.messages[0].id, cardId);
	assert.equal(state.messages[0].meta.status, "success");
	assert.equal(state.messages[0].meta.i18nKey, "diagnostic.retrySucceeded");
	assert.equal(state.messages[0].meta.attempt, 2);
	assert.equal(state.messages[0].meta.maxAttempts, 2);
	assert.equal(state.messages[0].meta.delayMs, 0, "成功态不再倒计时");
	assert.match(state.messages[0].text, /^自动重试成功/);

	// 已收口后再调用不改写（幂等）
	assert.equal(settleAcpRetrySuccess(state, AGENT), state);
	// 无进行中重试卡时不动消息
	const plain = initialAcpProjection();
	assert.equal(settleAcpRetrySuccess(plain, AGENT), plain);
});

for (const reason of ["cancelled", "error"])
	test("ACP unfinished tools settle only in the interrupted turn: " + reason, () => {
		const call = (id, status) => ({ sessionUpdate: "tool_call", toolCallId: id, title: "read", status, rawOutput: "partial" });
		const prior = step(initialAcpProjection(), call("old", "in_progress"));
		let s = appendAcpUserPrompt(prior, "run", null, AGENT);
		s = step(s, call("a", "in_progress"));
		s = step(s, call("b", "completed"));
		s = step(s, call("c", "pending"));
		const ended = settleAcpTurn(s, reason);
		assert.equal(ended.messages[0], prior.messages[0]);
		assert.equal(ended.messages[3], s.messages[3]);
		for (const i of [2, 4]) {
			assert.equal(s.messages[i].meta.status, "running");
			assert.equal(ended.messages[i].meta.status, "error");
			assert.equal(ended.messages[i].meta.turnStopReason, reason === "cancelled" ? "aborted" : "error");
			assert.equal(ended.messages[i].meta.result, "partial");
			assert.equal(ended.messages[i].id, s.messages[i].id);
		}
		const late = step(ended, { sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed", rawOutput: "final" });
		assert.equal(late.messages[2].meta.status, "completed");
		assert.equal(late.messages[2].meta.turnStopReason, undefined);
		assert.equal(late.messages[2].meta.result, "final");
	});

for (const advance of [false, true])
	test("late ACP card patch leaves newer thinking open: " + advance, () => {
		let s = appendAcpUserPrompt(initialAcpProjection(), "first", null, AGENT);
		s = stepAt(s, { sessionUpdate: "tool_call", toolCallId: "old", title: "read", status: "in_progress" }, 100);
		if (advance) s = appendAcpUserPrompt(settleAcpTurn(s, "cancelled", 200), "next", null, AGENT);
		s = stepAt(s, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "work" } }, 300);
		const current = s.messages.at(-1);
		s = stepAt(s, { sessionUpdate: "tool_call_update", toolCallId: "old", status: "completed", rawOutput: "final" }, 400);
		assert.equal(s.messages[1].meta.status, "completed");
		assert.equal(s.messages[1].meta.result, "final");
		assert.equal(s.messages.at(-1).id, current.id);
		assert.equal(s.messages.at(-1).thinkingEndedAt, undefined);
		assert.equal(settleAcpTurn(s, "end_turn", 800).messages.at(-1).thinkingEndedAt, 800);
	});
test("late ACP card patch for an unseen tool still closes thinking when it adds a card", () => {
	let s = stepAt(initialAcpProjection(), { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "work" } }, 300);
	s = stepAt(s, { sessionUpdate: "tool_call_update", toolCallId: "new", status: "completed", title: "read" }, 500);
	assert.equal(s.messages[0].thinkingEndedAt, 500);
	assert.equal(s.messages[1].role, "tool");
});
