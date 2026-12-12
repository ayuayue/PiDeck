#!/usr/bin/env node
/**
 * 检查 lean/ 下每个文件都能编译，且不含 sorry 或自定义公理。
 *
 * 为什么需要：定理写完就没人跑，改天某条被误删或改写，形式化与实际代码脱节，
 * 而 PR 上看起来「有 Lean 验证」。这条门禁把「能编译、没 sorry、没自定义公理」变成可判定的。
 *
 * 用法：
 *   node scripts/checkLeanBuild.mjs             检查 lean/ 下所有文件
 *   node scripts/checkLeanBuild.mjs --selftest  先验证检查本身有判别力
 *
 * 退出码：0 全部通过；1 有文件失败；2 lean 不可用。
 */
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const LEAN_DIR = "lean";

function leanFiles() {
	return readdirSync(join(root, LEAN_DIR))
		.filter((n) => n.endsWith(".lean"))
		.sort();
}

function compiles(file) {
	try {
		execFileSync("lean", [join(LEAN_DIR, file)], { cwd: root, stdio: "pipe", timeout: 180_000 });
		return { ok: true };
	} catch (e) {
		if (e.code === "ENOENT") return { ok: false, missingLean: true };
		return { ok: false, detail: String(e.stderr ?? e.message).slice(0, 400) };
	}
}

function scan(src) {
	const problems = [];
	// 去掉注释再找 sorry，避免把说明文字里的 sorry 当成真的 placeholder。
	const code = src.replace(/\/-(?:(?!-\/)[\s\S])*-\//g, "").replace(/--[^\n]*/g, "");
	if (/\bsorry\b/.test(code)) problems.push("含 sorry（未完成的证明）");
	if (/^axiom\s/m.test(code)) problems.push("含自定义 axiom（可信度超出标准公理）");
	return problems;
}

if (process.argv.includes("--selftest")) {
	let bad = 0;
	const clean = "theorem ok : 1 = 1 := rfl\n";
	if (scan(clean).length === 0) console.log("  OK  好样本判绿");
	else {
		console.error("FAIL 好样本被判红");
		bad += 1;
	}

	const withSorry = "theorem bad : 1 = 1 := by sorry\n";
	if (scan(withSorry).some((p) => p.includes("sorry"))) console.log("  OK  坏样本 sorry 判红");
	else {
		console.error("FAIL sorry 没被抓到");
		bad += 1;
	}

	const withAxiom = "axiom cheat : False\n";
	if (scan(withAxiom).some((p) => p.includes("axiom"))) console.log("  OK  坏样本 axiom 判红");
	else {
		console.error("FAIL axiom 没被抓到");
		bad += 1;
	}

	// 注释里的 sorry 不该判红。
	const commented = "/- 这里说明为什么不用 sorry -/\ntheorem ok2 : 1 = 1 := rfl\n";
	if (scan(commented).length === 0) console.log("  OK  注释里的 sorry 不误判");
	else {
		console.error("FAIL 注释里的 sorry 被误判");
		bad += 1;
	}

	if (bad > 0) process.exit(1);
	console.log("PASS: 检查本身有判别力");
	process.exit(0);
}

const files = leanFiles();
if (files.length === 0) {
	console.error(`FAIL: ${LEAN_DIR}/ 下没有 .lean 文件`);
	process.exit(1);
}

let failed = 0;
let theorems = 0;
for (const file of files) {
	const src = readFileSync(join(root, LEAN_DIR, file), "utf8");
	theorems += (src.match(/^theorem\s/gm) ?? []).length;
	const build = compiles(file);
	if (build.missingLean) {
		console.error("FAIL: 找不到 lean 命令，无法验证形式化");
		process.exit(2);
	}
	const problems = scan(src);
	if (!build.ok) problems.push("编译失败：" + (build.detail ?? ""));
	if (problems.length > 0) {
		failed += 1;
		console.error(`  FAIL ${file}`);
		for (const p of problems) console.error("       " + p);
	} else {
		console.log(`  OK   ${file}`);
	}
}

if (failed > 0) {
	console.error(`FAIL: ${failed} 个 Lean 文件未通过`);
	process.exit(1);
}
console.log(`PASS: ${files.length} 个 Lean 文件全部编译通过，共 ${theorems} 条定理，无 sorry、无自定义公理`);
