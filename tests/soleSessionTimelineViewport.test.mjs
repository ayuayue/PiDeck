import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const renderer = new URL("../src/renderer/src/", import.meta.url);
const read = (name) => readFileSync(new URL(name, renderer), "utf8");

test("desktop timeline hooks route programmatic scrolling to the viewport", () => {
	const hooks = ["useTimelineScrollOwnership"];
	assert.equal(existsSync(new URL("hooks/session/timeline/useTimelineScrollAnchor.ts", renderer)), false);
	assert.equal(existsSync(new URL("hooks/session/timeline/useTimelineJumpNavigation.ts", renderer)), false);
	assert.equal(existsSync(new URL("hooks/session/timeline/useTimelineJumpState.ts", renderer)), false);
	for (const name of hooks) {
		assert.doesNotMatch(read("hooks/session/timeline/" + name + ".ts"), /\.scrollTop\s*=(?!=)/, name + " must not write to the timeline DOM");
	}
	const viewport = read("components/session/timeline/FlatTimelineViewport.tsx");
	assert.match(viewport, /node\.scrollTop = Math\.max\(0, top\);\s*(?:\/\/[^\n]*\n\s*)?latestPhysicalTop\.current = node\.scrollTop/);
});

test("viewport paging uses the warmed history paths without pilot branching", () => {
	const paging = read("hooks/session/timeline/useTimelineHistoryPaging.ts");
	assert.doesNotMatch(paging, /\bpilot\b|noteLegacyScrollDirection|notePilotScrollDirection/);
	assert.match(paging, /const page = [^;\n]*readOlderDiskScrollPage\(/);
	assert.match(paging, /const read = getNewerPage\(/);
});
test("the session timeline has one mounted viewport and no legacy route", () => {
	const surface = read("components/session/SessionMessageTimeline.tsx");
	const capabilities = read("components/session/timeline/useJumpPageFetch.ts");
	assert.equal([...surface.matchAll(/<SessionTimelineViewport\b/g)].length, 1);
	assert.match(surface, /\bitems=\{renderableRuns\}/);
	assert.match(surface, /\bemptyContent=\{emptyContent\}/);
	assert.match(surface, /\brenderMessage=\{renderMessageItem\}/);
	assert.match(surface, /\brenderOutcome=\{renderTurnOutcome\}/);
	const productViewport = read("components/session/timeline/SessionTimelineViewport.tsx");
	const projection = read("components/session/timeline/timelineStoredHistoryProjection.ts");
	const outcome = read("components/session/turn/TurnRow.tsx");
	assert.doesNotMatch(surface + capabilities + productViewport + projection + outcome, /storedHistoryPilot|preserveLegacyRows|<MessageScroller\b|<VirtualRunList\b|FullTurnRow|outcomeOnly|kind:\s*"legacy"/);
	for (const retired of ["components/agents/message-scroller.tsx", "components/session/timeline/VirtualRunList.tsx", "components/session/timeline/StoredHistoryTimelinePilot.tsx", "components/session/timeline/virtualTimelinePolicy.ts", "components/session/turn/processGroupReveal.ts"]) {
		assert.equal(existsSync(new URL(retired, renderer)), false, retired);
	}
	assert.equal(existsSync(new URL("lib/stick-to-bottom/useStickToBottom.ts", renderer)), false, "retired scroll engine");
	assert.equal(existsSync(new URL("lib/stick-to-bottom/StickToBottom.tsx", renderer)), false, "retired scroll wrapper");
});

test("Web and desktop use the same viewport without alternate DOM scrolling", () => {
	const webApp = read("web/WebChatApp.tsx");
	const web = read("web/WebTimeline.tsx");
	const tree = read("components/session/timeline/FlatTimelineTree.tsx");
	assert.equal([...webApp.matchAll(/<WebTimeline\b/g)].length, 1);
	assert.equal([...web.matchAll(/<FlatTimelineTree\b/g)].length, 1);
	assert.doesNotMatch(web, /<FlatTimelineViewport\b/);
	assert.equal([...tree.matchAll(/<FlatTimelineViewport\b/g)].length, 1);
	assert.match(tree, /from ["'][^"']*\/FlatTimelineViewport["']/);
	assert.doesNotMatch(web, /<VirtualStack\b|\.scrollTo\(|\.scrollIntoView\(|useWebTimelineViewport/);
	assert.doesNotMatch(webApp, /getElementById\(\x60web-msg-/);
	assert.equal(existsSync(new URL("web/webTimelineViewport.ts", renderer)), false);
});

test("positioning cannot reconnect the deleted scroller or send animator", () => {
	const rendererPaths = ["hooks/useSessionTimelineController.ts", "hooks/session/timeline/useTimelineScrollOwnership.ts", "hooks/session/timeline/sessionTimelineControllerContract.ts", "hooks/timeline/sendScroll.ts"];
	for (const path of rendererPaths) {
		assert.doesNotMatch(read(path), /\b(?:scrollerScrollApiRef|TimelineScrollPort|SendScrollPositioner)\b/, path);
	}
	assert.match(read(rendererPaths[1]), /\bflatTimelineRef\b/);
});
test("the sole viewport uses the original loading overlay and newer-page control", () => {
	const shared = read("components/session/timeline/SessionTimelineViewport.tsx");
	assert.doesNotMatch(shared, /data-timeline-pages|timeline\.loadMoreTurns/);
	assert.match(shared, /role="status" aria-live="polite"/);
	assert.match(shared, /role="alert".*title=\{page\.failure\.reason\}/);
	assert.match(shared, /renderUnloadedTail=\{[\s\S]*data-testid="timeline-load-newer"[^>]*variant="outline"/);
});

test("the shared surface exposes the forward action when the source supplies a cursor", () => {
	const session = read("components/session/SessionMessageTimeline.tsx");
	assert.match(session, /newer: controller\.hasNewerMessages \?/);
	assert.doesNotMatch(session, /supportsTimelineNewerPage|newer:.*(?:dsh|ssh|acp)/);
});

test("initial follow can fill after a row is measured, without reopening a reading window", () => {
	const { shouldFillInitialStoredHistoryWindow: shouldFill } = loadTsCommonJs("src/renderer/src/components/session/timeline/storedHistoryPageIntent.ts");
	const { historyPagePins } = loadTsCommonJs("src/renderer/src/components/session/timeline/storedHistoryPageIntent.ts");
	const { boundHistoryWindow } = loadTsCommonJs("src/renderer/src/atoms/session-history-window.ts");
	const messages = ["older", "first", "tail"].map((id) => ({ id, role: "assistant", text: id === "first" ? "x".repeat(4300000) : id, meta: { entryId: id } }));
	const prepend = (pins) => boundHistoryWindow(messages, { total: 3, nextBefore: null }, "older", undefined, false, 18, { visibleMessageIds: pins, split: 1 });
	assert.equal(prepend(["first"]).messages.at(-1).id, "first");
	const fill = prepend(historyPagePins(["first"], undefined, 0, "tail"));
	assert.equal(fill.messages.at(-1).id, "tail");
	assert.equal(fill.page.nextAfterEntryId, undefined);
	const paint = (height) => ({ layout: { count: 3, height }, viewportHeight: 700 });
	const input = { movement: "navigation", initialFollow: true, openAtEnd: true, hasSelection: false, hasInitialReading: false, hasOlder: true, pending: false, restoring: false };
	assert.equal(shouldFill({ ...input, paint: paint(730) }), false);
	assert.equal(shouldFill({ ...input, paint: paint(565) }), true);
	assert.equal(shouldFill({ ...input, paint: paint(699) }), false);
	assert.equal(shouldFill({ ...input, paint: paint(565), initialFollow: false }), false);
	assert.equal(shouldFill({ ...input, paint: paint(565), movement: "scroll" }), false);
	assert.equal(shouldFill({ ...input, paint: paint(565), hasSelection: true }), false);
});
