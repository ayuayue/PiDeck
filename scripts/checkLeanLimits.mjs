#!/usr/bin/env node
/**
 * 检查 Lean 形式化里写死的常量，与 TypeScript 实现是否一致。
 *
 * 为什么需要：常量是唯一真源在 TS 里，Lean 里那份是镜像。同一份数字写两处，
 * 改一处忘另一处，形式化证的就不是线上跑的东西了。
 *
 * 用法：
 *   node scripts/checkLeanLimits.mjs             检查全部组
 *   node scripts/checkLeanLimits.mjs --selftest  先验证检查本身有判别力
 *
 * 退出码：0 全部一致；1 有不一致。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** 每组：TS 文件与它的常量正则、Lean 文件与它的常量正则、以及配对表。 */
const GROUPS = [
	{
		name: "落位裁决阈值",
		tsPath: "src/renderer/src/components/session/timeline/jumpSettle.ts",
		tsRe: /export const (JUMP_SETTLE_[A-Z_]+) = (\d+);/g,
		leanPath: "lean/TimelineSettleDefeasible.lean",
		leanRe: /(maxFrames|focusWaitFrames|maxMs|tolerancePx) := (\d+)/g,
		pairs: [
			["JUMP_SETTLE_MAX_FRAMES", "maxFrames"],
			["JUMP_SETTLE_FOCUS_WAIT_FRAMES", "focusWaitFrames"],
			["JUMP_SETTLE_MAX_MS", "maxMs"],
			["JUMP_SETTLE_TOLERANCE_PX", "tolerancePx"],
		],
	},
	{
		name: "刻度尾部窗口",
		tsPath: "src/renderer/src/components/session/timeline/outlineRailTicks.ts",
		tsRe: /export const (RAIL_RECENT_TICK_ITEMS) = (\d+);/g,
		leanPath: "lean/RailWindowCount.lean",
		leanRe: /def (tailWindow) : Nat := (\d+)/g,
		pairs: [["RAIL_RECENT_TICK_ITEMS", "tailWindow"]],
	},
];

function extract(src, re) {
	const out = {};
	for (const m of src.matchAll(re)) out[m[1]] = Number(m[2]);
	return out;
}

function compare(group, tsConst, leanConst) {
	const diffs = [];
	for (const [tsKey, leanKey] of group.pairs) {
		if (tsConst[tsKey] !== leanConst[leanKey]) {
			diffs.push(`${tsKey}=${tsConst[tsKey]} 但 lean ${leanKey}=${leanConst[leanKey]}`);
		}
	}
	return diffs;
}

function loadGroup(group) {
	const ts = extract(readFileSync(join(root, group.tsPath), "utf8"), group.tsRe);
	const lean = extract(readFileSync(join(root, group.leanPath), "utf8"), group.leanRe);
	return { ts, lean };
}

if (process.argv.includes("--selftest")) {
	let bad = 0;
	for (const group of GROUPS) {
		const { ts, lean } = loadGroup(group);

		const good = compare(group, ts, lean);
		if (good.length > 0) {
			console.error(`FAIL [${group.name}] 好样本被判红:`, good);
			bad += 1;
		} else console.log(`  OK  [${group.name}] 好样本判绿`);

		// 坏样本：把第一个配对里的 Lean 值改掉，必须被判红并点名。
		const [tsKey, leanKey] = group.pairs[0];
		const broken = { ...lean, [leanKey]: (lean[leanKey] ?? 0) + 1 };
		const caught = compare(group, ts, broken);
		if (caught.length === 1 && caught[0].includes(tsKey)) {
			console.log(`  OK  [${group.name}] 坏样本判红，且指出 ${tsKey}`);
		} else {
			console.error(`FAIL [${group.name}] 坏样本没被抓到:`, caught);
			bad += 1;
		}
	}
	if (bad > 0) process.exit(1);
	console.log("PASS: 检查本身有判别力（每组好样本绿、坏样本红）");
	process.exit(0);
}

let failed = 0;
for (const group of GROUPS) {
	const { ts, lean } = loadGroup(group);
	if (Object.keys(lean).length === 0) {
		console.error(`FAIL [${group.name}]: ${group.leanPath} 里找不到对应常量`);
		failed += 1;
		continue;
	}
	const diffs = compare(group, ts, lean);
	if (diffs.length > 0) {
		for (const d of diffs) console.error(` DIFF [${group.name}] ${d}`);
		failed += 1;
		continue;
	}
	for (const [tsKey, leanKey] of group.pairs) {
		console.log(`  OK  [${group.name}] ${tsKey}=${ts[tsKey]}  lean ${leanKey}=${lean[leanKey]}`);
	}
}

if (failed > 0) {
	console.error(`FAIL: ${failed} 组常量与 TypeScript 不一致`);
	process.exit(1);
}
console.log("PASS: 全部组常量两处一致");
