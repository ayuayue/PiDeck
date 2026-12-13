import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { composerSummaryCandidates, fitComposerSummary } = loadTsCommonJs("src/renderer/src/components/session/ComposerStatsSummary.tsx", {
	stubs: { "../../i18n": { t: (key) => key } },
});
const metrics = (...ids) => ids.map((metric) => ({ metric, text: metric }));

test("summary keeps every enabled metric eligible in its original priority order", () => {
	const all = metrics("tokens", "ttft", "cacheHit", "turns", "replyDuration", "tps", "sessionTps", "cost");
	assert.deepEqual(
		Array.from(composerSummaryCandidates(all), (part) => part.metric),
		["tokens", "ttft", "cacheHit", "turns", "replyDuration", "tps", "sessionTps", "cost"],
	);
	assert.deepEqual(
		Array.from(composerSummaryCandidates(metrics("turns", "llmDuration", "toolDuration", "sessionTps")), (part) => part.metric),
		["turns", "llmDuration", "toolDuration", "sessionTps"],
	);
	assert.deepEqual(
		Array.from(composerSummaryCandidates(metrics("ttft", "tokens")), (part) => part.metric),
		["ttft", "tokens"],
	);
	assert.deepEqual(
		all.map((part) => part.metric),
		["tokens", "ttft", "cacheHit", "turns", "replyDuration", "tps", "sessionTps", "cost"],
		"projection must not mutate saved visibility inputs",
	);
});

test("summary fits as many whole labels as possible by priority", () => {
	assert.deepEqual(Array.from(fitComposerSummary([36, 90, 110], 264)), [0, 1, 2]);
	assert.deepEqual(Array.from(fitComposerSummary([36, 90, 110, 40], 320)), [0, 1, 2, 3]);
	assert.deepEqual(Array.from(fitComposerSummary([36, 90, 110], 140)), [0, 1]);
	assert.deepEqual(Array.from(fitComposerSummary([36, 90, 110], 100)), [0]);
	assert.deepEqual(Array.from(fitComposerSummary([36, 90, 110], 20)), []);
	assert.deepEqual(Array.from(fitComposerSummary([400, 90, 110], 100)), [1], "a long translated label must not displace every smaller candidate");
	assert.deepEqual(Array.from(fitComposerSummary([36, 90, 110], 264)), [0, 1, 2], "widening restores enabled values without changing preferences");
});
