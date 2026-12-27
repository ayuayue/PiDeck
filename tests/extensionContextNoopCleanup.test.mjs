import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/** 用最小 pi mock 加载纯扩展并捕获 `context` 钩子。 */
function captureContextHandler(file) {
	const handlers = new Map();
	const pi = {
		on: (event, fn) => handlers.set(event, fn),
		registerCommand: () => {},
		registerTool: () => {},
		registerFlag: () => {},
		appendEntry: () => {},
	};
	const mod = loadTsCommonJs(file);
	const factory = mod.default ?? mod;
	factory(pi);
	return handlers.get("context");
}

test("plan-mode context：模式未开且无残留计划消息时返回 undefined（不复制数组、不报变更）", async () => {
	const onContext = captureContextHandler("resources/extensions/pi-deck-plan-mode.ts");
	const original = [
		{ role: "user", content: [{ type: "text", text: "你好" }] },
		{ role: "assistant", content: [{ type: "text", text: "你好！" }] },
	];
	const out = await onContext({ messages: original }, {});
	assert.equal(out, undefined, "无残留消息时应返回 undefined 让 pi 沿用原引用");
});

test("plan-mode context：模式结束后确有残留计划提示时才返回剥离后的 messages", async () => {
	const onContext = captureContextHandler("resources/extensions/pi-deck-plan-mode.ts");
	const user = { role: "user", content: [{ type: "text", text: "真实提问" }] };
	const stale = [{ role: "custom", customType: "pi-deck-plan-mode-context", content: "plan prompt" }, user, { role: "custom", customType: "pi-deck-plan-execution-context", content: "exec prompt" }];
	const out = await onContext({ messages: stale }, {});
	assert.ok(out && Array.isArray(out.messages), "有残留消息时应返回 { messages }");
	assert.deepEqual(out.messages, [user]);
});

test("goal-mode context：非激活态无目标残留消息时返回 undefined；有残留时正常剥离", async () => {
	const onContext = captureContextHandler("resources/extensions/pi-deck-goal-mode.ts");
	const clean = [{ role: "user", content: [{ type: "text", text: "普通消息" }] }];
	assert.equal(await onContext({ messages: clean }, {}), undefined, "无残留时应返回 undefined");

	// 从扩展源码拿 GOAL_CONTEXT_TYPE 的实际值（不硬编码猜测字符串）
	const src = (await import("node:fs")).readFileSync("resources/extensions/pi-deck-goal-mode.ts", "utf8");
	const typeMatch = /GOAL_CONTEXT_TYPE\s*=\s*["'`]([^"'`]+)["'`]/.exec(src);
	assert.ok(typeMatch, "应能找到 GOAL_CONTEXT_TYPE 常量");
	const goalType = typeMatch[1];

	const user = clean[0];
	const dirty = [{ role: "custom", customType: goalType, content: "old goal prompt" }, user];
	const out = await onContext({ messages: dirty }, {});
	assert.ok(out && Array.isArray(out.messages));
	assert.deepEqual(JSON.parse(JSON.stringify(out.messages)), [user]);
});
