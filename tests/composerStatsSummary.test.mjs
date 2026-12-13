import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { composerSummaryCandidates, fitComposerSummary } = loadTsCommonJs("src/renderer/src/components/session/ComposerStatsSummary.tsx", {
	stubs: { "../../i18n": { t: (key) => key } },
});
const metrics = (...ids) => ids.map((metric) => ({ metric, text: metric }));

test("summary selects turns, measured duration and only one enabled speed", () => {
	const all = metrics("tokens", "ttft", "cacheHit", "turns", "replyDuration", "tps", "sessionTps", "cost");
	assert.deepEqual(
		Array.from(composerSummaryCandidates(all), (part) => part.metric),
		["turns", "replyDuration", "tps"],
	);
	assert.deepEqual(
		Array.from(composerSummaryCandidates(metrics("turns", "llmDuration", "toolDuration", "sessionTps")), (part) => part.metric),
		["turns", "llmDuration", "sessionTps"],
	);
	assert.deepEqual(Array.from(composerSummaryCandidates(metrics("ttft", "tokens"))), []);
	assert.deepEqual(
		all.map((part) => part.metric),
		["tokens", "ttft", "cacheHit", "turns", "replyDuration", "tps", "sessionTps", "cost"],
		"projection must not mutate saved visibility inputs",
	);
});

test("summary fits whole labels by priority without truncation, scroll or preference writes", () => {
	assert.deepEqual(Array.from(fitComposerSummary([36, 90, 110], 264)), [0, 1, 2]);
	assert.deepEqual(Array.from(fitComposerSummary([36, 90, 110], 180)), [0, 1]);
	assert.deepEqual(Array.from(fitComposerSummary([36, 90, 110], 100)), [0]);
	assert.deepEqual(Array.from(fitComposerSummary([36, 90, 110], 20)), []);
	assert.deepEqual(Array.from(fitComposerSummary([400, 90, 110], 100)), [1], "a long translated label must not displace every smaller candidate");
	assert.deepEqual(Array.from(fitComposerSummary([36, 90, 110], 264)), [0, 1, 2], "widening restores enabled values without changing preferences");
});
