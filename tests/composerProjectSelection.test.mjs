import assert from "node:assert/strict";
import test from "node:test";
import { atom, createStore } from "jotai/vanilla";
import { atomFamily } from "jotai-family";
import * as jotai from "jotai";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

function createHarness() {
	const store = createStore();
	const host = quickMessageHookHost();
	const selectedProjects = [];
	const load = createTsSandbox({
		stubs: {
			react: host.react,
			jotai: { ...jotai, useAtomValue: (target) => store.get(target), useStore: () => store, useSetAtom: (target) => (value) => store.set(target, value) },
			"./session-atoms": { currentSessionIdAtom: atom(undefined) },
			"../../i18n": { t: (key) => key },
			"../../rendererUtils": { isChatProject: () => false },
			"../../hooks/useRemoteFeatureAvailable": { useRemoteFeatureAvailable: () => false },
			"../../hooks/useRemoteHostsConfigured": { useRemoteHostsConfigured: () => false },
			"./RemoteProjectPanel": { RemoteProjectPanel: "remote-panel" },
			"./SessionStartSurface": { SessionStartSurface: "start-surface" },
			"../ui-shadcn/button": { Button: "button" },
			"../ui-shadcn/select": { Select: "select", SelectContent: "content", SelectItem: "item", SelectTrigger: "trigger", SelectValue: "value" },
		},
	});
	const { ProjectEmptyState } = load("src/renderer/src/components/session/ProjectEmptyState.tsx");
	const composerAtoms = load("src/renderer/src/atoms/composer-atoms.ts");
	const sessionAtoms = load("src/renderer/src/atoms/session-state-atoms.ts");
	const { GUIDE_BOOTSTRAP_SESSION_ID: sessionId } = load("src/renderer/src/utils/chatSessionBootstrap.ts");
	const projects = [
		{ id: "project-a", name: "Project A", path: "/project-a" },
		{ id: "project-b", name: "Project B", path: "/project-b" },
	];
	return {
		store,
		load,
		sessionId,
		composerAtoms,
		sessionAtoms,
		selectedProjects,
		render(projectId = "project-a") {
			return host.render(() => ProjectEmptyState({ activeProject: projects.find((project) => project.id === projectId), projects, onAddProject() {}, onSelectProject: (id) => selectedProjects.push(id) })).props.projectSwitcher;
		},
		setSendStatus(status) {
			store.set(composerAtoms.setSessionSendStateAtom, { sessionId, state: { status } });
		},
	};
}

test("first-send activation locks the guide directory until creation settles", () => {
	const h = createHarness();
	assert.notEqual(h.render().props.disabled, true);
	h.setSendStatus("activating");
	assert.equal(h.render().props.disabled, true);
	h.setSendStatus("error");
	assert.notEqual(h.render().props.disabled, true, "a rejected first send with no messages must allow correcting the directory");
});

test("an already-open directory menu cannot switch projects after send starts", () => {
	const h = createHarness();
	const menu = h.render();
	h.setSendStatus("activating");
	menu.props.onValueChange("project-b");
	assert.deepEqual(h.selectedProjects, [], "the event must check live send state rather than a render snapshot");
});

for (const status of ["activating", "sending", "unknown"]) {
	test(`directory and backend share the ${status} delivery lock without waiting for a message`, () => {
		const h = createHarness();
		const { sessionComposerContextLockedAtomFamily: context } = h.load("src/renderer/src/atoms/session-composer-context-atoms.ts");
		h.setSendStatus(status);
		assert.equal(h.store.get(context(h.sessionId)), true);
		assert.equal(h.render().props.disabled, true);
		assert.equal(h.store.get(context("another-session")), false);
	});
}

test("an active record or a cached user message keeps context locked after delivery", () => {
	const h = createHarness();
	const { sessionComposerContextLockedAtomFamily: context } = h.load("src/renderer/src/atoms/session-composer-context-atoms.ts");
	h.store.set(h.sessionAtoms.sessionRecordsAtom, { [h.sessionId]: { id: h.sessionId, status: "active" } });
	assert.equal(h.store.get(context(h.sessionId)), true);
	h.store.set(h.sessionAtoms.sessionRecordsAtom, {});
	h.store.set(h.sessionAtoms.sessionMessagesCacheAtom, { [h.sessionId]: { messages: [{ role: "user", text: "first message" }] } });
	assert.equal(h.store.get(context(h.sessionId)), true);
	h.setSendStatus("error");
	assert.equal(h.store.get(context(h.sessionId)), true, "a failure in a later turn must not unlock an existing conversation");
});

test("empty drafts remain switchable for every backend, regardless of prewarm", () => {
	const h = createHarness();
	const { sessionComposerContextLockedAtomFamily: context } = h.load("src/renderer/src/atoms/session-composer-context-atoms.ts");
	for (const backend of ["pi", "dsh", "acp", "imagegen", "videogen"]) {
		h.store.set(h.sessionAtoms.sessionRecordsAtom, { [h.sessionId]: { id: h.sessionId, status: "draft", backend } });
		assert.equal(h.store.get(context(h.sessionId)), false, backend);
	}
});

test("unsent composer text survives repeated backend changes and a rejected first send", () => {
	const h = createHarness();
	const { sessionComposerContextLockedAtomFamily: context } = h.load("src/renderer/src/atoms/session-composer-context-atoms.ts");
	h.store.set(h.composerAtoms.sessionDraftByIdAtom, { [h.sessionId]: "unsent draft" });
	for (const backend of ["pi", "acp", "dsh", "pi", "acp", "pi"]) {
		h.store.set(h.sessionAtoms.sessionRecordsAtom, { [h.sessionId]: { id: h.sessionId, status: "draft", backend, messageCount: 0 } });
		assert.equal(h.store.get(context(h.sessionId)), false);
		assert.equal(h.store.get(h.composerAtoms.sessionDraftBySessionIdAtomFamily(h.sessionId)), "unsent draft");
	}
	h.setSendStatus("error");
	assert.equal(h.store.get(context(h.sessionId)), false);
	assert.equal(h.store.get(h.composerAtoms.sessionDraftBySessionIdAtomFamily(h.sessionId)), "unsent draft");
});

test("guide selection stays controlled by the chosen project and preserves idle switching", () => {
	const h = createHarness();
	const menu = h.render();
	menu.props.onValueChange("project-b");
	assert.deepEqual(h.selectedProjects, ["project-b"]);
	assert.equal(h.render("project-b").props.value, "project-b");
});

function createEntrypointsHarness() {
	const host = quickMessageHookHost();
	const store = createStore();
	const recordsAtom = atom({});
	const currentSessionIdAtom = atom(undefined);
	const sessionRecordByIdAtomFamily = atomFamily((id) => atom((get) => get(recordsAtom)[id]));
	const projects = [
		{ id: "project-a", name: "A", path: "/a" },
		{ id: "project-b", name: "B", path: "/b" },
	];
	const created = [];
	const updated = [];
	const selected = [];
	const load = createTsSandbox({
		stubs: {
			react: { ...host.react, useEffect() {} },
			"../../atoms": { currentSessionIdAtom, sessionRecordByIdAtomFamily, pendingAgentBindingAtom: atom(null), acpToolsAtom: atom([]) },
			"../../atoms/host-plugin-atoms": {},
			"../../components/agents/agentIconCodec": {},
			"../../rendererUtils": { isChatProject: () => false },
			"../../i18n": { t: (key) => key },
			"../plugins/useHostPluginNavigation": { useHostPluginNavigation() {} },
			"../../desktopApi": {
				desktopApi: {
					sessions: {
						async updateRecord(id, patch) {
							updated.push({ id, patch });
							return { ...store.get(recordsAtom)[id], ...patch };
						},
						async createDraft(input) {
							created.push(input);
							return { id: "new-draft", status: "draft", ...input };
						},
					},
				},
			},
		},
	});
	const { useAppSessionEntrypoints } = load("src/renderer/src/hooks/app/useAppSessionEntrypoints.ts");
	const deps = {
		store,
		projects,
		effectiveAgentBackend: "pi",
		pendingDraftCreationRef: { current: new Map() },
		lastCreatedDraftIdRef: { current: undefined },
		guideBootstrapPromotionRef: { current: undefined },
		upsertSession(record) {
			store.set(recordsAtom, { ...store.get(recordsAtom), [record.id]: record });
		},
		promoteSessionMessagesCache() {},
		promoteSessionComposerState() {},
		selectSessionCommand(projectId, id) {
			selected.push({ projectId, id });
		},
		workspaceChrome: { registerOpenSession() {} },
	};
	return {
		created,
		updated,
		selected,
		deps,
		render(projectId) {
			return host.render(() => useAppSessionEntrypoints({ ...deps, activeProjectId: projectId, activeProject: projects.find((project) => project.id === projectId) }));
		},
		setLateDraft(projectId) {
			const draft = { id: "late-draft", projectId, status: "draft", backend: "pi" };
			deps.upsertSession(draft);
			deps.lastCreatedDraftIdRef.current = draft.id;
			store.set(currentSessionIdAtom, draft.id);
			return draft;
		},
	};
}

test("first send uses the newly selected directory rather than adopting another project's late draft", async () => {
	const h = createEntrypointsHarness();
	h.render("project-a");
	const next = h.render("project-b");
	h.setLateDraft("project-a");
	const id = await next.ensureSessionForSend("renderer:guide-bootstrap");
	assert.equal(id, "new-draft");
	assert.equal(h.created.length, 1);
	assert.equal(h.created[0].projectId, "project-b");
	assert.deepEqual(h.selected, [{ projectId: "project-b", id: "new-draft" }]);
});

test("first send still reuses a same-project late draft instead of creating a ghost tab", async () => {
	const h = createEntrypointsHarness();
	const next = h.render("project-b");
	h.setLateDraft("project-b");
	assert.equal(await next.ensureSessionForSend("renderer:guide-bootstrap"), "late-draft");
	assert.equal(h.created.length, 0);
	assert.deepEqual(h.selected, [{ projectId: "project-b", id: "late-draft" }]);
});

test("first send preserves a late draft's committed backend when the guide target is still empty", async () => {
	const h = createEntrypointsHarness();
	const next = h.render("project-b");
	const late = h.setLateDraft("project-b");
	h.deps.upsertSession({ ...late, backend: "dsh" });
	assert.equal(await next.ensureSessionForSend("renderer:guide-bootstrap"), "late-draft");
	assert.equal(h.created.length, 0);
	assert.deepEqual(h.updated, [], "the already-updated DSH draft must not fall back to the old guide default pi");
	assert.deepEqual(h.selected, [{ projectId: "project-b", id: "late-draft" }]);
});

test("first send carries the explicitly selected backend into a same-project late draft", async () => {
	const h = createEntrypointsHarness();
	const next = h.render("project-b");
	h.setLateDraft("project-b");
	assert.equal(await next.ensureSessionForSend("renderer:guide-bootstrap", { backend: "dsh" }), "late-draft");
	assert.equal(h.created.length, 0);
	assert.deepEqual(JSON.parse(JSON.stringify(h.updated)), [{ id: "late-draft", patch: { backend: "dsh", model: null, thinkingLevel: null } }]);
	assert.deepEqual(h.selected, [{ projectId: "project-b", id: "late-draft" }]);
});
