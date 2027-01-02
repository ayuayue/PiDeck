import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { planSessionTimelineReveal, timelineRevealTarget } = loadTsCommonJs("src/renderer/src/hooks/timeline/timelineRevealChannel.ts");

test("all public message jumps dispatch the one scoped viewport event", () => {
	const { planSessionTimelineReveal } = loadTsCommonJs("src/renderer/src/hooks/timeline/timelineRevealChannel.ts");
	assert.equal(planSessionTimelineReveal("session", "_viewer-history-target", []).entryId, "target");
	const runtime = planSessionTimelineReveal("session", "live", [{ id: "live" }]);
	assert.equal(runtime.sessionId, "session");
	assert.equal(runtime.messageId, "live");
	const source = readFileSync("src/renderer/src/hooks/useSessionTimelineController.ts", "utf8");
	assert.match(source, /planSessionTimelineReveal\(options\.sessionId, messageId, combinedMessages\)/);
	assert.match(source, /window\.dispatchEvent\(new CustomEvent\(REVEAL_TIMELINE_ENTRY_EVENT, \{ detail \}\)\)/);
	assert.doesNotMatch(source, /useTimelineJumpNavigation|scrollJumpTargetIntoView|findFallbackJumpRow|fetchJumpPageOnce/);
});

test("entry identity wins a collision without changing loaded message or cold history identities", () => {
	const collided = [
		{ id: "E9", meta: {} },
		{ id: "m2", meta: { entryId: "E9" } },
	];
	const target = (id) => JSON.stringify(timelineRevealTarget(planSessionTimelineReveal("a", id, collided)));
	assert.equal(target("E9"), JSON.stringify({ kind: "entry", id: "E9" }));
	assert.equal(target("m2"), JSON.stringify({ kind: "message", id: "m2" }));
	assert.equal(target("agent-1-history-cold"), JSON.stringify({ kind: "entry", id: "cold" }));
	assert.equal(planSessionTimelineReveal("a", "cold", []).sessionId, "a");
});
