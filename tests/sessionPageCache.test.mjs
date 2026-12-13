import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 判据：会话页缓存（进程内 Redis）的存取、LRU 淘汰、坏值清理。
 *
 * 反面样本（能红）：
 * - 淘汰不按最近使用：先写 a,b，读 a，再写 c，b 必须被淘汰；
 * - 坏值留在缓存里：写入坏 JSON 后 get 必须返回 undefined 且键被删除。
 */
const { SessionPageCache } = loadTsCommonJs("src/main/pi/sessionReader/sessionPageCache.ts");
const KEY = (k) => "pideck:page:" + k;
const page = (n) => ({ messages: [{ id: "m" + n, role: "user", text: "x" }], total: 100, nextBefore: n, indexVersion: "v1" });

test("存取与命中", async () => {
	const cache = new SessionPageCache({ capacity: 3 });
	await cache.clear();
	await cache.set(KEY("a"), page(1));
	assert.deepEqual(JSON.parse(JSON.stringify(await cache.get(KEY("a")))), page(1));
	assert.equal(await cache.has(KEY("a")), true);
	assert.equal(await cache.get(KEY("missing")), undefined);
});

test("按容量淘汰最久未用", async () => {
	const cache = new SessionPageCache({ capacity: 2 });
	await cache.clear();
	await cache.set(KEY("a"), page(1));
	await cache.set(KEY("b"), page(2));
	await cache.get(KEY("a"));
	await cache.set(KEY("c"), page(3));
	assert.equal(await cache.has(KEY("b")), false, "最久未用的 b 应被淘汰");
	assert.equal(await cache.has(KEY("a")), true);
	assert.equal(await cache.has(KEY("c")), true);
	assert.equal(await cache.size(), 2);
});

test("delete 与 clear 都同时清使用序", async () => {
	const cache = new SessionPageCache({ capacity: 4 });
	await cache.clear();
	await cache.set(KEY("a"), page(1));
	await cache.set(KEY("b"), page(2));
	await cache.delete(KEY("a"));
	assert.equal(await cache.has(KEY("a")), false);
	assert.equal(await cache.size(), 1);
	await cache.clear();
	assert.equal(await cache.size(), 0);
	assert.equal(await cache.has(KEY("b")), false);
});

test("坏值不反复命中", async () => {
	const cache = new SessionPageCache();
	await cache.clear();
	await cache.set(KEY("bad"), page(1));
	const client = cache.client;
	await client.set(KEY("bad"), "{not json");
	assert.equal(await cache.get(KEY("bad")), undefined);
	assert.equal(await cache.has(KEY("bad")), false, "坏值应被删掉");
});
