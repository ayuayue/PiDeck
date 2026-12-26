import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";

/** 只模拟草稿存储和抽屉命令，不启动 Electron、不写真实用户草稿。 */
function createHarness(initialPanel = null, initialDrafts, readDraft = async () => ({ content: "existing note" })) {
	const host = quickMessageHookHost();
	const listeners = new Map();
	const timers = new Map();
	const saves = [];
	const commands = [];
	const listScopes = [];
	let timerId = 0;
	let drawer = initialPanel;
	let collapsed = false;
	const draft = { path: "/notes/first.md", name: "First", createdAt: 1, updatedAt: 1, scope: "global" };
	const drafts = initialDrafts ?? [draft];
	const load = createTsSandbox({
		stubs: { react: host.react },
		globals: {
			window: {
				piDesktop: {
					scratchPad: {
						list: async (scope) => {
							listScopes.push(scope);
							return drafts;
						},
						load: readDraft,
						save: async (path, content) => saves.push({ path, content }),
						create: async (scope) => ({ path: `/notes/${scope?.kind ?? "global"}-new.md`, name: "New", createdAt: 2, updatedAt: 2, scope: scope?.kind ?? "global" }),
					},
				},
				addEventListener: (name, handler) => listeners.set(name, handler),
				removeEventListener: (name, handler) => {
					if (listeners.get(name) === handler) listeners.delete(name);
				},
			},
			setTimeout: (callback) => {
				timers.set(++timerId, callback);
				return timerId;
			},
			clearTimeout: (id) => timers.delete(id),
		},
	});
	const { useScratchPad } = load("src/renderer/src/hooks/useScratchPad.ts");
	const openDrawerForce = (panel) => {
		commands.push({ action: "open", panel });
		drawer = panel;
		collapsed = false;
	};
	const closeDrawer = () => {
		commands.push({ action: "close" });
		drawer = null;
	};
	return {
		commands,
		saves,
		listeners,
		timers,
		listScopes,
		render: (scope = { kind: "global" }) => host.render(() => useScratchPad({ drawer, drawerCollapsed: collapsed, openDrawerForce, closeDrawer, scope })),
		setPanel: (panel) => {
			drawer = panel;
		},
		collapse: () => {
			collapsed = true;
		},
		unmount: () => host.unmount(),
	};
}

async function settle() {
	for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

test("an unread draft survives close, unload and scope changes; retry permits an intentional empty edit", async () => {
	let readable = false;
	const h = createHarness("scratchPad", undefined, async () => {
		if (!readable) throw new Error("read failed");
		return { content: "existing note" };
	});
	h.render();
	await settle();
	assert.match(h.render().loadStatus.error, /read failed/);
	h.setPanel(null);
	h.render();
	h.listeners.get("beforeunload")();
	h.render({ kind: "project", projectId: "p" });
	await settle();
	h.setPanel("scratchPad");
	const project = { kind: "project", projectId: "p" };
	assert.deepEqual(h.saves, []);
	readable = true;
	await h.render(project).retryLoad();
	assert.equal(h.render(project).content, "existing note");
	await h.render(project).saveNow();
	assert.deepEqual(h.saves, []);
	h.render(project).setContent("");
	await h.render(project).saveNow();
	assert.deepEqual(h.saves, [{ path: "/notes/first.md", content: "" }]);
	h.unmount();
});

test("closing the drawer during a pending read never flushes the empty placeholder", async () => {
	const { promise, resolve } = Promise.withResolvers();
	const h = createHarness("scratchPad", undefined, () => promise);
	h.render();
	await settle();
	const reading = h.render();
	assert.equal(reading.currentDraftPath, "/notes/first.md");
	assert.equal(reading.loadStatus, "loading");
	reading.setContent("input during load");
	h.setPanel(null);
	h.render();
	h.listeners.get("beforeunload")();
	await settle();
	assert.deepEqual(h.saves, []);
	resolve({ content: "on disk" });
	await settle();
	assert.equal(h.render().content, "on disk");
	assert.equal(h.render().loadStatus, "ready");
	await h.render().saveNow();
	assert.deepEqual(h.saves, []);
	h.unmount();
});

test("scratch pad open and toggle use the shared right drawer instead of independent visibility", () => {
	const harness = createHarness("files");
	let scratch = harness.render();
	assert.equal(scratch.isOpen, false);
	scratch.open();
	assert.deepEqual(harness.commands, [{ action: "open", panel: "scratchPad" }]);
	scratch = harness.render();
	assert.equal(scratch.isOpen, true);
	scratch.toggle();
	assert.deepEqual(harness.commands.at(-1), { action: "close" });
	scratch = harness.render();
	assert.equal(scratch.isOpen, false);
	scratch.toggle();
	assert.equal(harness.render().isOpen, true, "immediate reopen must not wait on an old floating-panel timer");
	harness.collapse();
	assert.equal(harness.render().isOpen, false);
	harness.unmount();
});

test("switching away from scratch pad flushes the latest content and cancels pending autosave", async () => {
	const harness = createHarness("scratchPad");
	harness.render();
	await settle();
	let scratch = harness.render();
	scratch.setContent("latest edit");
	scratch = harness.render();
	assert.equal(scratch.content, "latest edit");
	assert.equal(harness.timers.size, 1);
	harness.setPanel("browser");
	assert.equal(harness.render().isOpen, false);
	await settle();
	assert.deepEqual(harness.saves, [{ path: "/notes/first.md", content: "latest edit" }]);
	assert.equal(harness.timers.size, 0);
	harness.setPanel("scratchPad");
	assert.equal(harness.render().content, "latest edit", "switching panels must preserve the editor draft");
	harness.unmount();
});

test("scratch pad follows the active project and saves the previous scope before switching", async () => {
	const harness = createHarness("scratchPad");
	harness.render({ kind: "global" });
	await settle();
	let scratch = harness.render({ kind: "global" });
	assert.equal(scratch.content, "existing note");
	scratch.setContent("global edit");
	scratch = harness.render({ kind: "global" });
	assert.equal(scratch.content, "global edit");
	assert.equal(harness.timers.size, 1);

	// 切到项目作用域：先把全局草稿的未落盘内容写回原路径，再按新作用域重新装载列表。
	harness.render({ kind: "project", projectId: "project-a" });
	await settle();
	assert.deepEqual(harness.listScopes.at(-1), { kind: "project", projectId: "project-a" });
	assert.deepEqual(harness.saves.at(-1), { path: "/notes/first.md", content: "global edit" });
	assert.equal(harness.timers.size, 0);
	assert.equal(harness.render({ kind: "project", projectId: "project-a" }).content, "existing note");
	harness.unmount();
});

test("typing in an empty scope creates a draft on scope switch instead of losing the input", async () => {
	const harness = createHarness("scratchPad", []);
	harness.render({ kind: "project", projectId: "project-a" });
	await settle();
	let scratch = harness.render({ kind: "project", projectId: "project-a" });
	assert.equal(scratch.currentDraftPath, null);
	scratch.setContent("unsaved thought");
	scratch = harness.render({ kind: "project", projectId: "project-a" });
	assert.equal(scratch.content, "unsaved thought");

	harness.render({ kind: "global" });
	await settle();
	assert.deepEqual(harness.saves.at(-1), { path: "/notes/project-new.md", content: "unsaved thought" });
	harness.unmount();
});

test("scratch pad keyboard shortcut stays global, Escape respects consumed events, and listeners clean up", () => {
	const harness = createHarness();
	harness.render();
	const key = (overrides) => ({ key: "s", ctrlKey: true, metaKey: false, shiftKey: true, defaultPrevented: false, preventDefault() {}, stopPropagation() {}, ...overrides });
	assert.equal(typeof harness.listeners.get("keydown"), "function");
	harness.listeners.get("keydown")(key({}));
	assert.equal(harness.render().isOpen, true);
	harness.listeners.get("keydown")(key({ key: "Escape", ctrlKey: false, shiftKey: false, defaultPrevented: true }));
	assert.equal(harness.render().isOpen, true, "closing a nested menu must not close the whole drawer");
	harness.listeners.get("keydown")(key({ key: "Escape", ctrlKey: false, shiftKey: false }));
	assert.equal(harness.render().isOpen, false);
	harness.listeners.get("keydown")(key({ ctrlKey: false, metaKey: true }));
	assert.equal(harness.render().isOpen, true);
	harness.unmount();
	assert.equal(harness.listeners.size, 0);
	assert.equal(harness.timers.size, 0);
});

test("scratch pad renders only inside DrawerSurface and is included in drawer restoration", () => {
	const app = rendererAppSource;
	const surface = readFileSync("src/renderer/src/components/workspace/DrawerSurface.tsx", "utf8");
	const tabsModel = readFileSync("src/renderer/src/utils/rightSidebarTabs.ts", "utf8");
	// 作用域由 App 从设置 + 当前项目计算后注入；workspace 继续提供抽屉可见性控制。
	assert.match(app, /useScratchPad\(\{\s*\.\.\.workspace,\s*scope: scratchPadScope\s*\}\)/);
	assert.match(app, /settings\.scratchPadScope === "project"/);
	assert.match(app, /drawer:\s*\{[^}]*\bscratchPad\b/);
	const shell = readFileSync("src/renderer/src/components/workbench/WorkbenchShell.tsx", "utf8");
	assert.match(shell, /<DrawerSurface\s(?:(?!\/>)[\s\S])*?scratchPad=\{scratchPad\}/);
	assert.doesNotMatch(app, /<ScratchPadOverlay/);
	assert.match(surface, /drawer\s*===\s*"scratchPad"\s*&&\s*!drawerCollapsed/);
	assert.match(surface, /<ScratchPadDrawer\s+controller=\{scratchPad\}/);
	assert.match(tabsModel, /PERSISTABLE_DRAWER_PANELS[\s\S]*?"scratchPad"/);
});
