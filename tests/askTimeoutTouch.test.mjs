import assert from "node:assert/strict";
import { it } from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { ASK_TIMEOUT_TOUCH_INTERVAL_MS, askDraftAnswerContentChanged, createAskTimeoutToucher } = loadTsCommonJs("src/renderer/src/utils/askTimeoutTouch.ts");
const { parseSessionUiTouchInput } = loadTsCommonJs("src/main/ipc/sessionUiTouchInput.ts");

const request = (requestId = "r1") => ({ agentId: "a1", requestId, method: "editor" });

it("節流狀態跨 render（重建 closure）保留，request key 換代後立即續期", () => {
	const calls = [];
	const state = { requestKey: "s:a:1:r1", lastTouchAt: 0 };
	let now = 100_000;

	createAskTimeoutToucher(
		(r) => calls.push(r.requestId),
		state,
		() => now,
	)(request());
	assert.deepEqual(calls, ["r1"]);

	// 模拟 draft atom 每次回写导致 React render：新 closure 共用相同 ref 状态，不能逐键 IPC。
	now += 5_000;
	createAskTimeoutToucher(
		(r) => calls.push(r.requestId),
		state,
		() => now,
	)(request());
	assert.deepEqual(calls, ["r1"], "render 重建不能重置 30 秒节流时间戳");

	// 超过节流窗口后允许续期。
	now += ASK_TIMEOUT_TOUCH_INTERVAL_MS;
	createAskTimeoutToucher(
		(r) => calls.push(r.requestId),
		state,
		() => now,
	)(request());
	assert.deepEqual(calls, ["r1", "r1"]);

	// requestKey 切换时调用方换 state，第一笔作答立即续期。
	const nextRequestState = { requestKey: "s:a:1:r2", lastTouchAt: 0 };
	now += 1;
	createAskTimeoutToucher(
		(r) => calls.push(r.requestId),
		nextRequestState,
		() => now,
	)(request("r2"));
	assert.deepEqual(calls, ["r1", "r1", "r2"]);
});

it("single 输入值 / 选项变化会续期，展开折叠不会", () => {
	const single = { key: "s:a:1:r1", single: { value: "", selectedOption: "", expanded: true } };
	assert.equal(askDraftAnswerContentChanged(single, { ...single, single: { ...single.single, expanded: false } }), false);
	assert.equal(askDraftAnswerContentChanged(single, { ...single, single: { ...single.single, value: "hello" } }), true);
	assert.equal(askDraftAnswerContentChanged(single, { ...single, single: { ...single.single, selectedOption: "yes" } }), true);
});

it("batch 初始化、切题和展开折叠不续期；输入 / 答案 / 跳过变化会续期", () => {
	const base = {
		key: "s:a:1:r1",
		batch: {
			answers: {},
			labels: {},
			customAnswerIds: [],
			skippedIds: [],
			inputValues: {},
			currentTab: 0,
			expanded: true,
		},
	};
	assert.equal(askDraftAnswerContentChanged(undefined, base), false, "初始化不续期");
	assert.equal(askDraftAnswerContentChanged(base, { ...base, batch: { ...base.batch, expanded: false } }), false, "折叠不续期");
	assert.equal(askDraftAnswerContentChanged(base, { ...base, batch: { ...base.batch, currentTab: 1 } }), false, "切题不续期");
	assert.equal(askDraftAnswerContentChanged(base, { ...base, key: "s:a:1:r2" }), false, "新请求初始化不续期");
	assert.equal(askDraftAnswerContentChanged(base, { ...base, batch: { ...base.batch, inputValues: { q1: "hello" } } }), true, "自定义文本变化续期");
	assert.equal(askDraftAnswerContentChanged(base, { ...base, batch: { ...base.batch, answers: { q1: "yes" }, labels: { q1: "Yes" } } }), true, "选项变化续期");
	assert.equal(askDraftAnswerContentChanged(base, { ...base, batch: { ...base.batch, skippedIds: ["q1"] } }), true, "显式跳过也是答案变化");
});

it("IPC touch 参数边界校验拒绝脏值，接受合法生成器绑定", () => {
	const valid = { sessionId: "s1", requestId: "r1", agentId: "a1", runtimeGeneration: 1 };
	assert.equal(parseSessionUiTouchInput(valid)?.sessionId, "s1");
	assert.equal(parseSessionUiTouchInput(valid)?.requestId, "r1");
	assert.equal(parseSessionUiTouchInput(valid)?.agentId, "a1");
	assert.equal(parseSessionUiTouchInput(valid)?.runtimeGeneration, 1);
	for (const input of [null, [], {}, { ...valid, sessionId: "" }, { ...valid, requestId: "x".repeat(257) }, { ...valid, agentId: 1 }, { ...valid, runtimeGeneration: -1 }, { ...valid, runtimeGeneration: 1.5 }, { ...valid, runtimeGeneration: Number.MAX_SAFE_INTEGER + 1 }]) {
		assert.equal(parseSessionUiTouchInput(input), undefined, `应拒绝：${JSON.stringify(input)}`);
	}
});
