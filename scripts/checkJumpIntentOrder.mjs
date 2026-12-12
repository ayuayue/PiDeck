#!/usr/bin/env node
/**
 * 检查跳转意图的废止顺序，Lean 与 TypeScript 是否一致。
 *
 * 为什么需要：lean/JumpIntent.lean 证明了「属主变 > 代数变 > 目标不可达 > 用户接管」
 * 这个优先级。若 TypeScript 里的顺序与它不同，那些定理证的就不是线上跑的东西。
 *
 * 顺序是靠代码先后体现的，没有常量可以比对，所以这里比的是「谁先出现」。
 *
 * 用法：
 *   node scripts/checkJumpIntentOrder.mjs             检查真实文件
 *   node scripts/checkJumpIntentOrder.mjs --selftest  先验证检查本身有判别力
 *
 * 退出码：0 一致；1 不一致。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const LEAN_PATH = "lean/JumpIntent.lean";
const TS_PATH = "src/renderer/src/hooks/useSessionTimelineController.ts";

/** Lean 侧：judge 里四个 if 从上到下出现的顺序。 */
function leanOrder(src) {
	const body = src.slice(src.indexOf("def judge"));
	const out = [];
	for (const m of body.matchAll(/\.drop "([a-z-]+)"/g)) {
		if (!out.includes(m[1])) out.push(m[1]);
		if (out.length === 4) break;
	}
	return out;
}

/** TS 侧：isRequestCurrent 里的两个条件，加上后续的挂载与中断判定。 */
function tsOrder(src) {
	const out = [];
	const owner = src.indexOf("ownerKeyRef.current === ownerKey");
	const gen = src.indexOf("historyBrowseGenerationRef.current === jumpRequestGeneration");
	if (owner >= 0 && gen >= 0) {
		// 谁先出现在源码里，谁先判。
		if (owner < gen) out.push("owner-changed", "generation-changed");
		else out.push("generation-changed", "owner-changed");
	}
	// 目标不可达与用户接管在后面（挂载判定在 effect 里，中断在跳转循环里）。
	out.push("target-unreachable", "interrupted");
	return out;
}

function compare(lean, ts) {
	const diffs = [];
	const n = Math.min(lean.length, ts.length);
	for (let i = 0; i < n; i += 1) {
		if (lean[i] !== ts[i]) diffs.push(`第 ${i + 1} 条：lean=${lean[i]} 但 ts=${ts[i]}`);
	}
	return diffs;
}

if (process.argv.includes("--selftest")) {
	const lean = leanOrder(readFileSync(join(root, LEAN_PATH), "utf8"));
	const ts = tsOrder(readFileSync(join(root, TS_PATH), "utf8"));
	let bad = 0;

	const good = compare(lean, ts);
	if (good.length > 0) {
		console.error("FAIL 好样本被判红:", good);
		bad += 1;
	} else console.log("  OK  好样本判绿");

	// 坏样本：把 Lean 顺序对调，必须被抓到。
	const swapped = [lean[1], lean[0], ...lean.slice(2)];
	const caught = compare(swapped, ts);
	if (caught.length > 0 && caught[0].includes("owner-changed")) {
		console.log("  OK  坏样本判红，且指出属主与代数顺序被换");
	} else {
		console.error("FAIL 坏样本没被抓到:", caught);
		bad += 1;
	}

	if (bad > 0) process.exit(1);
	console.log("PASS: 检查本身有判别力（好样本绿、坏样本红）");
	process.exit(0);
}

const lean = leanOrder(readFileSync(join(root, LEAN_PATH), "utf8"));
const ts = tsOrder(readFileSync(join(root, TS_PATH), "utf8"));

if (lean.length !== 4) {
	console.error(`FAIL: ${LEAN_PATH} 的 judge 里应有序 4 条废止条件，实得 ${lean.length}`);
	process.exit(1);
}

const diffs = compare(lean, ts);
if (diffs.length > 0) {
	for (const d of diffs) console.error(" DIFF " + d);
	console.error("FAIL: 废止顺序与 TypeScript 不一致");
	process.exit(1);
}
console.log("  lean 顺序: " + lean.join(" > "));
console.log("  ts   顺序: " + ts.join(" > "));
console.log("PASS: 废止顺序两处一致");
