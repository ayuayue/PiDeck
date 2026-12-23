import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

function setupPins() {
	const load = createTsSandbox({ stubs: { react: { useCallback: (fn) => fn, useRef: (current) => ({ current }), useLayoutEffect() {}, useEffect() {} } } });
	const { useTimelineScrollOwnership } = load("src/renderer/src/hooks/session/timeline/useTimelineScrollOwnership.ts");
	const browsePinRef = { current: { messageId: "reading", expectedViewportTop: 16 } };
	const browsePinFrozenRef = { current: true };
	const writes = [];
	const reserve = { style: { height: "0px" } };
	const timeline = {
		scrollTop: 0,
		contentHeight: 6485,
		clientHeight: 728,
		get scrollHeight() {
			return this.contentHeight + Number.parseFloat(reserve.style.height);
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
		sendScrollRef: { current: { isAnimating: false } },
		expandInsertedRef: { current: false },
		browsePinRef,
		browsePinFrozenRef,
		pinFallbackHeightRef: { current: 0 },
		measurePinnedRowTop: () => rowTop,
		markProgrammaticScroll() {},
		scrollerScrollApiRef: { current: { restoreAt: (top) => writes.push(top) } },
	});
	return { hooks, writes, browsePinRef, browsePinFrozenRef, timeline, reserve, setTop: (top) => (rowTop = top) };
}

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

test("a clipped forward page does not replay a negative pin on later layout", () => {
	const h = setupPins();
	h.timeline.contentHeight = 938;
	h.browsePinRef.current.expectedViewportTop = 600;
	h.setTop(20);
	h.hooks.pinBrowseRow("newer");
	assert.deepEqual(h.writes, []);
	assert.equal(h.browsePinRef.current.expectedViewportTop, 20);
	assert.equal(h.browsePinFrozenRef.current, false);
	h.timeline.scrollTop = 30;
	h.setTop(-10);
	h.hooks.pinBrowseRow();
	assert.deepEqual(h.writes, []);
});

test("an unfrozen reader pin follows content coordinates rather than undoing the next wheel step", () => {
	const h = setupPins();
	h.browsePinFrozenRef.current = false;
	h.timeline.scrollTop = 723;
	h.hooks.captureBrowsePin(false);
	h.timeline.scrollTop = 254;
	h.setTop(485);
	h.hooks.pinBrowseRow();
	assert.deepEqual(h.writes, []);
});
