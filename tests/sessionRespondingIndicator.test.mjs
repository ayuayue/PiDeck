import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { resolveActivityIndicatorPlacement } = loadTsCommonJs("src/renderer/src/components/session/timeline/activityIndicatorPlacement.ts");

const responding = readFileSync("src/renderer/src/components/session/SessionRespondingIndicator.tsx", "utf8");
const timeline = readFileSync("src/renderer/src/components/session/SessionMessageTimeline.tsx", "utf8");
const sessionView = readFileSync("src/renderer/src/components/session/SessionView.tsx", "utf8");
const startSurface = readFileSync("src/renderer/src/components/session/SessionStartSurface.tsx", "utf8");

test("responding status and tips are the first composer widget in both session surfaces", () => {
	for (const source of [sessionView, startSurface]) {
		const widgets = source.slice(source.indexOf("widgets={"), source.indexOf("replyActionMessages="));
		assert.match(widgets, /<SessionRespondingIndicator/);
		assert.ok(widgets.indexOf("<SessionRespondingIndicator") < widgets.indexOf("<SessionAcpRestoreStrip"));
		assert.ok(widgets.indexOf("<SessionRespondingIndicator") < widgets.indexOf("<SessionTodoStrip"));
		assert.ok(widgets.indexOf("<SessionRespondingIndicator") < widgets.indexOf("<SessionSubagentsStrip"));
	}
});

test("responding activity stays above the composer regardless of timeline content", () => {
	const active = { hasActiveConversation: true, cancelling: false, isRuntimeBusy: true };
	assert.equal(resolveActivityIndicatorPlacement(active), "composer");
	assert.equal(resolveActivityIndicatorPlacement({ ...active, isRuntimeBusy: false, isStarting: true }), "composer");
	assert.equal(resolveActivityIndicatorPlacement({ ...active, isRuntimeBusy: false }), undefined);
	assert.equal(resolveActivityIndicatorPlacement({ ...active, hasActiveConversation: false }), undefined);
});

test("responding status has one owner outside the message scroller", () => {
	assert.doesNotMatch(timeline, /import[^\n]*RespondingIndicator[^\n]*from/);
	assert.doesNotMatch(timeline, /activityIndicatorPlacement/);
	assert.match(timeline, /<SessionStartSurface sessionId=\{sessionId\} sessionTimeline=\{controller\}/);
	assert.match(timeline, /\{isConversationLoading && <SessionTimelineOpeningState/);
	assert.match(responding, /controller: SessionTimelineController/);
	assert.match(responding, /deriveSessionSurfaceRuntime/);
	assert.match(responding, /deriveRetryProgress/);
	assert.match(responding, /deriveTimelineRunActivity/);
	assert.match(responding, /<RespondingIndicator/);
});
