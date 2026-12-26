import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

function editorHarness() {
	const host = quickMessageHookHost();
	const load = createTsSandbox({
		stubs: {
			react: host.react,
			jotai: { useSetAtom: () => () => {}, useStore: () => ({ get: () => undefined }) },
			"../atoms/app-ui-atoms": { activeEditorFileAtom: {} },
			"../atoms/project-atoms": { projectByIdAtomFamily: (id) => id },
			"../desktopApi": { desktopApi: {} },
		},
	});
	const { useFileEditor } = load("src/renderer/src/hooks/useFileEditor.ts");
	const render = () => host.render(() => useFileEditor({ contentOpenMode: "split", activeProjectId: "p" }));
	const open = (path) => {
		render().openEditorTab(path, "view");
		return render().activeTabId;
	};
	return { render, open };
}

test("opening and dismissing Git Diff retains the dirty editor instance in tab navigation", () => {
	const { open, render } = editorHarness();
	const id = open("edited.txt");
	render().markEditorTabDirty(id, true);
	open("clean.txt");
	render().showGitDiff({ projectId: "p", filePath: "diff.txt" });
	assert.ok(render().editorTabs.some((tab) => tab.id === id));
	render().closeGitDiff();
	assert.equal(render().activeTabId, id);
	assert.equal(render().isEditorTabDirty(id), true);
	assert.equal(render().editorTabs.length, 1);
});

test("tab eviction skips unsaved editors and allows temporary overflow when every candidate is dirty", () => {
	const { open, render } = editorHarness();
	const ids = [];
	for (let i = 0; i < 5; i++) {
		const id = open(`draft-${i}.txt`);
		render().markEditorTabDirty(id, true);
		ids.push(id);
	}
	const clean = open("sixth.txt");
	assert.equal(render().editorTabs.length, 6);
	render().markEditorTabDirty(ids[1], false);
	open("seventh.txt");
	const retained = Array.from(render().editorTabs, (tab) => tab.id);
	assert.equal(retained.length, 5);
	for (const id of [ids[0], ...ids.slice(2)]) assert.ok(retained.includes(id));
	assert.ok(!retained.includes(ids[1]) && !retained.includes(clean));
});

test("Git Diff still replaces saved tabs in tab navigation", () => {
	const { open, render } = editorHarness();
	open("saved.txt");
	render().showGitDiff({ projectId: "p", filePath: "diff.txt" });
	assert.equal(render().gitDrawerDiff.filePath, "diff.txt");
	assert.equal(render().editorTabs.length, 0);
	assert.equal(render().activeTabId, null);
	render().closeGitDiff();
	assert.equal(render().gitDrawerDiff, null);
	assert.equal(render().activeTabId, null);
});
