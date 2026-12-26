import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 模型厂商识别与图标表契约：
 * 规则照搬 dsh-claude-style 的 brands.models（41 个厂牌）——只按模型 id / 显示名匹配，
 * 不读 provider 路由；图标表与品牌清单、规则表三方一一对应，缺一个就红。
 */
const brand = loadTsCommonJs("src/renderer/src/components/common/modelVendor/modelVendorBrand.ts");
const marks = loadTsCommonJs("src/renderer/src/components/common/modelVendor/modelVendorMarks.ts");
const { ModelVendorMark } = loadTsCommonJs("src/renderer/src/components/common/modelVendor/ModelVendorMark.tsx", {
	stubs: {
		"@/lib/utils": { cn: (...parts) => parts.flat().filter(Boolean).join(" ") },
	},
});

const samples = [
	["sensenova", "sensenova-lite"],
	["scnet", "scnet-chat"],
	["deepseek", "deepseek-r1"],
	["claude", "claude-sonnet-4"],
	["openai", "gpt-5"],
	["nanobanana", "nano-banana"],
	["gemma", "gemma-3"],
	["gemini", "gemini-2.5-pro"],
	["zai", "glm-4.6"],
	["kimi", "kimi-k2"],
	["qwen", "qwen3-max"],
	["stepfun", "step-2"],
	["minimax", "minimax-m2"],
	["meta", "llama-4-scout"],
	["celestoai", "celeris-1"],
	["inception", "mercury-coder"],
	["grok", "grok-4"],
	["bytedance", "doubao-seed-1.6"],
	["baidu", "ernie-5"],
	["tencent", "hunyuan-t1"],
	["mistral", "mistral-large"],
	["cohere", "command-a"],
	["microsoft", "phi-4"],
	["nova", "nova-pro"],
	["xiaomimimo", "mimo-v2"],
	["longcat", "longcat-flash"],
	["perplexity", "sonar-pro"],
	["reflection", "beam-7b"],
	["nvidia", "nemotron-ultra"],
	["ling", "ling-2.0"],
	["upstage", "solar-pro"],
	["liquid", "lfm2"],
	["ai21", "jamba-1.5"],
	["spark", "spark-x1"],
	["ibm", "granite-4"],
	["huawei", "pangu-2"],
	["sakana", "fugu-1"],
	["kwaikat", "kat-coder"],
	["thinkingmachines", "inkling-1"],
	["apodex", "apodex-1"],
	["motif", "motif-2"],
];

test("41 个厂牌逐一样例都能认出来，且规则表 / 品牌清单数量一致", () => {
	assert.equal(Array.from(brand.MODEL_VENDOR_BRANDS).length, 41);
	assert.equal(new Set(Array.from(brand.MODEL_VENDOR_BRANDS)).size, 41);
	assert.equal(Array.from(brand.MODEL_VENDOR_RULE_BRANDS).length, 41);
	assert.equal(new Set(Array.from(brand.MODEL_VENDOR_RULE_BRANDS)).size, 41);
	assert.equal(Array.from(brand.MODEL_VENDOR_RULE_BRANDS).slice().sort().join(","), Array.from(brand.MODEL_VENDOR_BRANDS).slice().sort().join(","), "规则表覆盖与品牌清单一一对应");
	assert.equal(samples.length, 41);
	assert.equal(new Set(samples.map(([id]) => id)).size, 41);
	for (const [expected, modelId] of samples) {
		assert.equal(brand.resolveModelVendorBrand(modelId), expected, `${modelId} 应识别为 ${expected}`);
	}
});

test("匹配顺序：先拿 id 试完所有规则，再拿显示名试；不透明网关别名靠显示名兜底", () => {
	// id 命中优先于显示名：显示名里的 Claude 不能盖过 id 里的 DeepSeek
	assert.equal(brand.resolveModelVendorBrand("deepseek-chat", "Claude Sonnet"), "deepseek");
	// id 认不出时回退显示名（中转站常把 id 写成不透明别名）
	assert.equal(brand.resolveModelVendorBrand("gw-alias-01", "Qwen3 Max"), "qwen");
	assert.equal(brand.resolveModelVendorBrand("", "GLM-4.6"), "zai");
	assert.equal(brand.resolveModelVendorBrand(null, "Kimi K2"), "kimi");
});

test("大小写不敏感；认不出 / 空值返回 null；claude 蒸馏模型不抢标", () => {
	assert.equal(brand.resolveModelVendorBrand("GPT-5"), "openai");
	assert.equal(brand.resolveModelVendorBrand("Codex-mini"), "openai");
	assert.equal(brand.resolveModelVendorBrand("Gemma-3-27B"), "gemma");
	assert.equal(brand.resolveModelVendorBrand("acme-llm-9000", "Mystery Model"), null);
	assert.equal(brand.resolveModelVendorBrand(""), null);
	assert.equal(brand.resolveModelVendorBrand(undefined, undefined), null);
	assert.equal(brand.resolveModelVendorBrand(42, null), null);
	assert.equal(brand.resolveModelVendorBrand("claude-distill-7b"), null);
});

test("冲突时按规则表顺序先到先得（同候选内不是最长匹配）", () => {
	assert.equal(brand.resolveModelVendorBrand("deepseek-claude"), "deepseek");
	assert.equal(brand.resolveModelVendorBrand("gemma-3-gemini"), "gemma");
	assert.equal(brand.resolveModelVendorBrand("spark-codex"), "openai");
	assert.equal(brand.resolveModelVendorBrand("muse-spark"), "meta");
});

test("图标表：每个品牌都有彩色 SVG，除 tencent 外都有 mono 单色 SVG", () => {
	const table = marks.MODEL_VENDOR_MARKS;
	for (const id of brand.MODEL_VENDOR_BRANDS) {
		const mark = table[id];
		assert.ok(mark, `${id} 缺图标`);
		assert.ok(mark.color.startsWith("<svg") && mark.color.includes("viewBox="), `${id} 彩色标不是完整 SVG`);
		if (id === "tencent") {
			assert.equal(mark.mono, undefined, "tencent 源图标本身是纯彩色，无 mono 层");
		} else {
			assert.ok(typeof mark.mono === "string" && mark.mono.startsWith("<svg") && mark.mono.includes("viewBox="), `${id} 缺单色 SVG`);
			// mono 版用遮罩跟随文字色：内部不保留具体色值以外的填充色
			assert.ok(!mark.mono.includes("currentColor"), `${id} mono 不应残留 currentColor`);
		}
	}
});

test("ModelVendorMark：浅色彩色 img + 深色 mono 遮罩；tencent 仅彩色；认不出渲染 null", () => {
	const claude = renderToStaticMarkup(createElement(ModelVendorMark, { modelId: "claude-sonnet-4", className: "size-4" }));
	assert.equal(claude.match(/<img/g)?.length, 1);
	assert.ok(claude.includes("data:image/svg+xml"));
	assert.ok(claude.includes("dark:hidden"));
	assert.ok(claude.includes("hidden size-4 shrink-0 bg-current dark:block"));
	assert.ok(claude.includes("mask-image"));
	assert.ok(claude.includes("mask-size:contain"));
	const tencent = renderToStaticMarkup(createElement(ModelVendorMark, { modelId: "hunyuan-t1" }));
	assert.equal(tencent.match(/<img/g)?.length, 1);
	assert.ok(!tencent.includes("mask-image"));
	assert.ok(!tencent.includes("dark:block"));
	const unknown = renderToStaticMarkup(createElement(ModelVendorMark, { modelId: "acme-9000", modelName: "Mystery" }));
	assert.equal(unknown, "");
	// 显式 brand 优先于 modelId 解析
	const explicit = renderToStaticMarkup(createElement(ModelVendorMark, { brand: "openai" }));
	assert.equal(explicit, renderToStaticMarkup(createElement(ModelVendorMark, { modelId: "gpt-5" })));
});
