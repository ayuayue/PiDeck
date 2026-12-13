/**
 * 有序索引门面：本地跳表做读路径，Redis（ioredis）做可选镜像（写穿）。
 *
 * 为什么读不走 Redis：定位/滑动窗口在渲染帧里被调用（每次跳转、每次补页、每帧算窗口），
 * 一次 Redis 往返就是 0.2~2ms 的抖动，帧预算撑不住；跳表把读压到微秒级。
 * Redis 的价值在**跨进程/跨重启共享同一份顺序**，因此只镜像写，读始终本地。
 *
 * 依赖取舍：客户端用 ioredis（成熟实现，支持重连/离线队列/集群），不再自写 RESP 协议。
 *
 * 降级契约（不许假报）：
 * - 没有配置 URL → redis: "off"（默认形态，不算降级）；
 * - 配了但连不上 / 一次镜像失败 → redis: "degraded" + 原因；
 * - 只有 ping 成功后才可能上报 "connected"。
 * 无论 Redis 处于哪种状态，读路径与写路径都照常工作。
 */
import Redis from "ioredis";
import { SkipListIndex, type OrderedEntry } from "../../shared/indexing/skipList";

export type RedisMirrorState = "off" | "connected" | "degraded";

export type OrderedIndexStatus = {
	backend: "skiplist";
	redis: RedisMirrorState;
	reason?: string;
	mirroredWrites: number;
	mirrorFailures: number;
	size: number;
};

export type OrderedIndexOptions = {
	/** 显式给出的 Redis 地址；不传则永不连接（默认形态）。 */
	redisUrl?: string;
	connectTimeoutMs?: number;
};

/** 从环境变量读 Redis 地址：只有显式配置才会启用镜像。 */
export function redisUrlFromEnv(env: Record<string, string | undefined> = process.env): string | undefined {
	const raw = env.PIDECK_REDIS_URL;
	return raw && raw.trim() ? raw.trim() : undefined;
}

type RedisClient = InstanceType<typeof Redis>;

const makeClient = (url: string, connectTimeoutMs: number): RedisClient =>
	new Redis(url, {
		lazyConnect: true,
		connectTimeout: connectTimeoutMs,
		maxRetriesPerRequest: 1,
		// 离线队列会让「Redis 不在」时每次写都排队等超时，直接把界面拖慢；宁可立刻失败降级。
		enableOfflineQueue: false,
	});

export class OrderedIndex {
	private readonly list = new SkipListIndex();
	private readonly key: string;
	private readonly options: OrderedIndexOptions;
	private mirror: RedisClient | null = null;
	private mirrorState: RedisMirrorState = "off";
	private mirrorReason: string | undefined;
	private mirroredWrites = 0;
	private mirrorFailures = 0;
	private mirrorQueue: Promise<void> = Promise.resolve();

	constructor(key: string, options: OrderedIndexOptions = {}) {
		this.key = key;
		this.options = options;
	}

	/** 跳表读路径：新增/更新成员。返回值语义同 ZADD 的新增个数。 */
	add(member: string, score: number): boolean {
		const added = this.list.add(member, score);
		this.mirrorWrite((client) => client.zadd(this.key, String(score), member));
		return added;
	}

	remove(member: string): boolean {
		const removed = this.list.remove(member);
		if (removed) this.mirrorWrite((client) => client.zrem(this.key, member));
		return removed;
	}

	scoreOf(member: string): number | undefined {
		return this.list.scoreOf(member);
	}

	rankOf(member: string): number {
		return this.list.rankOf(member);
	}

	at(rank: number): OrderedEntry | undefined {
		return this.list.at(rank);
	}

	rangeByRank(start: number, stop: number): OrderedEntry[] {
		return this.list.rangeByRank(start, stop);
	}

	/** 用一份新快照替换整份索引（会话重读后重建）：本地跳表先清后建，镜像端 DEL + 重写。 */
	replaceAll(entries: readonly OrderedEntry[]): void {
		this.list.clear();
		for (const entry of entries) this.list.add(entry.member, entry.score);
		this.mirrorWrite(async (client) => {
			const pipeline = client.pipeline();
			pipeline.del(this.key);
			for (const entry of entries) pipeline.zadd(this.key, String(entry.score), entry.member);
			await pipeline.exec();
		});
	}
	rangeByScore(min: number, max: number, limit?: number): OrderedEntry[] {
		return this.list.rangeByScore(min, max, limit);
	}

	get size(): number {
		return this.list.size;
	}

	status(): OrderedIndexStatus {
		return {
			backend: "skiplist",
			redis: this.mirrorState,
			...(this.mirrorReason ? { reason: this.mirrorReason } : {}),
			mirroredWrites: this.mirroredWrites,
			mirrorFailures: this.mirrorFailures,
			size: this.list.size,
		};
	}

	/** 显式建立 Redis 镜像连接；失败只降级，不抛（调用点不该因缓存挂掉）。 */
	async connectMirror(): Promise<boolean> {
		if (this.mirror) return true;
		const url = this.options.redisUrl;
		if (!url) {
			this.mirrorState = "off";
			return false;
		}
		const client = makeClient(url, this.options.connectTimeoutMs ?? 1500);
		try {
			await client.connect();
			const pong = await client.ping();
			if (pong !== "PONG") throw new Error("REDIS_PING_FAILED");
			this.mirror = client;
			this.mirrorState = "connected";
			this.mirrorReason = undefined;
			return true;
		} catch (error) {
			this.mirrorState = "degraded";
			this.mirrorReason = error instanceof Error ? error.message : String(error);
			client.disconnect();
			return false;
		}
	}

	/** 等镜像队列排空（测试与关停时用；镜像失败已被吞掉）。 */
	async flushMirror(): Promise<void> {
		await this.mirrorQueue;
	}

	async close(): Promise<void> {
		await this.flushMirror();
		const client = this.mirror;
		this.mirror = null;
		if (client) client.disconnect();
		if (this.mirrorState === "connected") this.mirrorState = "off";
	}

	private mirrorWrite(operation: (client: RedisClient) => Promise<unknown>): void {
		const client = this.mirror;
		if (!client) return;
		this.mirrorQueue = this.mirrorQueue.then(async () => {
			if (this.mirrorState === "degraded") return;
			try {
				await operation(client);
				this.mirroredWrites += 1;
			} catch (error) {
				// 一次失败就停：继续重试只会让每次写都等超时，把「缓存坏了」放大成「界面卡了」。
				this.mirrorFailures += 1;
				this.mirrorState = "degraded";
				this.mirrorReason = error instanceof Error ? error.message : String(error);
			}
		});
	}
}

/** 供诊断面板/日志使用的只读快照（不含连接对象）。 */
export function describeOrderedIndex(index: OrderedIndex): string {
	const status = index.status();
	return status.backend + "/redis:" + status.redis + "/size:" + status.size + (status.reason ? "/" + status.reason : "");
}
