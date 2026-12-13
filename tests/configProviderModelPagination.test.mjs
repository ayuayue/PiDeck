import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function harness(respond) {
	const calls = [];
	const { fetchProviderModelListing } = loadTsCommonJs("src/main/config/providerModelPagination.ts", {
		stubs: {
			"../modelHttp/request": {
				modelHttpRequest: async (url, options) => {
					calls.push({ url, options });
					const body = respond(new URL(url), calls.length);
					return body?.error || body?.raw !== undefined
						? body
						: {
								status: 200,
								statusText: "OK",
								raw: JSON.stringify(body),
								truncated: false,
								header: () => "application/json",
							};
				},
			},
			"../logging/sharedLogger": { getAppLogger: () => null },
		},
	});
	const run = (overrides = {}) =>
		fetchProviderModelListing({
			baseUrl: "https://provider.test",
			apiType: "anthropic-messages",
			normalizedApi: "anthropic-messages",
			buildRequests: () => ["/v1/models", "/models"].map((path) => ({ url: `https://provider.test${path}`, headers: {} })),
			parseModels: (body) => body.data ?? [],
			redactUrl: (url) => url,
			translate: (key) => key,
			...overrides,
		});
	return { calls, run };
}

const model = { id: "z", name: "Zulu" };

test("one listing shares a twenty-request budget across fallback candidates", async () => {
	const h = harness((url, n) =>
		n === 19
			? { error: "timeout" }
			: {
					data: [model],
					has_more: true,
					last_id: `${url.pathname}-${n}`,
				},
	);
	const result = await h.run();
	assert.equal(result.success, false);
	assert.equal(result.models, undefined);
	assert.equal(h.calls.length, 20);
	assert.match(result.debugDetails, /page limit/);
});

test("fallback candidates cannot reset the aggregate four-MiB response budget", async () => {
	const padding = "x".repeat(2200 * 1024);
	const h = harness((url, n) =>
		n === 2
			? { error: "timeout" }
			: {
					data: [model],
					padding,
					...(url.pathname === "/v1/models" ? { has_more: true, last_id: "next" } : {}),
				},
	);
	const result = await h.run();
	assert.equal(result.success, false);
	assert.equal(result.models, undefined);
	assert.equal(h.calls.length, 3);
	assert.match(result.debugDetails, /total bytes/);
});

test("opaque URL-shaped cursors stay in the original origin and preserve duplicate rows", async () => {
	const cursor = "https://attacker.test/path?token=secret";
	const h = harness((url, n) => {
		assert.equal(url.origin, "https://provider.test");
		if (n === 1) return { data: [model], has_more: true, last_id: cursor };
		assert.equal(url.searchParams.get("after_id"), cursor);
		return { data: [{ id: "a", name: "Alpha" }, model], has_more: false };
	});
	const result = await h.run();
	assert.equal(result.success, true);
	assert.deepEqual(
		Array.from(result.models, (row) => row.id),
		["a", "z", "z"],
	);
	assert.equal(h.calls.length, 2);
});

test("malformed continuation fails closed rather than hiding behind a fallback success", async () => {
	const h = harness(() => ({ data: [model], has_more: true }));
	const result = await h.run();
	assert.equal(result.success, false);
	assert.equal(result.models, undefined);
	assert.equal(h.calls.length, 1);
	assert.match(result.debugDetails, /last_id/);
});

test("Google page-two URLs and provider header echoes redact form-encoded API keys", async () => {
	const secret = "secret +/&中文";
	const encoded = new URLSearchParams({ key: secret }).toString().slice(4);
	for (const html of [false, true]) {
		let calls = 0;
		const logs = [];
		const { ConfigManager } = loadTsCommonJs("src/main/config/ConfigManager.ts", {
			stubs: {
				"../logging/sharedLogger": { getAppLogger: () => ({ warn: (...args) => logs.push(args) }) },
				"../modelHttp/request": {
					modelHttpRequest: async () => {
						calls += 1;
						return {
							status: 200,
							statusText: "OK",
							truncated: false,
							raw: JSON.stringify({ models: [{ name: "models/a" }], ...(calls === 1 ? { nextPageToken: "next" } : {}) }),
							header: () => (html && calls === 2 ? `text/html; reflected=${encoded}` : "application/json"),
						};
					},
				},
			},
		});
		const result = await new ConfigManager(undefined, (key) => key).fetchProviderModels("https://provider.test", secret, "google-generative-ai");
		assert.equal(result.success, !html);
		assert.equal(calls, 2);
		const serialized = JSON.stringify({ result, logs });
		for (const variant of [secret, encodeURIComponent(secret), encoded]) assert.ok(!serialized.includes(variant));
	}
});

test("unsupported protocols do not even construct provider requests", async () => {
	const h = harness(() => {
		throw new Error("must not request");
	});
	const result = await h.run({
		apiType: "google-vertex",
		buildRequests: () => {
			throw new Error("must not construct");
		},
	});
	assert.equal(result.success, false);
	assert.equal(result.error, "mainConfig.fetchModelsUnsupportedApi");
	assert.equal(h.calls.length, 0);
});
