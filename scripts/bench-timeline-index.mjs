/**
 * 时间线索引基准：同一份数据、同一台机器上对比
 *  1) 按 id 定位（旧：数组 indexOf；新：跳表 scoreOf）
 *  2) 从某条开始取一页（旧：indexOf + slice；新：scoreOf + 跳表 rangeByRank）
 *
 * 用法：node scripts/bench-timeline-index.mjs [条目数]
 */
import { loadTsCommonJs } from "../tests/helpers/loadTsCommonJs.mjs";

const ENTRIES = Number(process.argv[2] ?? 20000);
const LOOKUPS = 20000;
const PAGES = 2000;
const PAGE_SIZE = 15;

const { SkipListIndex } = loadTsCommonJs("src/shared/indexing/skipList.ts");

const items = [];
for (let turn = 0; turn < ENTRIES / 5; turn += 1) {
	items.push({ kind: "message", id: `u${turn}`, role: "user" });
	for (let i = 0; i < 4; i += 1) items.push({ kind: "message", id: `a${turn}-${i}`, role: "assistant" });
}
const ids = items.map((item) => item.id);
const now = () => Number(process.hrtime.bigint()) / 1e6;
const pick = (i) => ids[(i * 7919) % ids.length];

// —— 旧实现：线性扫 + 数组切片 ——
let t = now();
let oldHit = 0;
for (let i = 0; i < LOOKUPS; i += 1) if (ids.indexOf(pick(i)) >= 0) oldHit += 1;
const oldLookupMs = now() - t;

t = now();
let oldPageItems = 0;
for (let i = 0; i < PAGES; i += 1) {
	const start = ids.indexOf(pick(i));
	oldPageItems += items.slice(Math.max(0, start), Math.max(0, start) + PAGE_SIZE).length;
}
const oldPageMs = now() - t;

// —— 新实现：跳表位置表 + 区间读取 ——
const positions = new SkipListIndex();
items.forEach((item, index) => positions.add(`e:${item.id}`, index));

t = now();
let newHit = 0;
for (let i = 0; i < LOOKUPS; i += 1) if (positions.scoreOf(`e:${pick(i)}`) !== undefined) newHit += 1;
const newLookupMs = now() - t;

t = now();
let newPageItems = 0;
for (let i = 0; i < PAGES; i += 1) {
	const start = positions.scoreOf(`e:${pick(i)}`) ?? 0;
	newPageItems += positions.rangeByRank(start, start + PAGE_SIZE - 1).length;
}
const newPageMs = now() - t;

const row = (name, oldMs, newMs, note) => {
	const ratio = newMs > 0 ? (oldMs / newMs).toFixed(1) : "∞";
	console.log(`${name.padEnd(12)} 旧 ${oldMs.toFixed(1)}ms  新 ${newMs.toFixed(1)}ms  快 ${ratio}x  ${note}`);
};

console.log(`条目 ${items.length}，定位 ${LOOKUPS} 次，取页 ${PAGES} 次（每页 ${PAGE_SIZE} 条）`);
row("按 id 定位", oldLookupMs, newLookupMs, `命中 ${oldHit}/${newHit}`);
row("定位 + 取页", oldPageMs, newPageMs, `条目 ${oldPageItems}/${newPageItems}`);
