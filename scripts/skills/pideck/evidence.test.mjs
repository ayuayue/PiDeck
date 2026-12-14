import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, relative, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../resources/skills/pideck");
const files = readdirSync(join(root, "references"), { recursive: true, withFileTypes: true })
	.filter((f) => f.isFile())
	.map((f) => relative(root, join(f.parentPath, f.name)).split(sep).join("/"));
const docs = new Map(["SKILL.md", ...files.filter((f) => f.endsWith(".md"))].map((f) => [f, readFileSync(join(root, f), "utf8")]));
const entry = docs.get("SKILL.md");
const web = "references/web-api/";

function verifyLinks(markdown, paths) {
	const links = Array.from(markdown.matchAll(/\]\((references\/[^)#]+)(?:#[^)]+)?\)/g), (m) => m[1]);
	assert.deepEqual([...new Set(links)].sort(), paths.toSorted());
}

test("Every shipped reference is reachable; missing pages and dead links both fail", () => {
	verifyLinks(entry, files);
	assert.throws(() => verifyLinks(entry, files.slice(1)));
	assert.throws(() => verifyLinks(entry, [...files, "references/unlisted.md"]));
	for (const page of ["image-gen", "pideck-doctor", "usage-probe", ...["actions", "boundaries", "collaboration", "connect", "endpoints", "maintenance", "message", "read", "restart"].map((name) => "web-api/" + name)]) assert.ok(docs.has("references/" + page + ".md"), page);
});

test("References, scripts and diagnostic examples remain independently checkable", () => {
	for (const [file, text] of docs) {
		assert.doesNotMatch(text, /本轮|上一轮|待办|进行中|暂未|刚才|TODO|FIXME/, file);
		for (const [, script] of text.matchAll(/(?:^|[\s`])(?:scripts\/skills\/pideck\/)?(check-[\w-]+\.mjs)\b/gm)) assert.ok(readdirSync(here).includes(script), file + ": " + script);
		for (const [, link] of text.matchAll(/\]\(([^):]+\.md)\)/g))
			assert.ok(
				docs.has(
					relative(root, resolve(root, dirname(file), link))
						.split(sep)
						.join("/"),
				),
				link,
			);
		for (const row of text.split("\n").filter((line) => /^\| [A-Z]\d+ \|/.test(line))) {
			const cells = row
				.split("|")
				.slice(1, -1)
				.map((s) => s.trim());
			assert.ok(cells.length >= 3 && cells.every(Boolean), file + ": " + row);
			assert.doesNotMatch(cells.at(-1), /视情况|按需|待定|看情况|大概/);
		}
	}
});

test("Entrypoint keeps authority, correction and evidence boundaries", () => {
	for (const signal of ["授权", "可废止推理", "独立支持", "撤回", "未验证", "未完成", "受阻"]) assert.ok(entry.includes(signal), signal);
	assert.match(entry, /动态证据图/);
	for (const reason of ["实现错误", "框架错误", "环境问题", "证据不足", "理论局限"]) assert.ok(entry.includes(reason), reason);
	assert.match(entry, /验收失败.*推翻/);
	assert.match(docs.get(web + "message.md"), /不能证明任务完成/);
	assert.match(docs.get(web + "restart.md"), /身份不同/);
	assert.match(docs.get(web + "boundaries.md"), /只读.*会话文件/);
	assert.doesNotMatch(docs.get("references/image-gen.md"), /读配置打印这三项/);
});

function sample(at, body) {
	return { instance: "local", sessionId: "target", at, body };
}
function fixture(t) {
	const dir = mkdtempSync(join(tmpdir(), "pideck-evidence-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const before = join(dir, "before.json"),
		after = join(dir, "after.json"),
		expected = join(dir, "expected.txt");
	writeFileSync(expected, "消息正文");
	return (kind, a, b, rc) => {
		writeFileSync(before, JSON.stringify(a));
		writeFileSync(after, JSON.stringify(b));
		const result = spawnSync(process.execPath, [join(root, "references/verify-result.mjs"), kind, "target", before, after, expected], { encoding: "utf8", timeout: 5000 });
		assert.equal(result.status, rc, result.stdout + result.stderr);
		assert.doesNotMatch(result.stdout + result.stderr, /消息正文/);
	};
}
test("Only a fresh, unambiguous matching message in the same session is positive", (t) => {
	const run = fixture(t);
	const old = { id: "old", role: "user", timestamp: 9, text: "消息正文" };
	const msg = { ...old, id: "new", timestamp: 15 };
	const a = sample(10, { messages: [old] });
	const b = sample(20, { messages: [old, msg] });
	run("message", a, b, 0);
	// Additional evidence can invalidate the conclusion without invalidating unrelated observations.
	run("message", a, sample(20, { messages: [{ ...old, text: "changed" }, msg] }), 2);
	run("message", a, sample(20, { messages: [old, msg], error: "bad" }), 2);
	run("message", a, sample(20, { messages: [old, msg, { ...msg, id: "later", timestamp: 25 }] }), 2);
	run("message", sample(10, { messages: [], total: 0, truncated: false }), sample(20, { messages: [msg], truncated: false }), 0);
	run("message", a, sample(20, { messages: [old, { ...msg, sessionId: "other" }] }), 2);
	run("message", a, { ...b, instance: "dev" }, 2);
	run("message", a, { ...b, sessionId: "other" }, 2);
	run("message", a, { ...b, at: 8 }, 2);
	for (const body of [
		{ accepted: true },
		{ type: "finish" },
		{ messages: [] },
		{ messages: [old] },
		{ messages: [msg] },
		{ messages: [old, msg, { ...msg, id: "also" }] },
		{ messages: [old, msg, msg] },
		...["assistant", "tool"].map((role) => ({ messages: [old, { ...msg, role }] })),
		{ messages: [old, { ...msg, timestamp: 8 }] },
		{ messages: [old, { ...msg, text: "other" }] },
	])
		run("message", a, sample(20, body), 2);
});

test("A stale or conflicting runtime cannot verify a restart", (t) => {
	const run = fixture(t);
	const record = { sessionId: "target", agentId: "a", runtimeGeneration: 3 };
	const next = { ...record, agentId: "b", runtimeGeneration: 4 };
	const a = sample(10, { runtimes: [record] });
	run("restart", a, sample(20, { runtimes: [next] }), 0);
	run("restart", a, sample(20, { runtimes: [record] }), 1);
	for (const runtimes of [[], [next, next], [{ ...next, sessionId: "other" }], [{ ...next, runtimeGeneration: 5 }], [{ ...next, agentId: "a" }]]) run("restart", a, sample(20, { runtimes }), 2);
	run("restart", a, sample(20, { result: { ok: true } }), 2);
});
test("Goal drift, omitted criteria and invalidated evidence cannot masquerade as a complete delivery", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pideck-audit-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const goal = join(dir, "goal.json"),
		record = join(dir, "record.json");
	const original = { raw: "用户原话", criteria: ["routing", "delivery"] };
	writeFileSync(goal, JSON.stringify(original));
	const hash = (name) =>
		createHash("sha256")
			.update(readFileSync(join(dir, name)))
			.digest("hex");
	for (const file of ["a", "b", "c"]) writeFileSync(join(dir, file), file);
	const ref = (file) => ({ file, sha256: hash(file) });
	const data = { goalSha256: hash("goal.json"), checks: { routing: [[ref("a")], [ref("b")]], delivery: [[ref("a"), ref("c")]] } };
	function audit(rc) {
		writeFileSync(record, JSON.stringify(data));
		const result = spawnSync(process.execPath, [join(root, "references/verify-result.mjs"), "audit", goal, record], { encoding: "utf8", timeout: 5000 });
		assert.equal(result.status, rc, result.stdout + result.stderr);
		assert.doesNotMatch(result.stdout + result.stderr, /用户原话/);
		return result.stdout.trim();
	}
	audit(0);
	// A later finding can invalidate unchanged bytes. Independent proof still stands.
	data.withdrawals = [{ sha256: hash("a"), at: 12, reason: "wrong instance" }];
	assert.equal(audit(2), "unverified: delivery");
	data.withdrawals.push({ sha256: hash("b"), at: 14, reason: "wrong version" });
	assert.equal(audit(2), "unverified: routing, delivery");
	// Separate run for changes to the files themselves.
	delete data.withdrawals;
	writeFileSync(join(dir, "a"), "changed");
	assert.equal(audit(2), "unverified: delivery");
	rmSync(join(dir, "b"));
	assert.equal(audit(2), "unverified: routing, delivery");
	writeFileSync(join(dir, "a"), "a");
	assert.equal(audit(0), "all evidence files match");
	delete data.checks.delivery;
	assert.equal(audit(2), "unverified: delivery");
	data.checks.delivery = [[]];
	audit(2);
	data.checks.delivery = [[ref("goal.json")]];
	audit(2);
	data.checks.delivery = [[ref("c")]];
	data.checks.extra = [[ref("a")]];
	audit(2);
	delete data.checks.extra;
	writeFileSync(goal, JSON.stringify({ ...original, raw: "不同目标" }));
	audit(2);
});
