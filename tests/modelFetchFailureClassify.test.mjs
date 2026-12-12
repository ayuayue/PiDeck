/** Provider listing errors retain actionable WAF/TLS/unreachable classifications. */
import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

let responder = null;
const { ConfigManager } = loadTsCommonJs("src/main/config/ConfigManager.ts", {
	stubs: {
		"../modelHttp/request": {
			modelHttpRequest: async () => {
				if (responder instanceof Error) return { error: "network", detail: `${responder.name}: ${responder.message}` };
				return {
					status: responder.status,
					statusText: responder.statusText ?? "",
					raw: typeof responder.text === "function" ? await responder.text() : "",
					truncated: false,
					header: (name) => responder.headers?.get?.(name) ?? null,
				};
			},
		},
		"../logging/sharedLogger": { getAppLogger: () => null },
	},
});
function makeManager() {
	return new ConfigManager(undefined, (key) => key);
}
function htmlResponse(body = '<html><meta name="aliyun_waf_aa"></html>') {
	return {
		status: 200,
		statusText: "OK",
		headers: { get: (name) => (name.toLowerCase() === "content-type" ? "text/html; charset=utf-8" : null) },
		text: async () => body,
	};
}

test("HTTP 200 + text/html（WAF 挑战页）→ 专用「被拦截」文案，而非笼统失败", async () => {
	responder = htmlResponse();
	const result = await makeManager().fetchProviderModels("https://provider.test/v1", "sk-test", "openai-completions");
	assert.equal(result.success, false);
	assert.equal(result.error, "mainConfig.fetchBlockedByHtml");
	assert.notEqual(result.error, "mainConfig.fetchModelsFailed");
});

test("content-type 声称 JSON 但正文不是 → 同样归入「被拦截」", async () => {
	responder = { status: 200, statusText: "OK", headers: { get: () => "application/json" }, text: async () => '<html><meta name="aliyun_waf_aa"></html>' };
	const result = await makeManager().fetchProviderModels("https://provider.test/v1", "sk-test", "openai-completions");
	assert.equal(result.success, false);
	assert.equal(result.error, "mainConfig.fetchBlockedByHtml");
});

test("网络错误分类：TLS / SSL 相关 → fetchTlsBlocked", async () => {
	responder = new Error("ERR_SSL_VERSION_OR_CIPHER_MISMATCH");
	const result = await makeManager().fetchProviderModels("https://provider.test/v1", "sk-test", "openai-completions");
	assert.equal(result.success, false);
	assert.equal(result.error, "mainConfig.fetchTlsBlocked");
});

test("网络错误分类：连接超时 / 不可达 → fetchUnreachable", async () => {
	for (const message of ["ERR_CONNECTION_TIMED_OUT", "ERR_CONNECTION_REFUSED", "ENOTFOUND", "EAI_AGAIN"]) {
		responder = new Error(message);
		const result = await makeManager().fetchProviderModels("https://provider.test/v1", "sk-test", "openai-completions");
		assert.equal(result.success, false, `${message} 应判定为失败`);
		assert.equal(result.error, "mainConfig.fetchUnreachable", `${message} 应给出不可达提示`);
	}
});

test("未知网络错误 → 回落默认文案（不误报为 TLS/不可达）", async () => {
	responder = new Error("some totally unknown failure");
	const result = await makeManager().fetchProviderModels("https://provider.test/v1", "sk-test", "openai-completions");
	assert.equal(result.success, false);
	assert.equal(result.error, "mainConfig.fetchModelsFailed");
});
