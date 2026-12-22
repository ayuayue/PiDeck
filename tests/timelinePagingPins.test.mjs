import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

function setupPins() {
	const load = createTsSandbox({ stubs: { react: { useCallback: (fn) => fn, useRef: (current) => ({ current }), useLayoutEffect() {}, useEffect() {} } } });
	const { useTimelineScrollOwnership } = load("src/renderer/src/hooks/session/timeline/useTimelineScrollOwnership.ts");
	const browsePinRef = { current: { messageId: "reading", expectedViewportTop: 16 } };
	const browsePinFrozenRef = { current: true };
	const writes = [];
	const timeline = { scrollTop: 0, scrollHeight: 6485, clientHeight: 728, getClientRects: () => [{}] };
	let rowTop = null;
	const hooks = useTimelineScrollOwnership({
		messages: [],
		timelineRef: { current: timeline },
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
	return { hooks, writes, browsePinRef, browsePinFrozenRef, setTop: (top) => (rowTop = top) };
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
	assert.equal(h.browsePinFrozenRef.current, true);
});
