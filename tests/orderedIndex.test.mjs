import test from "node:test";
import assert from "node:assert/strict";
import MockRedis from "ioredis-mock";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 判据：有序索引「跳表读 + Redis 镜像写」在三种环境下都正确，且状态如实：
 * - 没配置 URL：redis = "off"，读路径完全可用；
 * - Redis 可用（ioredis-mock 复用的成熟实现）：镜像写进同一个 ZSET，命令语义与 ioredis 一致；
 * - 连不上 / 写失败：redis = "degraded" 并记原因，读路径不阻塞，失败后不再重试放大延迟。
 *
 * 反面样本（能红）：把 degraded 写成 connected；写失败后继续重试（failures 会 >1）。
 */

const plain = (value) => JSON.parse(JSON.stringify(value));

const loadWith = (RedisExport) => loadTsCommonJs("src/main/indexing/orderedIndex.ts", { stubs: { ioredis: { __esModule: true, default: RedisExport } } });

test("没配置 Redis：状态是 off，读路径与跳表完全一致", { timeout: 20000 }, () => {
	const { OrderedIndex } = loadWith(MockRedis);
	const index = new OrderedIndex("k");
	index.add("b", 2);
	index.add("a", 1);
	assert.deepEqual(plain(index.rangeByRank(0, -1)), [
		{ member: "a", score: 1 },
		{ member: "b", score: 2 },
	]);
	assert.equal(index.rankOf("b"), 1);
	assert.deepEqual(plain(index.status()), {
		backend: "skiplist",
		redis: "off",
		mirroredWrites: 0,
		mirrorFailures: 0,
		size: 2,
	});
});

test("Redis 可用：ping 成功才 connected，写操作真的进了 ZSET", { timeout: 20000 }, async () => {
	const shared = new MockRedis({ lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 1 });
	function SharedRedis() {
		return shared;
	}
	const { OrderedIndex } = loadWith(SharedRedis);
	const index = new OrderedIndex("sess", { redisUrl: "redis://127.0.0.1:6379/0" });
	assert.equal(await index.connectMirror(), true);
	assert.equal(index.status().redis, "connected");
	index.add("m1", 10);
	index.add("m2", 20);
	index.add("m1", 5);
	index.remove("m2");
	await index.flushMirror();
	assert.deepEqual(plain(await shared.zrange("sess", 0, -1, "WITHSCORES")), ["m1", "5"]);
	assert.equal(index.status().mirroredWrites, 4);
	assert.equal(index.status().mirrorFailures, 0);
	await index.close();
});

test("连不上 Redis：降级并记原因，读路径照常工作", { timeout: 20000 }, async () => {
	class RefusedRedis {
		connect() {
			return Promise.reject(new Error("ECONNREFUSED 127.0.0.1:6379"));
		}
		ping() {
			return Promise.reject(new Error("ECONNREFUSED"));
		}
		disconnect() {}
	}
	const { OrderedIndex } = loadWith(RefusedRedis);
	const index = new OrderedIndex("k", { redisUrl: "redis://127.0.0.1:6379" });
	assert.equal(await index.connectMirror(), false);
	const status = index.status();
	assert.equal(status.redis, "degraded");
	assert.ok(status.reason && status.reason.includes("ECONNREFUSED"), "降级必须带原始原因");
	index.add("x", 5);
	assert.equal(index.rankOf("x"), 0);
});

test("写失败一次即降级，之后不再重试", { timeout: 20000 }, async () => {
	let zaddCalls = 0;
	const shared = new MockRedis({ lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 1 });
	shared.zadd = () => {
		zaddCalls += 1;
		throw new Error("READONLY You can't write against a read only replica.");
	};
	function SharedRedis() {
		return shared;
	}
	const { OrderedIndex } = loadWith(SharedRedis);
	const index = new OrderedIndex("k", { redisUrl: "redis://127.0.0.1:6379" });
	assert.equal(await index.connectMirror(), true);
	index.add("a", 1);
	await index.flushMirror();
	assert.equal(index.status().mirrorFailures, 1);
	assert.equal(index.status().redis, "degraded");
	for (let step = 0; step < 5; step += 1) index.add("m" + step, step + 2);
	await index.flushMirror();
	assert.equal(zaddCalls, 1, "降级后不得继续调用 Redis");
	assert.equal(index.size, 6, "读路径不受镜像影响");
	await index.close();
});
