import assert from "node:assert/strict";
import test from "node:test";
import { shouldAnimateSessionPaneSwitch } from "../src/renderer/src/components/session/sessionPaneSwitchMotion.ts";

const base = {
	previousSessionId: "a",
	nextSessionId: "b",
	previousInSplit: false,
	nextInSplit: false,
	navigationMode: "default",
	reducedMotion: false,
};

test("solo tab switches do not fade the whole pane", () => {
	assert.equal(shouldAnimateSessionPaneSwitch(base), false);
	assert.equal(shouldAnimateSessionPaneSwitch({ ...base, previousInSplit: true, nextInSplit: true }), false);
});

test("entering or leaving split still fades, unless motion is reduced or navigation is simple", () => {
	assert.equal(shouldAnimateSessionPaneSwitch({ ...base, nextInSplit: true }), true);
	assert.equal(shouldAnimateSessionPaneSwitch({ ...base, previousInSplit: true }), true);
	assert.equal(shouldAnimateSessionPaneSwitch({ ...base, nextInSplit: true, navigationMode: "simple" }), false);
	assert.equal(shouldAnimateSessionPaneSwitch({ ...base, nextInSplit: true, reducedMotion: true }), false);
	assert.equal(shouldAnimateSessionPaneSwitch({ ...base, nextInSplit: true, previousSessionId: "b" }), false);
});
