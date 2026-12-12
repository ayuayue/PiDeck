type Node = {
	member: string;
	score: number;
	next: Array<Node | null>;
	/** span[i]：经第 i 层从本节点直接跳到 next[i] 时跨越的节点数（含 next[i]）。 */
	span: number[];
};

const MAX_LEVEL = 32;
const P = 0.25;

const less = (aScore: number, aMember: string, bScore: number, bMember: string): boolean => {
	if (aScore !== bScore) return aScore < bScore;
	return aMember < bMember;
};

const equal = (aScore: number, aMember: string, bScore: number, bMember: string): boolean => aScore === bScore && aMember === bMember;

const randomLevel = (): number => {
	let level = 1;
	while (level < MAX_LEVEL && Math.random() < P) level += 1;
	return level;
};

const makeHeader = (): Node => ({
	member: "",
	score: 0,
	next: new Array<Node | null>(MAX_LEVEL).fill(null),
	span: new Array<number>(MAX_LEVEL).fill(0),
});

export type OrderedEntry = { member: string; score: number };
/** 只读位置视图：Map 形状的最小接口，底层可以是跳表或 Redis 镜像。 */
export type PositionLookup = {
	get(key: string): number | undefined;
	has(key: string): boolean;
	readonly size: number;
	/** 遍历整份顺序（重建镜像用）：与 toArray 同序，score 升序、同分按 member 字典序。 */
	toEntries(): OrderedEntry[];
};

/**
 * 有序索引：Redis ZSET 语义的跳表实现（零依赖）。
 *
 * 为什么是跳表：目录/刻度/分页要「按分数排序 + 按名次取区间」两类查询。数组排序每次 O(n log n)，
 * 找名次线性 O(n)；跳表把插入、删除、改名次、取区间都压到 O(log n)，且与 Redis ZSET 的
 * 顺序（score 升序，同分按 member 字典序）、名次（0-based）、闭区间语义逐项对齐，
 * 上层可以在「内存跳表后端」与「真实 Redis 后端」之间无缝切换（见 orderedIndexStore.ts）。
 *
 * 判据：tests/skipList.test.mjs 用「有序数组模型」逐步对照 2000 次随机操作，零差异；
 * 另断言层数 ≤ MAX_LEVEL、负下标与名次区间与 Redis 一致。
 */
export class SkipListIndex {
	private readonly header = makeHeader();
	private level = 1;
	private count = 0;
	private readonly scoreByMember = new Map<string, number>();

	get size(): number {
		return this.count;
	}

	/** 当前最大层（1 起）：单测断言层数受 MAX_LEVEL 约束。 */
	get maxLevel(): number {
		return this.level;
	}

	/** 新增或更新成员；返回是否为新成员（ZADD 的「新增个数」语义）。 */
	add(member: string, score: number): boolean {
		if (!Number.isFinite(score)) throw new Error("SCORE_NOT_FINITE");
		const existing = this.scoreByMember.get(member);
		if (existing === score) return false;
		if (existing !== undefined) this.remove(member);

		const update: Node[] = new Array<Node>(MAX_LEVEL);
		const rank: number[] = new Array<number>(MAX_LEVEL).fill(0);
		let node = this.header;
		for (let i = this.level - 1; i >= 0; i -= 1) {
			rank[i] = i === this.level - 1 ? 0 : rank[i + 1];
			let next = node.next[i];
			while (next && less(next.score, next.member, score, member)) {
				rank[i] += node.span[i];
				node = next;
				next = node.next[i];
			}
			update[i] = node;
		}

		const level = randomLevel();
		if (level > this.level) {
			for (let i = this.level; i < level; i += 1) {
				rank[i] = 0;
				update[i] = this.header;
				this.header.span[i] = this.count;
			}
			this.level = level;
		}

		const created: Node = {
			member,
			score,
			next: new Array<Node | null>(level).fill(null),
			span: new Array<number>(level).fill(0),
		};
		for (let i = 0; i < level; i += 1) {
			const prev = update[i];
			created.next[i] = prev.next[i];
			prev.next[i] = created;
			created.span[i] = prev.span[i] - (rank[0] - rank[i]);
			prev.span[i] = rank[0] - rank[i] + 1;
		}
		for (let i = level; i < this.level; i += 1) update[i].span[i] += 1;

		this.count += 1;
		this.scoreByMember.set(member, score);
		return true;
	}

	/** 成员分数（ZSCORE）。 */
	scoreOf(member: string): number | undefined {
		return this.scoreByMember.get(member);
	}

	/** 删除成员（ZREM）；返回是否删到了。 */
	remove(member: string): boolean {
		const score = this.scoreByMember.get(member);
		if (score === undefined) return false;
		const update: Node[] = new Array<Node>(MAX_LEVEL);
		let node = this.header;
		for (let i = this.level - 1; i >= 0; i -= 1) {
			let next = node.next[i];
			while (next && less(next.score, next.member, score, member)) {
				node = next;
				next = node.next[i];
			}
			update[i] = node;
		}
		const target = node.next[0];
		if (!target || !equal(target.score, target.member, score, member)) return false;
		for (let i = 0; i < this.level; i += 1) {
			const prev = update[i];
			if (prev.next[i] === target) {
				prev.span[i] += target.span[i] - 1;
				prev.next[i] = target.next[i];
			} else {
				prev.span[i] -= 1;
			}
		}
		while (this.level > 1 && this.header.next[this.level - 1] === null) this.level -= 1;
		this.count -= 1;
		this.scoreByMember.delete(member);
		return true;
	}

	/** 名次（ZRANK，0-based）；不存在返回 -1。 */
	rankOf(member: string): number {
		const score = this.scoreByMember.get(member);
		if (score === undefined) return -1;
		let rank = 0;
		let node = this.header;
		for (let i = this.level - 1; i >= 0; i -= 1) {
			let next = node.next[i];
			while (next && !less(score, member, next.score, next.member)) {
				rank += node.span[i];
				node = next;
				next = node.next[i];
			}
			if (equal(node.score, node.member, score, member)) return rank - 1;
		}
		return -1;
	}

	/** 按名次取单个（支持负下标，越界返回 undefined）。 */
	at(rank: number): OrderedEntry | undefined {
		const normalized = rank < 0 ? this.count + rank : rank;
		if (normalized < 0 || normalized >= this.count) return undefined;
		let traverse = normalized + 1;
		let node = this.header;
		for (let i = this.level - 1; i >= 0; i -= 1) {
			let next = node.next[i];
			while (next && node.span[i] <= traverse) {
				traverse -= node.span[i];
				node = next;
				next = node.next[i];
			}
		}
		if (node === this.header) return undefined;
		return { member: node.member, score: node.score };
	}

	/** 名次闭区间（ZRANGE start stop，支持负下标）。 */
	rangeByRank(start: number, stop: number): OrderedEntry[] {
		if (this.count === 0) return [];
		const from = start < 0 ? Math.max(0, this.count + start) : start;
		const to = stop < 0 ? this.count + stop : stop;
		if (from > to || from >= this.count) return [];
		const end = Math.min(to, this.count - 1);
		const first = this.at(from);
		if (!first) return [];
		const entries: OrderedEntry[] = [first];
		let node = this.header;
		let traverse = from + 1;
		for (let i = this.level - 1; i >= 0; i -= 1) {
			let next = node.next[i];
			while (next && node.span[i] <= traverse) {
				traverse -= node.span[i];
				node = next;
				next = node.next[i];
			}
		}
		let cursor = node.next[0];
		while (cursor && entries.length <= end - from) {
			entries.push({ member: cursor.member, score: cursor.score });
			cursor = cursor.next[0];
		}
		return entries;
	}

	/** 分数闭区间（ZRANGEBYSCORE），limit 截断到前 N 条。 */
	rangeByScore(min: number, max: number, limit?: number): OrderedEntry[] {
		const entries: OrderedEntry[] = [];
		let node = this.header.next[0];
		while (node) {
			if (node.score > max) break;
			if (node.score >= min) {
				entries.push({ member: node.member, score: node.score });
				if (limit !== undefined && entries.length >= limit) break;
			}
			node = node.next[0];
		}
		return entries;
	}

	/** 导出只读位置视图：调用点用 .get/.has/.size，与原来的 Map 完全同形。 */
	asLookup(): PositionLookup {
		const self = this;
		return {
			get: (key: string) => this.scoreOf(key),
			toEntries: () => this.toArray(),
			has: (key: string) => this.has(key),
			get size(): number {
				return self.count;
			},
		};
	}
	toArray(): OrderedEntry[] {
		return this.rangeByRank(0, -1);
	}

	has(member: string): boolean {
		return this.scoreByMember.has(member);
	}

	clear(): void {
		for (let i = 0; i < MAX_LEVEL; i += 1) {
			this.header.next[i] = null;
			this.header.span[i] = 0;
		}
		this.level = 1;
		this.count = 0;
		this.scoreByMember.clear();
	}
}
