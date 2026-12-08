#!/usr/bin/env node
/**
 * 检查 Lean 形式化里的阈值与 TypeScript 实现是否一致。
 *
 * 为什么需要：jumpSettle.ts 的四个常量是唯一真源，lean/TimelineSettleDefeasible.lean
 * 里的 tsLimits 是它的镜像。同一份数字写在两个地方，改一处忘另一处就会失真，
 * 而形式化一旦与实现不一致，那些定理证的就是别的东西。
 *
 * 用法：
 *   node scripts/checkLeanLimits.mjs             检查真实文件
 *   node scripts/checkLeanLimits.mjs --selftest  先验证检查本身有判别力
 *
 * 退出码：0 一致；1 不一致。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const TS_PATH = "src/renderer/src/components/session/timeline/jumpSettle.ts";
const LEAN_PATH = "lean/TimelineSettleDefeasible.lean";

function extractTs(src) {
	const out = {};
	for (const m of src.matchAll(/export const (JUMP_SETTLE_[A-Z_]+) = (\d+);/g)) out[m[1]] = Number(m[2]);
	return out;
}

function extractLean(src) {
	const out = {};
	for (const m of src.matchAll(/(maxFrames|focusWaitFrames|maxMs|tolerancePx) := (\d+)/g)) out[m[1]] = Number(m[2]);
	return out;
}

const PAIRS = [
	["JUMP_SETTLE_MAX_FRAMES", "maxFrames"],
	["JUMP_SETTLE_FOCUS_WAIT_FRAMES", "focusWaitFrames"],
	["JUMP_SETTLE_MAX_MS", "maxMs"],
	["JUMP_SETTLE_TOLERANCE_PX", "tolerancePx"],
];

function compare(tsConst, leanConst) {
	const diffs = [];
	for (const [tsKey, leanKey] of PAIRS) {
		if (tsConst[tsKey] !== leanConst[leanKey]) {
			diffs.push(`${tsKey}=${tsConst[tsKey]} 但 lean ${leanKey}=${leanConst[leanKey]}`);
		}
	}
	return diffs;
}

function selftest() {
	const tsSrc = readFileSync(join(root, TS_PATH), "utf8");
	const leanSrc = readFileSync(join(root, LEAN_PATH), "utf8");
	const ts = extractTs(tsSrc);
	const lean = extractLean(leanSrc);
	let bad = 0;

	// 好样本：真实文件必须一致。
	const good = compare(ts, lean);
	if (good.length > 0) {
		console.error("FAIL 好样本被判红:", good);
		bad += 1;
	} else console.log("  OK  好样本判绿");

	// 坏样本：把一个常量改掉，必须被判红并指出是哪一对。
	const broken = { ...lean, maxFrames: (lean.maxFrames ?? 0) + 1 };
	const caught = compare(ts, broken);
	if (caught.length === 1 && caught[0].includes("JUMP_SETTLE_MAX_FRAMES")) {
		console.log("  OK  坏样本判红，且指出 JUMP_SETTLE_MAX_FRAMES");
	} else {
		console.error("FAIL 坏样本没被抓到:", caught);
		bad += 1;
	}

	if (bad > 0) process.exit(1);
	console.log("PASS: 检查本身有判别力（好样本绿、坏样本红）");
}

if (process.argv.includes("--selftest")) {
	selftest();
	process.exit(0);
}

const tsConst = extractTs(readFileSync(join(root, TS_PATH), "utf8"));
const leanConst = extractLean(readFileSync(join(root, LEAN_PATH), "utf8"));

if (Object.keys(leanConst).length === 0) {
	console.error(`FAIL: ${LEAN_PATH} 里找不到 tsLimits`);
	process.exit(1);
}

const diffs = compare(tsConst, leanConst);
if (diffs.length > 0) {
	for (const d of diffs) console.error(" DIFF " + d);
	console.error(`FAIL: ${diffs.length} 处常量与 TypeScript 不一致`);
	process.exit(1);
}
for (const [tsKey, leanKey] of PAIRS) {
	console.log(`  OK  ${tsKey}=${tsConst[tsKey]}  lean ${leanKey}=${leanConst[leanKey]}`);
}
console.log("PASS: 四个常量两处一致");
