import assert from "node:assert/strict";
import test from "node:test";
import { createStore } from "jotai/vanilla";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

test("late snapshot does not resurrect history after a delete event, and listeners are released", async () => {
	const stale = Promise.withResolvers();
	let notify;
	let calls = 0;
	const api = {
		list: async () => (++calls === 1 ? stale.promise : { ok: true, value: [{ id: "kept", status: "ready" }] }),
		onChanged: (fn) => {
			notify = fn;
			return () => {
				notify = undefined;
			};
		},
	};
	const atoms = loadTsCommonJs("src/renderer/src/atoms/skill-sediment-atoms.ts", { stubs: { "../desktopApi": { desktopApi: { skillSediment: api } } } });
	const store = createStore();
	const stop = store.sub(atoms.skillSedimentProposalsAtom, () => {});
	notify({ reason: "proposal-deleted", proposalId: "dropped" });
	await new Promise(setImmediate);
	assert.equal(store.get(atoms.skillSedimentPendingCountAtom), 1);
	stale.resolve({ ok: true, value: [{ id: "dropped", status: "dismissed" }] });
	await new Promise(setImmediate);
	assert.equal(store.get(atoms.skillSedimentProposalsAtom)[0].id, "kept");
	stop();
	assert.equal(notify, undefined);
});
function dialogFixture() {
	const completion = Promise.withResolvers();
	const run = () => completion.promise;
	const atoms = loadTsCommonJs("src/renderer/src/atoms/skill-sediment-atoms.ts", { stubs: { "../desktopApi": { desktopApi: { skillSediment: { trigger: run, materialize: run, proposeFromMemory: run } } } } });
	const store = createStore();
	return { store, atoms, completion, dialog: atoms.skillSedimentPreviewDialogAtom };
}
for (const [name, input] of [
	["triggerSkillSedimentForSessionAtom", "s"],
	["openSkillSedimentProposalPreviewAtom", { id: "p", sessionId: "s", status: "pending-brief" }],
	["proposeSkillSedimentFromMemoryAtom", undefined],
]) {
	test(name + " ignores a late cancellation after the preview is closed", async () => {
		const { store, atoms, completion, dialog } = dialogFixture();
		const pending = store.set(atoms[name], input);
		assert.equal(store.get(dialog).mode, "loading");
		store.set(dialog, null);
		completion.resolve({ ok: false, code: "aborted" });
		await pending;
		assert.equal(store.get(dialog), null);
	});
}
test("an old response cannot replace another preview, even for the same session", async () => {
	const { store, atoms, completion, dialog } = dialogFixture();
	const pending = store.set(atoms.triggerSkillSedimentForSessionAtom, "s");
	const next = { open: true, mode: "ready", sessionId: "s", proposal: { id: "current" } };
	store.set(dialog, next);
	completion.resolve({ ok: true, value: { id: "old" } });
	await pending;
	assert.equal(store.get(dialog), next);
});
test("ready updates refresh their base before opening, create drafts do not call the model again", async () => {
	const { store, atoms, completion, dialog } = dialogFixture();
	const p = { id: "p", sessionId: "s", action: "update", status: "ready", draft: {} };
	const pending = store.set(atoms.openSkillSedimentProposalPreviewAtom, p);
	assert.equal(store.get(dialog).mode, "loading");
	const current = { ...p, draft: { baseContent: "current" } };
	completion.resolve({ ok: true, value: current });
	await pending;
	assert.equal(store.get(dialog).proposal, current);
	const create = { ...p, action: "create" };
	await store.set(atoms.openSkillSedimentProposalPreviewAtom, create);
	assert.equal(store.get(dialog).proposal, create);
});

function updatePreview() {
	const fixture = dialogFixture();
	const proposal = { id: "p", status: "ready", action: "update", scope: "project", suggestedTargetKind: "project-pi", projectId: "project", draft: { name: "release", previewId: "old", markdown: "initial", baseContent: "old base", baseHash: "old hash", basePath: "/project/.pi/skills/release/SKILL.md" } };
	const current = { mode: "ready", open: true, proposal };
	fixture.store.set(fixture.dialog, current);
	const refreshed = { ...proposal, draft: { ...proposal.draft, previewId: "new", baseContent: "external edit", baseHash: "new hash", baseReferenceHashes: { "check.md": "updated" } } };
	return { ...fixture, current, refreshed };
}

test("refreshSkillSedimentPreviewAtom keeps the ready dialog mounted and replaces the entire approval baseline", async () => {
	const { store, dialog, atoms, completion, current, refreshed } = updatePreview();
	const pending = store.set(atoms.refreshSkillSedimentPreviewAtom);
	assert.equal(store.get(dialog), current);
	completion.resolve({ ok: true, value: refreshed });
	assert.equal((await pending).ok, true);
	assert.equal(store.get(dialog).mode, "ready");
	assert.equal(store.get(dialog).proposal, refreshed);
});

test("refreshSkillSedimentPreviewAtom leaves edits open on failure and cannot retarget the proposal", async () => {
	for (const changedTarget of [false, true]) {
		const { store, dialog, atoms, completion, current, refreshed } = updatePreview();
		const pending = store.set(atoms.refreshSkillSedimentPreviewAtom);
		completion.resolve(changedTarget ? { ok: true, value: { ...refreshed, scope: "global", suggestedTargetKind: "global-pi" } } : { ok: false, code: "project-missing" });
		assert.equal((await pending).ok, false);
		assert.equal(store.get(dialog), current);
	}
});

test("refreshSkillSedimentPreviewAtom rejects stale versions, incomplete baselines and relocated files", async () => {
	for (const change of [{ previewId: "old" }, { baseContent: undefined }, { baseHash: undefined }, { basePath: "/other/.pi/skills/release/SKILL.md" }]) {
		const { store, dialog, atoms, completion, current, refreshed } = updatePreview();
		const pending = store.set(atoms.refreshSkillSedimentPreviewAtom);
		completion.resolve({ ok: true, value: { ...refreshed, draft: { ...refreshed.draft, ...change } } });
		assert.equal((await pending).ok, false);
		assert.equal(store.get(dialog), current);
	}
});

test("refreshSkillSedimentPreviewAtom ignores a response after closing or replacing the same proposal", async () => {
	for (const close of [true, false]) {
		const { store, dialog, atoms, completion, current, refreshed } = updatePreview();
		const pending = store.set(atoms.refreshSkillSedimentPreviewAtom);
		const next = close ? null : { ...current };
		store.set(dialog, next);
		completion.resolve({ ok: true, value: refreshed });
		await pending;
		assert.equal(store.get(dialog), next);
	}
});
