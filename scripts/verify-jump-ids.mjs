#!/usr/bin/env node
// verify-jump-ids.mjs —— 用真实会话文件验证「跳转 id 解析」是否成立（只读）。
//
// 为什么需要：跳转的历史 bug 多为 id 空间错配（entryId / 投影 id / 未知空间），
// 单测里的合成会话覆盖不到真实数据的形状。本脚本直接读本机 pi 会话 JSONL，
// 对每条消息用三种入口各解析一次，任何一次失配都退非零。
//
// 口径（依赖类型理论：结论必须能被命令证伪）：
//   入口 = { kind: "entry" | "message" | "unknown", id }
//   期望 = 该条目在消息数组里的下标 >= 0
//   rc: 0 全部命中｜1 有失配或缺 id/重复 id｜2 没有可读输入
// 边界：最多读 200 个文件、单文件 <= 200MB（流式读，超出记 skipped，不静默）。
//
// 用法：
//   node scripts/verify-jump-ids.mjs                # 默认扫 ~/.pi/agent/sessions
//   node scripts/verify-jump-ids.mjs <file|dir>...  # 指定会话文件或目录
//   node scripts/verify-jump-ids.mjs --selftest     # 坏样本必须红（本脚本自身可证伪）
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import readline from "node:readline";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const LIMITS = { files: 200, fileBytes: 200 * 1024 * 1024, depth: 6 };

const { loadTsCommonJs } = require(path.join(process.cwd(), "tests/helpers/loadTsCommonJs.mjs"));
const { resolveJumpMessageIndex } = loadTsCommonJs("src/renderer/src/components/session/timeline/jumpTarget.ts");

/**
 * 校验一批原始条目（pi 会话行里的 message 行），返回计数与失配样本。
 * 纯函数：selftest 用它证明「坏样本会红」。
 */
function checkRows(rows) {
	const totals = { messages: 0, missingId: 0, duplicateId: 0, entryMiss: 0, projectionMiss: 0, unknownMiss: 0 };
	const failures = [];
	const seen = new Set();
	const messages = [];
	for (const row of rows) {
		totals.messages += 1;
		const id = typeof row?.id === "string" ? row.id : "";
		if (!id) {
			totals.missingId += 1;
			if (failures.length < 5) failures.push({ id: "<missing>", reason: "missing-id" });
			continue;
		}
		if (seen.has(id)) {
			totals.duplicateId += 1;
			if (failures.length < 5) failures.push({ id, reason: "duplicate-id" });
			continue;
		}
		seen.add(id);
		messages.push({ id: "agent-history-" + id, meta: { entryId: id } });
	}
	for (const message of messages) {
		const entryId = message.meta.entryId;
		const entryIndex = resolveJumpMessageIndex(messages, { kind: "entry", id: entryId });
		const projectionIndex = resolveJumpMessageIndex(messages, { kind: "message", id: message.id });
		const unknownIndex = resolveJumpMessageIndex(messages, { kind: "unknown", id: entryId });
		if (entryIndex < 0) totals.entryMiss += 1;
		if (projectionIndex < 0) totals.projectionMiss += 1;
		if (unknownIndex < 0) totals.unknownMiss += 1;
		if ((entryIndex < 0 || projectionIndex < 0 || unknownIndex < 0) && failures.length < 5) {
			failures.push({ id: entryId, reason: "index-miss", entryIndex, projectionIndex, unknownIndex });
		}
	}
	return { totals, failures };
}

function collect(targets) {
	const files = [];
	const walk = (dir, depth) => {
		if (files.length >= LIMITS.files || depth < 0) return;
		let entries;
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (files.length >= LIMITS.files) return;
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(full, depth - 1);
			else if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(full);
		}
	};
	for (const target of targets) {
		const stat = (() => {
			try {
				return fs.statSync(target);
			} catch {
				return null;
			}
		})();
		if (!stat) continue;
		if (stat.isDirectory()) walk(target, LIMITS.depth);
		else files.push(target);
	}
	return files.slice(0, LIMITS.files);
}

async function readMessageRows(file) {
	const stream = fs.createReadStream(file, { encoding: "utf8" });
	const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
	const rows = [];
	for await (const line of rl) {
		if (!line.trim()) continue;
		let row;
		try {
			row = JSON.parse(line);
		} catch {
			continue;
		}
		// custom_message 也是会进时间线的历史条目（本机真实数据里有上千条），
		// 它的顶层 id 同样可能成为跳转目标，所以一并纳入。
		if (row?.type === "message" || row?.type === "custom_message") rows.push(row);
	}
	return rows;
}

function formatSummary(s) {
	return [`files=${s.files}`, `skippedLarge=${s.skippedLarge}`, `messages=${s.messages}`, `missingId=${s.missingId}`, `duplicateId=${s.duplicateId}`, `entryMiss=${s.entryMiss}`, `projectionMiss=${s.projectionMiss}`, `unknownMiss=${s.unknownMiss}`].join(" ");
}

function badCount(s) {
	return s.missingId + s.duplicateId + s.entryMiss + s.projectionMiss + s.unknownMiss;
}

async function selftest() {
	const cases = [
		{
			name: "全命中",
			rows: [{ id: "a" }, { id: "b" }, { id: "c" }],
			expectBad: 0,
		},
		{
			name: "重复 id",
			rows: [{ id: "a" }, { id: "a" }],
			expectBad: 1,
		},
		{
			name: "缺 id",
			rows: [{ id: "a" }, {}],
			expectBad: 1,
		},
	];
	let failed = 0;
	for (const testCase of cases) {
		const { totals } = checkRows(testCase.rows);
		const bad = badCount(totals);
		const ok = bad === testCase.expectBad;
		if (!ok) failed += 1;
		console.log(`selftest ${ok ? "ok  " : "FAIL"} ${testCase.name} bad=${bad} expect=${testCase.expectBad}`);
	}
	// 解析器本身必须能区分命中与 miss：用一个不存在的 id 反证不会永远返回 0。
	const messages = [{ id: "m1", meta: { entryId: "e1" } }];
	const hit = resolveJumpMessageIndex(messages, { kind: "entry", id: "e1" });
	const miss = resolveJumpMessageIndex(messages, { kind: "entry", id: "nope" });
	const resolverOk = hit === 0 && miss < 0;
	if (!resolverOk) failed += 1;
	console.log(`selftest ${resolverOk ? "ok  " : "FAIL"} resolver hit=${hit} miss=${miss}`);
	process.exit(failed === 0 ? 0 : 1);
}

async function main() {
	if (process.argv.includes("--selftest")) return selftest();

	const targets = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
	const roots = targets.length > 0 ? targets : [path.join(os.homedir(), ".pi", "agent", "sessions")];
	const files = collect(roots);
	if (files.length === 0) {
		console.error("verify-jump-ids: 没有可读的 .jsonl（目录不存在或为空）");
		process.exit(2);
	}

	const total = { files: 0, skippedLarge: 0, messages: 0, missingId: 0, duplicateId: 0, entryMiss: 0, projectionMiss: 0, unknownMiss: 0 };
	const failures = [];
	for (const file of files) {
		let size = 0;
		try {
			size = fs.statSync(file).size;
		} catch {
			continue;
		}
		if (size > LIMITS.fileBytes) {
			total.skippedLarge += 1;
			continue;
		}
		total.files += 1;
		const { totals, failures: fileFailures } = checkRows(await readMessageRows(file));
		for (const key of Object.keys(totals)) total[key] += totals[key];
		for (const failure of fileFailures) {
			if (failures.length >= 5) break;
			failures.push({ file: path.basename(file), ...failure });
		}
	}

	console.log("verify-jump-ids:", formatSummary(total));
	if (failures.length > 0) console.log("first failures:", JSON.stringify(failures, null, 2));
	process.exit(badCount(total) === 0 ? 0 : 1);
}

await main();
