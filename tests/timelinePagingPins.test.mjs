import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

function setupPins() {
	const load = createTsSandbox({ globals: { CSS: { escape: (value) => value } }, stubs: { react: { useCallback: (fn) => fn, useRef: (current) => ({ current }), useLayoutEffect() {}, useEffect() {} } } });
	const { useTimelineScrollOwnership } = load("src/renderer/src/hooks/session/timeline/useTimelineScrollOwnership.ts");
	const browsePinRef = { current: { messageId: "reading", expectedViewportTop: 16 } };
	const browsePinFrozenRef = { current: true };
	const writes = [];
	let physicalTop = 0;
	const reserve = { style: { height: "0px" } };
	const timeline = {
		get scrollTop() {
			return physicalTop;
		},
		set scrollTop(top) {
			writes.push(top);
			physicalTop = top;
		},
		contentHeight: 6485,
		clientHeight: 728,
		get scrollHeight() {
			return Math.max(this.clientHeight, this.contentHeight + Number.parseFloat(reserve.style.height));
		},
		getClientRects: () => [{}],
		querySelector: (selector) => (selector === "[data-history-scroll-reserve]" ? reserve : null),
	};
	let rowTop = null;
	const hooks = useTimelineScrollOwnership({
		messages: [],
		timelineRef: { current: timeline },
		readVisibleRowsRef: { current: () => [{ id: "reading", top: 16, bottom: 300, isRootRow: true }] },
		autoScrollRef: { current: false },
		skipBrowsePinRef: { current: false },
		expandInsertedRef: { current: false },
		browsePinRef,
		browsePinFrozenRef,
		pinFallbackHeightRef: { current: 0 },
		measurePinnedRowTop: () => rowTop,
		markProgrammaticScroll() {},
	});
	// Mount the shared viewport port; the controller no longer writes to the scroll element.
	hooks.flatTimelineRef.current = { restoreAt: (top) => (timeline.scrollTop = Math.max(0, top)) };
	return { hooks, writes, browsePinRef, browsePinFrozenRef, timeline, reserve, setTop: (top) => (rowTop = top), setPhysicalTop: (top) => (physicalTop = top) };
}

test("prepending keeps the trailing edge of a collapsed reply when the wrapper is re-keyed", () => {
	const h = setupPins();
	const row = (messageId, top, bottom) => ({
		dataset: { messageId, collapsedHistoryReplyId: "same-reply" },
		getBoundingClientRect: () => ({ top, bottom, height: bottom - top }),
	});
	let rows = [row("before", 16, 300)];
	h.timeline.getBoundingClientRect = () => ({ top: 0 });
	h.timeline.querySelectorAll = () => rows;
	const request = {};
	h.hooks.captureBrowsePin(false, { request, phase: "begin" });
	h.hooks.captureBrowsePin(true, { request, phase: "apply" });
	rows = [row("after", 300, 604)];
	// A child layout effect can run before the controller consumes its page commit.
	h.hooks.pinBrowseRow();
	h.hooks.pinBrowseRow("older");
	assert.deepEqual(h.writes, [304]);
	assert.equal(h.browsePinRef.current.messageId, "after");
});

test("a forward page preserves the boundary after a clipped reply whose ID survives", () => {
	const h = setupPins();
	h.setPhysicalTop(100);
	h.timeline.getBoundingClientRect = () => ({ top: 0 });
	h.timeline.querySelectorAll = () => [
		{ dataset: { messageId: "reading", collapsedHistoryReplyId: "reply" }, getBoundingClientRect: () => ({ top: -61, bottom: 53 }) },
		{ dataset: { messageId: "next", collapsedHistoryReplyId: undefined }, getBoundingClientRect: () => ({ top: 77, bottom: 351 }) },
	];
	h.hooks.captureBrowsePin(true, undefined, "newer");
	assert.equal(h.browsePinRef.current.messageId, "next");
	h.setTop(41);
	h.hooks.pinBrowseRow("newer");
	assert.deepEqual(h.writes, [64]);
});

test("front eviction can preserve the page pin even when its target scroll offset is negative", () => {
	const h = setupPins();
	const start = { style: { height: "0px" } };
	const originalQuery = h.timeline.querySelector;
	h.timeline.querySelector = (selector) => (selector === "[data-history-start-reserve]" ? start : originalQuery(selector));
	h.setTop(7);
	h.hooks.pinBrowseRow("newer");
	assert.equal(start.style.height, "9px");
	assert.equal(h.browsePinRef.current.expectedViewportTop, 16);
	assert.deepEqual(h.writes, []);

	// The next page can now keep the same pin without the leading reserve.
	h.browsePinFrozenRef.current = true;
	h.setTop(34);
	h.hooks.pinBrowseRow("newer");
	assert.equal(start.style.height, "0px");
	assert.deepEqual(h.writes, [9]);
});
test("prepending without overlap expires the evicted reading pin before it can pull back a later frame", () => {
	const h = setupPins();
	h.hooks.pinBrowseRow("older");
	assert.equal(h.browsePinRef.current, null);
	assert.equal(h.browsePinFrozenRef.current, false);
	h.setTop(293);
	h.hooks.pinBrowseRow();
	assert.deepEqual(h.writes, []);
});

test("prepending with overlap still compensates the surviving pin", () => {
	const h = setupPins();
	h.setTop(293);
	h.hooks.pinBrowseRow("older");
	assert.deepEqual(h.writes, [277]);
	assert.equal(h.browsePinFrozenRef.current, false);
});

test("a short history page keeps the reading row reachable without jumping a whole page", () => {
	const h = setupPins();
	h.timeline.contentHeight = 938;
	h.setTop(449);
	h.hooks.pinBrowseRow("older");
	assert.equal(h.reserve.style.height, "223px");
	assert.equal(h.timeline.scrollHeight - h.timeline.clientHeight, 433);
	assert.deepEqual(h.writes, [433]);
});

test("the viewport height floor does not steal part of the history anchor correction", () => {
	const h = setupPins();
	h.timeline.contentHeight = 684;
	h.setTop(449);
	h.hooks.pinBrowseRow("older");
	assert.equal(h.reserve.style.height, "477px");
	assert.equal(h.timeline.scrollHeight - h.timeline.clientHeight, 433);
	assert.deepEqual(h.writes, [433]);
});

test("a clipped forward page does not replay a negative pin on later layout", () => {
	const h = setupPins();
	h.timeline.contentHeight = 938;
	h.browsePinRef.current.expectedViewportTop = 600;
	h.setTop(20);
	h.hooks.pinBrowseRow("newer");
	assert.deepEqual(h.writes, []);
	assert.equal(h.browsePinRef.current.expectedViewportTop, 20);
	assert.equal(h.browsePinFrozenRef.current, false);
	h.setPhysicalTop(30);
	h.setTop(-10);
	h.hooks.pinBrowseRow();
	assert.deepEqual(h.writes, []);
});

test("an unfrozen reader pin follows content coordinates rather than undoing the next wheel step", () => {
	const h = setupPins();
	h.browsePinFrozenRef.current = false;
	h.setPhysicalTop(723);
	h.hooks.captureBrowsePin(false);
	h.setPhysicalTop(254);
	h.setTop(485);
	h.hooks.pinBrowseRow();
	assert.deepEqual(h.writes, []);
});
