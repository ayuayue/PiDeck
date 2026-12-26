/**
 * pi-ai 内置目录匹配 + listing 解析（替代 sqlite model-specs）。
 *
 * 覆盖：精确 id / 大小写 / 路径尾段命中；contains 不误匹配；
 * listing 容量优先、catalog 只补空字段；真实 catalog 能读到 gpt-4o。
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const catalog = loadTsCommonJs("src/main/pi/piAiBuiltinCatalog.ts");
const { parseProviderModelsResponse } = loadTsCommonJs("src/main/config/parseProviderModels.ts");
const { buildPiAiCatalogIndex, lookupPiAiCatalogEntry, getPiAiCatalogIndex, parsePiAiCatalogArtifact, positiveInt, readBuiltinPiAiCatalogVersion } = catalog;

function sampleIndex() {
	return buildPiAiCatalogIndex([
		{
			id: "gpt-4o",
			name: "GPT-4o",
			provider: "openai",
			contextWindow: 128000,
			maxTokens: 16384,
			reasoning: false,
			input: ["text", "image"],
		},
		{
			id: "gpt-4o",
			name: "GPT-4o (gateway)",
			provider: "opencode",
			contextWindow: 128000,
			maxTokens: 16384,
		},
		{
			id: "deepseek-v4-pro",
			name: "DeepSeek V4 Pro",
			provider: "deepseek",
			contextWindow: 1000000,
			maxTokens: 384000,
			reasoning: true,
			thinkingLevelMap: { off: null, low: "low", high: "high", xhigh: "xhigh", max: "max" },
			input: ["text"],
		},
		{
			id: "claude-sonnet-4-5",
			name: "Claude Sonnet 4.5",
			provider: "anthropic",
			contextWindow: 1000000,
			maxTokens: 64000,
			reasoning: true,
			input: ["text", "image"],
		},
	]);
}

test("positiveInt: 只接受正整数", () => {
	assert.equal(positiveInt(128000), 128000);
	assert.equal(positiveInt(0), undefined);
	assert.equal(positiveInt(-1), undefined);
	assert.equal(positiveInt(1.5), undefined);
	assert.equal(positiveInt("128000"), undefined);
});

test("lookup: 精确 id / 本 provider 优先 / 跨 provider 中转站命中", () => {
	const index = sampleIndex();
	const openai = lookupPiAiCatalogEntry(index, "openai", "gpt-4o");
	assert.equal(openai?.provider, "openai");
	const relay = lookupPiAiCatalogEntry(index, "myrelay", "gpt-4o");
	assert.equal(relay?.id, "gpt-4o");
	assert.equal(relay?.contextWindow, 128000);
	const named = lookupPiAiCatalogEntry(index, "opencode", "gpt-4o");
	assert.equal(named?.provider, "opencode");
});

test("lookup: 大小写与路径尾段命中，contains 不误匹配", () => {
	const index = sampleIndex();
	assert.equal(lookupPiAiCatalogEntry(index, "relay", "GPT-4O")?.id, "gpt-4o");
	assert.equal(lookupPiAiCatalogEntry(index, "relay", "openai/gpt-4o")?.id, "gpt-4o");
	assert.equal(lookupPiAiCatalogEntry(index, "relay", "gpt-4"), undefined);
	assert.equal(lookupPiAiCatalogEntry(index, "relay", "claude"), undefined);
	assert.equal(lookupPiAiCatalogEntry(index, "relay", ""), undefined);
});

test("parseProviderModelsResponse: 读 listing 容量字段，缺则省略", () => {
	const models = parseProviderModelsResponse({
		data: [
			{
				id: "foo",
				name: "Foo Display",
				context_window: 64000,
				max_output_tokens: 4096,
			},
			{ id: "bar", context_length: 128000, max_tokens: 8192 },
			{ id: "bare" },
			{ display_name: "no-id" },
			{ id: "", name: "empty" },
		],
	});
	assert.deepEqual(JSON.parse(JSON.stringify(models)), [
		// 按展示名正序（shared/modelOrder 与下拉列表/配置页同一套排序）：bar < bare < foo display
		{ id: "bar", contextWindow: 128000, maxTokens: 8192 },
		{ id: "bare" },
		{ id: "foo", name: "Foo Display", contextWindow: 64000, maxTokens: 4096 },
	]);
});

test("parseProviderModelsResponse: 读端点实报的推理/模态/档位声明", () => {
	const models = parseProviderModelsResponse({
		data: [
			{
				id: "minimax-m2.7",
				contextWindow: 200000,
				maxTokens: 131072,
				reasoning: true,
				input: ["text"],
				thinkingLevelMap: { off: null, minimal: null, low: null, medium: null },
			},
			{
				id: "vision",
				reasoning: false,
				input: ["text", "image"],
				thinkingLevelMap: { high: "high", xhigh: "xhigh", junk: "drop" },
			},
			{
				id: "weird",
				reasoning: "yes", // 非法布尔 → 丢弃
				input: ["audio", "image", 42], // 过滤后只留 image
				thinkingLevelMap: { medium: 7 }, // 非法值 → 丢弃
			},
		],
	});
	assert.deepEqual(JSON.parse(JSON.stringify(models)), [
		{
			id: "minimax-m2.7",
			contextWindow: 200000,
			maxTokens: 131072,
			reasoning: true,
			input: ["text"],
			thinkingLevelMap: { off: null, minimal: null, low: null, medium: null },
		},
		{
			id: "vision",
			reasoning: false,
			input: ["text", "image"],
			thinkingLevelMap: { high: "high", xhigh: "xhigh" },
		},
		{ id: "weird", input: ["image"] },
	]);
});

test("parseProviderModelsResponse: 空/非法声明不出现（不猜默认值）", () => {
	const models = parseProviderModelsResponse({
		data: [{ id: "plain", input: [], thinkingLevelMap: {} }],
	});
	assert.deepEqual(JSON.parse(JSON.stringify(models)), [{ id: "plain" }]);
});

test("parseProviderModelsResponse: 荒唐容量不回传给配置页（实测有中转回 32763840008）", () => {
	const models = parseProviderModelsResponse({
		data: [
			// 超上限的输出上限与 max > ctx 都是坏数据；上下文窗口本身合法则保留
			{ id: "junk-max", context_length: 1000000, max_output_tokens: 32763840008 },
			{ id: "max-over-ctx", context_length: 1000000, max_output_tokens: 2000000 },
			{ id: "junk-ctx", context_length: 999999999999 },
		],
	});
	assert.deepEqual(JSON.parse(JSON.stringify(models)), [{ id: "junk-ctx" }, { id: "junk-max", contextWindow: 1000000 }, { id: "max-over-ctx", contextWindow: 1000000 }]);
});

test("parseProviderModelsResponse: maps OpenAI completion and Google output token-limit fields", () => {
	const openAiModels = parseProviderModelsResponse({ data: [{ id: "gpt-5.6", context_window: 272000, max_completion_tokens: 128000 }] });
	assert.deepEqual(JSON.parse(JSON.stringify(openAiModels)), [{ id: "gpt-5.6", contextWindow: 272000, maxTokens: 128000 }]);
	// 若优先字段超出已知 contextWindow，仍应继续尝试后续 OpenAI 字段，而非丢弃整个输出上限。
	const openAiFallback = parseProviderModelsResponse({ data: [{ id: "gpt-5.6-fallback", context_window: 272000, max_output_tokens: 400000, max_completion_tokens: 128000 }] });
	assert.deepEqual(JSON.parse(JSON.stringify(openAiFallback)), [{ id: "gpt-5.6-fallback", contextWindow: 272000, maxTokens: 128000 }]);

	const googleModels = parseProviderModelsResponse(
		{
			models: [
				{ name: "models/gemini-3.1-pro-preview", displayName: "Gemini 3.1 Pro Preview", inputTokenLimit: 1048576, outputTokenLimit: 65536 },
				{ name: "models/gemini-latest-snake", input_token_limit: 2097152, output_token_limit: 131072 },
				{ name: "models/gemini-latest-fallback", inputTokenLimit: 131072, outputTokenLimit: 262144, output_token_limit: 32768 },
				{ name: "models/gemini-latest-camel", maxOutputTokens: 32768, contextWindow: 131072 },
			],
		},
		"google-generative-ai",
	);
	assert.deepEqual(JSON.parse(JSON.stringify(googleModels)), [
		{ id: "gemini-3.1-pro-preview", name: "Gemini 3.1 Pro Preview", contextWindow: 1048576, maxTokens: 65536 },
		{ id: "gemini-latest-camel", name: "gemini-latest-camel", contextWindow: 131072, maxTokens: 32768 },
		{ id: "gemini-latest-fallback", name: "gemini-latest-fallback", contextWindow: 131072, maxTokens: 32768 },
		{ id: "gemini-latest-snake", name: "gemini-latest-snake", contextWindow: 2097152, maxTokens: 131072 },
	]);
});

test("parseProviderModelsResponse: Gemini models/ 前缀与 inputTokenLimit", () => {
	const models = parseProviderModelsResponse(
		{
			models: [
				{
					name: "models/gemini-2.5-pro",
					displayName: "Gemini 2.5 Pro",
					inputTokenLimit: 1048576,
					outputTokenLimit: 65536,
				},
			],
		},
		"google-generative-ai",
	);
	assert.deepEqual(JSON.parse(JSON.stringify(models)), [
		{
			id: "gemini-2.5-pro",
			name: "Gemini 2.5 Pro",
			contextWindow: 1048576,
			maxTokens: 65536,
		},
	]);
});

test("artifact manifest 校验失败时拒绝使用模型目录", () => {
	const catalogRaw = `${JSON.stringify(
		{
			schemaVersion: 2,
			entries: [
				{
					id: "artifact-model",
					provider: "demo",
					contextWindow: 128000,
					input: ["text", "image", "video"],
					thinkingLevelMap: { off: null, high: "high", future: "drop" },
					// compat 只透传布尔键：字符串枚举 / 对象 / 数组在配置页无法可视化编辑
					compat: { forceAdaptiveThinking: true, supportsTemperature: false, thinkingFormat: "deepseek", allowedFallbackModels: [{ provider: "anthropic", model: "claude-opus-5" }] },
				},
			],
		},
		null,
		2,
	)}\n`;
	const manifest = {
		schemaVersion: 2,
		source: {
			packageName: "@earendil-works/pi-ai",
			packageVersion: "0.85.0",
			dataSha256: "a".repeat(64),
			fileCount: 1,
		},
		catalogSha256: createHash("sha256").update(catalogRaw, "utf8").digest("hex"),
		entryCount: 1,
	};
	const manifestRaw = `${JSON.stringify(manifest, null, 2)}\n`;
	assert.deepEqual(JSON.parse(JSON.stringify(parsePiAiCatalogArtifact(catalogRaw, manifestRaw))), [
		{
			id: "artifact-model",
			provider: "demo",
			contextWindow: 128000,
			input: ["text", "image"],
			thinkingLevelMap: { off: null, high: "high" },
			compat: { forceAdaptiveThinking: true, supportsTemperature: false },
		},
	]);
	manifest.catalogSha256 = "0".repeat(64);
	assert.equal(parsePiAiCatalogArtifact(catalogRaw, `${JSON.stringify(manifest)}\n`).length, 0);
});

const { piAiCatalogEntryType, buildPiAiCatalogIndex: buildIndex } = catalog;

/** 构造一份最小可校验 artifact（catalog + manifest 哈希配对），用于 schema / 类型用例。 */
function makeArtifact(entries, schemaVersion = 2) {
	const catalogRaw = `${JSON.stringify({ schemaVersion, entries })}\n`;
	const manifestRaw = `${JSON.stringify({
		schemaVersion,
		source: { packageName: "@earendil-works/pi-ai", packageVersion: "1.0.4", dataSha256: "a".repeat(64), fileCount: 1 },
		catalogSha256: createHash("sha256").update(catalogRaw, "utf8").digest("hex"),
		entryCount: entries.length,
	})}\n`;
	return { catalogRaw, manifestRaw };
}

/**
 * 旧版产物（schemaVersion 1）只留 9 个白名单字段，`type` 已被丢弃，无法在读取时
 * 可靠区分 chat / image / classifier。不兼容旧版 —— 用户机器上可能存着旧版下载的
 * 覆盖层，必须拒绝并回落到随包目录，而不是把生图模型当聊天模型填参数。
 */
test("schemaVersion 1 旧产物被拒绝（缺少 type，无法区分模型类型）", () => {
	const legacy = makeArtifact([{ id: "legacy-model", provider: "demo", contextWindow: 1000 }], 1);
	assert.equal(parsePiAiCatalogArtifact(legacy.catalogRaw, legacy.manifestRaw).length, 0, "v1 产物必须被拒绝");
	const current = makeArtifact([{ id: "current-model", provider: "demo", contextWindow: 1000 }], 2);
	assert.equal(parsePiAiCatalogArtifact(current.catalogRaw, current.manifestRaw).length, 1, "v2 产物应照常通过");
});

test("解析保留 type：chat / image / classifier 原样透传，非法值归为缺省（chat）", () => {
	const { catalogRaw, manifestRaw } = makeArtifact([
		{ id: "a-chat", provider: "demo", type: "chat" },
		{ id: "b-image", provider: "demo", type: "image" },
		{ id: "c-classifier", provider: "demo", type: "classifier" },
		{ id: "d-implicit", provider: "demo" },
		{ id: "e-bogus", provider: "demo", type: "not-a-type" },
	]);
	const byId = new Map(parsePiAiCatalogArtifact(catalogRaw, manifestRaw).map((entry) => [entry.id, entry]));
	assert.equal(byId.get("a-chat")?.type, "chat");
	assert.equal(byId.get("b-image")?.type, "image");
	assert.equal(byId.get("c-classifier")?.type, "classifier");
	// 官方约定 type 缺省即 chat；非法值不伪造出第四种类型，同归缺省。
	assert.equal(byId.get("d-implicit")?.type, undefined);
	assert.equal(byId.get("e-bogus")?.type, undefined);
	assert.equal(piAiCatalogEntryType(byId.get("d-implicit")), "chat", "缺省视为 chat");
	assert.equal(piAiCatalogEntryType(byId.get("e-bogus")), "chat", "非法值视为 chat");
	assert.equal(piAiCatalogEntryType(byId.get("b-image")), "image");
});

/**
 * 同一 provider + id 可能存在 chat 与 image 两种条目（官方 1.0.4 有 3 例，如
 * openrouter/openrouter/auto）。这些查询入口服务的是聊天语义，因此 chat 必须胜出 ——
 * 否则生图条目（无 contextWindow / maxTokens）会把聊天模型挤掉，配置页参数栏变成空。
 */
test("同一 provider+id 跨类型：聊天条目胜出，不被生图条目抢占", () => {
	const index = buildIndex([
		{ id: "auto", provider: "openrouter", type: "image", api: "openrouter-chat-images" },
		{ id: "auto", provider: "openrouter", type: "chat", api: "openai-completions", contextWindow: 2000000, maxTokens: 128000 },
	]);
	const hit = lookupPiAiCatalogEntry(index, "openrouter", "auto");
	assert.equal(hit?.type, "chat");
	assert.equal(hit?.contextWindow, 2000000);
	// 全局（跨 provider）查找同样不能命中生图条目
	const viaRelay = lookupPiAiCatalogEntry(index, "myrelay", "auto");
	assert.equal(viaRelay?.type, "chat");
});

/** 生图条目即使先出现也不得覆盖已登记的聊天条目（顺序无关）。 */
test("同一 provider+id 跨类型：先登记聊天后再来生图条目也不覆盖", () => {
	const index = buildIndex([
		{ id: "auto", provider: "openrouter", type: "chat", api: "openai-completions", contextWindow: 2000000 },
		{ id: "auto", provider: "openrouter", type: "image", api: "openrouter-chat-images" },
	]);
	assert.equal(lookupPiAiCatalogEntry(index, "openrouter", "auto")?.contextWindow, 2000000);
});

/** 同 provider+id 同类重复（不应出现，但坏资源可能造出来）：保留第一条，不翻倍。 */
test("同一 provider+id 同类重复：保留第一条", () => {
	const index = buildIndex([
		{ id: "dup", provider: "demo", contextWindow: 1000 },
		{ id: "dup", provider: "demo", contextWindow: 2000 },
	]);
	assert.equal(lookupPiAiCatalogEntry(index, "demo", "dup")?.contextWindow, 1000);
});

/** 随包官方产物必须真的带类型与官方字段（不是“只是代码支持”）。 */
test("真实生成 catalog：全部条目带 type，且官方字段未被裁剪", () => {
	const entries = getPiAiCatalogIndex().entries;
	assert.ok(entries.length > 1000, `目录条目异常：${entries.length}`);
	const typeCounts = {};
	for (const entry of entries) {
		const type = entry.type ?? "omitted";
		typeCounts[type] = (typeCounts[type] ?? 0) + 1;
	}
	// pi-ai 1.4.0 的 1713 条全部显式带 type；缺省（undefined）数量为 0。
	assert.equal(typeCounts.omitted, undefined, "官方条目应全部显式带 type");
	assert.ok(typeCounts.chat > 1000, `chat 条目异常：${typeCounts.chat}`);
	assert.ok(typeCounts.image > 0, "应包含 image 条目");
	assert.ok(typeCounts.classifier > 0, "应包含 classifier 条目");
});

/** 官方有 3 组同 provider+id 的 chat/image 重名（openrouter）；锁住它们仍能查到聊天语义。 */
test("真实生成 catalog：openrouter 重名条目命中聊天协议", () => {
	const entry = lookupPiAiCatalogEntry(getPiAiCatalogIndex(), "openrouter", "openrouter/auto");
	assert.ok(entry, "openrouter/auto 应命中文档");
	assert.equal(entry.type, "chat", "必须命中 chat 条目而非 openrouter-chat-images 生图条目");
	assert.equal(entry.api, "openai-completions");
	assert.ok(entry.contextWindow > 0, "聊天条目应带容量（生图条目没有）");
});

test("真实生成 catalog：gpt-4o 有 contextWindow", () => {
	const entry = lookupPiAiCatalogEntry(getPiAiCatalogIndex(), "openai", "gpt-4o");
	assert.ok(entry, "gpt-4o 应命中 pi-ai 目录");
	assert.ok(entry.contextWindow != null && entry.contextWindow > 0, "gpt-4o 应有 contextWindow");
	assert.equal(lookupPiAiCatalogEntry(getPiAiCatalogIndex(), "myrelay", "definitely-not-a-model-xyz"), undefined);
});

test("真实生成 catalog：0.85.0 的 qwen3.8-max 可供主进程读取", () => {
	const entry = lookupPiAiCatalogEntry(getPiAiCatalogIndex(), "opencode-go", "qwen3.8-max");
	assert.ok(entry, "qwen3.8-max 应命中 PiDeck 0.85.0 artifact");
	assert.equal(entry.contextWindow, 1000000);
	assert.equal(entry.maxTokens, 131072);
});

test("真实生成 catalog：Haiku 5.5 可供聊天能力补全（1.3.0 起存在）", () => {
	const entry = lookupPiAiCatalogEntry(getPiAiCatalogIndex(), "anthropic", "claude-haiku-5-5");
	assert.ok(entry, "新版目录应包含 claude-haiku-5-5");
	assert.equal(entry.type, "chat");
	assert.equal(entry.reasoning, true);
	assert.ok(entry.contextWindow > 0);
	assert.ok(entry.maxTokens > 0);
});

test("真实生成 catalog：GPT-6 Luna 保留分类模型身份（1.3.0 起存在）", () => {
	const entry = getPiAiCatalogIndex().entries.find((model) => model.provider === "openai" && model.id === "gpt-6-luna");
	assert.ok(entry, "新版目录应包含 gpt-6-luna");
	assert.equal(entry.type, "classifier", "不能把分类模型伪装成聊天模型");
});

test("真实生成 catalog：1.3.0 修复的思考档位与上下文窗口在 1.4.0 仍成立", () => {
	const index = getPiAiCatalogIndex();
	// #10753：Claude Haiku 5.5 / Opus 5 支持 off（1.2.0 目录里被标为 null = 不支持）
	assert.equal(lookupPiAiCatalogEntry(index, "anthropic", "claude-haiku-5-5")?.thinkingLevelMap?.off, undefined);
	assert.equal(lookupPiAiCatalogEntry(index, "anthropic", "claude-opus-5")?.thinkingLevelMap?.off, undefined);
	// #10818：MiMo 只暴露 off 与 high，minimal 等其余档位显式禁用
	const mimo = lookupPiAiCatalogEntry(index, "xiaomi", "mimo-v2.6-pro");
	assert.equal(mimo?.thinkingLevelMap?.off, "off");
	assert.equal(mimo?.thinkingLevelMap?.high, "high");
	assert.equal(mimo?.thinkingLevelMap?.minimal, null);
	// #10840：openai-codex/gpt-6.1-sol 使用 500K 上下文窗口
	assert.equal(lookupPiAiCatalogEntry(index, "openai-codex", "gpt-6.1-sol")?.contextWindow, 500000);
});

test("真实生成 catalog：1.4.0 的新增模型、xhigh 档与 classifier 图像输入已随目录同步", () => {
	const index = getPiAiCatalogIndex();
	// 新增模型：MiniMax-M3.1-Flash（minimax 与 minimax-cn 两套 provider）
	const m31 = lookupPiAiCatalogEntry(index, "minimax", "MiniMax-M3.1-Flash");
	assert.ok(m31, "新版目录应包含 MiniMax-M3.1-Flash");
	assert.equal(m31.type, "chat");
	assert.equal(m31.reasoning, true);
	assert.ok(lookupPiAiCatalogEntry(index, "minimax-cn", "MiniMax-M3.1-Flash"), "minimax-cn 也应带上该模型");
	// xai：grok-4.3 / grok-4.5 新增 xhigh 档（PiDeck 思考选择器直接读 thinkingLevelMap）
	assert.equal(lookupPiAiCatalogEntry(index, "xai", "grok-4.3")?.thinkingLevelMap?.xhigh, "xhigh");
	assert.equal(lookupPiAiCatalogEntry(index, "xai", "grok-4.5")?.thinkingLevelMap?.xhigh, "xhigh");
	// classifier 拿到图像输入：input 含 image 才允许 models.classify() 收图
	// （跨 VM 的数组不引用相等，先序列化再比）
	assert.deepEqual(JSON.parse(JSON.stringify(lookupPiAiCatalogEntry(index, "typesafe", "jev-latest")?.input)), ["text", "image"]);
	assert.deepEqual(JSON.parse(JSON.stringify(lookupPiAiCatalogEntry(index, "cloudflare-workers-ai", "@cf/cloudflare/clef")?.input)), ["text", "image"]);
});

test("真实生成 catalog：1.4.0 下线的模型不再出现在目录里", () => {
	const index = getPiAiCatalogIndex();
	// openai-codex 的 gpt-5.5 / gpt-5.3-codex-spark 对 ChatGPT 账号必然失败，1.4.0 已移除。
	// 目录留着它们会让设置页提供根本跑不通的选项。
	// 直接查索引而不是 lookup（后者有跨 provider 的中转站兜底，会命中 openai/azure 的同名模型）。
	const codexIds = new Set((index.byProviderId.get("openai-codex") ?? new Map()).keys());
	assert.equal(codexIds.has("gpt-5.5"), false);
	assert.equal(codexIds.has("gpt-5.3-codex-spark"), false);
	// 同名模型在其它 provider 下仍在：这是官方目录的事实，不是我们要隐藏的东西。
	assert.ok(index.byProviderId.get("openai")?.has("gpt-5.5"));
});

test("readBuiltinPiAiCatalogVersion：仓库内置 manifest 返回 pi-ai 包版本", () => {
	const version = readBuiltinPiAiCatalogVersion();
	assert.match(version ?? "", /^\d+\.\d+\.\d+/, "应从仓库 resources 读到 pi-ai 包版本");
});

test("真实生成 catalog：逐模型 compat 只保留布尔键（Claude 新一代模型的自适应思考）", () => {
	const index = getPiAiCatalogIndex();
	// 中转 provider 用 claude-haiku-5-5 这类新模型时，配置页靠这两个键提示用户开自适应思考 / 关温度。
	const haiku = lookupPiAiCatalogEntry(index, "anthropic", "claude-haiku-5-5");
	assert.equal(haiku?.compat?.forceAdaptiveThinking, true);
	assert.equal(haiku?.compat?.supportsTemperature, false);
	// 字符串枚举与对象（allowedFallbackModels）不进 ModelSpec：面板表达不了，也不该被建议写入。
	assert.equal(haiku?.compat?.allowedFallbackModels, undefined);
	const fable = lookupPiAiCatalogEntry(index, "anthropic", "claude-fable-5");
	assert.equal(fable?.compat?.forceAdaptiveThinking, true);
	assert.equal(fable?.compat?.allowedFallbackModels, undefined, "allowedFallbackModels 是数组，必须被丢弃");
});

/**
 * 1.7.0 目录变化（pi-ai 1.6.1 → 1.7.0）：锁的是「PiDeck 会读到的那部分事实」，
 * 即模型 id、默认模型切换、思考档位映射与透传字段。上游重新增删模型时这些断言会一起响。
 */
test("真实生成 catalog：1.7.0 的上下架模型、默认切换与思考档位已随目录同步", () => {
	const index = getPiAiCatalogIndex();
	// ant-ling：Ring-2.6-1T 退役，默认改成 Ling-3.1-flash；compat 的 thinkingFormat 已改 deepseek
	// （pi 仍把 "ant-ling" 当 deprecated 别名）。PiDeck 只透传、不解释该字符串，所以这里看 artifact 原值；
	// 主进程条目仍按设计丢弃非布尔 compat。
	const rawEntries = JSON.parse(readFileSync(join("resources", "pi-ai-catalog.json"), "utf8")).entries;
	const rawLing = rawEntries.find((entry) => entry.provider === "ant-ling" && entry.id === "Ling-3.1-flash");
	assert.ok(rawLing, "1.7.0 应包含 Ling-3.1-flash");
	assert.equal(rawLing.compat?.thinkingFormat, "deepseek");
	// 主进程条目按设计丢弃非布尔 compat（面板表达不了字符串枚举）
	assert.equal(index.byProviderId.get("ant-ling")?.get("Ling-3.1-flash")?.compat?.thinkingFormat, undefined, "字符串枚举 compat 不进主进程条目");
	// 下架判断必须查具体 provider：lookup 有跨 provider 的尾段兜底，会把同名他家中转条目兜回来
	assert.equal(index.byProviderId.get("ant-ling")?.has("Ring-2.6-1T"), false, "Ring-2.6-1T 已退役");
	// Cloudflare Workers AI / AI Gateway：默认模型换成 @cf/zai-org/glm-5.3，Kimi K2.6/K2.7 Code 下线
	assert.ok(lookupPiAiCatalogEntry(index, "cloudflare-workers-ai", "@cf/zai-org/glm-5.3"), "新默认模型应在目录里");
	assert.equal(index.byProviderId.get("cloudflare-workers-ai")?.has("@cf/moonshotai/kimi-k2.7-code"), false);
	// Qwen Token Plan Individual：qwen4-max-preview 退役，换成 qwen4-max
	assert.ok(lookupPiAiCatalogEntry(index, "qwen-token-plan-individual", "qwen4-max"), "qwen4-max 应上线");
	assert.equal(index.byProviderId.get("qwen-token-plan-individual")?.has("qwen4-max-preview"), false);
	// Bedrock 的 Kimi K3.1 / GLM 5.3 在 1.7.0 补上思考档位（此前选档无效）；PiDeck 直接读 thinkingLevelMap
	const bedrockGlm = lookupPiAiCatalogEntry(index, "amazon-bedrock", "global.zai.glm-5.3");
	assert.equal(bedrockGlm?.thinkingLevelMap?.high, "high");
	assert.equal(bedrockGlm?.thinkingLevelMap?.off, null, "off 映射为 null = 不提供该档");
	// 官方字段全量透传：1.7.0 新增的 promptCache 是 pi 自己的缓存 TTL（PiDeck 不消费），必须原样随目录存在
	assert.ok(rawEntries.find((entry) => entry.provider === "github-copilot" && entry.id === "claude-sonnet-5")?.promptCache, "promptCache 应随目录透传");
});

/**
 * 1.8.0 目录变化（pi-ai 1.7.0 → 1.8.0）：条目 1858 → 1845（chat 1701→1666 /
 * classifier 83→104 / image 74→75），新增 72 / 移除 85，`baseUrl` 与 host 集合零变化。
 * 锁的是「PiDeck 会读到的那部分事实」：谁上下架、生图协议改名、分类模型扩面、布尔 compat 透传。
 */
test("真实生成 catalog：1.8.0 的上下架模型、生图协议改名与分类模型扩面已随目录同步", () => {
	const index = getPiAiCatalogIndex();
	const rawEntries = JSON.parse(readFileSync(join("resources", "pi-ai-catalog.json"), "utf8")).entries;

	// 生图协议改名（pi 1.8.0 Breaking）：openrouter 的 chat-completions 生图模型改用
	// `openrouter-chat-images`；`openrouter-images` 从此只指 OpenRouter 的 `POST /images`
	// 专属生图模型（flux / seedream / recraft 这类，1.8.0 新上线）。
	// PiDeck 不消费 image 条目，但两个协议名都不能进聊天下拉（见 modelUserAgentOverride 测试）。
	const autoImage = rawEntries.find((entry) => entry.provider === "openrouter" && entry.id === "openrouter/auto" && entry.type === "image");
	assert.equal(autoImage?.api, "openrouter-chat-images", "1.8.0 起 chat-completions 生图协议改名");
	const postImages = rawEntries.filter((entry) => entry.api === "openrouter-images");
	assert.ok(postImages.length > 0, "1.8.0 新上线 `POST /images` 专属生图模型");
	assert.equal(
		postImages.some((entry) => entry.type !== "image"),
		false,
		"`openrouter-images` 只服务专属生图模型，不能被聊天/分类条目借用",
	);

	// classifier 扩面（83 → 104）：Baseten 决策模型、OpenCode Go/Zen 的 jev-1.14、
	// Radius 决策模型。PiDeck 只按 type 区分身份，不把分类模型伪装成聊天模型。
	const classifiers = index.entries.filter((entry) => entry.type === "classifier");
	assert.ok(classifiers.length > 100, `分类模型条目异常：${classifiers.length}`);
	assert.ok(
		classifiers.some((entry) => entry.provider === "baseten"),
		"应包含 Baseten 决策模型",
	);
	assert.equal(lookupPiAiCatalogEntry(index, "opencode-go", "jev-1.14")?.type, "classifier");
	// jev-1.13 起可收图（input 含 image 才允许 models.classify() 收图）
	assert.deepEqual(JSON.parse(JSON.stringify(lookupPiAiCatalogEntry(index, "opencode", "jev-1.13")?.input)), ["text", "image"]);

	// 下架：anthropic 的 claude-sonnet-4-5（含带日期版本）与 google-vertex 的 gemini-2.5 系列
	// 已移出官方目录 —— 设置页不该再推荐它们。查具体 provider，避免 lookup 的跨 provider 兜底。
	assert.equal(index.byProviderId.get("anthropic")?.has("claude-sonnet-4-5"), false, "claude-sonnet-4-5 已下线");
	assert.equal(index.byProviderId.get("google-vertex")?.has("gemini-2.5-flash"), false, "vertex gemini-2.5-flash 已下线");
	// opencode 默认模型换血：kimi-k2.7-code 移除、kimi-k3.1-pro 接任（PiDeck 不硬编码默认模型，只锁目录事实）
	assert.equal(index.byProviderId.get("opencode")?.has("kimi-k2.7-code"), false);
	assert.ok(lookupPiAiCatalogEntry(index, "opencode", "kimi-k3.1-pro"), "kimi-k3.1-pro 应在目录里");

	// Radius 新增聊天模型与布尔 compat 变更都随目录透传：groq 的 gpt-oss 系列
	// supportsStrictMode 由 true 收窄为 false（面板管理的 7 个布尔键之一）
	assert.ok(lookupPiAiCatalogEntry(index, "radius", "glm-5.4"), "radius glm-5.4 应上线");
	assert.equal(lookupPiAiCatalogEntry(index, "groq", "openai/gpt-oss-120b")?.compat?.supportsStrictMode, false);
	// cloudflare-workers-ai 的 clef 分类模型输入能力不变（1.4.0 起锁定的行为在 1.8.0 仍成立）
	assert.deepEqual(JSON.parse(JSON.stringify(lookupPiAiCatalogEntry(index, "cloudflare-workers-ai", "@cf/cloudflare/clef")?.input)), ["text", "image"]);
});

/**
 * 1.9.1 目录变化（pi-ai 1.8.0 → 1.9.1）：条目 1845 → 1896（chat 1666→1703 /
 * classifier 104 不变 / image 75→89），新增 91 / 移除 40，`baseUrl` 与 host 集合零变化。
 * 锁的是「PiDeck 会读到的那部分事实」：新 provider 与新协议、谁上下架、订阅模型零价格。
 */
test("真实生成 catalog：1.9.0/1.9.1 的新 provider、新协议与上下架已随目录同步", () => {
	const index = getPiAiCatalogIndex();
	const rawEntries = JSON.parse(readFileSync(join("resources", "pi-ai-catalog.json"), "utf8")).entries;

	// 新 provider `google-ai-ultra`（1.9.0 Google AI Ultra 订阅）：全部 chat 模型走 1.9.0
	// 新增协议 `google-interactions`，baseUrl 带 /v1beta，订阅额度内成本记 0。
	// 1.11.0 追加 gemini-helium（并成为该订阅默认模型）。认证面见 AuthTab 预设测试（只有 OAuth，没有 API key 环境变量）。
	const ultra = rawEntries.filter((entry) => entry.provider === "google-ai-ultra");
	assert.deepEqual(ultra.map((entry) => entry.id).sort(), ["gemini-3.5-flash-lite", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-4-neon", "gemini-helium"]);
	for (const entry of ultra) {
		assert.equal(entry.api, "google-interactions", `${entry.id} 应走 google-interactions`);
		assert.equal(entry.baseUrl, "https://generativelanguage.googleapis.com/v1beta");
		assert.equal(entry.cost?.input, 0, "订阅额度内模型成本为 0");
	}
	// 新协议只服务这个 provider：混进其它 provider 时 baseUrl 策略与 UA 覆盖都会失准
	// （sessionBaseUrlVersionPolicy 把 google-interactions 归入 google 策略，见 baseUrlPath 测试）。
	const googleInteractions = rawEntries.filter((entry) => entry.api === "google-interactions");
	assert.equal(
		googleInteractions.every((entry) => entry.provider === "google-ai-ultra"),
		true,
		"google-interactions 目前只服务 google-ai-ultra",
	);

	// radius 虚拟模型 `balanced` 退役（1.9.1 CHANGELOG）；同时新增 4 条生图 + 1 条 pi-messages 聊天。
	// 查具体 provider，避免 lookup 的跨 provider 尾段兜底。
	assert.equal(index.byProviderId.get("radius")?.has("balanced"), false, "radius balanced 已退役");
	assert.ok(lookupPiAiCatalogEntry(index, "radius", "gemini-4-carbon"), "radius gemini-4-carbon 应上线");
	assert.ok(
		rawEntries.find((entry) => entry.provider === "radius" && entry.id === "flux-3-1-image" && entry.type === "image"),
		"radius 新增生图模型应随目录透传",
	);

	// opencode / github-copilot 的上下架：claude-sonnet-4-5 在 opencode 也下线（anthropic 侧 1.8.0 已下线），
	// github-copilot 的 plan 模型收窄 5 条（fable-5 / gemini-3.8-flash / kimi-k3 等）。
	assert.equal(index.byProviderId.get("opencode")?.has("claude-sonnet-4-5"), false);
	assert.equal(index.byProviderId.get("github-copilot")?.has("kimi-k3"), false);
	assert.ok(lookupPiAiCatalogEntry(index, "opencode", "deepseek-v4.1-flash-ultra-fast"), "opencode 新上线快档模型");

	// 分类模型条数（当前目录 1.12.0 仍为 122）：PiDeck 只按 type 区分身份，不把分类模型伪装成聊天模型。
	assert.equal(index.entries.filter((entry) => entry.type === "classifier").length, 122);
});

/**
 * 1.10.0 目录变化（pi-ai 1.9.1 → 1.10.0）：条目 1896 → 1885（chat 1703→1693 /
 * classifier 104 不变 / image 89→88），新增 10 / 移除 21 / 字段变更 75，
 * **`baseUrl` 与 `api` 零变化、新增/下线 host 各 0**。
 * 锁的是「PiDeck 会读到的那部分事实」：新模型的能力字段、思考档位收敛、非布尔 compat 的丢弃口径。
 */
test("真实生成 catalog：1.10.0 的 GPT-6.3 Astra 与思考档位收敛已随目录同步", () => {
	const index = getPiAiCatalogIndex();
	const rawEntries = JSON.parse(readFileSync(join("resources", "pi-ai-catalog.json"), "utf8")).entries;

	// GPT-6.3 Astra（1.10.0 新模型）：6 个 provider 各一条，全是 chat；
	// 只 rejection `none`/`minimal`，故 thinkingLevelMap.off 为 null（= 不提供该档，思考不能关）。
	// 查具体 provider，避免 lookup 的跨 provider 尾段兜底。
	const astraProviders = ["openai", "openai-codex", "azure", "opencode", "openrouter", "vercel-ai-gateway"];
	// vercel-ai-gateway 那条走 anthropic-messages 网关，档位只声明 xhigh（上游目录如此），
	// 其余五个都显式给了完整 7 档映射。
	const astraNoOff = astraProviders.filter((provider) => provider !== "vercel-ai-gateway");
	for (const provider of astraProviders) {
		const id = provider === "openrouter" || provider === "vercel-ai-gateway" ? "openai/gpt-6.3-astra" : "gpt-6.3-astra";
		const entry = rawEntries.find((item) => item.provider === provider && item.id === id && (item.type ?? "chat") === "chat");
		assert.ok(entry, `${provider} 应带 gpt-6.3-astra`);
		assert.equal(entry.reasoning, true);
		if (astraNoOff.includes(provider)) assert.equal(entry.thinkingLevelMap?.off, null, `${provider} 的 gpt-6.3-astra 不提供 off 档`);
	}
	// openai 的 Astra 走 openai-responses、272K 上下文 / 128K 输出；azure 的 baseUrl 留空（部署名自填）。
	const astra = lookupPiAiCatalogEntry(index, "openai", "gpt-6.3-astra");
	assert.equal(astra?.api, "openai-responses");
	assert.equal(astra?.baseUrl, "https://api.openai.com/v1");
	assert.equal(astra?.contextWindow, 272000);
	assert.equal(astra?.maxTokens, 128000);
	assert.equal(lookupPiAiCatalogEntry(index, "openai-codex", "gpt-6.3-astra")?.api, "openai-codex-responses");
	assert.equal(lookupPiAiCatalogEntry(index, "azure", "gpt-6.3-astra")?.baseUrl, undefined, "azure 的 baseUrl 为空串，运行期条目按缺省丢弃（部署名自填）");
	assert.equal(rawEntries.find((item) => item.provider === "azure" && item.id === "gpt-6.3-astra")?.baseUrl, "", "artifact 原文保留空 baseUrl");

	// Qwen Token Plan 的 thinking toggle 模型（1.10.0 修「off 被当成 low」）：四个 provider 的
	// deepseek-v4.1-flash / deepseek-v4-pro 等整条删掉 off 键（不是映射成 null），
	// 于是 PiDeck 的档位选择器不再给出 off，也不会把它转成 low。
	for (const provider of ["qwen-token-plan", "qwen-token-plan-cn", "qwen-token-plan-individual", "qwen-token-plan-individual-cn"]) {
		const entry = index.byProviderId.get(provider)?.get("deepseek-v4.1-flash");
		assert.ok(entry, `${provider} 应有 deepseek-v4.1-flash`);
		assert.equal(entry.thinkingLevelMap?.off, undefined, `${provider} 的 off 键已整条移除`);
		assert.equal(entry.thinkingLevelMap?.low, "low", "low 档仍映射为 low");
		assert.equal(entry.compat?.supportsReasoningEffort, true, "思考开关仍走 reasoning_effort");
	}
	// 只 toggle 的 qwen3.6/qwen3.7 新增 thinking_budget 预算字段（string）：PiDeck 的 compat
	// 只收布尔键，artfact 原文保留、运行期条目丢弃 —— 这是 1.9.1 起既有口径，此处锁住不回退。
	const tokenPlanQwen = index.byProviderId.get("qwen-token-plan")?.get("qwen3.6-flash");
	assert.equal(tokenPlanQwen?.compat?.supportsReasoningEffort, false, "只 toggle 的模型不发 reasoning_effort");
	assert.equal(tokenPlanQwen?.compat?.thinkingTokenBudgetField, undefined, "非布尔 compat 键不进运行期条目");
	assert.ok(rawEntries.find((entry) => entry.provider === "qwen-token-plan" && entry.id === "qwen3.6-flash")?.compat?.thinkingTokenBudgetField === "thinking_budget", "artifact 原文仍保留上游 compat");
	assert.deepEqual(
		{ low: index.byProviderId.get("qwen-token-plan")?.get("qwen3.8-max")?.thinkingLevelMap?.low, medium: index.byProviderId.get("qwen-token-plan")?.get("qwen3.8-max")?.thinkingLevelMap?.medium, high: index.byProviderId.get("qwen-token-plan")?.get("qwen3.8-max")?.thinkingLevelMap?.high },
		{ low: "low", medium: "medium", high: null },
		"qwen3.8-max 仍是 low/medium/xhigh（high 不提供）",
	);

	// 下架：OpenRouter / Vercel AI Gateway 的老 OpenAI 模型（gpt-5-pro、o3 系列及其 batch 变体）
	// 已从目录移出；openrouter 的 gpt-5-image 生图条目也一并下线（image 89 → 88）。
	assert.equal(index.byProviderId.get("openrouter")?.has("openai/gpt-5-pro"), false, "openrouter gpt-5-pro 已下线");
	assert.equal(index.byProviderId.get("openrouter")?.has("openai/o3"), false, "openrouter o3 已下线");
	assert.equal(index.byProviderId.get("vercel-ai-gateway")?.has("openai/o3"), false, "vercel o3 已下线");
	assert.equal(index.entries.filter((entry) => entry.type === "image").length, 92, "当前目录生图条目（1.12.0 已从 90 增到 92）");

	// 分类模型条数（当前目录 1.12.0 仍为 122）：PiDeck 只按 type 区分身份，不把分类模型伪装成聊天模型。
	assert.equal(index.entries.filter((entry) => entry.type === "classifier").length, 122);
});

/**
 * 1.11.0 目录变化（pi-ai 1.10.0 → 1.11.0）：条目 1885 → 1964（chat 1693→1752 /
 * classifier 104→122 / image 88→90），新增 142 / 移除 63 / 字段变更 179，
 * **`baseUrl` 与 `api` 零变化、新增/下线 host 各 0、聊天协议集合不变**。
 * 锁的是「PiDeck 会读到的那部分事实」：新模型能力/档位、上下架、分类与生图扩面。
 * 1.12.0：1981 条（聊天 1767、分类 122、生图 92）。以供应商、类型和 ID 对齐后，新增 40、移除 23、修改 79。
 */
test("真实生成 catalog：1.11.0 至 1.12.0 的新模型、上下架与分类/生图扩面已随目录同步", () => {
	const index = getPiAiCatalogIndex();
	const rawEntries = JSON.parse(readFileSync(join("resources", "pi-ai-catalog.json"), "utf8")).entries;

	// 条目总数与类型分布（1.12.0：1964 → 1981）
	assert.equal(rawEntries.length, 1981);
	assert.equal(rawEntries.filter((entry) => (entry.type ?? "chat") === "chat").length, 1767);
	assert.equal(rawEntries.filter((entry) => entry.type === "classifier").length, 122);
	assert.equal(rawEntries.filter((entry) => entry.type === "image").length, 92);

	// anthropic 新增 Claude Opus 5.6 / Sonnet 5.6：1M 上下文 / 128K 输出，effort 档位 low..max（off/minimal 不提供）。
	for (const id of ["claude-opus-5-6", "claude-sonnet-5-6"]) {
		const entry = rawEntries.find((item) => item.provider === "anthropic" && item.id === id);
		assert.ok(entry, `anthropic 应带 ${id}`);
		assert.equal(entry.api, "anthropic-messages");
		assert.equal(entry.contextWindow, 1000000);
		assert.equal(entry.maxTokens, 128000);
		assert.equal(entry.reasoning, true);
		assert.equal(entry.thinkingLevelMap?.off, null);
		assert.equal(entry.thinkingLevelMap?.minimal, null);
		assert.equal(entry.thinkingLevelMap?.low, "low");
		assert.equal(entry.thinkingLevelMap?.max, "max");
	}

	// Gemini Helium 上线（google / google-ai-ultra / github-copilot / opencode / openrouter / radius / vercel-ai-gateway）；
	// google-ai-ultra 仍走 google-interactions，订阅额度内零价格，5 条 chat 模型（新增 helium，保留 hydrogen）。
	const ultra = rawEntries.filter((entry) => entry.provider === "google-ai-ultra");
	assert.equal(ultra.length, 5);
	const ultraHelium = ultra.find((entry) => entry.id === "gemini-helium");
	assert.equal(ultraHelium?.api, "google-interactions");
	assert.equal(ultraHelium?.baseUrl, "https://generativelanguage.googleapis.com/v1beta");
	assert.equal(ultraHelium?.cost?.input, 0);
	assert.equal(lookupPiAiCatalogEntry(index, "google", "gemini-helium")?.api, "google-generative-ai");

	// 分类/生图扩面：Clef 2（cloudflare-workers-ai，最多 32 张图，compat.imageInput=images）；
	// OpenRouter 新增 classifier 与 2 条 image 条目（muse-image-2 / remove-background）。
	const clef2 = rawEntries.find((entry) => entry.provider === "cloudflare-workers-ai" && entry.id === "@cf/cloudflare/clef-2");
	assert.equal(clef2?.type, "classifier");
	assert.equal(clef2?.api, "cloudflare-workers-ai-system-one");
	assert.deepEqual(clef2?.inputLimits?.images, { maxPerRequest: 32 });
	assert.equal(clef2?.compat?.imageInput, "images");
	const openrouterImages = rawEntries.filter((entry) => entry.provider === "openrouter" && entry.type === "image");
	assert.equal(openrouterImages.length, 81);
	assert.equal(openrouterImages.find((entry) => entry.id === "google/gemini-nano-banana-3:batch")?.api, "openrouter-chat-images");
	assert.equal(openrouterImages.find((entry) => entry.id === "sourceful/riverflow-v2.7-pro")?.api, "openrouter-images");
	assert.ok(
		openrouterImages.some((entry) => entry.id === "meta/muse-image-2" && typeof entry.cost?.imageOutput === "number" && entry.cost.imageOutput > 0),
		"新 image 条目保留 imageOutput 费率",
	);

	// 下架：openai / azure 的 gpt-5 与 o3 系列移出目录；openrouter 的 glm-4.5 等同步下架。
	assert.equal(
		rawEntries.some((entry) => entry.provider === "openai" && entry.id === "gpt-5"),
		false,
	);
	assert.equal(
		rawEntries.some((entry) => entry.provider === "openai" && entry.id === "o3"),
		false,
	);
	assert.equal(
		rawEntries.some((entry) => entry.provider === "azure" && entry.id === "gpt-5"),
		false,
	);
	assert.equal(index.byProviderId.get("openrouter")?.has("z-ai/glm-4.5"), false);

	// 思考档位修复：google/gemini-flash-latest 不再提供 minimal；openrouter 的 ~google/gemini-flash-latest 补回 minimal；
	// radius/mistral-large-4 的 off 由 "none" 改为 null（不再把 off 发成 none）。
	assert.equal(index.byProviderId.get("google")?.get("gemini-flash-latest")?.thinkingLevelMap?.minimal, null);
	assert.equal(index.byProviderId.get("openrouter")?.get("~google/gemini-flash-latest")?.thinkingLevelMap?.minimal, "minimal");
	assert.equal(index.byProviderId.get("radius")?.get("mistral-large-4")?.thinkingLevelMap?.off, null);

	// 协议集合零变化：仍只有 11 个聊天协议 + 7 个非聊天协议（无新增 api），
	// PROVIDER_API_OPTIONS / baseUrlPath 策略 / NO_MODEL_LIST_APIS / 端点与探针白名单无需改动。
	const apis = [...new Set(rawEntries.map((entry) => entry.api))].sort();
	assert.deepEqual(apis, [
		"anthropic-messages",
		"azure-openai-responses",
		"bedrock-converse-stream",
		"cloudflare-workers-ai-system-one",
		"google-generative-ai",
		"google-interactions",
		"google-vertex",
		"mistral-conversations",
		"openai-codex-responses",
		"openai-completions",
		"openai-decisions",
		"openai-responses",
		"openrouter-chat-images",
		"openrouter-images",
		"pi-decision",
		"pi-image",
		"pi-messages",
		"typesafe-system-one",
	]);
});

/**
 * 1.12.0 目录变化（pi-ai 1.11.0 → 1.12.0）：条目 1964 → 1981（chat 1752→1767 /
 * classifier 122 不变 / image 90→92），新增 40 / 移除 23 / 字段变更 79
 * （cost 61 / maxTokens 17 / contextWindow 15 / name 2 / input 1 / inputLimits 1 / discount 2），
 * **`baseUrl` 与 `api` 零变化、新增/下线 host 各 0、协议集合不变**。
 * 锁的是「PiDeck 会读到的那部分事实」：新模型能力/档位、上下架、radius 新字段。
 */
test("真实生成 catalog：1.12.0 的新模型、上下架与 radius 折扣字段已随目录同步", () => {
	const index = getPiAiCatalogIndex();
	const rawEntries = JSON.parse(readFileSync(join("resources", "pi-ai-catalog.json"), "utf8")).entries;

	// 条目总数与类型分布
	assert.equal(rawEntries.length, 1981);
	assert.equal(rawEntries.filter((entry) => (entry.type ?? "chat") === "chat").length, 1767);
	assert.equal(rawEntries.filter((entry) => entry.type === "classifier").length, 122);
	assert.equal(rawEntries.filter((entry) => entry.type === "image").length, 92);

	// 新增 Claude Opus 5.6 / Sonnet 5.6 的渠道铺开：radius（pi-messages）与 github-copilot。
	const radiusOpus = index.byProviderId.get("radius")?.get("claude-opus-5-6");
	assert.equal(radiusOpus?.api, "pi-messages");
	assert.equal(radiusOpus?.contextWindow, 1000000);
	assert.equal(radiusOpus?.maxTokens, 128000);
	assert.equal(radiusOpus?.thinkingLevelMap?.off, null, "off 不提供，不发 none");
	assert.equal(radiusOpus?.thinkingLevelMap?.max, "max");
	assert.equal(index.byProviderId.get("github-copilot")?.has("claude-opus-5.6"), true);

	// 新模型：kimi-coding 的 k3.2-flash（1M 上下文 / 1M 输出，off 不提供）、
	// qwen-token-plan(-cn) 的 qwen4-35b-a3b、opencode/opencode-go 的 subq-savant-1.4/1.5、
	// fireworks 的 glm-5p4、huggingface 的 Motif-3 / GLM-5.4。
	const kimiK32 = index.byProviderId.get("kimi-coding")?.get("k3.2-flash");
	assert.equal(kimiK32?.contextWindow, 1048576);
	assert.equal(kimiK32?.maxTokens, 1048576);
	assert.equal(kimiK32?.thinkingLevelMap?.off, null);
	assert.equal(index.byProviderId.get("qwen-token-plan")?.has("qwen4-35b-a3b"), true);
	assert.equal(index.byProviderId.get("qwen-token-plan-cn")?.has("qwen4-35b-a3b"), true);
	assert.equal(index.byProviderId.get("opencode")?.has("subq-savant-1.4"), true);
	assert.equal(index.byProviderId.get("opencode-go")?.has("subq-savant-1.5"), true);

	// 分类/生图扩面：openrouter 新增 1 条 classifier（subquadratic/subq-snap-1.3，typesafe-system-one）
	// 与 2 条 image（gemini-nano-banana-3:batch / riverflow-v2.7-pro）；openrouter image 79 → 81。
	const subqSnap = index.byProviderId.get("openrouter")?.get("subquadratic/subq-snap-1.3");
	assert.equal(subqSnap?.type, "classifier");
	assert.equal(subqSnap?.api, "typesafe-system-one");
	assert.equal(subqSnap?.contextWindow, 393216);
	const openrouterImages = rawEntries.filter((entry) => entry.provider === "openrouter" && entry.type === "image");
	assert.equal(openrouterImages.length, 81);
	assert.ok(openrouterImages.some((entry) => entry.id === "google/gemini-nano-banana-3:batch"));
	assert.ok(openrouterImages.some((entry) => entry.id === "sourceful/riverflow-v2.7-pro"));

	// 下架：amazon-bedrock 下掉 12 条（含 Claude Haiku 4.5 / Opus 4.5 / Sonnet 4.5、Nova 2 Lite、
	// Llama 4 Maverick/Scout、Pixtral Large、Palmyra x4/x5），保留 4.6/5.6 代；
	// openrouter 下掉 inclusionai/ling-3.0-flash、nvidia/nemotron-3-nano-30b-a3b 与旧 classifier tev1-4b-experimental。
	assert.equal(
		rawEntries.some((entry) => entry.provider === "amazon-bedrock" && entry.id === "anthropic.claude-haiku-4-5-20251001-v1:0"),
		false,
	);
	assert.equal(
		rawEntries.some((entry) => entry.provider === "amazon-bedrock" && entry.id === "anthropic.claude-sonnet-4-5-20250929-v1:0"),
		false,
	);
	assert.equal(index.byProviderId.get("openrouter")?.has("inclusionai/ling-3.0-flash"), false);
	assert.equal(index.byProviderId.get("openrouter")?.has("togethercomputer/tev1-4b-experimental"), false);

	// radius 的限时折扣字段 `discount`（percent / endsAt / listCost）：artifact 原文保留，
	// PiDeck 运行期条目只收白名单字段（不消费折扣），不得把 cost 替换成 listCost。
	const discounted = rawEntries.find((entry) => entry.provider === "radius" && entry.id === "mistral-5-flash");
	assert.equal(discounted?.discount?.percent, 50);
	assert.equal(discounted?.discount?.endsAt, "2027-01-01T00:00:00Z");
	assert.deepEqual(discounted?.discount?.listCost, { input: 0.21, output: 0.6, cacheRead: 0.025, cacheWrite: 0 });
	assert.equal(discounted?.cost?.input, 0.105, "cost 仍是折后现价");
	assert.equal(index.byProviderId.get("radius")?.get("mistral-5-flash")?.discount, undefined, "运行期条目不收 discount");

	// 协议集合零变化：仍只有 11 个聊天协议 + 7 个非聊天协议（无新增 api），
	// PROVIDER_API_OPTIONS / baseUrlPath 策略 / NO_MODEL_LIST_APIS / 端点与探针白名单无需改动。
	const apis = [...new Set(rawEntries.map((entry) => entry.api))].sort();
	assert.deepEqual(apis, [
		"anthropic-messages",
		"azure-openai-responses",
		"bedrock-converse-stream",
		"cloudflare-workers-ai-system-one",
		"google-generative-ai",
		"google-interactions",
		"google-vertex",
		"mistral-conversations",
		"openai-codex-responses",
		"openai-completions",
		"openai-decisions",
		"openai-responses",
		"openrouter-chat-images",
		"openrouter-images",
		"pi-decision",
		"pi-image",
		"pi-messages",
		"typesafe-system-one",
	]);
});
