/** Stable ids for the composer status-bar metrics that users may hide. */
export const COMPOSER_METRIC_IDS = ["turns", "llmDuration", "toolDuration", "ttft", "replyDuration", "tps", "sessionTps", "tokens", "cacheHit", "cacheTokens", "context", "cost", "modelCalls", "providerUsage"] as const;

export type ComposerMetricId = (typeof COMPOSER_METRIC_IDS)[number];

const composerMetricIdSet: ReadonlySet<string> = new Set(COMPOSER_METRIC_IDS);

function isComposerMetricId(value: string): value is ComposerMetricId {
	return composerMetricIdSet.has(value);
}

/** Drops malformed and unknown persisted values while preserving valid user order. */
export function normalizeHiddenComposerMetrics(value: unknown): ComposerMetricId[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<ComposerMetricId>();
	for (const item of value) {
		if (typeof item === "string" && isComposerMetricId(item)) seen.add(item);
	}
	return [...seen];
}

/** Returns the hidden-id list after the user's visibility choice. */
export function toggleHiddenComposerMetric(hidden: readonly ComposerMetricId[], id: ComposerMetricId, visible: boolean): ComposerMetricId[] {
	const current = normalizeHiddenComposerMetrics(hidden);
	return visible ? current.filter((hiddenId) => hiddenId !== id) : current.includes(id) ? current : [...current, id];
}
