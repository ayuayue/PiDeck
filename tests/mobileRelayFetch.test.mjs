import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const origin = "https://sandbox.example";
const headers = { authorization: `Bearer pdm_${"T".repeat(43)}` };
function fixture(platform = "android", available = true) {
	const requests = [],
		cancelled = [],
		web = [];
	const plugin = {
		request: async (data) => {
			requests.push(data);
			return { status: 200, body: '{"ok":true}', contentType: "application/json", etag: "v1" };
		},
		cancel: async (data) => {
			cancelled.push(data.id);
		},
	};
	const { androidRelayFetch } = loadTsCommonJs("mobile-capacitor/src/relayFetch.ts", {
		globals: {
			URL,
			Headers,
			Response,
			crypto: webcrypto,
			fetch: async (url) => {
				web.push(url);
				return new Response("web");
			},
		},
		stubs: {
			"@capacitor/core": {
				Capacitor: { getPlatform: () => platform, isPluginAvailable: () => available },
				registerPlugin: (name) => {
					assert.equal(name, "RelayHttp");
					return plugin;
				},
			},
		},
	});
	return { fetch: androidRelayFetch(origin), requests, plugin, web, cancelled };
}

test("relay JSON bridge is opt-in on Android only; SSE and files keep their transport", async () => {
	assert.equal(fixture("ios").fetch, undefined);
	assert.equal(fixture("android", false).fetch, undefined);
	const f = fixture();
	for (const path of ["/api/events", "/api/chat", "/api/sessions/1/stream", "/api/files/read"]) {
		assert.equal(await (await f.fetch(origin + path, { headers })).text(), "web");
	}
	assert.equal(f.requests.length, 0);
	assert.equal(f.web.length, 4);
});

test("bridge sends bounded API fields only and preserves status and JSON", async () => {
	const f = fixture();
	const response = await f.fetch(origin + "/api/chat?transport=poll", { method: "POST", headers: { ...headers, cookie: "omit", referer: "omit" }, body: "{}" });
	assert.deepEqual(await response.json(), { ok: true });
	assert.equal(response.headers.get("etag"), "v1");
	assert.deepEqual(Object.keys(f.requests[0]).sort(), ["authorization", "body", "id", "method", "origin", "path"]);
	assert.equal(f.requests[0].path, "/api/chat?transport=poll");
	assert.equal(f.requests[0].origin, origin);
	for (const status of [401, 403, 429, 503, 204]) {
		f.plugin.request = async () => ({ status, body: "", contentType: "application/json" });
		assert.equal((await f.fetch(origin + "/api/state", { headers })).status, status);
	}
});

test("wrong authority or missing credentials rejected before dispatch", async () => {
	const f = fixture();
	for (const url of ["https://other.example/api/state", "http://sandbox.example/api/state", origin + "/api/state?token=invalid", origin + "/other", "https://user@sandbox.example/api/state"]) {
		await assert.rejects(f.fetch(url, { headers }), /destination/);
	}
	await assert.rejects(f.fetch(origin + "/api/state"), /authorization/);
	assert.equal(f.requests.length + f.web.length, 0);
});

test("cancellation releases the request and never resends uncertain writes", async () => {
	const f = fixture();
	const controller = new AbortController();
	let id;
	f.plugin.request = (data) => {
		id = data.id;
		return new Promise(() => {});
	};
	const pending = f.fetch(origin + "/api/mobile/poll", { method: "POST", body: "{}", headers, signal: controller.signal });
	controller.abort();
	await assert.rejects(pending, { name: "AbortError" });
	assert.ok(id);
	assert.deepEqual(f.cancelled, [id]);
	let writes = 0;
	f.plugin.request = async () => {
		writes++;
		throw new Error("ambiguous transport result");
	};
	await assert.rejects(f.fetch(origin + "/api/chat?transport=poll", { method: "POST", body: "{}", headers }), /Relay request failed/);
	assert.equal(writes, 1);
	assert.equal(f.web.length, 0);
});
