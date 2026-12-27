import assert from "node:assert/strict";
import test from "node:test";
import { createStore } from "jotai/vanilla";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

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
