import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function loadModule() {
	return loadTsCommonJs("src/main/extensions/piPackageCatalog.ts");
}

function fixtureHtml() {
	return readFileSync("tests/fixtures/piDevPackagesPage1.html", "utf8");
}

test("parsePackageCatalogHtml 解析真实目录页：卡片数量与字段完整", () => {
	const mod = loadModule();
	const items = mod.parsePackageCatalogHtml(fixtureHtml());
	// 真实页 50 张卡片，全部应被解析
	assert.equal(items.length, 50);
	const first = items[0];
	assert.equal(first.name, "pi-mcp-adapter");
	assert.equal(first.description, "MCP (Model Context Protocol) adapter extension for Pi coding agent");
	assert.equal(first.author, "nicopreme");
	// vm 跨 realm：数组原型不同，deepEqual 会报 reference-equal，用 join 比较
	assert.equal(first.types.join(","), "extension");
	assert.equal(first.downloadsPerMonth, 761442);
	assert.equal(typeof first.publishedAt, "number");
	assert.ok(first.publishedAt > 0);
	assert.equal(first.npmUrl, "https://www.npmjs.com/package/pi-mcp-adapter");
	assert.equal(first.githubUrl, "https://github.com/nicobailon/pi-mcp-adapter");
	assert.equal(first.installSource, "npm:pi-mcp-adapter");
	assert.ok(first.pageUrl.includes("/packages/pi-mcp-adapter"));
	assert.ok(first.searchText.includes("pi-mcp-adapter"));
});

test("parsePackageCatalogHtml 空 HTML 返回空数组", () => {
	const mod = loadModule();
	assert.equal(mod.parsePackageCatalogHtml("").length, 0);
	assert.equal(mod.parsePackageCatalogHtml("<html><body>no cards</body></html>").length, 0);
});

test("parsePackageCatalogHtml 跳过缺 name 的卡片且不抛错", () => {
	const mod = loadModule();
	const html = `<article data-package-card="true" data-package-search="x"><div class="packages-card-body"></div></article>
<article data-package-card="true" data-package-name="ok-pkg" data-package-types="extension" data-package-downloads="10">
  <div class="packages-card-body"><h3 class="packages-name"><a href="/packages/ok-pkg">ok-pkg</a></h3>
  <p class="packages-desc">desc</p><div class="packages-meta"><span>author</span><span>10/mo</span><span>1d ago</span></div>
  <div class="packages-links"><a href="https://www.npmjs.com/package/ok-pkg">npm</a><a href="https://github.com/a/b">repo</a></div>
  <div class="packages-install"><code>pi install npm:ok-pkg</code></div></div></article>`;
	const items = mod.parsePackageCatalogHtml(html);
	assert.equal(items.length, 1);
	assert.equal(items[0].name, "ok-pkg");
});

test("parsePackageCatalogHtml 解码 HTML 实体（&amp; 与 &#x27;）", () => {
	const mod = loadModule();
	const html = `<article data-package-card="true" data-package-name="a&amp;b" data-package-types="extension">
  <div class="packages-card-body"><h3 class="packages-name"><a href="/packages/a&amp;b">a&amp;b</a></h3>
  <p class="packages-desc">x &amp; y</p><div class="packages-meta"><span>a &#x27;b&#x27;</span></div></div></article>`;
	const items = mod.parsePackageCatalogHtml(html);
	assert.equal(items[0].name, "a&b");
	assert.equal(items[0].description, "x & y");
	assert.equal(items[0].author, "a 'b'");
});

test("parseCatalogIndexMeta 取真实页的 total / lastPage", () => {
	const mod = loadModule();
	const meta = mod.parseCatalogIndexMeta(fixtureHtml());
	// 真实页：1-50 / 3112 (of 5291)，翻页链接最大 page=63
	assert.equal(meta.rangeStart, 1);
	assert.equal(meta.rangeEnd, 50);
	assert.equal(meta.total, 3112);
	assert.equal(meta.lastPage, 63);
});

test("parseCatalogIndexMeta 无计数时 lastPage 兜底为 1", () => {
	const mod = loadModule();
	// vm 跨 realm：对象原型不同，逐字段断言避免 deepEqual 原型比较失败
	const meta = mod.parseCatalogIndexMeta("<html></html>");
	assert.equal(meta.lastPage, 1);
	assert.equal(meta.total, undefined);
});

test("catalogPageUrl 按查询参数拼 URL，默认值不重复携带", () => {
	const mod = loadModule();
	assert.equal(mod.catalogPageUrl({}), "https://pi.dev/packages");
	assert.equal(mod.catalogPageUrl({ page: 1 }), "https://pi.dev/packages");
	assert.equal(mod.catalogPageUrl({ page: 2, query: "mcp", type: "extension", sort: "downloads" }), "https://pi.dev/packages?page=2&name=mcp&type=extension");
	assert.equal(mod.catalogPageUrl({ query: "mcp", sort: "recent" }), "https://pi.dev/packages?name=mcp&sort=recent");
});

test("getPiPackageCatalog 首屏正常返回并填充 total/lastPage/pageSize", async () => {
	const mod = loadModule();
	mod.resetPiPackageCatalogCache();
	let called = 0;
	const fetchImpl = async (url) => {
		called += 1;
		assert.equal(url, "https://pi.dev/packages?type=extension");
		return {
			ok: true,
			status: 200,
			text: async () => fixtureHtml(),
		};
	};
	const catalog = await mod.getPiPackageCatalog({ page: 1, type: "extension", fetchImpl, now: () => 1_000_000 });
	assert.equal(called, 1);
	assert.equal(catalog.items.length, 50);
	assert.equal(catalog.total, 3112);
	assert.equal(catalog.lastPage, 63);
	assert.equal(catalog.pageSize, 50);
	assert.equal(catalog.fromCache, false);
	assert.equal(catalog.generatedAt, 1_000_000);
});

test("getPiPackageCatalog 缓存命中：同参数二次请求不再发网络", async () => {
	const mod = loadModule();
	mod.resetPiPackageCatalogCache();
	let called = 0;
	const fetchImpl = async () => {
		called += 1;
		return { ok: true, status: 200, text: async () => fixtureHtml() };
	};
	await mod.getPiPackageCatalog({ page: 1, fetchImpl, now: () => 1_000_000 });
	const second = await mod.getPiPackageCatalog({ page: 1, fetchImpl, now: () => 1_000_000 + 60_000 });
	assert.equal(called, 1);
	assert.equal(second.fromCache, true);
});

test("getPiPackageCatalog 缓存过期后重新请求；refresh 强制跳过缓存", async () => {
	const mod = loadModule();
	mod.resetPiPackageCatalogCache();
	let called = 0;
	const fetchImpl = async () => {
		called += 1;
		return { ok: true, status: 200, text: async () => fixtureHtml() };
	};
	await mod.getPiPackageCatalog({ page: 1, fetchImpl, now: () => 1_000_000 });
	// 超过 10 分钟 TTL → 重新请求
	await mod.getPiPackageCatalog({ page: 1, fetchImpl, now: () => 1_000_000 + 11 * 60_000 });
	assert.equal(called, 2);
	// refresh=true 即使未过期也重新请求
	await mod.getPiPackageCatalog({ page: 1, fetchImpl, now: () => 1_000_000 + 60_000, refresh: true });
	assert.equal(called, 3);
});

test("getPiPackageCatalog 网络失败但有旧缓存 → 回退缓存", async () => {
	const mod = loadModule();
	mod.resetPiPackageCatalogCache();
	let fail = false;
	const fetchImpl = async () => {
		if (fail) throw new Error("network down");
		return { ok: true, status: 200, text: async () => fixtureHtml() };
	};
	await mod.getPiPackageCatalog({ page: 1, fetchImpl, now: () => 1_000_000 });
	fail = true;
	const fallback = await mod.getPiPackageCatalog({ page: 1, fetchImpl, now: () => 1_000_000 + 11 * 60_000 });
	assert.equal(fallback.fromCache, true);
	assert.equal(fallback.items.length, 50);
});

test("getPiPackageCatalog 无缓存且失败 → 抛错", async () => {
	const mod = loadModule();
	mod.resetPiPackageCatalogCache();
	const fetchImpl = async () => {
		throw new Error("network down");
	};
	await assert.rejects(mod.getPiPackageCatalog({ page: 1, fetchImpl, now: () => 1_000_000 }), /network down/);
});

test("getPiPackageCatalog 首屏 0 卡片视为目录不可用 → 抛错且不缓存", async () => {
	const mod = loadModule();
	mod.resetPiPackageCatalogCache();
	let called = 0;
	const fetchImpl = async () => {
		called += 1;
		return { ok: true, status: 200, text: async () => "<html><body>empty</body></html>" };
	};
	await assert.rejects(mod.getPiPackageCatalog({ page: 1, fetchImpl, now: () => 1_000_000 }), /contained no packages/);
	// 两个源都失败不写缓存：再次调用仍发网络
	await assert.rejects(mod.getPiPackageCatalog({ page: 1, fetchImpl, now: () => 1_000_000 + 60_000 }), /contained no packages/);
	assert.equal(called, 4);
});

function npmResult(name, keywords = ["pi-package", "extension"], monthly = 12) {
	return { package: { name, keywords, description: "An example", publisher: { username: "tester" }, date: "2026-03-01T00:00:00Z" }, downloads: { monthly } };
}

function npmResponse(objects, total = objects.length) {
	return { ok: true, status: 200, text: async () => JSON.stringify({ objects, total }) };
}

const challenge = { ok: true, status: 200, text: async () => "<html><title>Just a moment...</title><script src='/cdn-cgi/challenge-platform/test'></script></html>" };

test("Cloudflare 200 验证页不能被缓存成空搜索；npm 只返回匹配的安全 Pi 包", async () => {
	const mod = loadModule();
	const calls = [];
	const fetchImpl = async (url, init) => {
		calls.push(new URL(url));
		if (calls.length === 1) return challenge;
		assert.equal(init.headers.accept, "application/json");
		assert.ok(init.signal instanceof AbortSignal);
		return npmResponse([npmResult("@test/pi-mcp"), npmResult("unrelated"), npmResult("other-mcp", ["extension"]), npmResult("pi-mcp;bad"), npmResult("pi-mcp-theme", ["pi-package", "theme"])], 15367);
	};
	const args = { query: " MCP ", type: "extension", fetchImpl };
	const result = await mod.getPiPackageCatalog(args);
	assert.equal(calls.length, 2);
	assert.equal(calls[1].origin + calls[1].pathname, "https://registry.npmjs.org/-/v1/search");
	assert.match(calls[1].searchParams.get("text"), /keywords:pi-package,extension/);
	assert.match(calls[1].searchParams.get("text"), /mcp/i);
	assert.equal(result.total, 1);
	assert.equal(result.lastPage, 1);
	assert.equal(result.items.length, 1);
	const item = result.items[0];
	assert.equal(item.installSource, "npm:@test/pi-mcp");
	assert.equal(item.pageUrl, "https://www.npmjs.com/package/@test/pi-mcp");
	assert.equal(item.author, "tester");
	assert.equal(item.downloadsPerMonth, 12);
	assert.equal(item.publishedAt, Date.parse("2026-03-01T00:00:00Z"));
	assert.equal(item.types.join(), "extension");
	assert.equal((await mod.getPiPackageCatalog(args)).fromCache, true);
	assert.equal(calls.length, 2);
});

test("HTTP 403 首屏和翻页改走 npm，按 50 条分页；刷新时官网可恢复", async () => {
	const mod = loadModule();
	let recovered = false;
	const fetchImpl = async (url) => {
		if (url.startsWith("https://pi.dev/")) return recovered ? { ok: true, status: 200, text: fixtureHtml } : { ok: false, status: 403 };
		const params = new URL(url).searchParams;
		assert.equal(params.get("size"), "50");
		return npmResponse([npmResult("pkg-" + params.get("from"))], 51);
	};
	const first = await mod.getPiPackageCatalog({ fetchImpl });
	assert.equal(first.items[0].name, "pkg-0");
	assert.equal(first.lastPage, 2);
	const second = await mod.getPiPackageCatalog({ page: 2, fetchImpl });
	assert.equal(second.items[0].name, "pkg-50");
	assert.equal(second.lastPage, 2);
	recovered = true;
	assert.equal((await mod.getPiPackageCatalog({ refresh: true, fetchImpl })).items[0].name, "pi-mcp-adapter");
});

test("npm 搜索不把热门包当作命中；真正的 pi.dev 空结果不请求 npm", async () => {
	const mod = loadModule();
	let calls = 0;
	const fetchImpl = async (url) => {
		calls++;
		if (url.includes("name=absent")) return { ok: true, status: 200, text: async () => '<div class="packages-count">0-0 / 0</div>' };
		return url.startsWith("https://pi.dev/") ? challenge : npmResponse([npmResult("popular")], 15367);
	};
	for (const query of ["absent", "zzzznotfound"]) {
		const result = await mod.getPiPackageCatalog({ query, fetchImpl });
		assert.equal(result.total, 0);
		assert.equal(result.items.length, 0);
	}
	assert.equal(calls, 3);
});

test("验证页后 npm 响应异常不缓存，已有缓存时保留旧结果", async () => {
	const mod = loadModule();
	let valid = false;
	const fetchImpl = async (url) => {
		if (url.startsWith("https://pi.dev/")) return challenge;
		return valid ? npmResponse([npmResult("pi-mcp")]) : { ok: true, status: 200, text: async () => "{}" };
	};
	const args = { query: "mcp", fetchImpl };
	await assert.rejects(mod.getPiPackageCatalog(args));
	valid = true;
	assert.equal((await mod.getPiPackageCatalog(args)).items.length, 1);
	valid = false;
	const stale = await mod.getPiPackageCatalog({ ...args, refresh: true });
	assert.equal(stale.fromCache, true);
	assert.equal(stale.stale, true);
	assert.equal(stale.source, "npm");
	assert.equal(stale.items[0].name, "pi-mcp");
});

test("官网连接超时后 npm 使用独立的请求信号", async () => {
	const mod = loadModule();
	let primary;
	const fetchImpl = async (url, { signal }) => {
		if (url.startsWith("https://pi.dev/")) {
			primary = signal;
			throw new Error("connection timed out");
		}
		assert.notEqual(signal, primary);
		return npmResponse([npmResult("pi-mcp")]);
	};
	const result = await mod.getPiPackageCatalog({ query: "mcp", fetchImpl });
	assert.equal(result.items[0].name, "pi-mcp");
});

test("npm 搜索先排序再分页，末页不按剩余条数推算页数", async () => {
	const mod = loadModule();
	const objects = Array.from({ length: 51 }, (_, index) => npmResult(`pi-mcp-${index}`, ["pi-package"], index));
	const fetchImpl = async (url) => (url.startsWith("https://pi.dev/") ? challenge : npmResponse(objects, 15367));
	const result = await mod.getPiPackageCatalog({ query: "mcp", page: 2, fetchImpl });
	assert.equal(result.lastPage, 2);
	assert.equal(result.total, 51);
	assert.equal(result.items.length, 1);
	assert.equal(result.items[0].name, "pi-mcp-0");
});

test("getPiPackageCatalog HTTP 非 2xx 抛错", async () => {
	const mod = loadModule();
	mod.resetPiPackageCatalogCache();
	const fetchImpl = async () => ({ ok: false, status: 503, text: async () => "" });
	await assert.rejects(mod.getPiPackageCatalog({ page: 1, fetchImpl, now: () => 1_000_000 }), /status 503/);
});
