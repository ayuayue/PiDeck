import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { buildTimelineRowLayout, planTimelineLayoutCommit, readTimelineLayoutAnchor, timelinePaintWindow, timelineRangeAt } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
const { FlatTimelineRows } = loadTsCommonJs("src/renderer/src/components/session/timeline/FlatTimelineRows.tsx");
const row = (id, estimatedHeight = 40) => ({ id, estimatedHeight });
const layout = (rows, heights = new Map()) => buildTimelineRowLayout(rows, (id) => heights.get(id));
const { historyPagePins, readStoredHistoryClampedWheel, readStoredHistoryPageIntent } = loadTsCommonJs("src/renderer/src/components/session/timeline/storedHistoryPageIntent.ts");
const rowsIn = (window) => Array.from({ length: window.range.end - window.range.start }, (_, index) => window.layout.rowAt(window.range.start + index));

test("replaying identical height observations preserves the current snapshot even across sparse sibling ranges", () => {
	const input = Array.from({ length: 513 }, (_, i) => row(String(i), 32));
	const base = layout(input);
	const samples = new Map([
		["0", 17.5],
		["128", 78.25],
		["512", 112],
	]);
	const observed = base.withHeights(samples);
	assert.notEqual(observed, base);
	assert.equal(observed.withHeights(samples), observed);
	assert.equal(observed.withHeights(new Map([["129", 32]])), observed);
	const cancelled = observed.withHeights(new Map([["128", 32]]));
	assert.notEqual(cancelled, observed);
	assert.equal(cancelled.height, observed.height - 46.25);
	assert.equal(cancelled.withHeights(new Map([["128", 32]])), cancelled);
	assert.equal(base.height, 513 * 32);
});
test("seeded point corrections match a dense reference without changing prior snapshots", () => {
	let seed = 8675309;
	const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
	const input = Array.from({ length: 100000 }, (_, i) => row(String(i), 32));
	const base = layout(input);
	let current = base;
	const sizes = new Map();
	for (let k = 0; k < 20; k++) {
		const batch = new Map();
		for (let j = 0; j < 64; j++) batch.set(String(random() % input.length), 0.25 + (random() % 1000) / 4);
		for (const [key, value] of batch) sizes.set(key, value);
		current = current.withHeights(batch);
		const reference = layout(input, sizes);
		assert.equal(current.height, reference.height);
		for (let j = 0; j < 100; j++) {
			const i = random() % input.length;
			const y = reference.topAt(i);
			assert.equal(current.topAt(i), y);
			assert.equal(current.firstIntersecting(y), i);
			assert.equal(current.firstIntersecting(y - 0.125), Math.max(0, i - 1));
		}
		assert.equal(base.height, 3200000);
		assert.equal(current.firstIntersecting(current.height), input.length);
	}
});
test("a half-open viewport never renders the zero-overlap boundary rows", () => {
	const sizes = layout(
		[row("a"), row("b"), row("c"), row("d")],
		new Map([
			["a", 59.5],
			["b", 100.5],
		]),
	);
	assert.deepEqual(structuredClone(timelineRangeAt(sizes, 59.5, 100.5)), { start: 1, end: 2 });
	assert.deepEqual(structuredClone(timelineRangeAt(sizes, 40, 150)), { start: 0, end: 3 });
	assert.deepEqual(structuredClone(timelineRangeAt(sizes, 0, 0)), { start: 0, end: 0 });
	assert.deepEqual(rowsIn(timelinePaintWindow(sizes, 59.5, 100.5, 1)), ["a", "b", "c"]);
});

test("the paint surface renders the rebased buffer, not the old physical scroll range", () => {
	const original = layout([row("user", 95), row("author", 135), row("answer", 200), row("next", 150), row("later", 300)]);
	const anchor = readTimelineLayoutAnchor(original, 120);
	const newerLayout = layout([...Array.from({ length: 65 }, (_, i) => row("earlier-" + i, 25)), row("user", 95), row("author", 135), row("answer", 200), row("next", 150), row("later", 300)]);
	assert.equal(anchor.rowId, "author");
	assert.equal(anchor.offsetPx, 25);
	const commit = planTimelineLayoutCommit(newerLayout, anchor, 388);
	assert.equal(commit.kind, "anchored");
	assert.equal(commit.scrollTop, 1745);
	assert.equal(commit.residual, 0);
	assert.deepEqual(rowsIn(commit), ["author", "answer", "next"]);
	const invoked = [];
	const html = renderToStaticMarkup(
		createElement(FlatTimelineRows, {
			window: commit,
			renderRow(id) {
				invoked.push(id);
				return createElement("span", null, id);
			},
		}),
	);
	assert.deepEqual(invoked, rowsIn(commit));
	assert.match(html, /data-timeline-row-id="author"/);
	assert.match(html, /data-timeline-row-id="next"/);
	assert.doesNotMatch(html, /data-timeline-row-id="earlier-/);
	assert.equal((html.match(/data-flat-timeline-rows=/g) ?? []).length, 1);
});

test("measurements above the anchor rebase it without admitting unrelated rows", () => {
	const order = [row("before", 60), row("anchor", 140), row("below", 100), row("last", 600)];
	const before = layout(order);
	const anchor = readTimelineLayoutAnchor(before, 99);
	const after = layout(
		order,
		new Map([
			["before", 230.5],
			["below", 69.5],
		]),
	);
	const transaction = planTimelineLayoutCommit(after, anchor, 125);
	assert.equal(transaction.kind, "anchored");
	assert.equal(transaction.scrollTop, 269.5);
	assert.equal(transaction.scrollTop - after.topOf(anchor.rowId), 39);
	assert.deepEqual(rowsIn(transaction), ["anchor", "below"]);
	assert.deepEqual(structuredClone(planTimelineLayoutCommit(layout([row("last")]), anchor, 125)), { kind: "missing-anchor", rowId: "anchor" });
});

test("a deleted page never borrows a collapse anchor without a matching intent", () => {
	const anchor = { rowId: "child", offsetPx: 7 };
	const collapsed = layout([row("before"), row("group"), row("after", 200)]);
	assert.deepEqual(structuredClone(planTimelineLayoutCommit(collapsed, anchor, 80)), { kind: "missing-anchor", rowId: "child" });
	assert.equal(planTimelineLayoutCommit(collapsed, anchor, 80, 0, () => "outside-page").kind, "missing-anchor");
	const restore = planTimelineLayoutCommit(collapsed, anchor, 80, 0, () => "group");
	assert.equal(restore.kind, "collapsed-anchor");
	assert.equal(restore.rowId, "group");
	assert.equal(restore.scrollTop, 40);
	assert.equal(restore.residual, 0);
	assert.deepEqual(rowsIn(restore), ["group", "after"]);
});

test("paging follows only explicit movement within an unchanged layout", () => {
	const list = layout(Array.from({ length: 32 }, (_, index) => row(String(index))));
	const top = timelinePaintWindow(list, 0, 120, 0);
	const nearTop = timelinePaintWindow(list, 10, 120, 0);
	const nearEnd = timelinePaintWindow(list, list.height - 140, 120, 0);
	const bottom = timelinePaintWindow(list, list.height - 120, 120, 0);
	assert.equal(readStoredHistoryPageIntent(undefined, top), undefined);
	assert.equal(readStoredHistoryPageIntent(nearTop, top), "older");
	assert.equal(readStoredHistoryPageIntent(top, nearTop), undefined);
	assert.equal(readStoredHistoryPageIntent(nearEnd, bottom), "newer");
	assert.equal(readStoredHistoryPageIntent(top, timelinePaintWindow(layout([row("new"), ...Array.from({ length: 32 }, (_, index) => row(String(index)))]), 0, 120, 0)), undefined);
	assert.equal(readStoredHistoryPageIntent(nearEnd, timelinePaintWindow(list, list.height - 160, 120, 0)), undefined);
});

test("vertical wheel input at a clamped viewport edge still selects a disk page", () => {
	assert.equal(readStoredHistoryClampedWheel(0, 0, -180), "older");
	assert.equal(readStoredHistoryClampedWheel(0, 0, 180), "newer");
	assert.equal(readStoredHistoryClampedWheel(0, 0, 0), undefined);
	assert.equal(readStoredHistoryClampedWheel(23, 100, -1), undefined);
	assert.equal(readStoredHistoryClampedWheel(70, 100, 1), undefined);
	assert.equal(readStoredHistoryClampedWheel(99.6, 100, 1), "newer");
	assert.equal(readStoredHistoryClampedWheel(99.6, 100, -1), undefined);
});

test("a short history page can preserve its anchor using only an explicit unloaded-tail reserve", () => {
	const page = layout([row("older", 572), row("question", 80), row("answer", 120)]);
	const anchor = { rowId: "question", offsetPx: 0 };
	const ordinary = planTimelineLayoutCommit(page, anchor, 743);
	assert.equal(ordinary.residual, 543);
	const preserved = planTimelineLayoutCommit(page, anchor, 743, 0, undefined, true);
	assert.equal(preserved.kind, "anchored");
	assert.equal(preserved.scrollTop, 572);
	assert.equal(preserved.residual, 0);
	assert.equal(preserved.trailingSpacePx, 543);
	assert.deepEqual(rowsIn(preserved), ["question", "answer"]);
	const collapsed = planTimelineLayoutCommit(page, { rowId: "removed-child", offsetPx: 42 }, 743, 0, () => "question", true);
	assert.equal(collapsed.kind, "collapsed-anchor");
	assert.equal(collapsed.trailingSpacePx, undefined);
});

test("a half-open visible range outranks overscan and reversals reprioritize without dropping rows", () => {
	const { orderTimelineDemand } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineRowGeometry.ts");
	const items = Array.from({ length: 8 }, (_, i) => row(String(i)));
	const paint = timelinePaintWindow(layout(items), 120, 80, 120);
	for (const direction of [-1, 1]) {
		const { ordered, visible } = orderTimelineDemand(items, paint, 80, direction);
		assert.equal(visible, 2);
		assert.deepEqual(
			Array.from(ordered, (x) => x.id),
			direction < 0 ? ["3", "4", "2", "5", "1", "6", "0", "7"] : ["3", "4", "5", "2", "6", "1", "7", "0"],
		);
	}
	assert.equal(orderTimelineDemand(items, timelinePaintWindow(layout(items), 0, 0), 0, 1).ordered.length, 0);
});

test("layout identity tracks line height and actual font tokens, not unrelated style mutations", () => {
	const { timelineTypographyKey } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineMeasurements.ts");
	const attrs = new Map(),
		styles = new Map();
	const root = { getAttribute: (k) => attrs.get(k) ?? null, style: { getPropertyValue: (k) => styles.get(k) ?? "" } };
	const key = () => timelineTypographyKey(root);
	let before = key();
	styles.set("--app-bg-image", "wallpaper");
	attrs.set("data-motion", "reduced");
	assert.equal(key(), before);
	for (const [source, k, v] of [
		[attrs, "data-chat-line-height", "loose"],
		[attrs, "data-code-block-wrap", "on"],
		[styles, "--font-family-md", "serif"],
		[attrs, "data-appearance", "compact"],
	]) {
		source.set(k, v);
		assert.notEqual(key(), before);
		before = key();
	}
});
test("measurements have a hard eviction boundary independent of loaded rows and preserve mounted pins", () => {
	const { mergeTimelineMeasurements } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineMeasurements.ts");
	const sample = { height: 31, width: 500, version: 0 };
	const old = { generation: 1, reset: false, values: new Map(Array.from({ length: 4200 }, (_, i) => [String(i), sample])), changed: new Set() };
	const next = mergeTimelineMeasurements(old, new Map([["now", sample]]), false, new Set(["0", "now"]));
	assert.ok(next.values.size <= 3072);
	assert.equal(next.values.has("0"), true);
	assert.equal(next.values.has("now"), true);
	assert.equal(old.values.size, 4200);
	assert.equal(mergeTimelineMeasurements(next, new Map([["now", sample]]), false, new Set(["now"])), next);
});

test("a tall edge row is not a page boundary while the local slider still has room", () => {
	const list = layout([row("head", 1800), row("tail", 1800)]);
	const at = (top) => timelinePaintWindow(list, top, 640, 320);
	assert.equal(readStoredHistoryPageIntent(at(540), at(500)), undefined);
	assert.equal(readStoredHistoryPageIntent(at(2300), at(2350)), undefined);
	assert.equal(readStoredHistoryPageIntent(at(270), at(80)), "older");
	assert.equal(readStoredHistoryPageIntent(at(2700), at(2950)), "newer");
});

test("仅整屏越过短折叠窗口时释放离开的边缘，微滚和高内容保持全部阅读钉", () => {
	const pins = ["header", "next", "tail"],
		short = { viewportHeight: 600, layout: { height: 370 } };
	assert.deepEqual(historyPagePins(pins, short, -700), ["header"]);
	assert.deepEqual(historyPagePins(pins, short, 700), ["tail"]);
	assert.equal(historyPagePins(pins, short, 1), pins);
	assert.equal(historyPagePins(pins, { ...short, layout: { height: 820 } }, -700), pins);
});
