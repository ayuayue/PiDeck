import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const load = (file) => loadTsCommonJs("src/main/skillSediment/" + file + ".ts");
const { SkillSedimentService } = load("SkillSedimentService");
const { buildSessionProjection } = loadTsCommonJs("src/main/pi/sessionContextProjection.ts");
const { listRemoteExistingSkills, remoteSkillCanonicalPath, writeRemoteSedimentSkill } = load("remoteSkillSediment");
const { computeSha256 } = load("sedimentRules");
const { readPiSessionTranscript, readDshSessionTranscript } = load("sessionTranscriptReader");
const { buildSedimentDraft } = load("sedimentPrompts");

const msg = (id, parentId, role, content) => ({ type: "message", id, parentId, message: { role, content, ...(role === "assistant" ? { stopReason: "stop" } : {}) } });
const tools = Array.from({ length: 8 }, (_, i) => ({ type: "toolCall", name: i % 2 ? "read" : "edit" }));
const normal = [msg("u", null, "user", "Check release"), msg("a", "u", "assistant", [{ type: "text", text: "Checked" }, ...tools])];
const spec = (name = "release-check", label = "version A") => ({ name, description: "Check release steps", whenToUse: "Before publishing", procedure: [label], verification: ["All steps pass"], pitfalls: [], scope: "project", projectId: "P" });
const stage1 = { ...spec(), decision: "create", confidence: "high", reason: "Reusable process", evidenceQuotes: [] };
function fixture(t, opts = {}) {
	const dir = mkdtempSync(join(tmpdir(), "sediment-review-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const root = join(dir, "data"),
		file = join(dir, "mock.jsonl"),
		home = join(dir, "home"),
		projectRoot = join(dir, "project");
	mkdirSync(projectRoot);
	mkdirSync(home);
	let now = 1_800_000_000_000;
	const calls = [];
	const write = (entries) => writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
	write(normal);
	const deps = {
		root,
		now: () => now,
		getSettings: () => ({ skillSediment: { autoProposeEnabled: true, minToolCalls: 8 } }),
		getProject: (id) => ({ id, name: "sample", path: projectRoot }),
		getSessionRecord: (id) => (id === "ok" ? { id, backend: "pi", projectId: "P", filePath: file } : undefined),
		resolveSessionFile: () => ({ backend: "pi", filePath: file }),
		resolveTargetRoots: () => ({ projectRoot, globalHome: home, globalAgentDir: home }),
		isProjectTrusted: async () => true,
		listExistingSkills: async () => [],
		snapshotSkillRoots: async () => "snap",
		complete: async (id, input) => {
			calls.push(input.text);
			return JSON.stringify(input.systemPrompt.includes("Stage 1：") ? stage1 : spec());
		},
		cancelCompletion() {},
		invalidateSkillCache() {},
		canReloadPiSession: () => false,
		emitChanged() {},
		...opts,
	};
	const svc = new SkillSedimentService(deps);
	const propose = (data = spec()) => {
		const r = svc.proposeFromMcp(data);
		assert.equal(r.ok, true);
		return r.value;
	};
	const approve = (p, extra = {}) => svc.approve({ proposalId: p.id, targetKind: "project-agents", name: p.name, markdown: p.draft.markdown, approvalHash: p.draft.approvalHash, references: p.draft.references, previewId: p.draft.previewId, expectedBaseHash: p.draft.baseHash, ...extra });
	return {
		svc,
		root,
		projectRoot,
		propose,
		approve,
		write,
		calls,
		file,
		deps,
		advance: () => {
			now += 15 * 86400000;
		},
	};
}
test("Edited, removed and inactive branch text stay out of both model requests", async (t) => {
	const f = fixture(t);
	const rows = [
		msg("u1", null, "user", "REMOVE_OLD"),
		msg("sibling", "u1", "assistant", "OTHER_BRANCH"),
		msg("u2", "u1", "user", "REPLACE_OLD"),
		msg("a", "u2", "assistant", "RETAIN"),
		{ type: "context_edit", id: "e1", parentId: "a", targetId: "u1", replacement: null },
		{ type: "context_edit", id: "e2", parentId: "e1", targetId: "u2", replacement: { content: "EDITED_NEW" } },
	];
	f.write(rows);
	const valid = buildSessionProjection(rows)
		.messages.map((m) => m.content)
		.join(",");
	assert.equal(valid, "EDITED_NEW,RETAIN");
	assert.equal((await f.svc.triggerManual("ok")).ok, true);
	const sent = f.calls.map((s) => ["REMOVE_OLD", "OTHER_BRANCH", "REPLACE_OLD", "EDITED_NEW", "RETAIN"].filter((x) => s.includes(x)).join(","));
	assert.deepEqual(sent, [valid, valid]);
});
test("Tool calls from an abandoned branch must not trigger automatic review", async (t) => {
	const f = fixture(t);
	f.write([...normal, msg("active", "u", "assistant", "No tools on this branch")]);
	const result = await f.svc.handleAgentSettled({ sessionId: "ok", backend: "pi" });
	assert.equal(readPiSessionTranscript(f.file).totalToolCalls, 0);
	assert.equal(f.calls.length, 0);
	assert.equal(result.ran, false);
});
test("Archive A, create B with the same name, archive B, retain A", async (t) => {
	const f = fixture(t);
	const a = (await f.approve(f.propose())).value;
	const first = (await f.svc.archiveManaged(a.managed.id)).value;
	const source = join(first.archivePath, "SKILL.md");
	const contentA = readFileSync(source, "utf8");
	const b = (await f.approve(f.propose(spec("release-check", "version B")))).value;
	const second = (await f.svc.archiveManaged(b.managed.id)).value;
	assert.notEqual(first.id, second.id);
	assert.notEqual(first.archivePath, second.archivePath);
	assert.equal(f.svc.listManaged().length, 2);
	assert.equal(readFileSync(source, "utf8"), contentA);
	assert.equal((await f.svc.restoreManaged(first.id)).ok, true);
	assert.equal((await f.svc.restoreManaged(second.id)).code, "skill-already-exists");
	assert.equal((await f.svc.archiveManaged(first.id)).ok, true);
	assert.equal((await f.svc.restoreManaged(second.id)).ok, true);
	assert.match(readFileSync(b.path, "utf8"), /version B/);
});
test("A reference edited during review should cause a conflict", async (t) => {
	const f = fixture(t);
	const withRef = (content) => ({ ...spec(), references: [{ filename: "steps.md", content }] });
	const a = (await f.approve(f.propose(withRef("old")))).value;
	const ref = join(dirname(a.path), "references", "steps.md");
	const b = f.propose({ ...withRef("proposed"), action: "update", targetSkill: "release-check" });
	const preview = await f.svc.materialize(b.id);
	assert.equal(preview.ok, true);
	writeFileSync(ref, "outside edit");
	const r = await f.approve(preview.value, { expectedBaseHash: a.managed.contentHash });
	assert.equal(r.code, "base-content-changed");
	assert.equal(readFileSync(ref, "utf8"), "outside edit");
});
test("An MCP update must load a base before it can replace an edited managed file", async (t) => {
	const f = fixture(t);
	const a = (await f.approve(f.propose())).value;
	const p = f.propose({ ...spec("release-check", "version B"), action: "update", targetSkill: "release-check" });
	const ready = (await f.svc.materialize(p.id)).value;
	assert.equal(ready.draft.baseHash, a.managed.contentHash);
	assert.equal(ready.draft.baseContent, readFileSync(a.path, "utf8"));
	writeFileSync(a.path, readFileSync(a.path, "utf8") + "\nexternal fix\n");
	const r = await f.approve(ready, { expectedBaseHash: ready.draft.baseHash });
	assert.equal(r.code, "base-content-changed");
	assert.match(readFileSync(a.path, "utf8"), /external fix/);
	assert.equal(r.ok, false);
});
test("A managed project skill on SSH host H in project A must not mark project B as managed", async (t) => {
	const draft = buildSedimentDraft(spec());
	const file = { root: "agents-skills", path: "release-check/SKILL.md", content: draft.markdown, version: computeSha256(draft.markdown) };
	const backend = {
		async execute(h, p) {
			if (p.action === "list") return { files: p.scope === "project" ? [file] : [] };
			if (p.action === "write") return { ...file, content: p.content, version: computeSha256(p.content) };
			return file;
		},
	};
	const registry = [{ hostId: "H", projectId: "A", scope: "project", path: remoteSkillCanonicalPath("H", "project-agents", "release-check") }];
	const args = { hostId: "H", projectId: "B", backend, registry };
	const [entry] = await listRemoteExistingSkills(args);
	const next = buildSedimentDraft(spec("release-check", "version B"));
	const r = await writeRemoteSedimentSkill({ ...args, action: "update", name: "release-check", targetKind: "project-agents", markdown: next.markdown, approvalHash: next.approvalHash, expectedBaseHash: file.version });
	assert.equal(entry.managed, false);
	assert.equal(r.ok, false);
});
for (const state of ["dismissed", "expired"])
	test("Reject stale approval for " + state + " proposal", async (t) => {
		const f = fixture(t);
		const p = f.propose();
		if (state === "expired") f.advance();
		else f.svc.dismiss(p.id);
		assert.equal(f.svc.list()[0].status, state);
		const r = await f.approve(p);
		assert.equal(r.ok, false);
	});
test("Independent concurrent saves must each retain a managed record", async (t) => {
	const f = fixture(t);
	const results = await Promise.all(["one", "two"].map((name) => f.approve(f.propose(spec(name)))));
	const files = results.filter((r) => r.ok && existsSync(r.value.path));
	assert.equal(files.length, 2);
	assert.equal(f.svc.listManaged().length, 2);
});
test("A rejected manual trigger must release a preempted auto run", async (t) => {
	const start = Promise.withResolvers(),
		finish = Promise.withResolvers();
	const f = fixture(t, {
		complete: async () => {
			start.resolve();
			return finish.promise;
		},
		cancelCompletion: () => finish.resolve(JSON.stringify({ decision: "skip" })),
	});
	const running = f.svc.handleAgentSettled({ sessionId: "ok", backend: "pi" });
	await start.promise;
	const bad = await f.svc.triggerManual("missing");
	const auto = await running;
	const retry = await f.svc.handleAgentSettled({ sessionId: "ok", backend: "pi" });
	assert.equal(bad.code, "session-not-found");
	assert.equal(auto.reason, "preempted");
	assert.equal(retry.ran, true);
	assert.equal(f.svc.status().running, false);
});
test("A proposal dismissed while its draft is being generated must stay dismissed", async (t) => {
	const f = fixture(t);
	const auto = await f.svc.handleAgentSettled({ sessionId: "ok", backend: "pi" });
	const start = Promise.withResolvers(),
		finish = Promise.withResolvers();
	f.deps.complete = () => {
		start.resolve();
		return finish.promise;
	};
	const run = f.svc.materialize(auto.proposalId);
	await start.promise;
	f.svc.dismiss(auto.proposalId);
	finish.resolve(JSON.stringify(spec()));
	await run;
	assert.equal(f.svc.list()[0].status, "dismissed");
});
test("Re-reading the same transcript should not count a mention twice", async (t) => {
	const f = fixture(t);
	await f.approve(f.propose());
	f.write([msg("u", null, "user", "/skill:release-check"), msg("a", "u", "assistant", "Checked")]);
	for (let i = 0; i < 2; i++) await f.svc.handleAgentSettled({ sessionId: "ok", backend: "pi" });
	const count = f.svc.listManaged()[0].useCount;
	assert.equal(count, 1);
});
test("A failed registry write must not leave an untracked skill after an error", async (t) => {
	const f = fixture(t);
	const p = f.propose();
	f.deps.invalidateSkillCache = () => mkdirSync(join(f.root, "registry.json"));
	let result;
	try {
		result = await f.approve(p);
	} catch (err) {
		result = err.message;
	}
	const file = join(f.projectRoot, ".agents", "skills", p.name, "SKILL.md");
	assert.equal(result, "sediment-store-write-failed");
	assert.equal(existsSync(file), false);
});
test("Registration failure restores the previous skill, references, and ready proposal", async (t) => {
	const f = fixture(t);
	const a = (await f.approve(f.propose({ ...spec(), references: [{ filename: "notes.md", content: "A" }] }))).value;
	const p = f.propose({ ...spec("release-check", "B"), action: "update", references: [{ filename: "notes.md", content: "B" }] });
	const preview = (await f.svc.materialize(p.id)).value;
	const registry = join(f.root, "registry.json");
	f.deps.invalidateSkillCache = () => {
		rmSync(registry);
		mkdirSync(registry);
	};
	await assert.rejects(f.approve(preview), /sediment-store-write-failed/);
	assert.equal(readFileSync(a.path, "utf8"), preview.draft.baseContent);
	assert.equal(readFileSync(join(dirname(a.path), "references", "notes.md"), "utf8"), "A");
	assert.equal(f.svc.list().find((x) => x.id === p.id).status, "ready");
});
test("Cross-root duplicates should be detected before creating a second directory", async (t) => {
	const f = fixture(t);
	await f.approve(f.propose(), { targetKind: "project-pi" });
	const r = await f.approve(f.propose());
	const dirs = [".pi", ".agents"].filter((dir) => existsSync(join(f.projectRoot, dir, "skills", "release-check", "SKILL.md")));
	assert.deepEqual(dirs, [".pi"]);
	assert.equal(r.code, "skill-already-exists");
});
test("DSH tool-call blocks must count toward the trigger threshold", async (t) => {
	const f = fixture(t);
	const events = [
		{ type: "session", origin: "user" },
		{ type: "user/message", seq: 1, data: { source: { kind: "user" }, content: "Check release" } },
		...tools.map((tool, i) => ({ type: "assistant/message", seq: i + 2, data: { message: { content: [{ type: "tool-call", id: "call-" + i, name: tool.name, arguments: {} }] } } })),
		{ type: "assistant/message", seq: 10, data: { message: { content: [{ type: "text", text: "Checked" }] } } },
	];
	f.write(events);
	f.deps.resolveSessionFile = () => ({ backend: "dsh", filePath: f.file });
	const snap = readDshSessionTranscript(f.file);
	const result = await f.svc.handleAgentSettled({ sessionId: "ok", backend: "dsh" });
	assert.equal(snap.totalToolCalls, 8);
	assert.equal(snap.distinctToolNames, 2);
	assert.equal(result.ran, true);
});
test("Preview binds the exact name, root and absence of new attachments and permits a fresh retry", async (t) => {
	const f = fixture(t);
	const saved = (await f.approve(f.propose(), { targetKind: "project-pi" })).value;
	const data = { ...spec("release-check", "update"), action: "update", references: [{ filename: "notes.md", content: "reviewed" }] };
	const p = f.propose(data);
	assert.equal((await f.approve(p)).code, "base-content-changed");
	const first = (await f.svc.materialize(p.id)).value;
	assert.equal(first.suggestedTargetKind, "project-pi");
	assert.equal(first.draft.baseReferenceHashes["notes.md"], null);
	assert.equal((await f.approve(first)).code, "base-content-changed");
	const dir = join(dirname(saved.path), "references");
	mkdirSync(dir);
	const ref = join(dir, "notes.md");
	writeFileSync(ref, "local");
	const opts = { targetKind: "project-pi" };
	assert.equal((await f.approve(first, opts)).code, "base-content-changed");
	assert.equal(readFileSync(ref, "utf8"), "local");
	const next = (await f.svc.materialize(p.id)).value;
	assert.equal((await f.approve(first, opts)).code, "base-content-changed");
	assert.equal((await f.approve(next, { ...opts, name: "elsewhere" })).code, "base-content-changed");
	assert.equal((await f.approve(next, opts)).ok, true);
	assert.equal(readFileSync(ref, "utf8"), "reviewed");
	assert.equal(f.svc.listManaged()[0].id, saved.managed.id);
});
test("Preview of an MCP project update cannot silently switch to a global file", async (t) => {
	const f = fixture(t);
	await f.approve(f.propose(), { targetKind: "global-agents" });
	const p = f.propose({ ...spec(), action: "update" });
	assert.equal((await f.svc.materialize(p.id)).code, "target-skill-not-found");
});
test("Concurrent approvals of a single proposal write once and never leave a second file", async (t) => {
	const f = fixture(t);
	const p = f.propose();
	const [first, retry] = await Promise.all([f.approve(p), f.approve(p)]);
	assert.equal(first.ok, true);
	assert.equal(retry.code, "already-approved");
	assert.equal(f.svc.listManaged().length, 1);
});
test("A failed SSH registration can be recovered without another remote write", async (t) => {
	let writes = 0;
	const f = fixture(t, {
		getProject: (id) => ({ id, locator: { kind: "ssh", hostId: "H", remotePath: "/project" } }),
		writeRemoteSkill: async (req) => {
			writes++;
			mkdirSync(join(f.root, "registry.json"));
			return { ok: true, path: remoteSkillCanonicalPath(req.hostId, req.targetKind, req.name), scope: "project", contentHash: computeSha256(req.markdown) };
		},
	});
	const p = f.propose();
	const r = await f.approve(p);
	assert.equal(r.code, "remote-registration-pending");
	rmSync(join(f.root, "registry.json"), { recursive: true });
	const next = new SkillSedimentService(f.deps);
	assert.equal(next.list()[0].status, "approved");
	assert.equal(next.listManaged()[0].projectId, "P");
	assert.equal(writes, 1);
	assert.equal(existsSync(join(f.root, "remote-registration.json")), false);
});
test("Counts persist per message and stay scoped to the owning project", async (t) => {
	const f = fixture(t);
	await f.approve(f.propose());
	const first = [msg("u", null, "user", "/skill:release-check"), msg("a", "u", "assistant", "Checked")];
	f.write(first);
	await f.svc.triggerManual("ok");
	const next = new SkillSedimentService(f.deps);
	f.write([...first, msg("u2", "a", "user", "/skill:release-check")]);
	await next.triggerManual("ok");
	assert.equal(next.listManaged()[0].useCount, 2);
	f.deps.getSessionRecord = () => ({ id: "other", projectId: "OTHER", backend: "pi" });
	await next.triggerManual("other");
	assert.equal(next.listManaged()[0].useCount, 2);
});
test("disabled discovery performs no model calls", async (t) => {
	const f = fixture(t, { getSettings: () => ({ skillSediment: { autoProposeEnabled: false, minToolCalls: 8 } }) });
	const result = await f.svc.handleAgentSettled({ sessionId: "ok", backend: "pi" });
	assert.equal(result.reason, "disabled");
	assert.equal(f.calls.length, 0);
	assert.equal(f.svc.list().length, 0);
});
test("a normal automatic proposal is a brief only and approval is explicit", async (t) => {
	const f = fixture(t);
	const auto = await f.svc.handleAgentSettled({ sessionId: "ok", backend: "pi" });
	assert.equal(f.calls.length, 1);
	assert.equal(f.svc.list()[0].status, "pending-brief");
	const p = (await f.svc.materialize(auto.proposalId)).value;
	assert.equal(f.calls.length, 2);
	assert.equal(p.status, "ready");
	assert.equal(existsSync(join(f.projectRoot, ".agents", "skills", p.name, "SKILL.md")), false);
	const saved = await f.approve(p);
	assert.equal(saved.ok, true);
	assert.equal(readFileSync(saved.value.path, "utf8"), p.draft.markdown);
});
test("a supplied base prevents replacement after a local SKILL.md edit", async (t) => {
	const f = fixture(t);
	const a = (await f.approve(f.propose())).value;
	const p = f.propose({ ...spec("release-check", "version B"), action: "update", targetSkill: "release-check" });
	const changed = readFileSync(a.path, "utf8") + "\nexternal fix\n";
	writeFileSync(a.path, changed);
	const r = await f.approve(p, { expectedBaseHash: a.managed.contentHash });
	assert.equal(r.code, "base-content-changed");
	assert.equal(readFileSync(a.path, "utf8"), changed);
});
