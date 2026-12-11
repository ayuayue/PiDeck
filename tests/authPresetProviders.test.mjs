import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/**
 * 认证页「新增认证」预设列表的契约。
 *
 * 为什么要有：预设是纯数据表，漏项/重复项都不会在运行时报错——漏了用户在网格里
 * 找不到 provider（只能手输名字），重复 value 会让 React key 撞车、点选行为混乱。
 * 这里锁定 0.86/0.86.1 新增的 provider（radius / meta）、1.9.0 的 google-ai-ultra 与全表 value 唯一。
 *
 * 扫描使用空白容忍正则：预设条目允许被格式化成多行（AGENTS.md 的格式化约束）。
 */
const authTab = readFileSync("src/renderer/src/config/AuthTab.tsx", "utf8");

function presetListSource() {
	const match = /const PRESET_PROVIDERS\s*=\s*\[([\s\S]*?)\n\];/.exec(authTab);
	assert.ok(match, "AuthTab 必须保留 PRESET_PROVIDERS 数据表");
	return match[1];
}

/** 取某个 value 的预设条目原文（条目内没有嵌套大括号）。 */
function presetBlock(value) {
	const match = new RegExp(`\\{[^{}]*value:\\s*"${value}"[^{}]*\\}`).exec(presetListSource());
	assert.ok(match, `预设列表缺少 ${value}`);
	return match[0];
}

test("预设列表覆盖 pi 0.86/0.86.1 新增 provider（radius / meta）", () => {
	const meta = presetBlock("meta");
	assert.match(meta, /env:\s*"META_API_KEY"/, "Meta 走 META_API_KEY（订阅也可用 pi 的 /login meta）");
	assert.match(meta, /url:\s*"https:\/\/pi\.dev\/docs\/latest\/providers#meta-muse-subscription"/, "Meta 需要指向 pi 文档的订阅章节");

	// Radius 只有 OAuth（在 pi 终端执行 /login radius）：env 列不写具体环境变量名，
	// 用 oauth 说明，文档链接必须指向 pi 的 Radius 章节。
	const radius = presetBlock("radius");
	assert.match(radius, /env:\s*"oauth"/, "Radius 没有 API key 环境变量，env 列标 oauth");
	assert.match(radius, /url:\s*"https:\/\/pi\.dev\/docs\/latest\/providers#radius"/, "Radius 需要指向 pi 文档的 Radius 章节");
});

/**
 * pi 1.9.0 新增 google-ai-ultra（Google AI Ultra 订阅）：同样只有 OAuth（/login google-ai-ultra），
 * 没有 API key 环境变量，因此按 radius 同形态（env 列标 oauth + 指向 pi 的订阅章节）。
 * 拼错 provider 名会让 oauth 凭据挂不回这个 provider（auth.json 以 provider 名为键）。
 */
test("预设列表覆盖 pi 1.9.0 新增 provider（google-ai-ultra）", () => {
	const ultra = presetBlock("google-ai-ultra");
	assert.match(ultra, /env:\s*"oauth"/, "Google AI Ultra 没有 API key 环境变量，env 列标 oauth");
	assert.match(ultra, /url:\s*"https:\/\/pi\.dev\/docs\/latest\/providers#google-ai-ultra-plan"/, "Google AI Ultra 需要指向 pi 文档的订阅章节");
});

/**
 * Azure 预设值必须是 provider 名 `azure`，不是协议名。
 *
 * 背景：pi 1.0.3 把内置 provider 键从 azure-openai-responses 改名为 azure（见
 * pi-ai dist/providers/azure.js 的 id: "azure"），而 azure-openai-responses 降为
 * 该 provider 下的 api 协议名。预设值用作 auth.json / models.json 的 provider 键，
 * 写错会让 pi 找不到 provider，凭据与模型都挂不上去。
 */
test("Azure 预设使用 provider 名 azure（而非协议名 azure-openai-responses）", () => {
	const azure = presetBlock("azure");
	assert.match(azure, /label:\s*"Azure OpenAI"/, "预设需要保留 Azure 的展示名");
	assert.match(azure, /env:\s*"AZURE_OPENAI_API_KEY"/, "Azure 仍走 AZURE_OPENAI_API_KEY");
	// 旧的协议名不得再作为 provider 值出现（它只在 API 类型下拉里合法）。
	assert.doesNotMatch(presetListSource(), /value:\s*"azure-openai-responses"/, "azure-openai-responses 是协议名，不能用作 provider 预设值");
});

test("预设列表 value 唯一（重复会让网格 key 撞车）", () => {
	const values = [...presetListSource().matchAll(/value:\s*"([^"]+)"/g)].map((match) => match[1]);
	assert.ok(values.length > 20, `预设数量异常：${values.length}`);
	assert.equal(new Set(values).size, values.length, `预设 value 重复：${values.filter((value, index) => values.indexOf(value) !== index).join(", ")}`);
});
