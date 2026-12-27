/** 第三轮组合回归，生产模块配合临时磁盘与可控的异步边界。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fixture, normal, msg, spec, stage1 } from "./helpers/skillSedimentFixture.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { SkillSedimentService } = loadTsCommonJs("src/main/skillSediment/SkillSedimentService.ts");
const { computeSha256 } = loadTsCommonJs("src/main/skillSediment/sedimentRules.ts");
const { remoteSkillCanonicalPath } = loadTsCommonJs("src/main/skillSediment/remoteSkillSediment.ts");
const settle = (f) => f.svc.handleAgentSettled({ sessionId: "ok", backend: "pi" });
const remote = (id) => ({ id, name: "remote", locator: { kind: "ssh", hostId: "H", remotePath: "/project" } });
const pathFor = (name = "release-check") => remoteSkillCanonicalPath("H", "project-agents", name);
const targetInput = (p) => ({ proposalId: p.id, targetKind: "project-agents", name: p.name, markdown: p.draft.markdown, approvalHash: p.draft.approvalHash, previewId: p.draft.previewId, expectedBaseHash: p.draft.baseHash, references: p.draft.references });
const outcome = (req) => ({ ok: true, path: pathFor(req.name), scope: "project", contentHash: computeSha256(req.markdown) });

test("a model-selected update must appear in the list actually shown to stage one", async (t) => {
	const f = fixture(t);
	const first = await f.approve(f.propose());
	assert.ok(first.ok);
	const prompts = [];
	f.deps.complete = async (id, input) => {
		prompts.push(input.text);
		return JSON.stringify(prompts.length === 1 ? { ...stage1, decision: "update", targetSkill: "release-check" } : spec());
	};
	const result = await f.svc.triggerManual("ok");
	assert.equal(prompts.length, 1);
	assert.equal(result.code, "target-skill-not-found");
});
test("a change to remote anonymity during the last read prevents transmission", async (t) => {
	let reads = 0,
		anonymous = false;
	const f = fixture(t, {
		getProject: remote,
		getSessionRecord: (id) => ({ id, backend: "pi", projectId: "P", noSession: anonymous, locator: { kind: "ssh", hostId: "H", remoteSessionId: "sample" } }),
		listRemoteSkills: async () => [],
		readRemoteTranscript: async () => {
			if (++reads === 2) anonymous = true;
			return { messages: [{ role: "assistant", content: "old" }], totalToolCalls: 8, distinctToolNames: 2, lastRole: "assistant", lastAssistantStopReason: "stop" };
		},
	});
	await settle(f);
	assert.equal(f.calls.length, 0);
});
test("legacy automatic briefs without a source release their slot without a dismissal", async (t) => {
	const f = fixture(t);
	const old = { ...f.propose(), sessionId: "ok", sourceKind: "session", draft: undefined, status: "pending-brief" };
	writeFileSync(join(f.root, "proposals.json"), JSON.stringify({ version: 1, proposals: [old] }));
	const result = await settle(f);
	assert.ok(result.proposalId);
	assert.equal(f.svc.list().find((x) => x.id === old.id).status, "expired");
	assert.equal(f.svc.status().mutedSessionCount, 0);
});
test("normal append after the full transcript window does not invalidate a verified brief", async (t) => {
	const f = fixture(t);
	const history = [...normal];
	for (let i = 2; i < 2000; i++) history.push(msg("m" + i, history.at(-1).id, "assistant", "m" + i));
	f.write(history);
	const { proposalId } = await settle(f);
	assert.ok(proposalId);
	f.write([...history, msg("more", "m1999", "user", "NOT_PART_OF_ORIGINAL")]);
	const r = await f.svc.materialize(proposalId);
	assert.equal(r.ok, true);
	assert.ok(!f.calls[1].includes("NOT_PART_OF_ORIGINAL"));
});
test("text with leading whitespace in a single large JSON token remains visible", async (t) => {
	const f = fixture(t);
	f.write([normal[0], { ...msg("a", "u", "assistant", " ".repeat(9000) + "FINAL_RESPONSE"), padding: "x".repeat(40000) }]);
	await f.svc.triggerManual("ok");
	assert.ok(f.calls[0]?.includes("FINAL_RESPONSE"));
});
test("recovery of a half-published bundle restores just the changed reference", async (t) => {
	const f = fixture(t);
	const withRef = (label) => ({ ...spec("release-check", label), references: [{ filename: "notes.md", content: label }] });
	const a = (await f.approve(f.propose(withRef("previous")))).value;
	const p = f.propose({ ...withRef("replacement"), action: "update" });
	const ready = (await f.svc.materialize(p.id)).value;
	const ref = join(dirname(a.path), "references", "notes.md");
	const child = spawnSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			[
				"import {loadTsCommonJs} from './tests/helpers/loadTsCommonJs.mjs';",
				"import * as fs from 'node:fs/promises';import {resolve} from 'node:path';",
				"const [root,projectRoot,home,data,ref]=process.argv.slice(1);",
				"const {SkillSedimentService}=loadTsCommonJs('src/main/skillSediment/SkillSedimentService.ts',{stubs:{'node:fs/promises':{...fs,rename:async(from,to)=>{await fs.rename(from,to);if(resolve(to)===resolve(ref))process.exit(77)}}}});",
				"const svc=new SkillSedimentService({root,getProject:id=>({id,path:projectRoot}),resolveTargetRoots:()=>({projectRoot,globalHome:home,globalAgentDir:home}),listExistingSkills:async()=>[],isProjectTrusted:async()=>true,invalidateSkillCache:()=>{}});",
				"await svc.approve(JSON.parse(data));",
			].join("\n"),
			f.root,
			f.projectRoot,
			f.home,
			JSON.stringify(targetInput(ready)),
			ref,
		],
		{ encoding: "utf8", timeout: 20000, windowsHide: true },
	);
	assert.equal(child.status, 77, child.stderr);
	assert.equal(readFileSync(ref, "utf8"), "replacement");
	const restarted = new SkillSedimentService(f.deps);
	await restarted.whenRecovered();
	assert.equal(readFileSync(ref, "utf8"), "previous");
	assert.equal(readFileSync(a.path, "utf8"), ready.draft.baseContent);
	assert.equal(restarted.listManaged().length, 1);
});
test("archive compensation restores the original directory despite an existing collision elsewhere", async (t) => {
	const f = fixture(t);
	const a = (await f.approve(f.propose())).value;
	const other = join(f.projectRoot, ".pi", "skills", a.managed.name);
	mkdirSync(other, { recursive: true });
	writeFileSync(join(other, "SKILL.md"), "external");
	f.deps.invalidateSkillCache = () => {
		throw Error("cache busy");
	};
	const r = await f.svc.archiveManaged(a.managed.id);
	assert.equal(r.ok, false);
	assert.ok(existsSync(a.path));
	assert.equal(readFileSync(join(other, "SKILL.md"), "utf8"), "external");
});
test("pending remote confirmation prevents dismissal or refresh until registered", async (t) => {
	const f = fixture(t, { getProject: remote });
	f.deps.writeRemoteSkill = async (req) => {
		mkdirSync(join(f.root, "registry.json"));
		return outcome(req);
	};
	const p = f.propose();
	assert.equal((await f.approve(p)).code, "remote-registration-pending");
	assert.equal(f.svc.dismiss(p.id).ok, false);
	assert.equal((await f.svc.materialize(p.id)).ok, false);
	assert.equal(f.svc.status().mutedSessionCount, 0);
});
test("uncertain remote save rechecks the exact file only on explicit retry and does not re-send", async (t) => {
	const f = fixture(t, { getProject: remote });
	let calls = 0,
		reads = 0,
		remoteContent = "";
	f.deps.writeRemoteSkill = async (req) => {
		calls++;
		remoteContent = req.markdown;
		return { ok: false, code: "post-write-verify-failed" };
	};
	f.deps.readRemoteSkill = async () => {
		reads++;
		return remoteContent;
	};
	const p = f.propose();
	assert.equal((await f.approve(p)).ok, false);
	const restart = new SkillSedimentService(f.deps);
	assert.equal(reads, 0);
	const retry = await restart.approve(targetInput(p));
	assert.equal(retry.code, "already-approved");
	assert.equal(calls, 1);
	assert.equal(reads, 1);
	assert.equal(restart.listManaged().length, 1);
});
test("remote recovery after restart is reachable through the same update preview without a second write", async (t) => {
	const f = fixture(t, { getProject: remote });
	const first = f.propose();
	let content = first.draft.markdown,
		calls = 0;
	f.deps.writeRemoteSkill = async (req) => {
		calls++;
		content = req.markdown;
		return calls === 1 ? outcome(req) : { ok: false, code: "post-write-verify-failed" };
	};
	f.deps.listRemoteSkills = async () => (calls ? [{ name: first.name, description: "sample", content, version: computeSha256(content), path: pathFor(), managed: true }] : []);
	f.deps.readRemoteSkill = async () => content;
	assert.ok((await f.approve(first)).ok);
	const p = f.propose({ ...spec("release-check", "new"), action: "update" });
	const ready = (await f.svc.materialize(p.id)).value;
	assert.equal((await f.approve(ready)).code, "write-recovery-required");
	const restart = new SkillSedimentService(f.deps);
	await restart.materialize(p.id);
	assert.equal(restart.list().find((x) => x.id === p.id).status, "approved");
	assert.equal(calls, 2);
});
test("real journal confirmation and registration IO errors leave the durable pre-send record for reconciliation", async (t) => {
	const f = fixture(t, { getProject: remote });
	const p = f.propose();
	const fs = await import("node:fs");
	let fail = false,
		writes = 0;
	const { SkillSedimentService: Service } = loadTsCommonJs("src/main/skillSediment/SkillSedimentService.ts", {
		stubs: {
			"node:fs": {
				...fs,
				renameSync: (src, dest) => {
					if (fail && [join(f.root, "remote-registration.json"), join(f.root, "registry.json")].includes(dest)) throw Error("storage failure");
					return fs.renameSync(src, dest);
				},
			},
		},
	});
	f.deps.writeRemoteSkill = async (req) => {
		writes++;
		fail = true;
		return outcome(req);
	};
	f.deps.readRemoteSkill = async () => p.draft.markdown;
	const svc = new Service(f.deps);
	const result = await svc.approve(targetInput(p));
	assert.equal(result.code, "remote-registration-failed");
	const receipt = JSON.parse(readFileSync(join(f.root, "remote-registration.json"), "utf8"));
	assert.equal(receipt.records[0].phase, "sending");
	fail = false;
	const restarted = new Service(f.deps);
	assert.equal((await restarted.approve(targetInput(p))).code, "already-approved");
	assert.equal(writes, 1);
});
test("an invalidated brief releases the automatic slot without cooling down the session", async (t) => {
	const f = fixture(t);
	const { proposalId } = await settle(f);
	f.write([...normal, { type: "context_edit", id: "change", parentId: "a", targetId: "u", replacement: { content: "updated" } }]);
	const result = await f.svc.materialize(proposalId);
	assert.equal(result.code, "source-changed");
	assert.equal(f.svc.status().pendingCount, 0);
	assert.equal(f.svc.status().mutedSessionCount, 0);
});
test("a manual dismissal must not suppress the same workflow in a different session", async (t) => {
	const f = fixture(t);
	const first = await f.svc.triggerManual("ok");
	f.svc.dismiss(first.value.id);
	f.deps.getSessionRecord = (id) => ({ id, projectId: "P", backend: "pi" });
	const next = await f.svc.handleAgentSettled({ sessionId: "other", backend: "pi" });
	assert.ok(next.proposalId);
});
test("if a project is removed during duplicate checks, the prepared write must stop", async (t) => {
	const f = fixture(t);
	const p = f.propose();
	f.deps.listExistingSkills = async () => {
		f.deps.getProject = () => undefined;
		return [];
	};
	const result = await f.approve(p);
	assert.equal(result.code, "project-missing");
	assert.equal(f.svc.listManaged().length, 0);
});
for (const restore of [false, true])
	test("on restart the registry reflects an interrupted " + (restore ? "restore" : "archive"), async (t) => {
		const f = fixture(t);
		const a = (await f.approve(f.propose())).value;
		if (restore) assert.ok((await f.svc.archiveManaged(a.managed.id)).ok);
		const child = spawnSync(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				[
					"import {loadTsCommonJs} from './tests/helpers/loadTsCommonJs.mjs';",
					"const {SkillSedimentService}=loadTsCommonJs('src/main/skillSediment/SkillSedimentService.ts');",
					"const [root,projectRoot,home,id,kind]=process.argv.slice(1);",
					"const svc=new SkillSedimentService({root,getProject:id=>({id,path:projectRoot}),resolveTargetRoots:()=>({projectRoot,globalHome:home,globalAgentDir:home}),listExistingSkills:async()=>[],isProjectTrusted:async()=>true,invalidateSkillCache:()=>process.exit(78)});",
					"await svc[kind](id);",
				].join("\n"),
				f.root,
				f.projectRoot,
				f.home,
				a.managed.id,
				restore ? "restoreManaged" : "archiveManaged",
			],
			{ encoding: "utf8", timeout: 20000, windowsHide: true },
		);
		assert.equal(child.status, 78, child.stderr);
		assert.equal(existsSync(a.path), restore);
		for (let i = 0; i < 2; i++) {
			const next = new SkillSedimentService(f.deps);
			await next.whenRecovered();
			const [managed] = next.listManaged();
			assert.equal(Boolean(managed.archivedAt), !restore);
			assert.equal(managed.id, a.managed.id);
			assert.ok(existsSync(restore ? managed.path : join(managed.archivePath, "SKILL.md")));
		}
	});
test("dismissal while listing skills must not send the now inactive brief to stage two", async (t) => {
	const f = fixture(t);
	const a = (await f.approve(f.propose())).value;
	f.deps.listExistingSkills = async () => [{ name: "release-check", description: "desc", path: a.path, managed: true }];
	let calls = 0;
	f.deps.complete = async () => JSON.stringify(++calls === 1 ? { ...stage1, decision: "update", targetSkill: "release-check" } : spec());
	const { proposalId } = await settle(f);
	assert.ok(proposalId);
	const list = f.deps.listExistingSkills;
	f.deps.listExistingSkills = async () => {
		f.svc.dismiss(proposalId);
		return list();
	};
	const r = await f.svc.materialize(proposalId);
	assert.equal(r.code, "proposal-not-active");
	assert.equal(calls, 1);
});
test("unknown remote outcome plus third-party changes reports a conflict with no new writes", async (t) => {
	const f = fixture(t, { getProject: remote });
	let calls = 0;
	f.deps.writeRemoteSkill = async () => {
		calls++;
		return { ok: false, code: "post-write-verify-failed" };
	};
	f.deps.readRemoteSkill = async () => "different content";
	const p = f.propose();
	await f.approve(p);
	const r = await f.approve(p);
	assert.equal(r.code, "skill-already-exists");
	assert.equal(calls, 1);
	assert.equal(f.svc.listManaged().length, 0);
});
test("provider failure details and session titles are not copied into on-disk sediment data", async (t) => {
	const f = fixture(t);
	const marker = "-----BEGIN PRIVATE KEY-----";
	f.deps.complete = async () => {
		throw Error("model-error:" + marker);
	};
	await settle(f);
	assert.ok(!readFileSync(join(f.root, "state.json"), "utf8").includes(marker));
	f.deps.getSessionRecord = (id) => ({ id, projectId: "P", backend: "pi", title: marker });
	f.deps.complete = async () => JSON.stringify(stage1);
	await settle(f);
	const pending = join(f.root, "proposals.json");
	assert.equal(f.svc.status().pendingCount, 1);
	assert.ok(!readFileSync(pending, "utf8").includes(marker));
});
test("a terminal remote message with no text cannot borrow the previous assistant response", () => {
	const { buildTranscriptFromChatMessages } = loadTsCommonJs("src/main/skillSediment/remoteSkillSediment.ts");
	const snap = buildTranscriptFromChatMessages([
		{ id: "a", role: "assistant", text: "done", stopReason: "stop" },
		{ id: "b", role: "assistant", text: "", stopReason: "stop" },
	]);
	assert.equal(snap.lastRole, undefined);
});
test("a model may not select a skill just beyond the first 80 catalog items", async (t) => {
	const f = fixture(t);
	const a = (await f.approve(f.propose())).value;
	const target = { name: "release-check", path: a.path, managed: true, description: "desc" };
	f.deps.listExistingSkills = async () => [...Array.from({ length: 80 }, (_, i) => ({ ...target, name: "s" + i })), target];
	let calls = 0;
	f.deps.complete = async () => JSON.stringify(++calls === 1 ? { ...stage1, decision: "update", targetSkill: target.name } : spec());
	const r = await f.svc.triggerManual("ok");
	assert.equal(r.code, "target-skill-not-found");
	assert.equal(calls, 1);
});
test("stale remote save receipt cannot claim a newer independently tracked version", async (t) => {
	const f = fixture(t, { getProject: remote });
	f.deps.writeRemoteSkill = async (req) => {
		mkdirSync(join(f.root, "registry.json"));
		return outcome(req);
	};
	const p = f.propose();
	await f.approve(p);
	const registry = join(f.root, "registry.json");
	rmSync(registry, { recursive: true });
	const current = { id: "newer", name: p.name, hostId: "H", scope: "project", projectId: "P", targetKind: "project-agents", path: pathFor(), contentHash: computeSha256("newer"), updatedAt: f.deps.now() + 1, createdAt: f.deps.now() + 1 };
	writeFileSync(registry, JSON.stringify({ version: 1, entries: [current] }));
	const restart = new SkillSedimentService(f.deps);
	assert.equal(restart.listManaged()[0].id, "newer");
});
test("an unconfirmed SSH operation does not block an unrelated proposal", async (t) => {
	const f = fixture(t, { getProject: remote });
	let calls = 0;
	f.deps.writeRemoteSkill = async (req) => {
		calls++;
		return calls === 1 ? { ok: false, code: "post-write-verify-failed" } : outcome(req);
	};
	const p = f.propose();
	await f.approve(p);
	const r = await f.approve(f.propose(spec("second")));
	assert.ok(r.ok);
	assert.equal(calls, 2);
	assert.equal(f.svc.listManaged()[0].name, "second");
});
test("legacy registration keeps the original identity and usage after recovery", async (t) => {
	const f = fixture(t, { getProject: remote, writeRemoteSkill: async (req) => outcome(req) });
	const original = (await f.approve(f.propose())).value.managed;
	writeFileSync(join(f.root, "registry.json"), JSON.stringify({ version: 1, entries: [{ ...original, useCount: 16, usageMessageKeys: ["seen"] }] }));
	const p = f.propose({ ...spec("release-check", "next"), action: "update" });
	writeFileSync(join(f.root, "remote-registration.json"), JSON.stringify({ proposalId: p.id, targetKind: "project-agents", name: p.name, contentHash: computeSha256(p.draft.markdown) }));
	const restart = new SkillSedimentService(f.deps);
	const list = restart.listManaged();
	assert.equal(list.length, 1);
	assert.equal(list[0].id, original.id);
	assert.equal(list[0].useCount, 16);
});
