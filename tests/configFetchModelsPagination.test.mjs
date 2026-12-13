import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

// 协议证据（本项目安装的 SDK）：
// @google/genai/dist/genai.d.ts: ListModelsConfig.pageToken / ListModelsResponse.nextPageToken
// @anthropic-ai/sdk/src/resources/models.ts: Models.list 使用 Page<ModelInfo>
// @anthropic-ai/sdk/src/core/pagination.ts: has_more / last_id -> query.after_id
// 不把这些契约套到 OpenAI / Mistral 的 /models 上。
function harness(respond, globals = {}, logger = null) {
	const calls = [];
	const { ConfigManager } = loadTsCommonJs("src/main/config/ConfigManager.ts", {
		stubs: {
			"../modelHttp/request": {
				modelHttpRequest: async (url, options) => {
					calls.push({ url, options });
					const reply = respond(new URL(url), calls.length);
					return reply?.raw !== undefined || reply?.error
						? reply
						: {
								status: 200,
								statusText: "OK",
								raw: JSON.stringify(reply),
								truncated: false,
								header: () => "application/json",
							};
				},
			},
			"../logging/sharedLogger": { getAppLogger: () => logger },
		},
		globals,
	});
	return { calls, manager: new ConfigManager(undefined, (key) => key) };
}

const google = [{ name: "models/z", displayName: "Zulu", inputTokenLimit: 8192 }];
const anthropic = [{ id: "z", display_name: "Zulu" }];

test("Google follows encoded nextPageToken, retains auth/proxy/headers, sorts globally and preserves duplicate ids", async () => {
	const token = "opaque +/?=&中文";
	const h = harness((url, n) => {
		assert.equal(url.searchParams.get("key"), "secret+key");
		assert.equal(url.pathname, "/v1beta/models");
		if (n === 1) return { models: google, nextPageToken: token };
		assert.equal(url.searchParams.get("pageToken"), token);
		return { models: [{ name: "models/a", displayName: "Alpha" }, ...google] };
	});
	const result = await h.manager.fetchProviderModels("https://provider.test", "secret+key", "google-generative-ai", { "User-Agent": "custom-agent" }, "on");
	assert.equal(result.success, true);
	assert.deepEqual(
		Array.from(result.models, (model) => model.id),
		["a", "z", "z"],
	);
	assert.equal(result.models[1].name, "Zulu");
	assert.equal(result.models[2].name, "Zulu");
	assert.equal(result.models[1].contextWindow, 8192);
	assert.equal(h.calls.length, 2);
	for (const { options } of h.calls) {
		assert.equal(options.headers["User-Agent"], "custom-agent");
		assert.equal(options.proxyTarget, "on");
		assert.ok(options.timeoutMs > 0 && options.timeoutMs <= 10_000);
		assert.equal(options.maxBytes, 4 * 1024 * 1024);
	}
	assert.ok(!result.requestUrl.includes("secret"));
});

test("Anthropic follows only explicit has_more=true plus last_id via after_id", async () => {
	const token = "last +/?=&";
	const h = harness((url, n) => {
		assert.equal(url.pathname, "/v1/models");
		if (n === 1) return { data: anthropic, has_more: true, last_id: token };
		assert.equal(url.searchParams.get("after_id"), token);
		return { data: [{ id: "a", display_name: "Alpha" }], has_more: false, last_id: "a" };
	});
	const result = await h.manager.fetchProviderModels("https://provider.test", "key", "anthropic-messages", { "User-Agent": "custom-agent" }, "off");
	assert.equal(result.success, true);
	assert.deepEqual(
		Array.from(result.models, (model) => model.id),
		["a", "z"],
	);
	assert.equal(h.calls.length, 2);
	assert.equal(h.calls[1].options.headers["x-api-key"], "key");
	assert.equal(h.calls[1].options.headers["anthropic-version"], "2023-06-01");
	assert.equal(h.calls[1].options.headers["User-Agent"], "custom-agent");
	assert.equal(h.calls[1].options.proxyTarget, "off");
});

test("no further page means exactly one successful request, including OpenAI-compatible pagination-looking fields", async () => {
	for (const [api, bodies] of [
		["google-generative-ai", [{ models: google }, { models: google, nextPageToken: "" }, { models: google, nextPageToken: null }]],
		["anthropic-messages", [{ data: anthropic }, { data: anthropic, has_more: false, last_id: "z" }, { data: anthropic, has_more: false, last_id: 123 }]],
		["openai-completions", [{ data: anthropic, has_more: true, last_id: "z", nextPageToken: "token" }]],
		["mistral-conversations", [{ data: anthropic, has_more: true, last_id: "z", nextPageToken: "token" }]],
	]) {
		for (const body of bodies) {
			const h = harness(() => body);
			const result = await h.manager.fetchProviderModels("https://provider.test", "key", api);
			assert.equal(result.success, true, `${api}: ${JSON.stringify(body)}`);
			assert.deepEqual(
				Array.from(result.models, (model) => model.id),
				["z"],
			);
			assert.equal(h.calls.length, 1, `${api}: ${JSON.stringify(body)}`);
		}
	}
});

test("malformed Google cursors and explicit Anthropic continuation without a valid last_id fail closed", async () => {
	for (const [api, bodies] of [
		["google-generative-ai", [123, false, {}, [], " \t"].map((nextPageToken) => ({ models: google, nextPageToken }))],
		["anthropic-messages", [{ data: anthropic, has_more: true }, ...["", null, 123, false, {}, [], " \t"].map((last_id) => ({ data: anthropic, has_more: true, last_id }))]],
	]) {
		for (const body of bodies) {
			const h = harness(() => body);
			const result = await h.manager.fetchProviderModels("https://provider.test", "key", api);
			assert.equal(result.success, false, `${api}: ${JSON.stringify(body)}`);
			assert.equal(result.error, "mainConfig.fetchModelsFailed");
			assert.equal(result.models, undefined);
			assert.match(result.debugDetails, /cursor/i);
			assert.equal(h.calls.length, 1, "invalid cursors must not trigger pagination or endpoint fallback");
		}
	}
});

test("a malformed Anthropic has_more flag is not silently treated as a terminal page", async () => {
	for (const has_more of ["true", "false", 0, 1, null]) {
		const h = harness(() => ({ data: anthropic, has_more, last_id: "z" }));
		const result = await h.manager.fetchProviderModels("https://provider.test", "key", "anthropic-messages");
		assert.equal(result.success, false);
		assert.equal(result.error, "mainConfig.fetchModelsFailed");
		assert.equal(result.models, undefined);
		assert.match(result.debugDetails, /invalid has_more/i);
		assert.equal(h.calls.length, 1);
	}
});

test("a later invalid cursor discards earlier models without hiding the error behind fallback", async () => {
	for (const [api, first, second] of [
		["google-generative-ai", { models: google, nextPageToken: "next" }, { models: google, nextPageToken: 123 }],
		["anthropic-messages", { data: anthropic, has_more: true, last_id: "z" }, { data: anthropic, has_more: true }],
	]) {
		const h = harness((_url, n) => (n === 1 ? first : n === 2 ? second : { data: [{ id: "fallback" }] }));
		const result = await h.manager.fetchProviderModels("https://provider.test", "key", api);
		assert.equal(result.success, false);
		assert.equal(result.models, undefined);
		assert.match(result.debugDetails, /cursor/i);
		assert.equal(h.calls.length, 2);
	}
});

test("an empty intermediate Google page with an explicit cursor does not terminate listing", async () => {
	const h = harness((_url, n) => (n === 1 ? { models: [], nextPageToken: "next" } : { models: google }));
	const result = await h.manager.fetchProviderModels("https://provider.test", "key", "google-generative-ai");
	assert.equal(result.success, true);
	assert.equal(result.models[0].id, "z");
	assert.equal(h.calls.length, 2);
});

test("repeated and cyclic cursors fail rather than looping or returning a partial success", async () => {
	for (const tokens of [
		["same", "same"],
		["a", "b", "a"],
	]) {
		const h = harness((_url, n) => ({ models: google, nextPageToken: tokens[n - 1] }));
		const result = await h.manager.fetchProviderModels("https://provider.test", "key", "google-generative-ai");
		assert.equal(result.success, false);
		assert.equal(result.models, undefined);
		assert.equal(h.calls.length, tokens.length);
		assert.match(result.debugDetails, /cursor/i);
	}
});

test("unique endless cursors hit the fixed page bound", async () => {
	const h = harness((_url, n) => ({ models: google, nextPageToken: `cursor-${n}` }));
	const result = await h.manager.fetchProviderModels("https://provider.test", "key", "google-generative-ai");
	assert.equal(result.success, false);
	assert.equal(h.calls.length, 20);
	assert.match(result.debugDetails, /page limit/i);
});

test("the cumulative response byte cap rejects an oversized multi-page listing without partial models", async () => {
	const payload = "x".repeat(2 * 1024 * 1024 + 1);
	const h = harness((_url, n) => ({ models: google, ...(n === 1 ? { nextPageToken: "next" } : {}), ignoredPayload: payload }));
	const result = await h.manager.fetchProviderModels("https://provider.test", "key", "google-generative-ai");
	assert.equal(result.success, false);
	assert.equal(result.models, undefined);
	assert.equal(h.calls.length, 2);
	assert.equal(result.error, "mainConfig.fetchModelsFailed");
	assert.match(result.debugDetails, /^Model list pagination exceeds 4194304 total bytes$/i);
});

test("endpoint fallback shares the listing request budget instead of starting another page allowance", async () => {
	const h = harness((url, n) => {
		if (url.pathname === "/v1/models") {
			if (n === 19) return { status: 404, statusText: "Not Found", raw: "", header: () => "text/plain" };
			return { data: anthropic, has_more: true, last_id: `cursor-${n}` };
		}
		return { data: anthropic, has_more: true, last_id: `fallback-${n}` };
	});
	const result = await h.manager.fetchProviderModels("https://provider.test", "key", "anthropic-messages");
	assert.equal(result.success, false);
	assert.equal(result.models, undefined);
	assert.equal(h.calls.length, 20);
	assert.match(result.debugDetails, /limit/i);
});

test("endpoint fallback shares cumulative bytes with failed primary pages", async () => {
	const payload = "汉".repeat(700_000);
	const h = harness((url, n) => {
		if (n === 1) return { data: anthropic, has_more: true, last_id: "next", ignoredPayload: payload };
		if (n === 2) return { status: 404, statusText: "Not Found", raw: "", header: () => "text/plain" };
		assert.equal(url.pathname, "/models");
		return { data: [{ id: "fallback" }], ignoredPayload: payload };
	});
	const result = await h.manager.fetchProviderModels("https://provider.test", "key", "anthropic-messages");
	assert.equal(result.success, false);
	assert.equal(result.models, undefined);
	assert.equal(h.calls.length, 3);
	assert.match(result.debugDetails, /bytes/i);
});

test("API keys are redacted in errors and logs, including URL-encoded keys", async () => {
	const secret = "secret +/&中文";
	for (const reply of [
		{ error: "network", detail: `ERR_SSL_PROTOCOL_ERROR https://provider.test/?key=${encodeURIComponent(secret)}` },
		{ status: 403, statusText: `Forbidden ${secret}`, raw: "", header: () => "text/plain" },
		{ status: 200, statusText: "OK", raw: "<html>", header: () => `text/html; echoed=${secret}` },
	]) {
		const logs = [];
		const logger = Object.fromEntries(
			["error", "warn"].map((level) => [
				level,
				(...args) => {
					logs.push(args);
				},
			]),
		);
		const h = harness(() => reply, {}, logger);
		const result = await h.manager.fetchProviderModels("https://provider.test", secret, "google-generative-ai");
		assert.equal(result.success, false);
		const serialized = JSON.stringify({ result, logs });
		assert.ok(!serialized.includes(secret));
		assert.ok(!serialized.includes(encodeURIComponent(secret)));
	}
});

test("Google later-page URLs redact form-encoded API keys containing spaces and punctuation", async () => {
	const secret = "secret +/&中文!~'()";
	const logs = [];
	const logger = Object.fromEntries(
		["error", "warn"].map((level) => [
			level,
			(...args) => {
				logs.push(args);
			},
		]),
	);
	const h = harness(
		(url, n) => {
			assert.equal(url.searchParams.get("key"), secret);
			return n === 1 ? { models: google, nextPageToken: "next" } : { status: 403, statusText: "Forbidden", raw: "", header: () => "text/plain" };
		},
		{},
		logger,
	);
	const result = await h.manager.fetchProviderModels("https://provider.test", secret, "google-generative-ai");
	assert.equal(result.success, false);
	assert.equal(h.calls.length, 2);
	const serialized = JSON.stringify({ result, logs });
	for (const variant of [secret, encodeURIComponent(secret), new URLSearchParams({ key: secret }).toString().slice(4)]) {
		assert.ok(!serialized.includes(variant));
	}
});

test("the overall listing deadline bounds slow pages", async () => {
	let now = 0;
	class Clock extends Date {
		static now() {
			return now;
		}
	}
	const h = harness(
		(_url, n) => {
			now += 10_000;
			return { models: google, nextPageToken: `cursor-${n}` };
		},
		{ Date: Clock },
	);
	const result = await h.manager.fetchProviderModels("https://provider.test", "key", "google-generative-ai");
	assert.equal(result.success, false);
	assert.equal(result.error, "mainConfig.fetchTimeout");
	assert.equal(h.calls.length, 3);
});

test("later-page errors preserve timeout / network / HTTP / WAF / size error classification and discard partial data", async () => {
	const replies = [
		[{ error: "timeout" }, "mainConfig.fetchTimeout"],
		[{ error: "network", detail: "ERR_SSL_PROTOCOL_ERROR secret" }, "mainConfig.fetchTlsBlocked"],
		[{ status: 403, statusText: "Forbidden", raw: "", header: () => "text/plain" }, "mainConfig.fetchModelsFailed"],
		[{ status: 200, raw: "<html>", header: () => "text/html" }, "mainConfig.fetchBlockedByHtml"],
		[{ status: 200, raw: "not JSON", header: () => "application/json" }, "mainConfig.fetchBlockedByHtml"],
		[{ status: 200, raw: "{}", truncated: true, header: () => "application/json" }, "mainConfig.fetchModelsFailed"],
	];
	for (const [reply, error] of replies) {
		const h = harness((_url, n) => (n === 1 ? { models: google, nextPageToken: "next" } : reply));
		const result = await h.manager.fetchProviderModels("https://provider.test", "secret", "google-generative-ai");
		assert.equal(result.success, false);
		assert.equal(result.error, error);
		assert.equal(result.models, undefined);
		assert.equal(h.calls.length, 2);
		assert.ok(!JSON.stringify(result).includes("secret"));
	}
});

test("a failed Anthropic primary pagination restarts fallback with clean data and cursor state", async () => {
	const h = harness((url, n) => {
		if (n === 1) return { data: anthropic, has_more: true, last_id: "z" };
		if (n === 2) return { status: 404, statusText: "Not Found", raw: "", header: () => "text/plain" };
		assert.equal(url.pathname, "/models");
		assert.equal(url.searchParams.get("after_id"), null);
		return { data: [{ id: "fallback" }] };
	});
	const result = await h.manager.fetchProviderModels("https://provider.test", "key", "anthropic-messages");
	assert.equal(result.success, true);
	assert.deepEqual(
		Array.from(result.models, (model) => model.id),
		["fallback"],
	);
	assert.equal(h.calls.length, 3);
});
