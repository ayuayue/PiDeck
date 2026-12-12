/**
 * 会话顺序表的跨进程镜像：渲染/主进程读路径用跳表，Redis 只负责共享同一份顺序。
 *
 * 为什么要有它：会话「第几条」这份顺序信息原先只活在单个进程的 Map 里（entryId → 序号），
 * 重启或换窗口就要整份重扫 JSONL；跳到很远的轮次时更是线性 findIndex。现在：
 * - 读：SkipListIndex.rankOf/scoreOf，O(log n)（sessionDisplayPaging 已改用跳表）；
 * - 共享：每次索引重建，把整份顺序写进 Redis ZSET（写穿），键 pideck:session:<path>:pos。
 *
 * 降级契约（不假报）：
 * - 没配 PIDECK_REDIS_URL → 镜像 "off"，不连、不写，读路径完全正常；
 * - 配了但连不上/写失败 → 镜像 "degraded" 并记原因，本地跳表照常工作。
 */
import type { PositionLookup } from "../../shared/indexing/skipList";
import { OrderedIndex, redisUrlFromEnv, type OrderedIndexStatus } from "./orderedIndex";

/** 同时保留镜像的会话上限：会话切得多了，旧会话的 ZSET 句柄要能被回收。 */
const MAX_MIRRORED_SESSIONS = 32;

export type SessionPositionMirrorSummary = {
	sessions: number;
	redis: OrderedIndexStatus["redis"];
	reason?: string;
	mirroredWrites: number;
	mirrorFailures: number;
};

class SessionPositionIndexRegistry {
	private readonly bySession = new Map<string, OrderedIndex>();
	/** 上次发布进镜像的那份顺序表：同一个对象再发布一次就是空操作。 */
	private readonly lastPublished = new Map<string, PositionLookup>();
	private readonly redisUrl = redisUrlFromEnv();

	/** 把会话当前的顺序表发布到镜像；缓存命中时重复调用是空操作。 */
	publish(sessionPath: string, positions: PositionLookup): void {
		if (this.lastPublished.get(sessionPath) === positions) return;
		if (this.redisUrl) this.indexFor(sessionPath).replaceAll(positions.toEntries());
		else if (!this.lastPublished.has(sessionPath) && this.lastPublished.size >= MAX_MIRRORED_SESSIONS) {
			const oldest = this.lastPublished.keys().next();
			if (!oldest.done) this.lastPublished.delete(oldest.value);
		}
		this.lastPublished.set(sessionPath, positions);
	}

	/** 镜像里某条目的序号（诊断与跨进程读取用）；没发布过就是 undefined。 */
	positionOf(sessionPath: string, member: string): number | undefined {
		return this.lastPublished.get(sessionPath)?.get(member);
	}

	summary(): SessionPositionMirrorSummary {
		let mirroredWrites = 0;
		let mirrorFailures = 0;
		let redis: OrderedIndexStatus["redis"] = "off";
		let reason: string | undefined;
		for (const index of this.bySession.values()) {
			const status = index.status();
			mirroredWrites += status.mirroredWrites;
			mirrorFailures += status.mirrorFailures;
			// 任何会话进入 degraded 都算 degraded：不要用别的会话的 connected 掩盖失败。
			if (status.redis === "degraded") {
				redis = "degraded";
				reason = status.reason ?? reason;
			} else if (status.redis === "connected" && redis === "off") {
				redis = "connected";
			}
		}
		return { sessions: this.lastPublished.size, redis, ...(reason ? { reason } : {}), mirroredWrites, mirrorFailures };
	}

	private indexFor(sessionPath: string): OrderedIndex {
		const existing = this.bySession.get(sessionPath);
		if (existing) return existing;
		// 连接是惰性的：OrderedIndex 只在第一次写镜像时建客户端。
		const created = new OrderedIndex(`pideck:session:${sessionPath}:pos`, { redisUrl: this.redisUrl });
		this.bySession.set(sessionPath, created);
		this.lastPublished.delete(sessionPath);
		this.trim();
		return created;
	}

	private trim(): void {
		while (this.bySession.size > MAX_MIRRORED_SESSIONS) {
			const oldest = this.bySession.keys().next();
			if (oldest.done) return;
			const index = this.bySession.get(oldest.value);
			this.bySession.delete(oldest.value);
			this.lastPublished.delete(oldest.value);
			// 关闭只影响镜像连接；读路径已随会话索引一起释放。
			void index?.close().catch(() => undefined);
		}
	}
}

export const sessionPositionIndexes = new SessionPositionIndexRegistry();
