/**
 * 模型厂商识别：按「模型 id → 显示名」匹配厂商，命中后在模型行首画厂商图标。
 *
 * 规则表照搬 dsh-claude-style（MIT）的 `brands.models`，顺序即优先级。
 * 它刻意不读 provider 路由：中转站会把别家的模型挂在自己名下，按路由认厂商会认错，
 * 所以这里只读模型自身的 id 与显示名。
 *
 * 匹配语义与插件一致：先拿 id 试完所有规则，再拿显示名试（显示名为空或与 id 相同时不重复试），
 * 同一候选内按规则表顺序先到先得；全部不区分大小写。
 */

/** 已有图标的厂商 id（41 个），与 `modelVendorMarks.*.ts` 一一对应。 */
export const MODEL_VENDOR_BRANDS = [
	"ai21",
	"apodex",
	"baidu",
	"bytedance",
	"celestoai",
	"claude",
	"cohere",
	"deepseek",
	"gemini",
	"gemma",
	"grok",
	"huawei",
	"ibm",
	"inception",
	"kimi",
	"kwaikat",
	"liquid",
	"ling",
	"longcat",
	"meta",
	"microsoft",
	"minimax",
	"mistral",
	"motif",
	"nanobanana",
	"nova",
	"nvidia",
	"openai",
	"perplexity",
	"qwen",
	"reflection",
	"sakana",
	"scnet",
	"sensenova",
	"spark",
	"stepfun",
	"tencent",
	"thinkingmachines",
	"upstage",
	"xiaomimimo",
	"zai",
] as const;

export type ModelVendorBrand = (typeof MODEL_VENDOR_BRANDS)[number];

/**
 * 一个厂商的图标数据：完整 SVG 字符串。
 * `color` 是彩色版（浅色画布用）；`mono` 是单色版（深色画布用遮罩渲染，跟随文字色）。
 * 没有 `mono` 说明该厂商的图标本身就是纯彩色造型，两套画布共用彩色版。
 */
export interface ModelVendorMark {
	color: string;
	mono?: string;
}

const BRAND_RULES: readonly { brand: ModelVendorBrand; pattern: RegExp }[] = [
	{ brand: "sensenova", pattern: /sensenova/i },
	{ brand: "scnet", pattern: /(^|[^a-z0-9])scnet($|-)/i },
	{ brand: "deepseek", pattern: /deepseek/i },
	{ brand: "claude", pattern: /^(?!.*distill).*claude/i },
	{ brand: "openai", pattern: /gpt|(^|[^a-z0-9])o[1-9](-|$)|(^|[^a-z0-9])codex($|-)/i },
	{ brand: "nanobanana", pattern: /nano-?banana/i },
	{ brand: "gemma", pattern: /gemma/i },
	{ brand: "gemini", pattern: /gemini/i },
	{ brand: "zai", pattern: /glm/i },
	{ brand: "kimi", pattern: /(^|[^a-z0-9])kimi($|[^a-z]|k\d)|(^|[^a-z0-9])k3([._p-]?\d)?($|-)/i },
	{ brand: "qwen", pattern: /qwen|(^|[^a-z0-9])qwq($|[^a-z0-9])/i },
	{ brand: "stepfun", pattern: /step/i },
	{ brand: "minimax", pattern: /minimax|(^|[:/])m[23]($|[._-])/i },
	{ brand: "meta", pattern: /muse-(spark|ember|glimmer)|llama/i },
	{ brand: "celestoai", pattern: /celeris/i },
	{ brand: "inception", pattern: /mercury|inception/i },
	{ brand: "grok", pattern: /grok/i },
	{ brand: "bytedance", pattern: /doubao|seed|volc/i },
	{ brand: "baidu", pattern: /ernie/i },
	{ brand: "tencent", pattern: /hunyuan|(^|[^a-z0-9])hy(\d|-?mt)/i },
	{ brand: "mistral", pattern: /mistral|magistral|codestral|devstral|ministral|pixtral|voxtral|mixtral/i },
	{ brand: "cohere", pattern: /north|command-?[ar]|cohere/i },
	{ brand: "microsoft", pattern: /phi-?\d|(^|[^a-z0-9])mai-?code/i },
	{ brand: "nova", pattern: /(^|[^a-z0-9])nova(-|$)/i },
	{ brand: "xiaomimimo", pattern: /mimo/i },
	{ brand: "longcat", pattern: /longcat/i },
	{ brand: "perplexity", pattern: /sonar|perplexity/i },
	{ brand: "reflection", pattern: /(^|[^a-z0-9])beam($|[^a-z0-9])/i },
	{ brand: "nvidia", pattern: /nemotron/i },
	{ brand: "ling", pattern: /(^|[^a-z0-9])(ling[._-]?\d|bailing|ant-?ling)/i },
	{ brand: "upstage", pattern: /(^|[^a-z0-9])solar($|[^a-z0-9])/i },
	{ brand: "liquid", pattern: /(^|[^a-z0-9])lfm\d?($|[^a-z0-9])/i },
	{ brand: "ai21", pattern: /jamba|(^|[^a-z0-9])ai21($|[^a-z0-9])/i },
	{ brand: "spark", pattern: /^(?!.*(muse|codex)).*(^|[^a-z0-9])spark([._-]?x|\d|-(lite|pro|max|ultra|4|v\d)|$)/i },
	{ brand: "ibm", pattern: /granite/i },
	{ brand: "huawei", pattern: /openpangu|(^|[^a-z0-9])pangu($|[^a-z0-9])/i },
	{ brand: "sakana", pattern: /(^|[^a-z0-9])fugu($|[^a-z0-9])|sakana/i },
	{ brand: "kwaikat", pattern: /kat-?coder|kwaikat/i },
	{ brand: "thinkingmachines", pattern: /(^|[^a-z0-9])inkling($|[^a-z0-9])/i },
	{ brand: "apodex", pattern: /apodex/i },
	{ brand: "motif", pattern: /motif/i },
];

function textOf(value: unknown): string {
	return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/** 规则表覆盖的厂商集合（给测试与图标索引做一致性校验）。 */
export const MODEL_VENDOR_RULE_BRANDS: readonly ModelVendorBrand[] = BRAND_RULES.map((rule) => rule.brand);

/**
 * 解析一个模型行的厂商；认不出返回 null（调用方不画图标，而不是硬凑一个）。
 *
 * @param modelId 模型 id（供应商与宿主约定的那一个）
 * @param modelName 显示名（网关常把 id 写成不透明别名，真正的模型名在显示名里）
 */
export function resolveModelVendorBrand(modelId: unknown, modelName?: unknown): ModelVendorBrand | null {
	const id = textOf(modelId);
	const name = textOf(modelName);
	const candidates = name === "" || name === id ? [id] : [id, name];
	for (const candidate of candidates) {
		for (const rule of BRAND_RULES) {
			if (rule.pattern.test(candidate)) return rule.brand;
		}
	}
	return null;
}
