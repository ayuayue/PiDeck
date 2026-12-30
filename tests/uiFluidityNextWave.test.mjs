import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

const noop = () => undefined;
const component =
	(tag) =>
	({ children, className, role, ...props }) =>
		React.createElement(tag, { className, role, ...(tag === "button" ? { type: props.type, disabled: props.disabled, "aria-label": props["aria-label"], "data-testid": props["data-testid"], "data-close-action": props["data-close-action"] } : {}) }, children);
const icons = Object.fromEntries(
	["X", "Minus", "Plus", "Clock", "History", "ListFilter", "PlayCircle", "Sliders", "Home", "ListTodo", "MessageSquare", "ArrowLeft", "ArrowRight", "ChevronDown", "MoreHorizontal", "PawPrint", "CornerUpLeft", "GitFork", "ChevronLeft", "ChevronRight"].map((name) => [name, component("svg")]),
);

function renderLightbox() {
	const load = createTsSandbox({
		stubs: {
			"react-dom": { createPortal: (node) => node },
			"lucide-react": icons,
			"../../i18n": { t: (key) => key },
			"../ui-shadcn/button": { Button: component("button") },
			"../../hooks/session/useImageZoom": {
				useImageZoom: () => ({
					zoom: 100,
					canZoomIn: true,
					canZoomOut: false,
					zoomIn: noop,
					zoomOut: noop,
					reset: noop,
					panBy: noop,
					imageRef: { current: null },
					imageStyle: { transform: "none" },
					handlers: {},
				}),
			},
			"./ImageZoomControls": { ImageZoomControls: component("div") },
		},
	});
	const { ImageLightbox } = load("src/renderer/src/components/session/ImageLightbox.tsx");
	return renderToStaticMarkup(React.createElement(ImageLightbox, { src: "image.png", alt: "sample", onClose: noop }));
}

test("ImageLightbox runtime DOM includes soft entrance while retaining dialog and zoom affordances", () => {
	const html = renderLightbox();
	assert.match(html, /image-preview-modal animate-pideck-surface-in overflow-hidden outline-none/);
	assert.match(html, /role="dialog"/);
	assert.match(html, /aria-modal="true"/);
	assert.match(html, /image-preview-close z-10[^\"]*active:scale-95/);
	assert.match(html, /style="transform:none"/);
	// 底部控制簇最右侧的圆形关闭钮（大屏上不用跑到右上角），与角标关闭共用同一个 onClose
	assert.match(html, /data-testid="image-preview-close-bottom"/);
	assert.match(html, /aria-label="app.imagePreviewClose"/);
	assert.match(html, /rounded-full border border-border\/70 bg-background\/85[^"]*active:scale-95/);
	assert.equal((html.match(/data-close-action="true"/g) ?? []).length, 2, "两个关闭入口都归属同一个 panel 关闭域");
});

test("ImageZoomControls runtime DOM keeps tactile zoom buttons and accessible reset semantics", () => {
	const load = createTsSandbox({
		stubs: {
			"../../i18n": { t: (key) => key },
			"../ui-shadcn/button": { Button: component("button") },
		},
	});
	const { ImageZoomControls } = load("src/renderer/src/components/session/ImageZoomControls.tsx");
	const html = renderToStaticMarkup(React.createElement(ImageZoomControls, { zoom: 125, canZoomIn: true, canZoomOut: true, onZoomIn: noop, onZoomOut: noop, onReset: noop }));
	assert.equal((html.match(/active:scale-95/g) ?? []).length, 2);
	assert.match(html, /aria-label="app.imageZoomReset"/);
	assert.match(html, />125%<\/button>/);
});

test("SessionOutlinePanel runtime virtual rows preserve identity and avoid transform transitions", () => {
	const load = createTsSandbox({
		stubs: {
			"@tanstack/react-virtual": { useVirtualizer: () => ({ getTotalSize: () => 68, getVirtualItems: () => [{ index: 0, size: 68, start: 0 }], scrollToIndex: noop }) },
			"../../i18n": { t: (key) => key },
			"./timeline/outlineQueryPolicy": { planOutlineQuery: () => ({ kind: "none" }) },
		},
	});
	const { SessionOutlinePanel } = load("src/renderer/src/components/session/SessionOutlinePanel.tsx");
	const html = renderToStaticMarkup(React.createElement(SessionOutlinePanel, { items: [{ id: "m1", title: "Current turn" }], activeId: "m1", onJump: noop, onClose: noop }));
	assert.match(html, /key|Current turn/);
	assert.match(html, /translateY\(0px\)/);
	assert.match(html, /transition-\[color,background-color,opacity\] duration-fast ease-out-quint hover:bg-muted\/60 active:opacity-80/);
	const rowStart = html.lastIndexOf("<button", html.indexOf("Current turn"));
	const rowEnd = html.indexOf("</button>", rowStart) + "</button>".length;
	assert.ok(rowStart >= 0 && rowEnd > rowStart, "virtual row should render as a button");
	assert.doesNotMatch(html.slice(rowStart, rowEnd), /transition-\[[^\]]*transform/);
});

test("AutomationWorkspace runtime tabs render the shared entry motion without changing tab route values", () => {
	const load = createTsSandbox({
		stubs: {
			jotai: { atom: (init, write) => ({ init, write }), useAtomValue: () => [] },
			"../../atoms/automation-atoms": { automationActiveRunsAtom: {}, automationTasksAtom: {} },
			"../../atoms/project-atoms": { projectInventoryAtom: {} },
			"../../i18n": { t: (key) => key },
			"../common/PageHeader": { PageHeader: component("header") },
			"../ui-shadcn/badge": { Badge: component("span") },
			"../ui-shadcn/button": { Button: component("button") },
			"../ui-shadcn/tabs": {
				Tabs: component("div"),
				TabsContent: ({ value, className, children }) => React.createElement("section", { "data-tab-value": value, className }, children),
				TabsList: component("div"),
				TabsTrigger: component("button"),
			},
			"./AutomationHistoryList": { AutomationHistoryList: component("div") },
			"./AutomationSettingsTab": { AutomationSettingsTab: component("div") },
			"./AutomationTaskEditor": { AutomationTaskEditor: component("div") },
			"./AutomationTaskList": { AutomationTaskList: component("div") },
		},
	});
	const { AutomationWorkspace } = load("src/renderer/src/components/automation/AutomationWorkspace.tsx");
	const html = renderToStaticMarkup(React.createElement(AutomationWorkspace, { route: { kind: "tasks" }, onRouteChange: noop, onViewSession: noop }));
	// 重构后 editor 改为右侧抽屉，常驻 Tab 路由为 history / tasks / settings，各自保留共享入场动画。
	for (const value of ["history", "tasks", "settings"]) {
		assert.match(html, new RegExp(`<section data-tab-value="${value}" class="[^"]*animate-pideck-surface-in`), `Tab ${value} 缺少共享入场动画`);
	}
	assert.equal((html.match(/data-tab-value=/g) ?? []).length, 3);
	assert.match(html, /automation\.tasksTab/);
	assert.match(html, /automation\.inboxTab/);
});

test("SessionBranchBar runtime controls expose tactile states while preserving disabled navigation", () => {
	const family = {
		parent: { id: "parent", title: "Parent", forked: false },
		siblings: [{ id: "older" }, { id: "current" }, { id: "newer" }],
		currentIndex: 0,
		children: [{ id: "child", title: "Child", forked: true }],
	};
	const load = createTsSandbox({
		stubs: {
			jotai: { useAtomValue: () => ({}) },
			"../../atoms/session-atoms": { sessionRecordsAtom: {} },
			"../../i18n": { t: (key) => key },
			"../../utils/sessionDisplayName": { sessionDisplayName: (title) => title },
			"../ui-shadcn/popover": { Popover: component("div"), PopoverContent: component("div"), PopoverTrigger: component("div") },
			"./branchFamily": { deriveBranchFamily: () => family },
			"lucide-react": icons,
		},
	});
	const { SessionBranchBar } = load("src/renderer/src/components/session/SessionBranchBar.tsx");
	const html = renderToStaticMarkup(React.createElement(SessionBranchBar, { sessionId: "current", onOpenSession: noop }));
	assert.ok(html.includes("active:scale-90"));
	assert.ok(html.includes("active:scale-[0.98]"));
	assert.ok(html.includes("transition-[color,background-color,opacity] duration-fast ease-out-quint hover:bg-accent active:opacity-80"));
	assert.match(html, /disabled=""/);
});

test("MiniOverlaySurface runtime route content animates while retaining the hidden session subtree", () => {
	const workspace = {
		view: "home",
		session: { title: "Existing" },
		creating: false,
		openingSessionId: null,
		projects: [],
		project: null,
		activeSessions: [],
		recentSessions: [],
		recentFailed: false,
		recentLoading: false,
		backend: "pi",
		displayModel: null,
		showHome: noop,
		showNewSession: noop,
		showSession: noop,
		selectProject: noop,
		openActiveSession: noop,
		openSession: noop,
	};
	const load = createTsSandbox({
		stubs: {
			"../../desktopApi": { desktopApi: { miniOverlay: { collapse: async () => undefined, close: async () => undefined } } },
			"../../i18n": { t: (key) => key },
			"../../hooks/useMiniOverlayWorkspace": { useMiniOverlayWorkspace: () => workspace },
			"../../hooks/useBackendModelCatalog": { useBackendModelCatalog: () => ({}) },
			"../../utils/notice": { showNotice: noop },
			"../app/LogoMark": { LogoMark: component("span") },
			"../ui-shadcn/button": { Button: component("button") },
			"../ui-shadcn/card": { Card: component("div"), CardContent: component("div") },
			"../ui-shadcn/label": { Label: component("label") },
			"../session/ComposerParts": { ModelPicker: component("div") },
			"./MiniOverlayProjectPicker": { MiniOverlayProjectPicker: component("div") },
			"lucide-react": icons,
		},
	});
	const { MiniOverlaySurface } = load("src/renderer/src/components/mini-overlay/MiniOverlaySurface.tsx");
	const html = renderToStaticMarkup(React.createElement(MiniOverlaySurface, { onSwitchToQuickTask: noop, children: React.createElement("div", null, "session-body") }));
	assert.match(html, /animate-pideck-surface-in/);
	assert.match(html, /hidden=""/);
	assert.match(html, /session-body/);
});
