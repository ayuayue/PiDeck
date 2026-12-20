import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const timelineSource = readFileSync("src/renderer/src/components/session/SessionMessageTimeline.tsx", "utf8");
const stageSource = readFileSync("src/renderer/src/components/session/SessionSurfaceStage.tsx", "utf8");

test("each session timeline has exactly one explicit controller owner", () => {
	// The content component must only consume an injected controller. Creating a
	// fallback hook here previously registered a second cleanup that could erase
	// the real owner's saved scroll anchor during a keyed session unmount.
	assert.match(timelineSource, /controller: SessionTimelineController;/);
	assert.doesNotMatch(timelineSource, /controller\?: SessionTimelineController;/);
	assert.doesNotMatch(timelineSource, /\buseSessionTimelineController\s*\(/);
	assert.doesNotMatch(timelineSource, /internalController/);

	// Main panes keep their existing controller as the sole owner.
	assert.match(stageSource, /controller=\{sessionTimeline\}/);
});
