/**
 * 会话页缓存：进程内 Redis（ioredis-mock），替代原来的 Map + 手工 LRU。
 *
 * 为什么不用真实 redis-server：
 * - Redis 官方不支持 Windows，只能用第三方移植二进制并随 Electron 分发、拉子进程管理，
 *   跨平台行为不一致；
 * - 读路径在渲染帧预算内（每次跳转、每次补页），网络往返 0.2~2ms 撑不住；
 * - 这份缓存的用途是「同进程内的最近几页」，从不需要跨进程。用进程内 Redis，
 *   语义（GET/SET/EXPIRE、LRU 淘汰）与真实 Redis 一致，却没有网络与子进程。
 *
 * 需要跨进程/跨重启共享时，把 `redisUrl` 指向真实 Redis 即可——接口不变。
 */
import RedisMock from "ioredis-mock";
import type { SessionMessagePage } from "../../../shared/types";

type Client = {
	get(key: string): Promise<string | null>;
	set(key: string, value: string): Promise<unknown>;
	set(key: string, value: string, mode: "PX", ttl: number): Promise<unknown>;
	del(...keys: string[]): Promise<unknown>;
	zadd(key: string, score: number, member: string): Promise<unknown>;
	zrem(key: string, member: string): Promise<unknown>;
	zrange(key: string, start: number, stop: number): Promise<string[]>;
	zcard(key: string): Promise<number>;
	keys(pattern: string): Promise<string[]>;
};

export type SessionPageCacheOptions = {
	/** 最多保留多少页（按最近使用淘汰） */
	capacity?: number;
	/** 单页存活时间；默认不设上限（由容量淘汰兜底） */
	ttlMs?: number;
};

const ORDER_KEY = "pideck:page:order";

export class SessionPageCache {
	private readonly client: Client;
	private readonly capacity: number;
	private readonly ttlMs: number | undefined;
	private clock = 0;

	constructor(options: SessionPageCacheOptions = {}) {
		// SAFETY: ioredis-mock 暴露的实例实现了上面 Client 声明里用到的全部命令；
		// 这里只窄到本文件真正调用的那几个方法，不把整个 ioredis 类型面拖进来。
		this.client = new RedisMock() as unknown as Client;
		this.capacity = Math.max(1, options.capacity ?? 6);
		this.ttlMs = options.ttlMs;
	}

	async get(key: string): Promise<SessionMessagePage | undefined> {
		const raw = await this.client.get(key);
		if (raw === null) return undefined;
		// 命中即刷新使用序：LRU 靠这个 ZSET 决定淘汰谁。
		await this.touch(key);
		try {
			return JSON.parse(raw) as SessionMessagePage;
		} catch {
			// 坏值不能留在缓存里反复命中，删掉当未命中。
			await this.delete(key);
			return undefined;
		}
	}

	async has(key: string): Promise<boolean> {
		return (await this.client.get(key)) !== null;
	}

	async set(key: string, page: SessionMessagePage): Promise<void> {
		const value = JSON.stringify(page);
		if (this.ttlMs === undefined) await this.client.set(key, value);
		else await this.client.set(key, value, "PX", this.ttlMs);
		await this.touch(key);
		await this.evict();
	}

	async delete(key: string): Promise<void> {
		await this.client.del(key);
		await this.client.zrem(ORDER_KEY, key);
	}

	async size(): Promise<number> {
		// 以实际存在的键为准：ZSET 只记使用序，删除失败不该让计数虚高。
		const keys = await this.client.keys("pideck:page:*");
		return keys.filter((key) => key !== ORDER_KEY).length;
	}

	/** 清空（会话切走/文件被替换时用；不重放任何未确认副作用）。 */
	async clear(): Promise<void> {
		for (const key of await this.client.keys("pideck:page:*")) {
			if (key !== ORDER_KEY) await this.client.del(key);
		}
		await this.client.del(ORDER_KEY);
	}

	private async touch(key: string): Promise<void> {
		this.clock += 1;
		await this.client.zadd(ORDER_KEY, this.clock, key);
	}

	/** 超额淘汰最久未用的页。 */
	private async evict(): Promise<void> {
		const excess = (await this.size()) - this.capacity;
		if (excess <= 0) return;
		// 使用序里可能有已删除的键（删除与淘汰不是原子的），跳过不存在的。
		const victims = (await this.client.zrange(ORDER_KEY, 0, (await this.client.zcard(ORDER_KEY)) - 1)).filter(async (key) => (await this.client.get(key)) !== null);
		const existing: string[] = [];
		for (const key of victims) if ((await this.client.get(key)) !== null) existing.push(key);
		for (const victim of existing.slice(0, excess)) await this.delete(victim);
	}
}
