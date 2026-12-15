import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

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

function descendants(node) {
	if (!node || typeof node !== "object") return [];
	return [node, ...[node.props?.children].flat(Infinity).flatMap(descendants)];
}

test("multi-window providerUsage probes use unique keys and ignore out-of-range measured children", () => {
	const host = quickMessageHookHost();
	const jsx = (type, props, key) => ({ type, props, key });
	const load = createTsSandbox({
		stubs: {
			react: host.react,
			"react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
			"../../i18n": { t: (key) => key },
		},
	});
	const { ComposerStatsSummary } = load("src/renderer/src/components/session/ComposerStatsSummary.tsx");
	const parts = [
		{ metric: "turns", text: "2 轮" },
		{ metric: "providerUsage", text: "5小时 8% 4时45分后" },
		{ metric: "providerUsage", text: "周 43% 1天后" },
	];
	const first = host.render(() => ComposerStatsSummary({ parts, onDetails() {}, detailsOpen: false }));
	const all = descendants(first);
	const slotNode = all.find((node) => node.props?.["data-testid"] === "composer-stats-summary");
	const probeContainer = all.find((node) => node.props?.ref && node !== slotNode);
	const probeSpans = [probeContainer.props.children].flat(Infinity);
	const probeKeys = probeSpans.map((node) => node.key);
	assert.equal(new Set(probeKeys).size, parts.length, "multiple providerUsage windows must not collide on duplicate React keys");

	// 即使测量容器出现多出的 DOM 子节点（旧版重复 key 触发 React 遗留孤儿节点的场景），也不得越界崩溃。
	slotNode.props.ref.current = { getBoundingClientRect: () => ({ width: 500 }) };
	probeContainer.props.ref.current = {
		children: Array.from({ length: parts.length + 2 }, () => ({ getBoundingClientRect: () => ({ width: 60 }) })),
	};
	host.render(() => ComposerStatsSummary({ parts: [...parts, { metric: "cost", text: "$0.01" }], onDetails() {}, detailsOpen: false }));
	const afterMeasure = host.render(() => ComposerStatsSummary({ parts: [...parts, { metric: "cost", text: "$0.01" }], onDetails() {}, detailsOpen: false }));
	const visibleSpans = descendants(afterMeasure).filter((node) => node.type === "span" && node.props?.["data-metric"]);
	assert.deepEqual(
		visibleSpans.map((node) => node.props["data-metric"]),
		["turns", "providerUsage", "providerUsage", "cost"],
	);
	host.unmount();
});
