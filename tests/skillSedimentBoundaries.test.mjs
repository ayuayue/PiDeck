import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { renameSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { fixture, msg, tools, normal, spec, stage1 } from "./helpers/skillSedimentFixture.mjs";
const { readPiSessionTranscript } = loadTsCommonJs("src/main/skillSediment/sessionTranscriptReader.ts");
const load = (file) => loadTsCommonJs("src/main/skillSediment/" + file + ".ts");
const { SkillSedimentService } = load("SkillSedimentService");
const { remoteSkillCanonicalPath } = load("remoteSkillSediment");
const { computeSha256, computeApprovalHash } = load("sedimentRules");

const settle = (f) => f.svc.handleAgentSettled({ sessionId: "ok", backend: "pi" });
const rowsFor = (n, prefix) => [msg(prefix + "u", null, "user", prefix), msg(prefix + "a", prefix + "u", "assistant", [{ type: "text", text: "Done" }, ...Array.from({ length: n }, (_, i) => tools[i % 2])])];
const remoteProject = (id) => ({ id, name: "remote", locator: { kind: "ssh", hostId: "H", remotePath: "/sample" } });
const remoteWrite = async (req) => ({ ok: true, scope: req.targetKind.startsWith("project") ? "project" : "global", contentHash: computeSha256(req.markdown), path: remoteSkillCanonicalPath(req.hostId, req.targetKind, req.name) });

test("Turning discovery off during skill listing prevents the first model request", async (t) => {
	const entered = Promise.withResolvers(),
		release = Promise.withResolvers();
	let enabled = true;
	const f = fixture(t, {
		getSettings: () => ({ skillSediment: { autoProposeEnabled: enabled, minToolCalls: 8 } }),
		listExistingSkills: async () => {
			entered.resolve();
			await release.promise;
			return [];
		},
	});
	const run = settle(f);
	await entered.promise;
	enabled = false;
	release.resolve();
	const r = await run;
	assert.equal(r.reason, "disabled");
	assert.equal(f.calls.length, 0);
});
test("Dismissing a manually requested draft should not cool down other sessions", async (t) => {
	const f = fixture(t);
	const r = await f.svc.triggerManual("ok");
	f.svc.dismiss(r.value.id);
	f.deps.getSessionRecord = (id) => ({ id, backend: "pi", projectId: "P" });
	const other = await f.svc.handleAgentSettled({ sessionId: "other", backend: "pi" });
	assert.ok(other.proposalId);
});
test("After compaction, 16 fresh calls satisfy the previous 16-call increment", async (t) => {
	const f = fixture(t);
	let calls = 0;
	f.deps.complete = async () => {
		calls++;
		return JSON.stringify({ decision: "skip", reason: "OK" });
	};
	const first = rowsFor(16, "first");
	f.write(first);
	assert.equal((await settle(f)).ran, true);
	const next = rowsFor(16, "second");
	next[0].parentId = "firsta";
	f.write([...first, ...next, { type: "compaction", id: "c", parentId: "seconda", firstKeptEntryId: "secondu", summary: "first half" }]);
	const second = await settle(f);
	assert.equal(second.ran, true);
	assert.equal(calls, 2);
});
test("A blank final assistant response must not trigger background analysis", async (t) => {
	const f = fixture(t);
	const partial = msg("p", "u", "assistant", tools);
	partial.message.stopReason = "toolUse";
	f.write([normal[0], partial, msg("z", "p", "assistant", "")]);
	const r = await settle(f);
	assert.equal(r.ran, false);
});
test("A missing project must not widen a project memory request to all projects", async (t) => {
	const f = fixture(t, { getProject: () => undefined, resolveMemoryProjectKey: (p) => p.id, readMemoryEntries: () => ({ groups: ["A", "B"].map((k) => ({ target: "memory", scope: "project", projectId: k, entries: [{ content: "MEMORY_" + k }] })) }) });
	const r = await f.svc.proposeFromMemory({ projectId: "gone" });
	assert.equal(r.code, "project-missing");
	assert.equal(f.calls.length, 0);
});
test("A no-session SSH record with a locator should be ineligible for automatic review", async (t) => {
	const f = fixture(t, {
		getProject: remoteProject,
		getSessionRecord: (id) => ({ id, backend: "pi", projectId: "P", noSession: true, locator: { kind: "ssh", hostId: "H", remotePath: "/sample/history", remoteSessionId: "sample" } }),
		listRemoteSkills: async () => [],
		readRemoteTranscript: async () => ({ messages: [{ role: "assistant", content: "anonymous" }], totalToolCalls: 8, distinctToolNames: 2, lastRole: "assistant", lastAssistantStopReason: "stop" }),
	});
	const r = await settle(f);
	assert.equal(r.reason, "session-unreadable");
	assert.equal(f.calls.length, 0);
});
test("An intervening edit while stage one is running must not re-send removed text to stage two", async (t) => {
	const f = fixture(t);
	const entered = Promise.withResolvers(),
		release = Promise.withResolvers();
	const prompts = [];
	const original = [msg("u", null, "user", "ONLY_USER_946"), normal[1]];
	f.write(original);
	f.deps.complete = async (id, { text }) => {
		prompts.push(text);
		if (prompts.length === 1) {
			entered.resolve();
			await release.promise;
			return JSON.stringify(stage1);
		}
		return JSON.stringify(spec());
	};
	const run = f.svc.triggerManual("ok");
	await entered.promise;
	f.write([...original, { type: "context_edit", id: "e", targetId: "u", parentId: "a", replacement: null }]);
	release.resolve();
	assert.equal((await run).code, "source-changed");
	assert.equal(prompts.length, 1);
});
const skill = (base, name = "release-check", folder = ".agents") => join(base, folder, "skills", name, "SKILL.md");
function put(file, body) {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, body);
}
const body = (s = "External", name = "release-check") => "---\nname: " + name + "\ndescription: Sample\n---\n\n# " + name + "\n\n" + s + "\n";
const update = (f, extra = {}) => f.propose({ ...spec("release-check", "next"), action: "update", ...extra });
const create = async (f, data = spec(), opts = {}) => {
	const r = await f.approve(f.propose(data), opts);
	assert.ok(r.ok, r.code);
	return r.value;
};
const preview = async (f, p) => {
	const r = await f.svc.materialize(p.id);
	assert.ok(r.ok, r.code);
	return r.value;
};

test("Replacing a deleted managed bundle with an unrelated one must not silently inherit management", async (t) => {
	const f = fixture(t);
	const a = await create(f);
	renameSync(dirname(a.path), join(f.dir, "saved-copy"));
	put(a.path, body("Written by hand"));
	const p = await preview(f, update(f));
	const r = await f.approve(p);
	assert.equal(r.code, "unmanaged-skill-protected");
});
test("New file at old managed path must not be moved as if it were the original bundle", async (t) => {
	const f = fixture(t);
	const a = await create(f);
	renameSync(dirname(a.path), join(f.dir, "prior"));
	put(a.path, body("User replacement", "independent"));
	put(join(dirname(a.path), "personal.md"), "Personal notes");
	const archive = await f.svc.archiveManaged(a.managed.id);
	assert.equal(archive.code, "managed-skill-changed");
	assert.ok(existsSync(join(dirname(a.path), "personal.md")));
	assert.ok(existsSync(a.path));
});
test("Restore must not create an active duplicate in another discovery root", async (t) => {
	const f = fixture(t);
	const a = await create(f);
	assert.ok((await f.svc.archiveManaged(a.managed.id)).ok);
	const b = await create(f, spec("release-check", "version B"), { targetKind: "project-pi" });
	const r = await f.svc.restoreManaged(a.managed.id);
	assert.equal(r.code, "skill-already-exists");
	assert.ok(existsSync(b.path));
	assert.equal(existsSync(a.path), false);
});
test("A project trust revocation should also stop restoration into the project", async (t) => {
	const f = fixture(t);
	const a = await create(f);
	await f.svc.archiveManaged(a.managed.id);
	let trustChecks = 0;
	f.deps.isProjectTrusted = async () => {
		trustChecks++;
		return false;
	};
	const block = await f.approve(f.propose(spec("second")));
	assert.equal(block.code, "project-untrusted");
	trustChecks = 0;
	const r = await f.svc.restoreManaged(a.managed.id);
	assert.equal(r.code, "project-untrusted");
	assert.equal(trustChecks, 1);
	assert.equal(existsSync(a.path), false);
});
test("An in-place change between rename and verification must not produce a false success", async (t) => {
	const f = fixture(t);
	const path = skill(f.projectRoot);
	f.deps.invalidateSkillCache = () => writeFileSync(path, body("Changed before verify"));
	const r = await f.approve(f.propose());
	assert.equal(r.ok, false);
	assert.match(readFileSync(path, "utf8"), /Changed before verify/);
	assert.equal(f.svc.listManaged().length, 0);
});
test("Rollback of a new skill must retain files added independently during verification", async (t) => {
	const f = fixture(t);
	const file = join(dirname(skill(f.projectRoot)), "unrelated.md");
	f.deps.invalidateSkillCache = () => {
		writeFileSync(file, "created independently");
		throw Error("cache fault");
	};
	const r = await f.approve(f.propose());
	assert.equal(r.code, "post-write-verify-failed");
	assert.ok(existsSync(file));
});
test("Recovery of a confirmed remote save must survive an expired source proposal", async (t) => {
	const f = fixture(t, { getProject: remoteProject });
	let writes = 0;
	f.deps.writeRemoteSkill = async (req) => {
		writes++;
		if (writes === 1) mkdirSync(join(f.root, "registry.json"));
		return remoteWrite(req);
	};
	const p = f.propose();
	const first = await f.approve(p);
	assert.equal(first.code, "remote-registration-pending");
	rmSync(join(f.root, "registry.json"), { recursive: true });
	f.advance();
	const next = new SkillSedimentService(f.deps);
	const p2 = next.proposeFromMcp(spec("unrelated")).value;
	const r = await next.approve({ proposalId: p2.id, name: p2.name, targetKind: "project-agents", markdown: p2.draft.markdown, approvalHash: p2.draft.approvalHash });
	assert.ok(r.ok);
	assert.equal(next.listManaged().length, 2);
	assert.equal(writes, 2);
});
test("A leftover temporary directory cannot interfere with remote confirmation or cause double writes", async (t) => {
	const f = fixture(t, { getProject: remoteProject });
	let writes = 0;
	f.deps.writeRemoteSkill = async (req) => {
		writes++;
		if (writes === 1) {
			mkdirSync(join(f.root, "registry.json"));
			mkdirSync(join(f.root, "remote-registration.json.tmp"));
		}
		return remoteWrite(req);
	};
	const p = f.propose();
	const first = await f.approve(p).catch((err) => ({ code: err.code }));
	rmSync(join(f.root, "registry.json"), { recursive: true });
	rmSync(join(f.root, "remote-registration.json.tmp"), { recursive: true });
	assert.equal(f.svc.list()[0].status, "ready");
	const hasReceipt = existsSync(join(f.root, "remote-registration.json"));
	assert.equal(first.code, "remote-registration-pending");
	assert.ok(hasReceipt);
	const retry = await f.approve(p);
	assert.equal(retry.code, "already-approved");
	assert.equal(writes, 1);
});
test("A project-targeted automatic brief must not read an unrelated replacement after a root change", async (t) => {
	const f = fixture(t);
	const a = await create(f);
	let current = { name: "release-check", description: "a", path: a.path, managed: true };
	f.deps.listExistingSkills = async () => [current];
	const prompts = [];
	f.deps.complete = async (id, input) => {
		prompts.push(input.text);
		return JSON.stringify(prompts.length === 1 ? { ...stage1, decision: "update", targetSkill: "release-check" } : spec());
	};
	const r = await settle(f);
	assert.ok(r.proposalId);
	const original = f.svc.list().find((x) => x.id === r.proposalId);
	assert.equal(original.scope, "project");
	assert.ok((await f.svc.archiveManaged(a.managed.id)).ok);
	const globalFile = skill(f.home);
	put(globalFile, body("GLOBAL_HANDWRITTEN_MARKER"));
	current = { ...current, managed: false, path: globalFile };
	const opened = await f.svc.materialize(r.proposalId);
	assert.equal(opened.ok, false);
	assert.equal(prompts.length, 1);
});
test("A skill update on disk should be consistent with the approved proposal in history", async (t) => {
	const f = fixture(t);
	const p = f.propose({ ...spec(), references: [{ filename: "check.md", content: "old" }] });
	const md = p.draft.markdown.replace("version A", "edited approved value");
	const r = await f.approve(p, { markdown: md, references: [], approvalHash: computeApprovalHash(md, []) });
	assert.ok(r.ok);
	const saved = f.svc.list()[0];
	assert.equal(saved.draft.markdown, md);
	assert.equal(saved.draft.references.length, 0);
	assert.equal(saved.draft.approvalHash, computeApprovalHash(md, []));
});
test("A stale managed ID must not archive a different project root if the project location changed", async (t) => {
	const f = fixture(t);
	const a = await create(f);
	const root = join(f.dir, "second-project");
	const second = skill(root);
	put(second, body("independent"));
	f.deps.getProject = (id) => ({ id, path: root });
	f.deps.resolveTargetRoots = (project) => ({ projectRoot: project.path, globalHome: f.home, globalAgentDir: f.home });
	const r = await f.svc.archiveManaged(a.managed.id);
	assert.equal(r.ok, false);
	assert.ok(existsSync(second));
});
test("An interrupted write should be recoverable after restarting the service", async (t) => {
	const f = fixture(t);
	const p = f.propose();
	const input = { name: p.name, proposalId: p.id, targetKind: p.suggestedTargetKind, markdown: p.draft.markdown, approvalHash: p.draft.approvalHash };
	const child = spawnSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			[
				"import {loadTsCommonJs} from './tests/helpers/loadTsCommonJs.mjs';",
				"const {SkillSedimentService}=loadTsCommonJs('src/main/skillSediment/SkillSedimentService.ts');",
				"const [root,projectRoot,home,data]=process.argv.slice(1);",
				"const svc=new SkillSedimentService({root,getProject:id=>({id,path:projectRoot}),resolveTargetRoots:()=>({projectRoot,globalHome:home,globalAgentDir:home}),listExistingSkills:async()=>[],isProjectTrusted:async()=>true,invalidateSkillCache:()=>process.exit(76)});",
				"await svc.approve(JSON.parse(data));",
			].join("\n"),
			f.root,
			f.projectRoot,
			f.home,
			JSON.stringify(input),
		],
		{ encoding: "utf8", timeout: 20000, windowsHide: true },
	);
	assert.equal(child.status, 76, child.stderr);
	const restarted = new SkillSedimentService(f.deps);
	const retry = await restarted.approve(input);
	const result = { exists: existsSync(skill(f.projectRoot)), status: restarted.list()[0].status, registry: restarted.listManaged().length, retry: retry.code };
	assert.equal(result.registry, 1);
	assert.equal(result.status, "approved");
	assert.equal(result.retry, "already-approved");
});
test("In-flight auto proposal should not restore removed user text through a stale brief", async (t) => {
	const f = fixture(t);
	const rows = [msg("u", null, "user", "RETIRED_NOTE_42"), normal[1]];
	f.write(rows);
	let second = "";
	f.deps.complete = async (id, { systemPrompt, text }) => {
		if (systemPrompt.includes("Stage 1：")) return JSON.stringify({ ...stage1, reason: "repeat RETIRED_NOTE_42", evidenceQuotes: [{ quote: "RETIRED_NOTE_42" }] });
		second = text;
		return JSON.stringify(spec());
	};
	const result = await settle(f);
	assert.ok(result.proposalId);
	f.write([...rows, { type: "context_edit", id: "e", parentId: "a", targetId: "u", replacement: null }]);
	assert.ok(!readPiSessionTranscript(f.file).messages.some((m) => m.content.includes("RETIRED_NOTE_42")));
	const opened = await f.svc.materialize(result.proposalId);
	assert.equal(opened.code, "source-changed");
	assert.equal(second, "");
});
test("A former project-only draft cannot silently fall back to global after project removal", async (t) => {
	const f = fixture(t);
	const p = f.propose();
	f.deps.getProject = () => undefined;
	f.deps.resolveTargetRoots = () => ({ globalHome: f.home, globalAgentDir: f.home });
	const r = await f.approve(p, { targetKind: "global-agents" });
	assert.ok(!r.ok);
});
test("Invalid model content must not remain in the pending store after rejection", async (t) => {
	const f = fixture(t);
	const sample = "-----BEGIN PRIVATE KEY-----";
	f.deps.complete = async (id, { systemPrompt }) => JSON.stringify(systemPrompt.includes("Stage 1：") ? stage1 : { ...spec(), procedure: [sample] });
	const generated = await f.svc.triggerManual("ok");
	const saved = generated.ok ? await f.approve(generated.value) : generated;
	const serialized = existsSync(join(f.root, "proposals.json")) ? readFileSync(join(f.root, "proposals.json"), "utf8") : "";
	assert.ok(!serialized.includes(sample));
});
