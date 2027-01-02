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
	for (const page of ["image-gen", "pideck-doctor", "usage-probe", "evidence", ...["connect", "read", "message"].map((name) => "web-api/" + name)]) assert.ok(docs.has("references/" + page + ".md"), page);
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

test("Local communication stays scoped and authenticated", () => {
	const pages = files.filter((file) => file.startsWith(web)).sort();
	assert.deepEqual(
		pages,
		["connect", "message", "read"].map((name) => web + name + ".md"),
	);
	for (const file of ["SKILL.md", ...pages]) assert.doesNotMatch(docs.get(file), /§|目标模式|goal\s*模式|轮签|分工|接管|协作编排|\/runtime\//i);
	assert.match(entry, /只读.*会话文件/);
	assert.match(docs.get(web + "connect.md"), /Authorization: Bearer/);
	const message = docs.get(web + "message.md");
	assert.match(message, /身份不同/);
	assert.match(message, /trim\(\).*首尾空白/);
	assert.match(message, /不能证明任务完成/);
	assert.match(message, /result\.accepted/);
	assert.match(docs.get("references/evidence.md"), /goal\.json/);
	assert.doesNotMatch(docs.get("references/image-gen.md"), /读配置打印这三项/);
	const routes = pages.flatMap((file) => Array.from(docs.get(file).matchAll(/\x60((?:GET|POST) \/api\/[^\x60]+)\x60/g), (m) => m[1])).sort();
	assert.deepEqual(routes, ["GET /api/sessions/<id>/messages", "GET /api/state", "POST /api/sessions/<id>/prompt"]);
});

test("Bash examples preserve HTTP failures even with valid JSON (offline)", (t) => {
	const bash = process.platform === "win32" ? join(process.env.ProgramFiles, "Git/bin/bash.exe") : "bash";
	const blocks = (name) => [...docs.get(web + name + ".md").matchAll(/\x60{3}bash\r?\n([\s\S]*?)\x60{3}/g)].map((m) => m[1].replaceAll("\r", ""));
	const [connect] = blocks("connect");
	const reads = blocks("read");
	assert.equal(reads.length, 2);
	const dir = mkdtempSync(join(tmpdir(), "pideck-api-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const mock = [
		"PIDECK_TOKEN=fixture PIDECK_PORT=8765 SESSION_ID=test",
		"curl() {",
		'  read -r header && [[ $header == "Authorization: Bearer fixture" ]] || return 91',
		'  case "${!#}" in',
		'    http://127.0.0.1:8765/api/state) echo \'{"sessions":[{"projectId":"project","id":"test"}]}\' ;;',
		'    http://127.0.0.1:8765/api/sessions/test/messages) echo \'{"messages":[{"id":"new","role":"user"}]}\' ;;',
		"    *) return 92 ;;",
		"  esac",
		'  return "$HTTP_EXIT"',
		"}",
	].join("\n");
	for (const [i, block] of reads.entries()) {
		for (const status of [0, 22]) {
			const result = spawnSync(bash, ["--noprofile", "--norc", "-c", [mock, connect, block].join("\n")], { cwd: dir, encoding: "utf8", timeout: 10000, env: { ...process.env, BASH_ENV: "", HTTP_EXIT: String(status) } });
			assert.ifError(result.error);
			assert.equal(result.status, status, result.stderr);
			assert.equal(result.stdout.trim(), i ? "new user" : "project test");
		}
	}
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
	const earlier = { ...old, id: "earlier", timestamp: 7 };
	const history = sample(10, { messages: [earlier, old], truncated: false });
	// A shorter suffix needs explicit truncation. Reordered IDs cannot be a prefix extension.
	run("message", history, sample(20, { messages: [old, msg], truncated: false }), 2);
	run("message", history, sample(20, { messages: [old, msg], truncated: true }), 0);
	run("message", history, sample(20, { messages: [old, msg, earlier], truncated: true }), 2);
	run("message", a, sample(20, { messages: [old, { ...msg, id: "stale", timestamp: 8 }, msg] }), 2);
	run("message", a, sample(20, { messages: [old, msg], truncated: "false" }), 2);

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

test("Window coordinates and timestamps must agree with the shared boundary", (t) => {
	const run = fixture(t);
	const user = (id, timestamp) => ({
		id,
		role: "user",
		text: "消息正文",
		timestamp,
	});
	const one = user("1", 2),
		two = user("2", 3),
		fresh = user("3", 12);
	const first = sample(10, {
		messages: [one, two],
		total: 2,
		windowStart: 0,
		truncated: false,
	});
	const slide = {
		messages: [two, fresh],
		total: 3,
		windowStart: 1,
		truncated: true,
	};
	run("message", first, sample(20, slide), 0);
	for (const patch of [{ total: 0 }, { total: 4, windowStart: 2 }, { windowStart: null }, { windowStart: 1.5 }, { total: "3" }, { truncated: false }, { messages: [two, { ...fresh, timestamp: 10 }] }]) {
		run("message", first, sample(20, { ...slide, ...patch }), 2);
	}
	run("message", sample(10, { messages: [two], truncated: true }), sample(20, { messages: [two, fresh], windowStart: 0 }), 2);
	run("message", sample(10, { messages: [two], truncated: true }), sample(20, { messages: [one, two, fresh], windowStart: 0 }), 0);
	const short = sample(10, {
		messages: [two],
		total: 2,
		windowStart: 1,
		truncated: true,
	});
	run(
		"message",
		short,
		sample(20, {
			messages: [one, two, fresh],
			windowStart: 0,
			total: 3,
			truncated: false,
		}),
		0,
	);
	run(
		"message",
		short,
		sample(20, {
			messages: [{ ...one, timestamp: 11 }, two, fresh],
			windowStart: 0,
			total: 3,
			truncated: false,
		}),
		2,
	);
	run(
		"message",
		first,
		sample(20, {
			messages: [one, two, { ...user("4", 9), role: "assistant" }, fresh],
		}),
		2,
	);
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
