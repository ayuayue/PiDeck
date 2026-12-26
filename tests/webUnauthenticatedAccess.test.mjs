import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { mobileLoopbackReady } from "./helpers/mobileLoopbackReady.mjs";

/**
 * 关闭 Web 令牌鉴权时的 /api 防线（WebUnauthenticatedAccess）：
 * 任意网页的跨域请求与 DNS rebinding 都不能驱动 Agent；非浏览器客户端与同源页面照常可用；
 * 鉴权开启时行为不变（跨域客户端靠令牌）。
 */
function loadGuard() {
	return loadTsCommonJs("src/main/web/WebUnauthenticatedAccess.ts");
}

async function withManager(context, requiresAuth, run) {
	const { WebServiceManager } = loadTsCommonJs("src/main/web/WebServiceManager.ts", { globals: { fetch: globalThis.fetch } });
	const manager = new WebServiceManager({ subscribePiEvents: () => () => undefined });
	await manager.start("127.0.0.1", 0, requiresAuth);
	try {
		await mobileLoopbackReady(context, manager.server);
		await run({ manager, port: manager.current.port });
	} finally {
		await manager.stop();
	}
}

/** 用 node:http 发请求：fetch 不允许自定义 Host / Origin / Sec-Fetch-Site，模拟不了浏览器与 rebinding。 */
function request(port, { method = "GET", path = "/api/nope", headers = {} } = {}) {
	return new Promise((resolve, reject) => {
		const req = http.request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
			res.resume();
			res.on("end", () => resolve(res.statusCode));
		});
		req.on("error", reject);
		req.end();
	});
}

test("isRebindingSafeHost 只放行 IP 字面量、localhost、单标签主机名与 .local", () => {
	const { isRebindingSafeHost } = loadGuard();
	for (const host of ["127.0.0.1:8765", "192.168.1.20:8765", "100.64.0.1", "[::1]:8765", "localhost:8765", "app.localhost", "mypc:8765", "mypc.local:8765"]) {
		assert.equal(isRebindingSafeHost(host), true, host);
	}
	for (const host of [undefined, "", "evil.example:8765", "127.0.0.1.nip.io", "box.tail.ts.net", "abc.trycloudflare.com", "bad host"]) {
		assert.equal(isRebindingSafeHost(host), false, String(host));
	}
});

test("isSameOriginOrNonBrowser 拒绝跨站 Fetch Metadata、异源与 null Origin", () => {
	const { isSameOriginOrNonBrowser } = loadGuard();
	const req = (headers) => ({ headers: { host: "127.0.0.1:8765", ...headers } });
	assert.equal(isSameOriginOrNonBrowser(req({})), true);
	assert.equal(isSameOriginOrNonBrowser(req({ origin: "http://127.0.0.1:8765", "sec-fetch-site": "same-origin" })), true);
	assert.equal(isSameOriginOrNonBrowser(req({ "sec-fetch-site": "none" })), true);
	assert.equal(isSameOriginOrNonBrowser(req({ origin: "https://evil.example" })), false);
	assert.equal(isSameOriginOrNonBrowser(req({ origin: "http://127.0.0.1:9999" })), false);
	assert.equal(isSameOriginOrNonBrowser(req({ origin: "null" })), false);
	assert.equal(isSameOriginOrNonBrowser(req({ "sec-fetch-site": "cross-site" })), false);
	assert.equal(isSameOriginOrNonBrowser(req({ "sec-fetch-site": "same-site" })), false);
});

test("鉴权关闭：跨站浏览器请求与域名 Host 一律 403，同源与非浏览器客户端照常", async (context) => {
	await withManager(context, false, async ({ port }) => {
		const self = `127.0.0.1:${port}`;
		// 非浏览器客户端（curl / 脚本）：不带 Origin 与 Fetch Metadata
		assert.equal(await request(port), 404);
		// 本服务自己的页面
		assert.equal(await request(port, { method: "POST", headers: { origin: `http://${self}`, "sec-fetch-site": "same-origin", "content-type": "application/json" } }), 404);
		assert.equal(await request(port, { headers: { host: `localhost:${port}`, "sec-fetch-site": "same-origin" } }), 404);
		// 任意网页的跨域请求（含 no-cors 的 <img> / 表单，只有 Fetch Metadata）
		assert.equal(await request(port, { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" } }), 403);
		assert.equal(await request(port, { headers: { "sec-fetch-site": "cross-site" } }), 403);
		// DNS rebinding：浏览器眼里同源，但 Host 是攻击者域名
		assert.equal(await request(port, { headers: { host: `rebind.evil.example:${port}`, origin: `http://rebind.evil.example:${port}`, "sec-fetch-site": "same-origin" } }), 403);
		// 健康检查不受影响
		assert.equal(await request(port, { path: "/api/health", headers: { origin: "https://evil.example" } }), 200);
	});
});

test("鉴权开启：跨域客户端凭令牌照常访问（行为不变）", async (context) => {
	await withManager(context, true, async ({ manager, port }) => {
		const authorization = `Bearer ${manager.current.token}`;
		assert.equal(await request(port, { headers: { origin: "https://client.example", host: `pideck.example.com:${port}`, authorization } }), 404);
		assert.equal(await request(port, { headers: { origin: "https://client.example" } }), 401);
	});
});
