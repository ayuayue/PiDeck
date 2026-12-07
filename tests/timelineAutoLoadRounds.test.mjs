import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

const load = createTsSandbox();
const scrollPolicy = load("src/renderer/src/hooks/timeline/scrollHistoryPolicy.ts");

function source(relativePath) {
	return fs.readFileSync(new URL(`../${relativePath}`, import.meta.url), "utf8");
}

test("一次上滚自动加载 6 轮（2026-12 由 3 提到 6）", () => {
	// 回归靶子：改回 3 时这条必红。
	const windowSource = source("src/renderer/src/components/session/timeline/turnRenderWindow.ts");
	assert.match(windowSource, /export const TIMELINE_WINDOW_EXPAND_STEP = 6;/);
	assert.match(windowSource, /export const TIMELINE_SCROLLED_TURN_LIMIT = 6;/);
});

test("滚动补页一次 6 轮，按钮仍是 10 轮（滚动是连续事件，不能一次 10）", () => {
	const pageSource = source("src/renderer/src/components/session/timeline/historyPagePolicy.ts");
	assert.match(pageSource, /export const HISTORY_SCROLL_TURN_PAGE_SIZE = 6;/);
	assert.match(pageSource, /export const HISTORY_TURN_PAGE_SIZE = 10;/);
});

test("向下滚动也自动加载：更新页预取阈值 1200px 且调用 loadNewerMessages", () => {
	// 回归靶子：删掉这段或把阈值改回 600，向下就不再提前加载。
	const controller = source("src/renderer/src/hooks/useSessionTimelineController.ts");
	assert.match(controller, /const NEWER_PAGE_PREFETCH_PX = 1200;/);
	assert.match(controller, /timeline\.scrollHeight - timeline\.scrollTop - timeline\.clientHeight < NEWER_PAGE_PREFETCH_PX\) loadNewerMessages\(\);/);
});

test("向上与向下是两条判据：近顶扩窗只认 up，向下走更新页分支", () => {
	const base = { scrollTop: 10, expandThreshold: 200, windowExpandable: true, hasPendingExpand: false, cooldownElapsed: true };
	assert.equal(scrollPolicy.shouldAutoExpandRenderWindow({ ...base, intent: "up" }), true);
	assert.equal(scrollPolicy.shouldAutoExpandRenderWindow({ ...base, intent: "down" }), false);
	assert.equal(scrollPolicy.shouldAutoExpandRenderWindow({ ...base, intent: "none" }), false);
});
