/**
 * 配置阶段模型规格解析测试（src/main/pi/modelCapabilityResolver.ts）。
 *
 * 策略基线（2026-03「只信官方目录」）：
 * - 唯一数据源是 bundled pi-ai 官方目录；端点 /models 实报字段由渲染层优先合并；
 * - 不再读 `pi --list-models` 的解析值——那是 pi 对 models.json 的回显，
 *   自定义条目会被套上 `?? 128000 / ?? 16384 / ?? false / ?? ["text"]` 兜底，
 *   会让「空字段」和「真的 128K / 不支持思考」无法区分（见 resolver 顶部注释）；
 * - 同家族跨 provider 的能力仍按厂商亲和/一致性选代表；上下文窗口有冲突时留空，不猜当前线路。
 */

import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { resolveModelSpecFromCatalogs, resolveModelSpecFromCatalogsUncached } = loadTsCommonJs("src/main/pi/modelCapabilityResolver.ts");
const { buildPiAiCatalogIndex } = loadTsCommonJs("src/main/pi/piAiBuiltinCatalog.ts");
const { applyAdaptiveTemplateReset, applyModelPatches, computeModelSpecPatches, mergeAdaptiveModelTemplate } = loadTsCommonJs("src/renderer/src/utils/modelSpecAutoFill.ts");

function indexOf(entries) {
	return buildPiAiCatalogIndex(entries);
}

test("bundled pi-ai catalog fills a renamed third-party GPT model without changing its provider", () => {
	const index = indexOf([
		// Marks openai as a built-in provider and carries the gpt-5.6 template.
		{ provider: "openai", id: "gpt-5.6", name: "GPT-5.6", contextWindow: 400000, maxTokens: 128000, reasoning: true, input: ["text", "image"], thinkingLevelMap: { off: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" } },
	]);

	const spec = resolveModelSpecFromCatalogs(
		{
			providerName: "luna-relay",
			modelId: "GPT-5.6 Luna",
			modelName: "GPT-5.6 Luna",
		},
		index,
	);

	assert.equal(spec?.source, "pi-ai");
	assert.equal(spec?.matchKind, "name-alias");
	assert.equal(spec?.matchedId, "gpt-5.6");
	assert.equal(spec?.contextWindow, 400000);
	assert.equal(spec?.maxTokens, 128000);
	assert.equal(spec?.reasoning, true);
	assert.deepEqual(JSON.parse(JSON.stringify(spec?.input)), ["text", "image"]);
	assert.equal(spec?.thinkingLevelMap?.max, "max");
});

test("exact model id resolves across a third-party provider from bundled catalog", () => {
	const index = indexOf([{ provider: "openai", id: "gpt-5.6", contextWindow: 400000 }]);

	const spec = resolveModelSpecFromCatalogs({ providerName: "luna-relay", modelId: "gpt-5.6" }, index);

	assert.equal(spec?.source, "pi-ai");
	assert.equal(spec?.matchKind, "model-id");
	assert.equal(spec?.matchedId, "gpt-5.6");
	assert.equal(spec?.contextWindow, 400000);
});

test("cached and uncached resolver paths agree, and caller mutation cannot poison cache", () => {
	const index = indexOf([
		{ provider: "openai", id: "gpt-5.6", contextWindow: 400000, maxTokens: 128000, input: ["text", "image"], compat: { supportsTemperature: false } },
		{ provider: "openrouter", id: "openai/gpt-5.6", contextWindow: 500000, maxTokens: 128000, input: ["text", "image"] },
	]);
	for (const input of [
		{ providerName: "openai", modelId: "gpt-5.6" },
		{ providerName: "relay", modelId: "gateway/gpt-5.6" },
		{ providerName: "relay", modelId: "GPT-5.6 Luna" },
		{ providerName: "relay", modelId: "no-such-model-9283" },
	]) {
		assert.deepEqual(resolveModelSpecFromCatalogs(input, index), resolveModelSpecFromCatalogsUncached(input, index));
	}
	const result = resolveModelSpecFromCatalogs({ providerName: "relay", modelId: "gpt-5.6" }, index);
	if (result) {
		result.input?.push("text");
		if (result.compat) result.compat.supportsTemperature = true;
	}
	assert.deepEqual(resolveModelSpecFromCatalogs({ providerName: "relay", modelId: "gpt-5.6" }, index), resolveModelSpecFromCatalogsUncached({ providerName: "relay", modelId: "gpt-5.6" }, index));
});

test("unknown model resolves to null instead of guessing", () => {
	const index = indexOf([{ provider: "openai", id: "gpt-4o", contextWindow: 128000 }]);

	const spec = resolveModelSpecFromCatalogs({ providerName: "luna-relay", modelId: "luna-pro-2026-beta" }, index);

	assert.equal(spec, null);
});

// ── 家族键：厂商命名空间 + 服务档位装饰 ─────────────────────────────

test("relay id tail resolves to the vendor-namespaced official family", () => {
	// 官方目录用带命名空间的完整 id；中转只给尾段（deepseek-v4.1-flash）与网关前缀/档位后缀
	const index = indexOf([{ provider: "huggingface", id: "deepseek-ai/DeepSeek-V4.1-Flash", contextWindow: 1048576, maxTokens: 384000, reasoning: true, input: ["text", "image"] }]);

	for (const modelId of ["deepseek-v4.1-flash", "cbcn/deepseek-v4.1-flash", "deepseek-ai/DeepSeek-V4.1-Flash", "deepseek-v4.1-flash:batch", "deepseek-v4.1-flash-latest"]) {
		const spec = resolveModelSpecFromCatalogs({ providerName: "relay", modelId }, index);
		assert.equal(spec?.contextWindow, 1048576, modelId);
		assert.equal(spec?.maxTokens, 384000, modelId);
		assert.deepEqual(JSON.parse(JSON.stringify(spec?.input)), ["text", "image"], modelId);
	}
});

test("same family across providers picks the consensus entry, not the alphabetically first one", () => {
	// 实测数据：同一族 V4.1 Flash 在 baseten 的 maxTokens 是上游截断值 32768，
	// 其余 provider 为 384000。旧实现按 provider 字典序取 baseten（b 最早）→ 写入偏小值。
	const index = indexOf([
		{ provider: "baseten", id: "deepseek-ai/DeepSeek-V4.1-Flash", contextWindow: 1048576, maxTokens: 32768, reasoning: true, input: ["text", "image"] },
		{ provider: "huggingface", id: "deepseek-ai/DeepSeek-V4.1-Flash", contextWindow: 1048576, maxTokens: 384000, reasoning: true, input: ["text", "image"] },
		{ provider: "together", id: "deepseek-ai/DeepSeek-V4.1-Flash", contextWindow: 1048576, maxTokens: 384000, reasoning: true, input: ["text", "image"] },
	]);

	const spec = resolveModelSpecFromCatalogs({ providerName: "relay", modelId: "deepseek-v4.1-flash" }, index);

	assert.equal(spec?.maxTokens, 384000);
	assert.equal(spec?.matchedId, "deepseek-ai/DeepSeek-V4.1-Flash");
});

test("vendor affinity keeps other capabilities but cannot confirm a relay window", () => {
	// 官方 deepseek 的条目才是这一族的权威值；openrouter 的镜像条目另有自己的截断值
	const index = indexOf([
		{ provider: "deepseek", id: "deepseek-flash", contextWindow: 1000000, maxTokens: 384000, reasoning: true, input: ["text", "image"] },
		{ provider: "openrouter", id: "~deepseek/deepseek-flash-latest", contextWindow: 1048576, maxTokens: 943718, reasoning: true, input: ["text", "image"] },
		{ provider: "fireworks", id: "accounts/fireworks/routers/deepseek-flash-latest", contextWindow: 1048576, maxTokens: 943718, reasoning: true, input: ["text", "image"] },
	]);

	const spec = resolveModelSpecFromCatalogs({ providerName: "relay", modelId: "deepseek-flash" }, index);

	assert.equal(spec?.contextWindow, undefined);
	assert.equal(spec?.maxTokens, 384000);
});

test("majority window across providers does not establish a relay window", () => {
	// 多数线路的窗口也不能证明当前中转的上限；输出能力仍沿用原先的代表条目。
	const index = indexOf([
		{ provider: "amazon-bedrock", id: "deepseek.v3.2", contextWindow: 163840, maxTokens: 81920, reasoning: true, input: ["text"] },
		{ provider: "huggingface", id: "deepseek-ai/DeepSeek-V3.2", contextWindow: 163840, maxTokens: 65536, reasoning: true, input: ["text"] },
		{ provider: "openrouter", id: "deepseek/deepseek-v3.2", contextWindow: 163840, maxTokens: 147456, reasoning: true, input: ["text"] },
		{ provider: "qwen-token-plan", id: "deepseek-v3.2", contextWindow: 131072, maxTokens: 65536, reasoning: true, input: ["text"] },
		{ provider: "qwen-token-plan-cn", id: "deepseek-v3.2", contextWindow: 131072, maxTokens: 65536, reasoning: true, input: ["text"] },
	]);

	const spec = resolveModelSpecFromCatalogs({ providerName: "relay", modelId: "deepseek-v3.2" }, index);

	assert.equal(spec?.contextWindow, undefined);
	assert.equal(spec?.maxTokens, 65536);
});

/** Same model identity, but each upstream route advertises its own context limit. */
function conflictingContextIndex() {
	return indexOf([
		{ provider: "openai", id: "gpt-6.1-sol", contextWindow: 272000, maxTokens: 128000, reasoning: true, input: ["text", "image"], thinkingLevelMap: { high: "high", max: "max" } },
		{ provider: "openai-codex", id: "gpt-6.1-sol", contextWindow: 500000, maxTokens: 128000, reasoning: true, input: ["text", "image"] },
		{ provider: "openrouter", id: "openai/gpt-6.1-sol", contextWindow: 1050000, maxTokens: 128000, reasoning: true, input: ["text", "image"] },
	]);
}

test("relay with conflicting catalog windows leaves context unknown for exact, tail, and alias matches", () => {
	const index = conflictingContextIndex();
	for (const modelId of ["gpt-6.1-sol", "gateway/gpt-6.1-sol", "GPT-6.1 Sol Relay"]) {
		const spec = resolveModelSpecFromCatalogs({ providerName: "example-relay", modelId }, index);
		assert.ok(spec, modelId);
		assert.equal(spec.contextWindow, undefined, modelId);
		assert.equal(Object.hasOwn(spec, "contextWindow"), false, modelId);
		assert.equal(spec.maxTokens, 128000, modelId);
		assert.equal(spec.reasoning, true, modelId);
		assert.equal(spec.thinkingLevelMap?.max, "max", modelId);
	}
});

test("relay preserves a shared window when other routes omit it or report invalid capacities", () => {
	const index = indexOf([
		{ provider: "openai", id: "gpt-5.6", contextWindow: 400000 },
		{ provider: "openai-codex", id: "gpt-5.6", contextWindow: 400000 },
		{ provider: "gateway-missing", id: "gpt-5.6" },
		{ provider: "gateway-invalid", id: "gpt-5.6", contextWindow: 400000.5 },
	]);
	const spec = resolveModelSpecFromCatalogs({ providerName: "example-relay", modelId: "gpt-5.6" }, index);
	assert.equal(spec?.contextWindow, 400000);
});

test("exact provider matches keep their own window even when other providers disagree", () => {
	const index = conflictingContextIndex();
	for (const [providerName, modelId, contextWindow] of [
		["openai", "gpt-6.1-sol", 272000],
		["openai-codex", "gpt-6.1-sol", 500000],
		["openrouter", "openai/gpt-6.1-sol", 1050000],
	]) {
		const spec = resolveModelSpecFromCatalogs({ providerName, modelId }, index);
		assert.equal(spec?.matchKind, "provider-id");
		assert.equal(spec?.contextWindow, contextWindow, providerName);
	}
});

test("relay import and adaptive reset do not invent a window when catalog routes disagree", () => {
	const modelId = "gpt-6.1-sol";
	const spec = resolveModelSpecFromCatalogs({ providerName: "example-relay", modelId }, conflictingContextIndex());
	const listing = { id: modelId };
	const imported = applyModelPatches(listing, computeModelSpecPatches(listing, spec));
	assert.equal(Object.hasOwn(imported, "contextWindow"), false);
	assert.equal(imported.reasoning, true);
	assert.equal(imported.thinkingLevelMap?.max, "max");

	const current = { id: modelId, contextWindow: 500000, reasoning: false };
	const reset = applyAdaptiveTemplateReset(current, mergeAdaptiveModelTemplate(listing, spec, modelId));
	assert.equal(reset.contextWindow, 500000);
	assert.equal(reset.reasoning, true);
	assert.equal(reset.thinkingLevelMap?.max, "max");
	assert.equal(current.reasoning, false);

	const reported = mergeAdaptiveModelTemplate({ ...listing, contextWindow: 750000 }, spec, modelId);
	assert.equal(applyAdaptiveTemplateReset(current, reported).contextWindow, 750000);
	assert.equal(applyModelPatches({ ...listing, contextWindow: 750000 }, computeModelSpecPatches({ ...listing, contextWindow: 750000 }, spec)).contextWindow, 750000);
});

// ── 值域护栏 ──────────────────────────────────────────────────────

test("implausible catalog capacities are dropped instead of written to models.json", () => {
	// max > ctx 与超大值都是坏数据（实测有中转回 max_output_tokens=32763840008）
	const index = indexOf([
		{ provider: "relay-vendor", id: "junk-model", contextWindow: 1000000, maxTokens: 32763840008 },
		{ provider: "relay-vendor", id: "junk-model-2", contextWindow: 1000000, maxTokens: 2000000 },
	]);

	const first = resolveModelSpecFromCatalogs({ providerName: "relay", modelId: "junk-model" }, index);
	assert.equal(first?.contextWindow, 1000000);
	assert.equal(first?.maxTokens, undefined);

	const second = resolveModelSpecFromCatalogs({ providerName: "relay", modelId: "junk-model-2" }, index);
	assert.equal(second?.maxTokens, undefined);
});

// ── 逐模型 compat 建议 ──────────────────────────────────────────────

test("catalog compat booleans reach the spec so the config page can suggest them", () => {
	// Claude 新一代模型经中转站时必须声明自适应思考（forceAdaptiveThinking），
	// 否则 pi 发老写法 thinking:{type:"enabled",budget_tokens} 会被上游 400。
	const index = indexOf([
		{
			provider: "anthropic",
			id: "claude-opus-5",
			contextWindow: 1000000,
			maxTokens: 128000,
			reasoning: true,
			compat: { forceAdaptiveThinking: true, supportsTemperature: false },
		},
	]);

	const spec = resolveModelSpecFromCatalogs({ providerName: "relay", modelId: "claude-opus-5" }, index);

	assert.equal(spec?.matchedId, "claude-opus-5");
	assert.deepEqual(JSON.parse(JSON.stringify(spec?.compat)), { forceAdaptiveThinking: true, supportsTemperature: false });
});

test("spec without catalog compat keeps the field absent (page shows no suggestion)", () => {
	const index = indexOf([{ provider: "openai", id: "gpt-5.6", contextWindow: 400000 }]);

	const spec = resolveModelSpecFromCatalogs({ providerName: "relay", modelId: "gpt-5.6" }, index);

	assert.equal(spec?.compat, undefined);
});
