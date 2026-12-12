import assert from "node:assert";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

const load = createTsSandbox();
const settle = load("src/renderer/src/components/session/timeline/jumpSettle.ts");

const step = (input) => settle.planJumpSettleStep({ frames: 0, elapsedMs: 0, interrupted: false, ...input });

test("已经对齐（|漂移| <= 1px）就停：不许再多滚一下", () => {
	// 若实现忽略漂移、每帧都补，用户会看到跳转后画面自己抖一下 —— 这条会红。
	assert.deepEqual(step({ driftPx: 0 }), { kind: "settled" });
	assert.deepEqual(step({ driftPx: 1 }), { kind: "settled" });
	assert.deepEqual(step({ driftPx: -1 }), { kind: "settled" });
});

test("1.5px 不算对齐：容差只吃亚像素抗锯齿", () => {
	// 把容差调大到 8px 的写法会让这条红 —— 那正是「看着还差一行也不动了」的形状。
	assert.deepEqual(step({ driftPx: 1.5 }), { kind: "scroll", delta: 1.5 });
	assert.deepEqual(step({ driftPx: -1.5001 }), { kind: "scroll", delta: -1.5001 });
});

test("漂移 240px 补 240px（正 = 目标在视口下方，要往下滚）", () => {
	const decision = step({ driftPx: 240 });
	assert.equal(decision.kind, "scroll");
	assert.equal(decision.delta, 240, "补的必须是实测漂移本身，不是估算或固定步长");
});

test("负漂移照样补，方向由符号决定", () => {
	assert.deepEqual(step({ driftPx: -35 }), { kind: "scroll", delta: -35 });
});

test("帧数上限一到就收手", () => {
	const max = settle.JUMP_SETTLE_MAX_FRAMES;
	assert.ok(max > 1, "上限必须大于 1 帧");
	assert.deepEqual(step({ driftPx: 300, frames: max - 1 }), { kind: "scroll", delta: 300 }, "最后一帧之前还得继续补");
	assert.deepEqual(step({ driftPx: 300, frames: max }), { kind: "give-up", reason: "frames" });
});

test("时间上限一到就收手（低帧率设备的兜底）", () => {
	const maxMs = settle.JUMP_SETTLE_MAX_MS;
	assert.ok(maxMs > 0, "时间上限必须为正");
	assert.deepEqual(step({ driftPx: 300, elapsedMs: maxMs - 1 }), { kind: "scroll", delta: 300 });
	assert.deepEqual(step({ driftPx: 300, elapsedMs: maxMs }), { kind: "give-up", reason: "timeout" });
});

test("用户动手优先于一切：哪怕已经对齐也不再补", () => {
	assert.deepEqual(step({ driftPx: 0, interrupted: true }), { kind: "give-up", reason: "interrupted" });
	assert.deepEqual(step({ driftPx: 500, interrupted: true }), { kind: "give-up", reason: "interrupted" });
	assert.deepEqual(step({ driftPx: 500, frames: 99, elapsedMs: 9999, interrupted: true }), { kind: "give-up", reason: "interrupted" }, "动手判断必须排在上限判断之前，否则 600ms 后会先报 timeout，用户看到的提示就错了");
});

test("目标行暂时卸载时等待，恢复后按实际坐标对齐", () => {
	assert.deepEqual(step({ driftPx: null }), { kind: "wait" });
	assert.deepEqual(step({ driftPx: 4200, frames: 1 }), { kind: "scroll", delta: 4200 });
	assert.deepEqual(step({ driftPx: null, frames: settle.JUMP_SETTLE_MAX_FRAMES }), { kind: "give-up", reason: "frames" });
	assert.deepEqual(step({ driftPx: null, interrupted: true }), { kind: "give-up", reason: "interrupted" });
});

test("漂移很小时收敛而不是给 up：3 帧内不会无限循环", () => {
	// 模拟：第 0 帧漂移 40，第 1 帧 0.6 → 收敛。若实现永远返回 scroll，这里会看出来。
	let frames = 0;
	let elapsedMs = 0;
	let drift = 40;
	const trace = [];
	for (;;) {
		const decision = settle.planJumpSettleStep({ driftPx: drift, frames, elapsedMs, interrupted: false });
		trace.push(decision.kind);
		if (decision.kind !== "scroll") break;
		frames += 1;
		elapsedMs += 16;
		drift = frames === 1 ? 0.6 : drift;
	}
	assert.deepEqual(trace, ["scroll", "settled"]);
});

test("等命中片段有预算：超过上限就按轮次行顶落位，不许无限等", () => {
	// 命中落在折叠过程组内部时 pickJumpFocusRect 量不到，若无上限就永远返回 wait：
	// 收敛循环既不滚也不放弃，视口停在原地。
	const budget = settle.JUMP_SETTLE_FOCUS_WAIT_FRAMES;
	assert.equal(step({ driftPx: 1140, waitingForFocus: true, frames: 0 }).kind, "wait");
	assert.equal(step({ driftPx: 1140, waitingForFocus: true, frames: budget - 1 }).kind, "wait");
	// 到预算就按实测漂移去滚，而不是继续等。
	assert.deepEqual(step({ driftPx: 1140, waitingForFocus: true, frames: budget }), {
		kind: "scroll",
		delta: 1140,
	});
});

test("废止是终态：同一帧里别的条件怎么变，都回不到继续补", () => {
	// 可废止推理的要害在于「旧结论被撤回」而不是「这一帧先跳过」。
	// 若 interrupted 只影响单帧判定，下一帧漂移归零就会返回 settled，
	// 用户会看到视角先被拽回目标行再停下——正是「想滚不让滚」。
	const maxFrames = settle.JUMP_SETTLE_MAX_FRAMES;
	const maxMs = settle.JUMP_SETTLE_MAX_MS;
	const tolerance = settle.JUMP_SETTLE_TOLERANCE_PX;
	const cases = [
		{ driftPx: 0, frames: 0, elapsedMs: 0 },
		{ driftPx: tolerance, frames: 0, elapsedMs: 0 },
		{ driftPx: 900, frames: 1, elapsedMs: 1 },
		{ driftPx: 900, frames: maxFrames - 1, elapsedMs: maxMs - 1 },
		{ driftPx: null, frames: 0, elapsedMs: 0 },
	];
	for (const c of cases) {
		assert.deepEqual(step({ ...c, interrupted: true }), { kind: "give-up", reason: "interrupted" }, "interrupted 为真时，任何输入都必须给出 interrupted：" + JSON.stringify(c));
	}
});
