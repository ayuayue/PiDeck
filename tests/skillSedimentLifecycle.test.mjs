import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, spec } from "./helpers/skillSedimentFixture.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { SkillSedimentService } = loadTsCommonJs("src/main/skillSediment/SkillSedimentService.ts");
const auto = (f) => f.svc.handleAgentSettled({ sessionId: "ok", backend: "pi" });

test("deleting a dismissed record is durable, targets only that ID and is independent of suppression", async (t) => {
	const events = [];
	const f = fixture(t, { emitChanged: (e) => events.push(e) });
	const { proposalId } = await auto(f);
	assert.ok(f.svc.dismiss(proposalId).ok);
	const other = f.propose();
	const state = join(f.root, "state.json");
	const before = readFileSync(state, "utf8");
	assert.ok(f.svc.deleteProposal(proposalId, "dismissed").ok);
	assert.ok(f.svc.deleteProposal(proposalId, "dismissed").ok);
	assert.equal(events.filter((e) => e.reason === "proposal-deleted").length, 1);
	assert.equal(events.at(-1).proposalId, proposalId);
	const restart = new SkillSedimentService(f.deps);
	assert.deepEqual(
		[...restart.list()].map((p) => p.id),
		[other.id],
	);
	assert.equal(restart.status().pendingCount, 1);
	assert.equal(readFileSync(state, "utf8"), before);
	assert.equal(restart.status().mutedSessionCount, 1);
	assert.ok(restart.status().cooldownUntil > 0);
	restart.unmuteAll();
	assert.equal(restart.status().mutedSessionCount, 0);
	assert.ok(restart.status().cooldownUntil > 0);
	assert.equal(JSON.parse(readFileSync(state, "utf8")).dismissedFingerprints.length, 1);
});
test("resetting cooldown does not unmute; ignoring MCP or memory drafts never mutes a fake session", async (t) => {
	const f = fixture(t);
	const p = f.propose();
	f.svc.dismiss(p.id);
	assert.equal(f.svc.status().mutedSessionCount, 0);
	const db = join(f.root, "proposals.json");
	writeFileSync(db, JSON.stringify({ version: 1, proposals: [{ ...p, sourceKind: "memory", sessionId: "memory:global", backend: "memory" }] }));
	assert.ok(f.svc.dismiss(p.id).ok);
	assert.equal(f.svc.status().mutedSessionCount, 0);
	const { proposalId } = await auto(f);
	assert.ok(f.svc.dismiss(proposalId).ok);
	f.svc.resetCooldown();
	assert.equal(f.svc.status().mutedSessionCount, 1);
	assert.equal(f.svc.status().cooldownUntil, 0);
});
test("history deletion never removes an active proposal or a record whose status changed", async (t) => {
	const f = fixture(t);
	const p = f.propose();
	const { proposalId } = await auto(f);
	assert.ok(proposalId);
	for (const id of [p.id, proposalId]) assert.equal(f.svc.deleteProposal(id, "expired").ok, false);
	f.advance();
	assert.equal(f.svc.deleteProposal(p.id, "approved").ok, false);
	assert.ok(f.svc.deleteProposal(p.id, "expired").ok);
	assert.equal(f.svc.list()[0].id, proposalId);
});
test("removing approval history keeps local skill contents, registry, archive and restoration intact", async (t) => {
	const f = fixture(t);
	const p = f.propose();
	const saved = (await f.approve(p)).value;
	const registry = join(f.root, "registry.json");
	const previous = readFileSync(registry, "utf8");
	assert.ok(f.svc.deleteProposal(p.id, "approved").ok);
	assert.equal(readFileSync(registry, "utf8"), previous);
	assert.equal(readFileSync(saved.path, "utf8"), p.draft.markdown);
	const restart = new SkillSedimentService(f.deps);
	assert.equal(restart.list().length, 0);
	assert.ok((await restart.archiveManaged(saved.managed.id)).ok);
	assert.ok((await restart.restoreManaged(saved.managed.id)).ok);
	assert.equal(readFileSync(saved.path, "utf8"), p.draft.markdown);
});
test("an expired SSH receipt blocks deletion, without a network read or a second write", async (t) => {
	let writes = 0,
		reads = 0;
	const f = fixture(t, {
		getProject: (id) => ({ id, locator: { kind: "ssh", hostId: "H", remotePath: "/tmp" } }),
		writeRemoteSkill: async () => {
			writes++;
			return { ok: false, code: "post-write-verify-failed" };
		},
		readRemoteSkill: async () => {
			reads++;
			return null;
		},
	});
	const p = f.propose();
	assert.equal((await f.approve(p)).code, "write-recovery-required");
	f.advance();
	const restart = new SkillSedimentService(f.deps);
	assert.equal(restart.list()[0].status, "expired");
	assert.equal(restart.deleteProposal(p.id, "expired").code, "write-recovery-required");
	assert.equal(restart.list().length, 1);
	assert.equal(writes, 1);
	assert.equal(reads, 0);
	assert.ok(existsSync(join(f.root, "remote-registration.json")));
});
test("delete while stage two is in flight cannot resurrect the dismissed proposal", async (t) => {
	const f = fixture(t);
	const { proposalId } = await auto(f);
	const start = Promise.withResolvers(),
		finish = Promise.withResolvers();
	f.deps.complete = () => {
		start.resolve();
		return finish.promise;
	};
	const pending = f.svc.materialize(proposalId);
	await start.promise;
	f.svc.dismiss(proposalId);
	assert.ok(f.svc.deleteProposal(proposalId, "dismissed").ok);
	finish.resolve(JSON.stringify(spec()));
	assert.equal((await pending).ok, false);
	assert.equal(f.svc.list().length, 0);
});
test("failed history write does not emit success or remove the original proposal", async (t) => {
	const f = fixture(t);
	const p = f.propose();
	f.svc.dismiss(p.id);
	const events = [];
	const loaded = loadTsCommonJs("src/main/skillSediment/SkillSedimentService.ts", {
		stubs: {
			"node:fs": {
				...fs,
				renameSync: (a, b) => {
					if (b === join(f.root, "proposals.json")) throw Error("IO");
					return fs.renameSync(a, b);
				},
			},
		},
	});
	const svc = new loaded.SkillSedimentService({ ...f.deps, emitChanged: (e) => events.push(e) });
	assert.throws(() => svc.deleteProposal(p.id, "dismissed"), /sediment-store-write-failed/);
	assert.equal(f.svc.list()[0].id, p.id);
	assert.equal(events.length, 0);
});
test("deferred receipt cleanup is retried before deleting an approval so recovery cannot recreate it", async (t) => {
	const f = fixture(t);
	const p = f.propose();
	const receipt = join(f.root, "local-registration.json");
	let failures = 1;
	const loaded = loadTsCommonJs("src/main/skillSediment/SkillSedimentService.ts", {
		stubs: {
			"node:fs": {
				...fs,
				rmSync: (file, ...rest) => {
					if (file === receipt && failures-- > 0) throw Error("IO");
					return fs.rmSync(file, ...rest);
				},
			},
		},
	});
	const svc = new loaded.SkillSedimentService(f.deps);
	const saved = await svc.approve({ proposalId: p.id, targetKind: "project-agents", name: p.name, markdown: p.draft.markdown, approvalHash: p.draft.approvalHash });
	assert.ok(saved.ok);
	assert.ok(existsSync(receipt));
	assert.ok(svc.deleteProposal(p.id, "approved").ok);
	assert.ok(!existsSync(receipt));
	assert.equal(new SkillSedimentService(f.deps).list().length, 0);
});
test("history IPC rejects invalid requests and foreign frames, unwraps valid IDs and removes handlers", async (t) => {
	const handlers = new Map();
	const electron = { ipcMain: { handle: (k, fn) => handlers.set(k, fn), removeHandler: (k) => handlers.delete(k) } };
	const { registerSkillSedimentIpc } = loadTsCommonJs("src/main/ipc/skillSedimentIpc.ts", { stubs: { electron } });
	const f = fixture(t);
	const p = f.propose();
	f.svc.dismiss(p.id);
	const sender = { mainFrame: {} };
	const event = { sender, senderFrame: sender.mainFrame };
	const stop = registerSkillSedimentIpc({ service: f.svc, warn() {}, getWindow: () => ({ webContents: sender, isDestroyed: () => false }) });
	const remove = handlers.get("skill-sediment:delete-proposal");
	const unmute = handlers.get("skill-sediment:unmute-all");
	for (const [id, status] of [
		[" ", "expired"],
		["x".repeat(201), "approved"],
		[{}, "approved"],
		[p.id, "ready"],
		[p.id, undefined],
	])
		assert.equal((await remove(event, id, status)).code, "invalid-input");
	const foreign = { ...event, senderFrame: {} };
	assert.equal((await remove(foreign, p.id, "dismissed")).code, "sender-not-authorized");
	assert.equal((await unmute(foreign)).code, "sender-not-authorized");
	assert.equal(f.svc.list().length, 1);
	assert.ok((await remove(event, p.id, "dismissed")).ok);
	assert.equal(f.svc.list().length, 0);
	stop();
	assert.equal(handlers.size, 0);
});
