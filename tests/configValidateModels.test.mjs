/**
 * ConfigManager.validateModels 加固单测。
 *
 * 背景：用户反馈「改参数 + 改供应商名称后配置损坏，模型加载为空」。
 * 保存前在 main 侧做最终校验：provider 名（宽松安全校验，防路径穿越/控制字符）、
 * model id（拒绝控制字符/超长）、baseUrl（拒绝控制字符），阻断坏配置落盘。
 *
 * 注意：provider 名的严格白名单（字母开头、无空格特殊字符）仍只用于前端
 * 新增/重命名入口；main 侧用 isSafeProviderName 宽松校验，避免卡历史数据。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const syncRequire = createRequire(import.meta.url);
const MODULE_PATH = "src/main/config/ConfigManager.ts";

/** 记录最后一次写盘的 JSON 文本，用于断言「保存后的文件内容」。 */
let lastWrittenJson = null;

function compile() {
	const source = readFileSync(MODULE_PATH, "utf8");
	const output = ts.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
			esModuleInterop: true,
		},
		fileName: MODULE_PATH,
	}).outputText;
	const module = { exports: {} };
	const localRequire = (specifier) => {
		if (specifier.startsWith("node:")) {
			// fs/promises 用替身：合法数据不真写盘，但记录写入文本供断言。
			if (specifier === "node:fs/promises") {
				return {
					readFile: async () => {
						const e = new Error("ENOENT");
						e.code = "ENOENT";
						throw e;
					},
					writeFile: async (_path, content) => {
						lastWrittenJson = content;
					},
					mkdir: async () => {},
					rename: async () => {},
				};
			}
			return syncRequire(specifier);
		}
		if (specifier === "electron") return { net: { fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }) } };
		// provider 名宽松校验（与 providerMigration.isSafeProviderName 同规则）。
		if (specifier === "./providerMigration") {
			return {
				isSafeProviderName: (name) => typeof name === "string" && name.trim().length > 0 && name.trim().length <= 80 && !/[\\/]/.test(name) && !name.includes(".."),
			};
		}
		// saveModelsConfig 会调用归因兜底（仅依赖纯常量，无副作用），加载真实实现避免空对象 stub
		// 配置写盘留痕（ConfigManager.writeJsonFile 调 getAppLogger()?.info）；validate 路径只断言校验结果，未安装 logger 时返回 undefined。
		if (specifier === "../logging/sharedLogger") {
			return { getAppLogger: () => undefined };
		}
		if (specifier === "./tokendanceAttribution") {
			return loadTsCommonJs("src/main/config/tokendanceAttribution.ts");
		}
		// 内置 provider 的默认 api 兜底：validateModels 用它区分「内置继承」与「自定义漏填」。
		if (specifier === "../pi/piAiBuiltinCatalog") {
			const builtin = new Map([["openai", new Map([["gpt-4o", { api: "openai-completions" }]])]]);
			const entries = [
				{ provider: "openai", id: "gpt-4o", api: "openai-completions", type: "chat" },
				{ provider: "typesafe", id: "jev-latest", api: "typesafe-system-one", type: "classifier" },
				{ provider: "cloudflare-workers-ai", id: "@cf/cloudflare/clef-2", api: "cloudflare-workers-ai-system-one", type: "classifier" },
				{ provider: "openrouter", id: "meta/muse-image-2", api: "openrouter-images", type: "image" },
			];
			return {
				getPiAiCatalogIndex: () => ({ byProviderId: builtin, entries }),
				lookupPiAiCatalogProviderApi: (index, name) => index.byProviderId.get(name)?.values().next().value?.api,
				piAiCatalogEntryType: (entry) => (entry.type === "image" || entry.type === "classifier" ? entry.type : "chat"),
			};
		}
		if (specifier.includes("mainProcessCopy")) {
			return { mainProcessT: (_locale, key) => key };
		}
		if (specifier === "./localPiAgentDir") return { resolveLocalPiAgentDir: () => "C:\\Users\\tester\\.pi" };
		// validateModels 路径不依赖其余模块（parse/usage/catalog 等），返回空对象即可。
		return {};
	};
	vm.runInNewContext(output, { module, exports: module.exports, require: localRequire, console }, { filename: MODULE_PATH });
	return module.exports;
}

const { ConfigManager } = compile();

/**
 * 用记录 fetch 调用的替身重新编译一次 ConfigManager（module 级缓存会跨用例串状态，
 * 而 fetchProviderModels 的「不发请求」需要看真实调用计数）。
 * onFetch(url) 在每次请求时被调用，返回 200 + 单条模型。
 */
function recompileWithFetchProbe(onFetch) {
	const source = readFileSync(MODULE_PATH, "utf8");
	const output = ts.transpileModule(source, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
		fileName: MODULE_PATH,
	}).outputText;
	const module = { exports: {} };
	const localRequire = (specifier) => {
		if (specifier.startsWith("node:")) return syncRequire(specifier);
		if (specifier === "electron") {
			return {
				net: {
					fetch: async (url) => {
						onFetch(url);
						return { ok: true, status: 200, statusText: "OK", headers: { get: () => "application/json" }, json: async () => ({ data: [{ id: "probe-model" }] }) };
					},
				},
				session: {},
			};
		}
		if (specifier === "./providerModelPagination") {
			// 模型列表分页真模块（ConfigManager.fetchProviderModels 的唯一出口）：其内部相对导入增无扩展名，
			// 手动 require 会被 Node 按 ESM 重解析而失败；用 loadTsCommonJs 加载，并把 fetch 探针与 logger 桩透传进去。
			return loadTsCommonJs("src/main/config/providerModelPagination.ts", {
				stubs: { "../modelHttp/request": localRequire("../modelHttp/request"), "../logging/sharedLogger": { getAppLogger: () => undefined } },
			});
		}
		if (specifier === "./parseProviderModels") return loadTsCommonJs("src/main/config/parseProviderModels.ts");
		if (specifier === "./baseUrlPath") return loadTsCommonJs("src/main/config/baseUrlPath.ts");
		if (specifier === "../modelHttp/request") {
			// 统一模型 HTTP 层（src/main/modelHttp/request.ts）：本用例只关心「是否发请求」，
			// 直接返回固定 listing，不模拟 net 传输细节。
			return {
				modelHttpRequest: async (url) => {
					onFetch(url);
					return {
						status: 200,
						statusText: "OK",
						raw: JSON.stringify({ data: [{ id: "probe-model" }] }),
						truncated: false,
						header: () => "application/json",
					};
				},
			};
		}
		if (specifier.includes("mainProcessCopy")) return { mainProcessT: (_locale, key) => key };
		if (specifier === "./localPiAgentDir") return { resolveLocalPiAgentDir: () => "C:\\Users\\tester\\.pi" };
		return {};
	};
	vm.runInNewContext(output, { module, exports: module.exports, require: localRequire, console, setTimeout, clearTimeout, AbortController, URL, URLSearchParams }, { filename: MODULE_PATH });
	return module.exports;
}
const manager = new ConfigManager(undefined, (key) => key);

function makeModels(providerName, modelId = "gpt-4o", baseUrl = "https://api.example.com/v1") {
	return {
		providers: {
			[providerName]: { baseUrl, api: "openai-completions", models: [{ id: modelId }] },
		},
	};
}

test("合法配置通过校验", async () => {
	const result = await manager.saveModelsConfig(makeModels("openai"));
	assert.equal(result.valid, true);
});

test("provider 名含路径分隔符被拒（路径穿越）", async () => {
	const result = await manager.saveModelsConfig(makeModels("../evil"));
	assert.equal(result.valid, false);
	assert.match(result.error, /providerNameInvalid/);
});

test("provider 名含换行控制字符被拒", async () => {
	const result = await manager.saveModelsConfig(makeModels("openai\nmalicious"));
	assert.equal(result.valid, false);
	assert.match(result.error, /providerNameInvalid/);
});

test("model id 含换行控制字符被拒", async () => {
	const result = await manager.saveModelsConfig(makeModels("openai", "gpt-4o\r\nx"));
	assert.equal(result.valid, false);
	assert.match(result.error, /modelIdInvalid/);
});

test("model id 超长被拒", async () => {
	const result = await manager.saveModelsConfig(makeModels("openai", "x".repeat(300)));
	assert.equal(result.valid, false);
	assert.match(result.error, /modelIdInvalid/);
});

test("baseUrl 含换行控制字符被拒", async () => {
	const result = await manager.saveModelsConfig(makeModels("openai", "gpt-4o", "https://api.example.com/v1\nx"));
	assert.equal(result.valid, false);
	assert.match(result.error, /baseUrlInvalid/);
});

test("model id 含 / 与 - 等常见字符仍合法", async () => {
	const result = await manager.saveModelsConfig(makeModels("openai", "deepseek-ai/DeepSeek-V3.2"));
	assert.equal(result.valid, true);
});

test("自定义 provider 与模型都没填 api 时被拒（pi 会跳过整个 provider）", async () => {
	const data = { providers: { custom: { baseUrl: "https://api.example.com/v1", models: [{ id: "gpt-4o" }] } } };
	const result = await manager.saveModelsConfig(data);
	assert.equal(result.valid, false);
	assert.match(result.error, /modelApiRequired/);
});

test("模型级 api 可替代 provider api", async () => {
	const data = { providers: { custom: { baseUrl: "https://api.example.com/v1", models: [{ id: "gpt-4o", api: "openai-completions" }] } } };
	const result = await manager.saveModelsConfig(data);
	assert.equal(result.valid, true);
});

test("内置 provider 省略 api 仍合法（继承内置默认协议）", async () => {
	const data = { providers: { openai: { baseUrl: "https://api.example.com/v1", models: [{ id: "gpt-4o" }] } } };
	const result = await manager.saveModelsConfig(data);
	assert.equal(result.valid, true);
});

test("空模型列表允许不填 api（仅认证/占位 provider）", async () => {
	const data = { providers: { custom: { models: [] } } };
	const result = await manager.saveModelsConfig(data);
	assert.equal(result.valid, true);
});

test("normalizeModelsForPi 剥离空 name 键（对齐 pi schema minLength:1）", () => {
	const data = {
		providers: {
			openai: {
				baseUrl: "https://api.example.com/v1",
				api: "openai-completions",
				models: [
					{ id: "gpt-4o", name: "" },
					{ id: "gpt-4o-mini", name: "GPT-4o mini" },
				],
			},
		},
	};
	// TS 的 private 只是编译期可见性，transpile 后是可调用普通方法，可直接断言归一结果。
	const result = manager.normalizeModelsForPi(data);
	const models = result.providers.openai.models;
	// 空 name 应删键（可选字段缺省，pi 视为合法），非空 name 原样保留。
	assert.equal(Object.hasOwn(models[0], "name"), false);
	assert.equal(models[1].name, "GPT-4o mini");
});

// ── 保存不得改坏 api：未知/新增协议必须原样保留 ──────────────
//
// 背景（真实故障面）：pi 1.0.3 起 provider 键从 azure-openai-responses 改名 azure，
// 同时 registry 里还有 google-vertex / bedrock-converse-stream / pi-messages 等
// 协议。旧实现把保存路径与「拉取模型列表」共用同一个 normalizeApiType，未命中
// 六项枚举的值一律被兜底改写成 openai-completions —— 用户只要点一次保存，
// Azure / Vertex / Bedrock 的 api 就被静默改成 OpenAI 协议，会话直接失败。
// 拉取列表沿用兜底（用最通用协议试探是合理的），保存必须原样保留。

test("保存保留新增协议 azure-openai-responses（不被兜底成 openai-completions）", async () => {
	lastWrittenJson = null;
	const data = { providers: { azure: { baseUrl: "https://x.openai.azure.com/openai/v1", api: "azure-openai-responses", models: [{ id: "gpt-4.1" }] } } };
	const result = await manager.saveModelsConfig(data);
	assert.equal(result.valid, true);
	const written = JSON.parse(lastWrittenJson);
	assert.equal(written.providers.azure.api, "azure-openai-responses");
});

test("保存保留无枚举来源的协议 google-vertex / bedrock-converse-stream / pi-messages", async () => {
	for (const api of ["google-vertex", "bedrock-converse-stream", "pi-messages"]) {
		lastWrittenJson = null;
		const data = { providers: { custom: { baseUrl: "https://example.com/v1", api, models: [{ id: "m1" }] } } };
		const result = await manager.saveModelsConfig(data);
		assert.equal(result.valid, true, `${api} 应通过校验`);
		assert.equal(JSON.parse(lastWrittenJson).providers.custom.api, api, `${api} 必须原样写回`);
	}
});

test("保存保留未知自定义 api（第三方扩展可注册任意 id，不篡改）", async () => {
	lastWrittenJson = null;
	const data = { providers: { ext: { baseUrl: "https://example.com/v1", api: "my-extension-api", models: [{ id: "m1" }] } } };
	const result = await manager.saveModelsConfig(data);
	assert.equal(result.valid, true);
	assert.equal(JSON.parse(lastWrittenJson).providers.ext.api, "my-extension-api");
});

test("保存仍归一已知历史别名（anthropic / openai-chat-completions）", async () => {
	lastWrittenJson = null;
	const data = {
		providers: {
			a: { baseUrl: "https://a.example.com", api: "anthropic", models: [{ id: "m1" }] },
			b: { baseUrl: "https://b.example.com", api: "openai-chat-completions", models: [{ id: "m2" }] },
		},
	};
	const result = await manager.saveModelsConfig(data);
	assert.equal(result.valid, true);
	const written = JSON.parse(lastWrittenJson);
	assert.equal(written.providers.a.api, "anthropic-messages");
	assert.equal(written.providers.b.api, "openai-completions");
});

test("保存不发明 provider api 默认值：缺省或空白时删键（交给 pi 继承模型级 api）", async () => {
	lastWrittenJson = null;
	const data = {
		providers: {
			blank: { baseUrl: "https://example.com/v1", api: "   ", models: [{ id: "m1", api: "openai-completions" }] },
			missing: { baseUrl: "https://example.com/v1", models: [{ id: "m2", api: "anthropic-messages" }] },
		},
	};
	const result = await manager.saveModelsConfig(data);
	assert.equal(result.valid, true);
	const written = JSON.parse(lastWrittenJson);
	assert.equal(Object.hasOwn(written.providers.blank, "api"), false, "空白 api 不应被写成 openai-completions");
	assert.equal(Object.hasOwn(written.providers.missing, "api"), false, "原本缺省的 api 不应被补写");
	assert.equal(written.providers.blank.models[0].api, "openai-completions");
	assert.equal(written.providers.missing.models[0].api, "anthropic-messages");
});

test("保存不发明模型级 api：未写 api 时不补键（继承 provider 协议）", async () => {
	lastWrittenJson = null;
	const data = { providers: { p: { baseUrl: "https://example.com/v1", api: "openai-completions", models: [{ id: "m1" }, { id: "m2", api: "" }] } } };
	const result = await manager.saveModelsConfig(data);
	assert.equal(result.valid, true);
	const written = JSON.parse(lastWrittenJson);
	assert.equal(Object.hasOwn(written.providers.p.models[0], "api"), false, "模型未写 api → 不应补写");
	assert.equal(Object.hasOwn(written.providers.p.models[1], "api"), false, "模型 api 为空 → 删键而非补默认值");
	assert.equal(written.providers.p.api, "openai-completions");
});

// ── #458：pi 对 models.json 做整文件 TypeBox schema 校验，任一字段非法 → 整份拒绝，
// 所有自定义供应商从列表消失。以下锁定保存路径的清洗语义：非法值删键回缺省合法态，
// 合法值原样保留（不发明、不篡改）。

test("#458 保存清洗内联编辑写出的空串：name/baseUrl/apiKey 删键回缺省", async () => {
	lastWrittenJson = null;
	const data = {
		providers: {
			// 展开卡片/编辑页清空输入框 = 写空串落盘（不经 addProviderDraft 的 trim/删键路径）
			empty: { name: "", baseUrl: "", apiKey: "", api: "openai-completions", models: [{ id: "m1" }] },
			// 纯空白同罪（pi schema minLength 1，trim 后为空写盘即拒）
			blank: { name: "  ", baseUrl: "\t", apiKey: " ", api: "openai-completions", models: [{ id: "m2" }] },
		},
	};
	const result = await manager.saveModelsConfig(data);
	assert.equal(result.valid, true);
	const written = JSON.parse(lastWrittenJson);
	for (const prov of ["empty", "blank"]) {
		for (const field of ["name", "baseUrl", "apiKey"]) {
			assert.equal(Object.hasOwn(written.providers[prov], field), false, `${prov}.${field} 空/空白应删键`);
		}
		assert.equal(written.providers[prov].api, "openai-completions", `${prov}.api 非空应保留`);
	}
});

test("#458 保存保留合法的 name/baseUrl/apiKey，不受清洗影响", async () => {
	lastWrittenJson = null;
	const data = {
		providers: { keep: { name: "我的中转", baseUrl: " https://example.com/v1 ", apiKey: "sk-live", api: "openai-completions", models: [{ id: "m1" }] } },
	};
	const result = await manager.saveModelsConfig(data);
	assert.equal(result.valid, true);
	const written = JSON.parse(lastWrittenJson);
	assert.equal(written.providers.keep.name, "我的中转");
	// 非空值原样保留（含首尾空格的 baseUrl——不裁剪用户配置，只拦空串）
	assert.equal(written.providers.keep.baseUrl, " https://example.com/v1 ");
	assert.equal(written.providers.keep.apiKey, "sk-live");
});

test("#458 保存清洗非正数容量：contextWindow/maxTokens 删键交 pi 默认", async () => {
	lastWrittenJson = null;
	const data = {
		providers: {
			p: {
				api: "openai-completions",
				models: [
					{ id: "zero", contextWindow: 0, maxTokens: 0 },
					{ id: "neg", contextWindow: -100, maxTokens: -1 },
					{ id: "ok", contextWindow: 128000, maxTokens: 16384 },
				],
			},
		},
	};
	const result = await manager.saveModelsConfig(data);
	assert.equal(result.valid, true);
	const written = JSON.parse(lastWrittenJson);
	const models = written.providers.p.models;
	assert.equal(Object.hasOwn(models[0], "contextWindow"), false, "contextWindow 0 应删键");
	assert.equal(Object.hasOwn(models[0], "maxTokens"), false, "maxTokens 0 应删键");
	assert.equal(Object.hasOwn(models[1], "contextWindow"), false, "负数应删键");
	assert.equal(Object.hasOwn(models[1], "maxTokens"), false, "负数应删键");
	assert.equal(models[2].contextWindow, 128000, "正数原样保留");
	assert.equal(models[2].maxTokens, 16384, "正数原样保留");
});

test("#458 保存补齐部分 cost：四费率缺的补 0，空对象删键，半成品档补 0", async () => {
	lastWrittenJson = null;
	const data = {
		providers: {
			p: {
				api: "openai-completions",
				models: [
					// 部分 cost（只有 input）→ pi must have required properties output, cacheRead, cacheWrite
					{ id: "partial", cost: { input: 1.5 } },
					// 四键全无 → 删键（缺省合法）
					{ id: "empty", cost: {} },
					// 四键全备 + tiers 混入半成品档（缺费率）→ 补 0 保留分档意图（对齐计费弹框）
					{
						id: "tiers",
						cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2, tiers: [{ inputTokensAbove: 100, input: 3, output: 4 }, { inputTokensAbove: 50 }] },
					},
				],
			},
		},
	};
	const result = await manager.saveModelsConfig(data);
	assert.equal(result.valid, true);
	const written = JSON.parse(lastWrittenJson);
	const models = written.providers.p.models;
	assert.deepEqual(models[0].cost, { input: 1.5, output: 0, cacheRead: 0, cacheWrite: 0 }, "部分 cost 应补齐四费率");
	assert.equal(Object.hasOwn(models[1], "cost"), false, "空 cost 对象应删键");
	assert.deepEqual(
		models[2].cost.tiers,
		[
			{ inputTokensAbove: 100, input: 3, output: 4, cacheRead: 0, cacheWrite: 0 },
			{ inputTokensAbove: 50, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		],
		"半成品档补 0（保留分档意图）、好档保留",
	);
	assert.equal(models[2].cost.input, 1, "四键全备的 cost 原样保留");
});

test("#458 保存过滤非法 input 枚举：只留 text/image，全过滤后删键", async () => {
	lastWrittenJson = null;
	const data = {
		providers: {
			p: {
				api: "openai-completions",
				models: [
					{ id: "mixed", input: ["text", "audio", "image"] },
					{ id: "allbad", input: ["audio", "video"] },
					{ id: "legal", input: ["text"] },
				],
			},
		},
	};
	const result = await manager.saveModelsConfig(data);
	assert.equal(result.valid, true);
	const written = JSON.parse(lastWrittenJson);
	const models = written.providers.p.models;
	assert.deepEqual(models[0].input, ["text", "image"], "非法项过滤，合法项保留顺序");
	assert.equal(Object.hasOwn(models[1], "input"), false, "全过滤后删键（缺省 = text-only）");
	assert.deepEqual(models[2].input, ["text"], "合法数组原样不动");
});

// ── 网络探测路径仍可兜底 ────────────────────────────────
// 保存与「拉取模型列表」必须是两条规则：探测遇到未知协议时用最通用的
// openai-completions 形状试探是合理的，这里锁定该行为不被本修复误伤。

test("拉取模型列表路径对未知 api 仍兜底 openai-completions（与保存路径分开）", () => {
	// 两条规则必须分开：探测遇到未知协议用最通用的 openai-completions 形状试探是合理的，
	// 保存则必须原样保留（上面的保存用例已锁定）。这里直接断言探测归一化的行为。
	assert.equal(manager.normalizeApiType("my-extension-api"), "openai-completions");
	// 已内建的六项直接透传，不被改动
	for (const known of ["openai-completions", "openai-responses", "openai-codex-responses", "anthropic-messages", "google-generative-ai", "mistral-conversations"]) {
		assert.equal(manager.normalizeApiType(known), known);
	}
	// 历史别名仍在探测路径归一（保持既有行为）
	assert.equal(manager.normalizeApiType("anthropic"), "anthropic-messages");
	assert.equal(manager.normalizeApiType("openai-chat-completions"), "openai-completions");
});

// ── 无通用 /models 端点的协议：给出可操作提示，不发注定失败的请求 ────
//
// azure-openai-responses / google-vertex / bedrock-converse-stream / pi-messages
// 都是 pi 合法聊天协议，但它们的 baseUrl 不是 OpenAI 兼容根（Bedrock 是
// bedrock-runtime.<region>.amazonaws.com）。若照旧用 openai-completions 形状发
// /v1/models，用户看到的是 404/TLS 误导报错，而正确动作是手填模型 ID。

test("无列表端点的协议：不发请求，直接返回「请手填模型 ID」提示", async () => {
	for (const api of ["azure-openai-responses", "google-vertex", "google-interactions", "bedrock-converse-stream", "pi-messages"]) {
		let fetched = false;
		const isolated = recompileWithFetchProbe(() => {
			fetched = true;
		});
		const result = await new isolated.ConfigManager(undefined, (key, params) => ({ key, params })).fetchProviderModels("https://example.invalid/v1", "sk-test", api);
		assert.equal(result.success, false, `${api} 应返回失败而不是拿错误形状去试探`);
		assert.equal(fetched, false, `${api} 不应发出任何 HTTP 请求`);
		assert.equal(result.error.key, "mainConfig.fetchModelsUnsupportedApi");
		assert.equal(result.error.params.api, api);
	}
});

test("可探测协议不受影响：OpenAI / Anthropic / Google 仍正常发请求", async () => {
	const requested = [];
	const isolated = recompileWithFetchProbe((url) => requested.push(url));
	const mgr = new isolated.ConfigManager(undefined, (key) => key);
	for (const api of ["openai-completions", "anthropic-messages", "google-generative-ai"]) {
		requested.length = 0;
		const result = await mgr.fetchProviderModels("https://example.invalid/v1", "sk-test", api);
		assert.equal(result.success, true, `${api} 应能正常拉取`);
		assert.ok(requested.length > 0, `${api} 应发出请求`);
	}
});

// ── pi 1.11.0：models.json 的 type: image / classifier 与对应覆盖映射 ──────────

test("image / classifier 模型必须自带 api（provider 级 api 只服务 chat），否则被拒", async () => {
	const ok = {
		providers: {
			custom: {
				baseUrl: "https://api.example.com/v1",
				api: "openai-completions",
				models: [
					{ type: "image", id: "img-1", api: "pi-image" },
					{ type: "classifier", id: "cls-1", api: "typesafe-system-one", contextWindow: 32768 },
				],
			},
		},
	};
	assert.equal((await manager.saveModelsConfig(ok)).valid, true);
	for (const model of [
		{ type: "image", id: "img-1" },
		{ type: "classifier", id: "cls-1", contextWindow: 32768 },
	]) {
		const data = { providers: { custom: { baseUrl: "https://api.example.com/v1", api: "openai-completions", models: [model] } } };
		const result = await manager.saveModelsConfig(data);
		assert.equal(result.valid, false, `${model.type} 缺 api 即使 provider 有 api 也必须被拒`);
		assert.match(result.error, /modelApiRequiredNonChat/);
	}
});

test("image / classifier 替换内置同类型同 id 模型时允许省略 api", async () => {
	for (const data of [
		{ providers: { typesafe: { models: [{ type: "classifier", id: "jev-latest", contextWindow: 32768 }] } } },
		{ providers: { "cloudflare-workers-ai": { models: [{ type: "classifier", id: "@cf/cloudflare/clef-2", contextWindow: 65536 }] } } },
		{ providers: { openrouter: { models: [{ type: "image", id: "meta/muse-image-2" }] } } },
	]) {
		assert.equal((await manager.saveModelsConfig(data)).valid, true);
	}
});

test("classifier 模型必须带正数 contextWindow（pi schema 必填），否则被拒", async () => {
	for (const model of [
		{ type: "classifier", id: "cls-1", api: "typesafe-system-one" },
		{ type: "classifier", id: "cls-1", api: "typesafe-system-one", contextWindow: 0 },
		{ type: "classifier", id: "cls-1", api: "typesafe-system-one", contextWindow: "32768" },
	]) {
		const data = { providers: { custom: { baseUrl: "https://api.example.com/v1", models: [model] } } };
		const result = await manager.saveModelsConfig(data);
		assert.equal(result.valid, false);
		assert.match(result.error, /modelClassifierContextWindowRequired/);
	}
});

test("非法 type 被拒（否则 pi 会拒绝整份 models.json）", async () => {
	const data = { providers: { custom: { baseUrl: "https://api.example.com/v1", api: "openai-completions", models: [{ id: "m1", type: "video" }] } } };
	const result = await manager.saveModelsConfig(data);
	assert.equal(result.valid, false);
	assert.match(result.error, /modelTypeInvalid/);
});

test("normalizeModelsForPi 保留 type / output / cost.imageOutput 与 image/classifier 覆盖映射", () => {
	const data = {
		providers: {
			home: {
				baseUrl: "https://api.example.com/v1",
				api: "openai-completions",
				apiKey: "k",
				imageModelOverrides: { "img-1": { name: "Img", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, imageOutput: 2.5 } } },
				classifierModelOverrides: { "cls-1": { contextWindow: 32768 } },
				models: [{ id: "chat-1" }, { type: "image", id: "img-1", api: "pi-image", output: ["image"], cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, imageOutput: 2.5 } }, { type: "classifier", id: "cls-1", api: "typesafe-system-one", contextWindow: 32768, compat: { imageInput: "images" } }],
			},
		},
	};
	const result = manager.normalizeModelsForPi(data);
	const provider = result.providers.home;
	const image = provider.models.find((m) => m.type === "image");
	const classifier = provider.models.find((m) => m.type === "classifier");
	assert.equal(image.api, "pi-image");
	assert.equal(JSON.stringify(image.output), JSON.stringify(["image"]));
	assert.equal(image.cost.imageOutput, 2.5, "imageOutput 不能因保存归一化被删掉");
	assert.equal(classifier.api, "typesafe-system-one");
	assert.equal(classifier.contextWindow, 32768);
	assert.equal(JSON.stringify(classifier.compat), JSON.stringify({ imageInput: "images" }));
	assert.equal(JSON.stringify(provider.imageModelOverrides), JSON.stringify(data.providers.home.imageModelOverrides));
	assert.equal(JSON.stringify(provider.classifierModelOverrides), JSON.stringify(data.providers.home.classifierModelOverrides));
});
