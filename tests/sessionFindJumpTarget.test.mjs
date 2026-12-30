import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { planSessionTimelineReveal, timelineRevealTarget, findTimelineRevealRow } = loadTsCommonJs("src/renderer/src/hooks/timeline/timelineRevealChannel.ts");

test("entry addresses cannot be captured by projected message IDs", () => {
	const snapshot = [{ id: "alias", meta: { entryId: "canonical" } }, { id: "canonical" }];
	const entry = timelineRevealTarget(planSessionTimelineReveal("s", "canonical", snapshot));
	const message = timelineRevealTarget(planSessionTimelineReveal("s", "alias", snapshot));
	assert.equal(findTimelineRevealRow(entry, new Map([["canonical", "entry row"]]), new Map([["canonical", "wrong row"]])), "entry row");
	assert.equal(findTimelineRevealRow(message, new Map([["alias", "wrong row"]]), new Map([["alias", "message row"]])), "message row");
	assert.equal(findTimelineRevealRow(entry, new Map(), new Map([["canonical", "wrong row"]])), undefined);
});

test("unloaded targets preserve the entry address and do not claim to be visible", () => {
	const messages = [{ id: "loaded" }];
	const target = timelineRevealTarget(planSessionTimelineReveal("s", "agent-history-old-entry", messages));
	assert.deepEqual({ ...target }, { kind: "entry", id: "old-entry" });
	assert.equal(findTimelineRevealRow(target, new Map(), new Map()), undefined);
});

test("repeat lookups do not rescan an unchanged immutable snapshot", () => {
	let visits = 0;
	const messages = [
		{
			id: "tail",
			get meta() {
				visits += 1;
				return { entryId: "saved" };
			},
		},
	];
	for (let i = 0; i < 10; i++) assert.equal(planSessionTimelineReveal("s", "saved", messages).entryId, "saved");
	assert.equal(visits, 1);
	assert.equal(planSessionTimelineReveal("s", "tail", [...messages, { id: "next" }]).messageId, "tail");
	assert.equal(visits, 2);
});
