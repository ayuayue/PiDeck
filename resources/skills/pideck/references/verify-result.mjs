#!/usr/bin/env node
// Offline only. Recheck local artifacts and snapshots; never send, retry or mutate.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, resolve, relative, isAbsolute, sep } from "node:path";

const [kind, target, beforeFile, afterFile, expectedFile] = process.argv.slice(2);
const id = (value) => typeof value === "string" && value.trim().length > 0;
function observed(path) {
	const data = JSON.parse(readFileSync(path, "utf8"));
	if (data.sessionId !== target || !id(data.instance) || !Number.isSafeInteger(data.at) || data.at <= 0) throw Error();
	if (!data.body || data.body.error || data.body.code || data.body.ok === false || (data.body.sessionId !== undefined && data.body.sessionId !== target)) throw Error();
	return data;
}
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
// Recompute from the original criteria, never from the subset named by the report.
function audit(goalPath, recordPath) {
	const bytes = readFileSync(goalPath);
	const goal = JSON.parse(bytes.toString("utf8"));
	const record = JSON.parse(readFileSync(recordPath, "utf8"));
	const ids = goal.criteria;
	if (!id(goal.raw) || !Array.isArray(ids) || !ids.length || !ids.every((key) => typeof key === "string" && /^[a-zA-Z0-9_-]+$/.test(key)) || new Set(ids).size !== ids.length) throw Error();
	if (record.goalSha256 !== digest(bytes) || !record.checks || typeof record.checks !== "object" || Array.isArray(record.checks) || Object.keys(record.checks).some((key) => !ids.includes(key))) throw Error();
	const recordFile = realpathSync(recordPath);
	const goalFile = realpathSync(goalPath);
	const root = dirname(recordFile);
	const hashes = new Map();
	// A documented withdrawal takes precedence over an unchanged file digest.
	const withdrawn = new Set();
	if (record.withdrawals !== undefined) {
		if (!Array.isArray(record.withdrawals)) throw Error();
		for (const item of record.withdrawals) {
			if (!id(item?.reason) || !Number.isSafeInteger(item.at) || item.at <= 0 || !id(item.sha256) || !/^[a-f0-9]{64}$/.test(item.sha256)) throw Error();
			withdrawn.add(item.sha256);
		}
	}
	function matches(ref) {
		try {
			if (withdrawn.has(ref?.sha256) || !id(ref?.file) || isAbsolute(ref.file)) return false;
			const path = realpathSync(resolve(root, ref.file));
			const local = relative(root, path);
			if (path === goalFile || path === recordFile || isAbsolute(local) || local.split(sep)[0] === ".." || !local) return false;
			if (!hashes.has(path)) {
				const info = statSync(path);
				if (!info.isFile() || !info.size) return false;
				hashes.set(path, digest(readFileSync(path)));
			}
			return hashes.get(path) === ref.sha256;
		} catch {
			return false;
		}
	}
	// A group is a conjunction. Another complete group is independent support.
	const gaps = ids.filter((key) => {
		const groups = record.checks[key];
		return !Object.hasOwn(record.checks, key) || !Array.isArray(groups) || !groups.some((group) => Array.isArray(group) && group.length && group.every(matches));
	});
	return gaps.length ? [2, "unverified: " + gaps.join(", ")] : [0, "all evidence files match"];
}
// Older captures may omit position fields. Validate any supplied coordinates
// and compare the boundary in the original history, not its array index.
function windowOffset({ messages, windowStart, total, truncated }) {
	if (truncated !== undefined && typeof truncated !== "boolean") throw Error();
	if (total !== undefined && (!Number.isSafeInteger(total) || total < messages.length)) throw Error();
	let offset = windowStart;
	if (offset === undefined && total !== undefined) offset = total - messages.length;
	if (offset === undefined) return truncated === false ? 0 : undefined;
	if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(offset + messages.length)) throw Error();
	if (total !== undefined && offset + messages.length !== total) throw Error();
	if (truncated !== undefined && truncated !== (offset > 0)) throw Error();
	return offset;
}
function check() {
	if (kind === "audit") return audit(target, beforeFile);
	if (!id(target)) throw Error();
	const a = observed(beforeFile),
		b = observed(afterFile);
	if (a.instance !== b.instance || a.at >= b.at) throw Error();
	if (kind === "restart") {
		const runtime = (sample) => {
			const rows = sample.body.runtimes.filter((r) => r.sessionId === target);
			if (rows.length !== 1 || !id(rows[0].agentId) || !Number.isSafeInteger(rows[0].runtimeGeneration) || rows[0].runtimeGeneration < 0) throw Error();
			return rows[0];
		};
		const old = runtime(a),
			current = runtime(b);
		if (old.runtimeGeneration === current.runtimeGeneration && old.agentId === current.agentId) return [1, "same runtime"];
		if (current.runtimeGeneration !== old.runtimeGeneration + 1 || current.agentId === old.agentId) throw Error();
		return [0, "new runtime binding observed"];
	}
	if (kind !== "message") throw Error();
	const text = readFileSync(expectedFile, "utf8");
	if (!id(text) || text.includes("�")) throw Error();
	const previous = a.body.messages,
		next = b.body.messages;
	for (const {
		body: { messages: rows },
		at,
	} of [a, b]) {
		if (!Array.isArray(rows) || !rows.every((m) => id(m.id) && id(m.role) && typeof m.text === "string" && (m.sessionId === undefined || m.sessionId === target) && Number.isSafeInteger(m.timestamp) && m.timestamp > 0 && m.timestamp <= at) || new Set(rows.map((m) => m.id)).size !== rows.length) throw Error();
	}
	// Only a contiguous window following a known boundary can establish novelty.
	const boundary = previous.at(-1);
	const index = boundary ? next.findIndex((m) => m.id === boundary.id) : -1;
	if (boundary ? index < 0 : a.body.total !== 0 || a.body.truncated !== false || b.body.truncated !== false) throw Error();
	// A reused ID alone does not establish continuity after edits or a branch switch.
	const left = windowOffset(a.body);
	const right = windowOffset(b.body);
	// A single known offset also bounds the missing prefix in the other window.
	const shift = previous.length - (index + 1);
	if (left !== undefined && right !== undefined && right - left !== shift) throw Error();
	if (left !== undefined && left + shift < (b.body.truncated === true ? 1 : 0)) throw Error();
	if (right !== undefined && right - shift < (a.body.truncated === true ? 1 : 0)) throw Error();
	const overlap = Math.min(index + 1, previous.length);
	if (next.slice(0, index + 1 - overlap).some((m) => m.timestamp > a.at)) throw Error();
	if (overlap < previous.length && b.body.truncated !== true) throw Error();
	if (overlap < index + 1 && a.body.truncated !== true) throw Error();
	for (let i = 0; i < overlap; i++) {
		const old = previous.at(-1 - i),
			current = next[index - i];
		if (old.id !== current.id || old.role !== current.role || old.timestamp !== current.timestamp || old.text !== current.text) throw Error();
	}
	const seen = new Set(previous.map((m) => m.id));
	const added = next.slice(index + 1);
	if (added.some((m) => seen.has(m.id) || m.timestamp <= a.at)) throw Error();
	const matches = added.filter((m) => m.role === "user" && m.text === text);
	if (matches.length !== 1) throw Error();
	return [0, "one new matching user message observed"];
}
try {
	const [code, result] = check();
	console.log(result);
	process.exitCode = code;
} catch {
	console.error("unverified: check target, input, timing and continuity");
	process.exitCode = 2;
}
