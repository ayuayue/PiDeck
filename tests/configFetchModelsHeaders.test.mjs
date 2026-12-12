/** ConfigManager.fetchProviderModels forwards custom headers and retains the default SDK User-Agent. */
import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

let lastRequestHeaders = null;
const { ConfigManager } = loadTsCommonJs("src/main/config/ConfigManager.ts", {
	stubs: {
		"../modelHttp/request": {
			modelHttpRequest: async (_url, init) => {
				lastRequestHeaders = init?.headers ?? null;
				return {
					status: 200,
					statusText: "OK",
					raw: JSON.stringify({ object: "list", data: [{ id: "bailu-test", object: "model" }] }),
					truncated: false,
					header: (name) => (String(name).toLowerCase() === "content-type" ? "application/json" : null),
				};
			},
		},
		"../logging/sharedLogger": { getAppLogger: () => null },
	},
});

test("携带自定义 User-Agent 时，/models 请求使用它而非 SDK 默认", async () => {
	lastRequestHeaders = null;
	const manager = new ConfigManager(undefined, (key) => key);
	const result = await manager.fetchProviderModels("https://provider.test/openapi/v1", "sk-test", "openai-completions", { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) fake-browser" });
	assert.equal(result.success, true, "自定义 UA 下应能成功拉取模型列表");
	assert.ok(lastRequestHeaders, "应发起一次 /models 请求");
	assert.equal(lastRequestHeaders["User-Agent"], "Mozilla/5.0 (Windows NT 10.0; Win64; x64) fake-browser", "必须使用 provider 配置的 User-Agent，而不是 OpenAI/JS 默认值");
});

test("未配置 User-Agent 时仍回退到 SDK 默认 UA（不回归）", async () => {
	lastRequestHeaders = null;
	const manager = new ConfigManager(undefined, (key) => key);
	const result = await manager.fetchProviderModels("https://provider.test/openapi/v1", "sk-test", "openai-completions");
	assert.equal(result.success, true);
	assert.equal(lastRequestHeaders["User-Agent"], "OpenAI/JS 6.26.0", "未配置自定义 UA 时应保持 SDK 默认值");
});
