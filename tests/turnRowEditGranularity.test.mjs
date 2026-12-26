import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

// editableAnswerTarget 纯函数与回复身份锚点守护：
// - visibleAssistantText：TurnRow 提取本轮聚合正文（mergedText）与最终回答正文的同源清洗；
// - pickEditableAssistantMessage：取最后一条有可见正文的 assistant 消息（供收藏身份 replyMessageId
//   与删除门槛使用，避免选到 thinking-only 空尾导致收藏/删除落空）。
// 契约演进说明：AI 回复栏「编辑正文 SquarePen」入口已按产品决定移除（只改字不重跑易误导，
// 改写走向由用户栏「撤销」与 AI 栏「分叉」承担），原内联编辑 saveEdit 初值断言随入口退役；
// 收藏/复制/删除的口径契约在下方测试继续覆盖。

const { visibleAssistantText, pickEditableAssistantMessage } = loadTsCommonJs("src/renderer/src/components/session/timeline/editableAnswerTarget.ts");
const turnRowSource = readFileSync("src/renderer/src/components/session/turn/TurnRow.tsx", "utf8");
// 操作栏（复制/收藏/编辑/删除/耗时）2026-10 抽成 TurnRowActions：
// 「按钮长什么样」搬走了，「门槛与编辑目标同源」仍由 TurnRow 把关。
const actionsSource = readFileSync("src/renderer/src/components/session/turn/TurnRowActions.tsx", "utf8");

function assistantMessage(id, text) {
	return { kind: "message", message: { id, role: "assistant", text, entryId: `entry-${id}` } };
}

test("issue #310: 编辑目标选最后一条有可见正文的 assistant 消息（跳过 thinking-only 尾巴）", () => {
	const interim = assistantMessage("a1", "A: interim answer");
	const final = assistantMessage("a2", "B: final answer");
	// A → 工具 → B 的轮：工具项已在 TurnRow 侧过滤，这里只喂 assistant 序列
	assert.equal(pickEditableAssistantMessage([interim, final])?.message.id, "a2");
	// 末条 thinking-only（无可见正文）时回退到更早的正文消息
	const thinkingOnlyTail = assistantMessage("a3", "<thinking>reasoning</thinking>");
	assert.equal(pickEditableAssistantMessage([interim, final, thinkingOnlyTail])?.message.id, "a2");
	// 整轮没有可见正文 → 无编辑目标（按钮随之隐藏）
	assert.equal(pickEditableAssistantMessage([thinkingOnlyTail]), null);
	assert.equal(pickEditableAssistantMessage([]), null);
});

test("可见正文提取与目标同源：取目标消息自身正文，不与聚合正文混淆", () => {
	const interim = assistantMessage("a1", "A: interim answer");
	const final = assistantMessage("a2", "B: final answer");
	const target = pickEditableAssistantMessage([interim, final]);
	const ownText = visibleAssistantText(target?.message.text ?? "");
	assert.equal(ownText, "B: final answer");
	assert.notEqual(ownText, [interim, final].map((item) => visibleAssistantText(item.message.text)).join("\n\n"));
	assert.equal(target?.message.id, "a2");
	assert.equal(target?.message.entryId, "entry-a2");
});

test("visibleAssistantText 剥内联 thinking 标签并收两端空白", () => {
	assert.equal(visibleAssistantText("<thinking>plan</thinking>Hello"), "Hello");
	assert.equal(visibleAssistantText("  <thinking>plan</thinking>\nWorld  "), "World");
	assert.equal(visibleAssistantText("plain"), "plain");
	assert.equal(visibleAssistantText("<thinking>only</thinking>"), "");
});

test("操作栏契约：AI 栏保留分叉与删除、移除编辑正文，复制/收藏口径不变", () => {
	// 新契约：分叉按钮（onForkReply）在操作栏渲染，AI 编辑正文入口（onStartEdit）已移除。
	assert.match(actionsSource, /props\.onForkReply/);
	assert.match(actionsSource, /data-turn-action="fork-reply"/);
	assert.doesNotMatch(actionsSource, /props\.onStartEdit/);
	assert.doesNotMatch(turnRowSource, /const saveEdit\b/);
	// 删除仍与回复身份锚点同源（editableMessage 判空门槛）且接线到 onDeleteMessage。
	const deleteGate = turnRowSource.slice(turnRowSource.indexOf("onDeleteReply={"), turnRowSource.indexOf("showDuration={"));
	assert.ok(deleteGate.length > 0, "delete gate must exist");
	assert.match(deleteGate, /editableMessage\?\.message\.id/);
	assert.match(deleteGate, /props\.onDeleteMessage/);
	// 收藏身份锚点取最后一条有正文的 assistant 消息 id。
	assert.match(turnRowSource, /const replyMessageId = editableMessage\?\.message\.id \?\? null;/);
	// 复制入口的正文口径是 replyText（#601）：有最终回答就只给最终回答，缺失才回退整轮聚合。
	assert.match(actionsSource, /markdown=\{props\.replyText\}/);
	assert.doesNotMatch(actionsSource, /markdown=\{props\.mergedText\}/);
	assert.match(turnRowSource, /const replyText = finalText \|\| mergedText;/);
});
