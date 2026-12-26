import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import test from "node:test";
import { atom, createStore } from "jotai";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

const require = createRequire(import.meta.url);
const typescript = require("typescript");

async function loadPureModule(filePath) {
	const source = readFileSync(filePath, "utf8");
	const output = typescript.transpileModule(source, {
		compilerOptions: { module: typescript.ModuleKind.ESNext, target: typescript.ScriptTarget.ES2022 },
	}).outputText;
	return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}

const { addOpenPanel, removeOpenPanel, resolveNextPanelAfterClose, resolveDrawerOpenTarget, resolveSessionSwitchRightSidebar, resolveAfterSideChatEmptied, parseStoredDrawerState, serializeStoredDrawerState, sideChatTabId, parseSideChatTabId } = await loadPureModule("src/renderer/src/utils/rightSidebarTabs.ts");

const plain = (value) => JSON.parse(JSON.stringify(value));

test("sideChatTabId and parseSideChatTabId roundtrip cleanly", () => {
	const id = sideChatTabId("sess-123");
	assert.equal(id, "sideChat:sess-123");
	assert.equal(parseSideChatTabId(id), "sess-123");
	assert.equal(parseSideChatTabId("files"), null);
	assert.equal(parseSideChatTabId("sideChat:"), null);
});

test("addOpenPanel / removeOpenPanel preserve order and avoid duplicates", () => {
	assert.deepEqual(addOpenPanel([], "browser"), ["browser"]);
	assert.deepEqual(addOpenPanel(["browser"], "files"), ["browser", "files"]);
	assert.deepEqual(addOpenPanel(["browser", "files"], "browser"), ["browser", "files"]);
	assert.deepEqual(removeOpenPanel(["browser", "files", "git"], "files"), ["browser", "git"]);
	assert.deepEqual(removeOpenPanel(["browser"], "git"), ["browser"]);
});

test("resolveNextPanelAfterClose selects neighbor, falls back to sideChat, or closes sidebar", () => {
	// Closing an inactive tab preserves activePanel.
	assert.deepEqual(
		resolveNextPanelAfterClose({
			openPanels: ["browser", "files", "scratchPad"],
			closingPanel: "files",
			activePanel: "browser",
			visibleSideChatIds: [],
		}),
		{ openPanels: ["browser", "scratchPad"], nextDrawer: "browser" },
	);

	// Closing active middle tab selects the tab that slides into that slot.
	assert.deepEqual(
		resolveNextPanelAfterClose({
			openPanels: ["browser", "files", "scratchPad"],
			closingPanel: "files",
			activePanel: "files",
			visibleSideChatIds: [],
		}),
		{ openPanels: ["browser", "scratchPad"], nextDrawer: "scratchPad" },
	);

	// Closing the last active workspace tab falls back to visible side-chats.
	assert.deepEqual(
		resolveNextPanelAfterClose({
			openPanels: ["browser"],
			closingPanel: "browser",
			activePanel: "browser",
			visibleSideChatIds: ["sc-1"],
		}),
		{ openPanels: [], nextDrawer: "sideChat" },
	);

	// Closing the last tab when no side-chat exists closes the right sidebar.
	assert.deepEqual(
		resolveNextPanelAfterClose({
			openPanels: ["browser"],
			closingPanel: "browser",
			activePanel: "browser",
			visibleSideChatIds: [],
		}),
		{ openPanels: [], nextDrawer: null },
	);
});

test("resolveDrawerOpenTarget prefers valid last active, then sideChat, then first open panel, else launcher", () => {
	const available = new Set(["overview", "files", "browser", "scratchPad"]);

	// Empty state opens the modular card launcher.
	assert.equal(
		resolveDrawerOpenTarget({
			lastActivePanel: null,
			openPanels: [],
			visibleSideChatIds: [],
			availablePanels: available,
		}),
		"launcher",
	);

	// Restores last active open workspace panel.
	assert.equal(
		resolveDrawerOpenTarget({
			lastActivePanel: "browser",
			openPanels: ["files", "browser"],
			visibleSideChatIds: ["sc-1"],
			availablePanels: available,
		}),
		"browser",
	);

	// Restores sideChat if the active main session still has one.
	assert.equal(
		resolveDrawerOpenTarget({
			lastActivePanel: "sideChat",
			openPanels: ["files"],
			visibleSideChatIds: ["sc-1"],
			availablePanels: available,
		}),
		"sideChat",
	);

	// Stale last active panel (closed or unavailable) falls back to sideChat, then open tab.
	assert.equal(
		resolveDrawerOpenTarget({
			lastActivePanel: "git",
			openPanels: ["files", "browser"],
			visibleSideChatIds: [],
			availablePanels: available,
		}),
		"files",
	);
	assert.equal(
		resolveDrawerOpenTarget({
			lastActivePanel: "sideChat",
			openPanels: ["browser"],
			visibleSideChatIds: [],
			availablePanels: available,
		}),
		"browser",
	);
});

test("resolveSessionSwitchRightSidebar binds sideChat to main session with auto-collapse & auto-restore", () => {
	const available = new Set(["overview", "files", "browser", "scratchPad"]);

	// A (sideChat open) -> B (no sideChat, no workspace tabs) => auto-collapse & remember A preferred open.
	assert.deepEqual(
		resolveSessionSwitchRightSidebar({
			prevSessionId: "main-a",
			nextSessionId: "main-b",
			currentDrawer: "sideChat",
			drawerCollapsed: false,
			openPanels: [],
			availablePanels: available,
			nextVisibleSideChatIds: [],
			preferredSideChatOpenByOrigin: {},
		}),
		{ nextDrawer: null, clearCollapsed: false, markPrevOriginPreferred: true },
	);

	// B (auto-collapsed) -> A (preferred open + has sideChat) => auto-restore to sideChat.
	assert.deepEqual(
		resolveSessionSwitchRightSidebar({
			prevSessionId: "main-b",
			nextSessionId: "main-a",
			currentDrawer: null,
			drawerCollapsed: false,
			openPanels: [],
			availablePanels: available,
			nextVisibleSideChatIds: ["sc-a1"],
			preferredSideChatOpenByOrigin: { "main-a": true },
		}),
		{ nextDrawer: "sideChat", clearCollapsed: true, markPrevOriginPreferred: false },
	);

	// Explicit close on A sets preferred=false => switching back to A stays closed.
	assert.deepEqual(
		resolveSessionSwitchRightSidebar({
			prevSessionId: "main-b",
			nextSessionId: "main-a",
			currentDrawer: null,
			drawerCollapsed: false,
			openPanels: [],
			availablePanels: available,
			nextVisibleSideChatIds: ["sc-a1"],
			preferredSideChatOpenByOrigin: { "main-a": false },
		}),
		{ nextDrawer: null, clearCollapsed: false, markPrevOriginPreferred: false },
	);

	// A (sideChat open) -> B (has its own sideChat) => stay on sideChat seamlessly showing B's chat.
	assert.deepEqual(
		resolveSessionSwitchRightSidebar({
			prevSessionId: "main-a",
			nextSessionId: "main-b",
			currentDrawer: "sideChat",
			drawerCollapsed: false,
			openPanels: ["browser"],
			availablePanels: available,
			nextVisibleSideChatIds: ["sc-b1"],
			preferredSideChatOpenByOrigin: {},
		}),
		{ nextDrawer: "sideChat", clearCollapsed: false, markPrevOriginPreferred: true },
	);

	// A (sideChat open) -> B (no sideChat, browser tab open) => fall back to browser (don't close user's browser).
	assert.deepEqual(
		resolveSessionSwitchRightSidebar({
			prevSessionId: "main-a",
			nextSessionId: "main-b",
			currentDrawer: "sideChat",
			drawerCollapsed: false,
			openPanels: ["files", "browser"],
			availablePanels: available,
			nextVisibleSideChatIds: [],
			preferredSideChatOpenByOrigin: {},
		}),
		{ nextDrawer: "browser", clearCollapsed: false, markPrevOriginPreferred: true },
	);

	// Viewing a workspace tab (browser) while switching A -> B leaves browser open.
	assert.deepEqual(
		resolveSessionSwitchRightSidebar({
			prevSessionId: "main-a",
			nextSessionId: "main-b",
			currentDrawer: "browser",
			drawerCollapsed: false,
			openPanels: ["browser"],
			availablePanels: available,
			nextVisibleSideChatIds: ["sc-b1"],
			preferredSideChatOpenByOrigin: { "main-b": true },
		}),
		{ nextDrawer: "browser", clearCollapsed: false, markPrevOriginPreferred: false },
	);
});

test("resolveAfterSideChatEmptied falls back to last available workspace tab or closes", () => {
	const available = new Set(["files", "browser"]);
	assert.equal(resolveAfterSideChatEmptied({ currentDrawer: "sideChat", openPanels: ["files", "browser"], availablePanels: available }), "browser");
	assert.equal(resolveAfterSideChatEmptied({ currentDrawer: "sideChat", openPanels: [], availablePanels: available }), null);
	assert.equal(resolveAfterSideChatEmptied({ currentDrawer: "browser", openPanels: ["browser"], availablePanels: available }), "browser");
});

test("parseStoredDrawerState / serializeStoredDrawerState roundtrip v2 and migrate v1 without inferring pin", () => {
	const v2Raw = serializeStoredDrawerState({
		openPanels: ["browser", "files", "rpcLog"],
		activePanel: "browser",
		drawerPinned: false,
	});
	const v2Parsed = parseStoredDrawerState(v2Raw);
	assert.deepEqual(v2Parsed, { openPanels: ["browser", "files"], activePanel: "browser", drawerPinned: false });

	const v2Pinned = parseStoredDrawerState(
		serializeStoredDrawerState({
			openPanels: ["files"],
			activePanel: "files",
			drawerPinned: true,
		}),
	);
	assert.deepEqual(v2Pinned, { openPanels: ["files"], activePanel: "files", drawerPinned: true });

	// Legacy v1 closed drawer migrates to empty openPanels (no forced files/git tabs) and drawerPinned=false.
	assert.deepEqual(parseStoredDrawerState(JSON.stringify({ panel: null, pinnedPanels: ["files", "git"] })), { openPanels: [], activePanel: null, drawerPinned: false });
	// Legacy v1 open drawer keeps only the active panel and never infers drawerPinned from pinnedPanels.
	assert.deepEqual(parseStoredDrawerState(JSON.stringify({ panel: "editor", pinnedPanels: ["files", "git"] })), { openPanels: ["files"], activePanel: "files", drawerPinned: false });
	// Legacy explicit drawerPinned=true is preserved.
	assert.deepEqual(parseStoredDrawerState(JSON.stringify({ panel: "browser", pinnedPanels: ["browser"], drawerPinned: true })), { openPanels: ["browser"], activePanel: "browser", drawerPinned: true });
	assert.equal(parseStoredDrawerState("not-json"), null);
});

test("clearSideChatMetaForSessionAtom cleans origin-scoped active and preferred-open maps", () => {
	const load = createTsSandbox({
		stubs: {
			jotai: { atom },
			"../../../shared/sessionIdAliases": { buildSessionIdAliasMap: () => new Map() },
			"./session-atoms": { sessionRecordsAtom: atom({}) },
			"./session-family-registry": { registerSessionDisposalAtom: () => {} },
		},
	});
	const atoms = load("src/renderer/src/atoms/side-chat-atoms.ts");
	const store = createStore();
	store.set(atoms.sideChatIdsAtom, ["sc-1", "sc-2"]);
	store.set(atoms.sideChatOriginByIdAtom, { "sc-1": "main-a", "sc-2": "main-a" });
	store.set(atoms.sideChatActiveByOriginAtom, { "main-a": "sc-2" });
	store.set(atoms.sideChatPreferredOpenByOriginAtom, { "main-a": true });
	store.set(atoms.sideChatActiveIdAtom, "sc-2");

	// Closing sc-2 falls back to sc-1 and keeps main-a preferred open.
	store.set(atoms.clearSideChatMetaForSessionAtom, "sc-2");
	assert.deepEqual(plain(store.get(atoms.sideChatIdsAtom)), ["sc-1"]);
	assert.deepEqual(plain(store.get(atoms.sideChatActiveByOriginAtom)), { "main-a": "sc-1" });
	assert.deepEqual(plain(store.get(atoms.sideChatPreferredOpenByOriginAtom)), { "main-a": true });

	// Closing sc-1 clears main-a from both origin maps.
	store.set(atoms.clearSideChatMetaForSessionAtom, "sc-1");
	assert.deepEqual(plain(store.get(atoms.sideChatIdsAtom)), []);
	assert.deepEqual(plain(store.get(atoms.sideChatActiveByOriginAtom)), {});
	assert.deepEqual(plain(store.get(atoms.sideChatPreferredOpenByOriginAtom)), {});
});

test("rightSidebarQuickBar prefs support defaults, roundtrip, corruption fallback, toggle, and visibility", async () => {
	const quickBar = await loadPureModule("src/renderer/src/utils/rightSidebarQuickBar.ts");
	assert.deepEqual(plain(quickBar.defaultQuickBarPrefs()), {
		visible: true,
		panels: ["files", "git", "browser"],
	});
	assert.deepEqual(plain(quickBar.parseQuickBarPrefs(null)), {
		visible: true,
		panels: ["files", "git", "browser"],
	});
	assert.deepEqual(plain(quickBar.parseQuickBarPrefs("not-json")), {
		visible: true,
		panels: ["files", "git", "browser"],
	});
	assert.deepEqual(plain(quickBar.parseQuickBarPrefs(JSON.stringify({ visible: false, panels: ["files", "invalid", "files", "sideTask"] }))), {
		visible: false,
		panels: ["files", "sideTask"],
	});

	// Pinning a new item turns visible back on and keeps canonical order.
	const hidden = quickBar.setQuickBarVisible({ visible: true, panels: ["files"] }, false);
	assert.deepEqual(plain(hidden), { visible: false, panels: ["files"] });
	const pinned = quickBar.toggleQuickBarPanel(hidden, "sideTask");
	assert.deepEqual(plain(pinned), { visible: true, panels: ["files", "sideTask"] });
	const unpinned = quickBar.toggleQuickBarPanel(pinned, "files");
	assert.deepEqual(plain(unpinned), { visible: true, panels: ["sideTask"] });
	assert.deepEqual(plain(quickBar.parseQuickBarPrefs(quickBar.serializeQuickBarPrefs(unpinned))), { visible: true, panels: ["sideTask"] });
});

test("isWideDrawerTabStrip respects threshold and handles invalid widths", async () => {
	const tabsModel = await loadPureModule("src/renderer/src/utils/rightSidebarTabs.ts");
	assert.equal(tabsModel.DRAWER_TAB_STRIP_WIDE_PX, 280);
	assert.equal(tabsModel.isWideDrawerTabStrip(0), false);
	assert.equal(tabsModel.isWideDrawerTabStrip(-10), false);
	assert.equal(tabsModel.isWideDrawerTabStrip(Number.NaN), false);
	assert.equal(tabsModel.isWideDrawerTabStrip(279), false);
	assert.equal(tabsModel.isWideDrawerTabStrip(280), true);
	assert.equal(tabsModel.isWideDrawerTabStrip(420), true);
});
