import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

function setup(initial = {}) {
	const host = quickMessageHookHost();
	const { useTurnExecution } = loadTsCommonJs("src/renderer/src/components/session/turn/useTurnExecution.ts", { stubs: { react: host.react } });
	let memory = initial.stepsVisibleMemory;
	const opts = { runId: "one", isLatestRun: true, agentRunning: true, hasFinalAnswer: false, expandInterimDuringStream: true, newTurnCollapseTick: 1, ...initial };
	const render = (patch = {}) => {
		Object.assign(opts, patch);
		return host.render(() =>
			useTurnExecution({
				...opts,
				stepsVisibleMemory: memory,
				onStepsVisibleMemoryChange: (entry) => {
					memory = entry;
				},
			}),
		);
	};
	return {
		render,
		get memory() {
			return memory;
		},
		unmount: host.unmount,
	};
}
const finished = { agentRunning: false, hasFinalAnswer: true };
test("正文和结束信号先后到达时，两者都具备才收起", () => {
	for (const first of [{ agentRunning: false }, { hasFinalAnswer: true }]) {
		const h = setup();
		assert.equal(h.render().stepsVisible, true);
		assert.equal(h.render(first).stepsVisible, true);
		assert.equal(h.render(finished).stepsVisible, false);
	}
});
test("运行时手动收起不反弹，重新打开也只保持到这一轮完成", () => {
	const h = setup();
	h.render().toggleSteps();
	assert.equal(h.render().stepsVisible, false);
	h.render().toggleSteps();
	assert.equal(h.render().stepsVisible, true);
	const old = h.memory;
	assert.equal(h.render(finished).stepsVisible, false);
	assert.equal(h.memory, undefined);
	assert.equal(setup({ ...finished, stepsVisibleMemory: old }).render().stepsVisible, false);
});
test("读完后手动展开，重挂载与别的回复完成都不改变意愿；新一轮之后允许再次打开", () => {
	const h = setup(finished);
	h.render().toggleSteps();
	const saved = h.memory;
	h.unmount();
	const other = setup();
	other.render();
	assert.equal(other.render(finished).stepsVisible, false);
	const back = setup({ ...finished, stepsVisibleMemory: saved, isLatestRun: false });
	assert.equal(back.render().stepsVisible, true);
	// The compact row has no submission animation. Desktop deferral is exercised in turnExecutionCollapseDefer.
	assert.equal(back.render({ newTurnCollapseTick: 2 }).stepsVisible, false);
	back.render().toggleSteps();
	assert.equal(back.render().stepsVisible, true);
	back.render().toggleSteps();
	assert.equal(back.render().stepsVisible, false);
});
test("失败、中断、断开或没有最终正文：保留当前过程；只看旧历史不自动打开", () => {
	const h = setup();
	h.render();
	assert.equal(h.render({ agentRunning: false }).stepsVisible, true);
	assert.equal(h.render({ isLatestRun: false }).stepsVisible, true, "错误卡排在后面不等于开启新一轮");
	assert.equal(h.render({ agentRunning: true }).stepsVisible, true);
	assert.equal(h.render(finished).stepsVisible, false);
	assert.equal(setup({ agentRunning: false }).render().stepsVisible, false);
	assert.equal(setup({ expandInterimDuringStream: false }).render().stepsVisible, false);
});
test("无会话预览只记本行，复用行后不继承", () => {
	const host = quickMessageHookHost();
	const { useTurnExecution } = loadTsCommonJs("src/renderer/src/components/session/turn/useTurnExecution.ts", { stubs: { react: host.react } });
	const view = (runId) => host.render(() => useTurnExecution({ ...finished, runId }));
	view("a").toggleSteps();
	assert.equal(view("a").stepsVisible, true);
	assert.equal(view("b").stepsVisible, false);
});
