import assert from "node:assert";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

const load = createTsSandbox();
const windowPolicy = load("src/renderer/src/components/session/timeline/turnRenderWindow.ts");
const policy = load("src/renderer/src/components/session/timeline/jumpWindowPolicy.ts");
const plan = policy.planJumpPageRequest;

const same = (actual, expected, message) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), message);

test("目标没加载、有 entryId：第一次就按 entryId 一次取页", () => {
	same(plan({ entryId: "e-42", pageFetched: false, expandAttempts: 0 }), { kind: "fetch-page", beforeEntryId: "e-42" });
});

test("坏样本对照：旧的逐页逼近每个尝试次数都只扩窗，不取页", () => {
	// 把「先取页」删掉（改回纯扩窗）时，第一格就变成 expand —— 这就是用户看到的
	//「补一页、看看在不在、不在再补」。
	for (let attempts = 0; attempts < 4; attempts += 1) {
		const withoutFetch = plan({ entryId: undefined, pageFetched: false, expandAttempts: attempts });
		assert.equal(withoutFetch.kind, "expand", "没有 entryId 时只能扩窗");
	}
});

test("取页被拒/失败后仍可再试：上限前都继续取页", () => {
	// 判据纠正（2026-12）：原判据「取过一次就不再取」把「一次响应被拒」当成「目标不存在」，
	// 200 轮会话里跳到第 1 问时只要有一次 revision 抬高，这个跳转就永久放弃、界面毫无反应。
	// 要求不变（能跳到目标），判据改成「同一跳转最多取 JUMP_MAX_PAGE_ATTEMPTS 次」。
	for (let attempts = 1; attempts < policy.JUMP_MAX_PAGE_ATTEMPTS; attempts += 1) {
		same(plan({ entryId: "e-42", pageFetched: true, pageAttempts: attempts, expandAttempts: 0 }), { kind: "fetch-page", beforeEntryId: "e-42" }, "第 " + attempts + " 次之后仍应允许再取");
	}
});

test("取页次数到上限后转扩窗，不再空转", () => {
	const result = plan({ entryId: "e-42", pageFetched: true, pageAttempts: policy.JUMP_MAX_PAGE_ATTEMPTS, expandAttempts: 0 });
	assert.equal(result.kind, "expand");
});

test("没有 entryId（只有 messageId）时不取页，退回扩窗", () => {
	const result = plan({ entryId: undefined, pageFetched: false, expandAttempts: 0 });
	assert.equal(result.kind, "expand");
});

test("扩窗到上限就放弃，不无限转", () => {
	same(plan({ entryId: "e-42", pageFetched: true, pageAttempts: policy.JUMP_MAX_PAGE_ATTEMPTS, expandAttempts: policy.JUMP_MAX_EXPAND_ATTEMPTS }), {
		kind: "give-up",
		reason: "attempts",
	});
	assert.equal(plan({ entryId: undefined, pageFetched: false, expandAttempts: policy.JUMP_MAX_EXPAND_ATTEMPTS }).kind, "give-up");
});

test("扩窗步长按尝试次数指数增长，封顶在倍数上限", () => {
	const first = plan({ entryId: "e-42", pageFetched: true, pageAttempts: policy.JUMP_MAX_PAGE_ATTEMPTS, expandAttempts: 0 });
	const third = plan({ entryId: "e-42", pageFetched: true, pageAttempts: policy.JUMP_MAX_PAGE_ATTEMPTS, expandAttempts: 3 });
	const capped = plan({ entryId: "e-42", pageFetched: true, pageAttempts: policy.JUMP_MAX_PAGE_ATTEMPTS, expandAttempts: 7 });
	assert.equal(first.kind, "expand");
	assert.equal(third.kind, "expand");
	assert.ok(first.turns > 0 && third.turns >= first.turns * 4, "步长应随尝试次数放大");
	assert.equal(capped.turns, windowPolicy.TIMELINE_WINDOW_EXPAND_STEP * policy.JUMP_EXPAND_MAX_MULTIPLIER);
});
