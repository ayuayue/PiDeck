import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

test("Tab 关闭按钮与侧栏行样式导出具备真实运行时按压回弹与微反馈过渡", () => {
	const { TAB_CLOSE_BUTTON_CLASS } = loadTsCommonJs("src/renderer/src/utils/tabCloseButton.ts");
	const { ROW_MORE_ACTIONS_CLASS, SESSION_ROW_CLASS } = loadTsCommonJs("src/renderer/src/components/sidebar/sidebarRowStyles.ts");

	assert.ok(TAB_CLOSE_BUTTON_CLASS.includes("active:scale-90"), "Tab 关闭按钮需包含按压缩放反馈");
	assert.ok(TAB_CLOSE_BUTTON_CLASS.includes("duration-fast"), "Tab 关闭按钮需使用微反馈时长档");
	assert.ok(ROW_MORE_ACTIONS_CLASS.includes("duration-fast"), "侧栏行操作浮层显隐需使用微反馈时长档");
	assert.ok(SESSION_ROW_CLASS.includes("duration-base"), "会话行背景过渡保持常规档");
});

test("表单原语 Input / Textarea / TabsContent 在运行时渲染完整的过渡与切入类", () => {
	const load = createTsSandbox({
		resolve(specifier) {
			if (specifier === "@/lib/utils" || specifier.endsWith("/lib/utils")) {
				return loadTsCommonJs("src/renderer/src/lib/utils.ts");
			}
			return undefined;
		},
	});

	const { Input } = load("src/renderer/src/components/ui-shadcn/input.tsx");
	const { Textarea } = load("src/renderer/src/components/ui-shadcn/textarea.tsx");
	const { Tabs, TabsList, TabsTrigger, TabsContent } = load("src/renderer/src/components/ui-shadcn/tabs.tsx");

	const inputHtml = renderToStaticMarkup(React.createElement(Input, { defaultValue: "hello" }));
	assert.match(inputHtml, /transition-\[color,background-color,border-color,box-shadow\]/);
	assert.match(inputHtml, /hover:border-border-strong/);

	const textareaHtml = renderToStaticMarkup(React.createElement(Textarea, { defaultValue: "notes" }));
	assert.match(textareaHtml, /transition-\[color,background-color,border-color,box-shadow\]/);

	const tabsHtml = renderToStaticMarkup(React.createElement(Tabs, { defaultValue: "a" }, React.createElement(TabsList, null, React.createElement(TabsTrigger, { value: "a" }, "Tab A")), React.createElement(TabsContent, { value: "a" }, "Body A")));
	assert.match(tabsHtml, /active:scale-\[0\.985\]/);
	assert.match(tabsHtml, /animate-pideck-surface-in/);
});

test("Checkbox 与 Switch 在运行时渲染勾选弹入指示器与拇指按压形变", () => {
	const load = createTsSandbox({
		resolve(specifier) {
			if (specifier === "@/lib/utils" || specifier.endsWith("/lib/utils")) {
				return loadTsCommonJs("src/renderer/src/lib/utils.ts");
			}
			return undefined;
		},
	});

	const { Checkbox } = load("src/renderer/src/components/ui-shadcn/checkbox.tsx");
	const { Switch } = load("src/renderer/src/components/ui-shadcn/switch.tsx");

	const checkboxHtml = renderToStaticMarkup(React.createElement(Checkbox, { checked: true }));
	assert.match(checkboxHtml, /active:scale-95/);
	assert.match(checkboxHtml, /zoom-in-75/);

	const switchHtml = renderToStaticMarkup(React.createElement(Switch, { checked: true }));
	assert.match(switchHtml, /group-active\/switch:scale-x-110/);
	assert.match(switchHtml, /duration-base/);
});

test("WorkspaceDrawerHost 运行时对打开面板同步渲染并保持稳定容器结构", () => {
	const load = createTsSandbox({
		stubs: {
			"../../i18n": { t: (key) => key },
			"../ui-shadcn/button": { Button: (props) => React.createElement("button", props, props.children) },
		},
	});

	const { WorkspaceDrawerHost, getVisibleDrawerPanel } = load("src/renderer/src/components/workspace/WorkspaceDrawerHost.tsx");
	assert.equal(getVisibleDrawerPanel(true, "git", "files"), "git");

	const html = renderToStaticMarkup(
		React.createElement(WorkspaceDrawerHost, {
			panel: "files",
			collapsed: false,
			rail: React.createElement("div", { "data-rail": "1" }, "rail"),
			renderPanel: (panel) => React.createElement("div", { "data-panel-body": panel }, panel),
		}),
	);
	assert.match(html, /data-open="true"/);
	assert.match(html, /data-panel-body="files"/);
});

test("第二波 BulkSelectionBar / AgentMarketCategoryChips / TableRow / WorkbenchContent 运行时渲染合成层动效与按压类", () => {
	const utilsModule = loadTsCommonJs("src/renderer/src/lib/utils.ts");
	const load = createTsSandbox({
		stubs: {
			"../../i18n": { t: (key) => key },
			"../../../i18n": { t: (key) => key },
			"../ui-shadcn/button": { Button: (props) => React.createElement("button", props, props.children) },
			"../app/FileDiffViewer": { FileDiffViewer: (props) => React.createElement("div", { "data-viewer": props.filePath }) },
		},
		resolve(specifier) {
			if (specifier === "@/lib/utils" || specifier.endsWith("/lib/utils")) {
				return utilsModule;
			}
			return undefined;
		},
	});

	const { BulkSelectionBar } = load("src/renderer/src/components/common/BulkSelectionBar.tsx");
	const { AgentMarketCategoryChips } = load("src/renderer/src/components/agents/market/AgentMarketCategoryChips.tsx");
	const { Table, TableBody, TableRow, TableCell } = load("src/renderer/src/components/ui-shadcn/table.tsx");
	const { WorkbenchContent } = load("src/renderer/src/components/workspace/WorkbenchContent.tsx");

	const bulkHtml = renderToStaticMarkup(
		React.createElement(BulkSelectionBar, {
			count: 2,
			allSelected: false,
			onToggleAll: () => undefined,
			onExit: () => undefined,
			onRequestDelete: () => undefined,
		}),
	);
	assert.match(bulkHtml, /animate-pideck-tree-in/);

	const chipsHtml = renderToStaticMarkup(
		React.createElement(AgentMarketCategoryChips, {
			value: "all",
			onChange: () => undefined,
		}),
	);
	assert.match(chipsHtml, /active:scale-95/);
	assert.match(chipsHtml, /duration-fast/);

	const tableHtml = renderToStaticMarkup(React.createElement(Table, null, React.createElement(TableBody, null, React.createElement(TableRow, null, React.createElement(TableCell, null, "Row")))));
	assert.match(tableHtml, /transition-colors duration-fast/);

	const tab = { id: "t1", filePath: "a.ts", mode: "view", originalContent: "", allowSave: false };
	const workbenchHtml = renderToStaticMarkup(
		React.createElement(WorkbenchContent, {
			theme: "light",
			maxFileSizeMB: 5,
			gitDiff: null,
			gitDiffDisplayMode: "split",
			onToggleGitDiffMode: () => undefined,
			onCloseGitDiff: () => undefined,
			editorTabs: [tab],
			activeTab: tab,
			onDirty: () => undefined,
			onDirtyChange: () => undefined,
			editorMode: "split",
			onCloseEditor: () => undefined,
			readContent: async () => "",
			readOriginalContent: async () => "",
			saveContent: async () => undefined,
		}),
	);
	assert.match(workbenchHtml, /animate-pideck-drawer-switch/);
});

test("PromptSuggestions 运行时渲染五次缓出弹入与候选条目微反馈过渡", () => {
	const load = createTsSandbox({
		stubs: {
			"../../i18n": { t: (key) => key },
			"../../hooks/useMenuFocusReturn": { useMenuFocusReturn: () => () => undefined },
			"../ui-shadcn/button": { Button: (props) => React.createElement("button", props, props.children) },
			"../ui-shadcn/dropdown-menu": {},
		},
	});

	const { PromptSuggestions } = load("src/renderer/src/components/session/ComposerOverlayComponents.tsx");
	const html = renderToStaticMarkup(
		React.createElement(PromptSuggestions, {
			prompt: "/re",
			items: [{ key: "1", value: "/reload", label: "/reload", description: "reload" }],
			selectedIndex: 0,
			onSelectedIndexChange: () => undefined,
			onClose: () => undefined,
			onPick: () => undefined,
		}),
	);
	assert.match(html, /zoom-in-95/);
	assert.match(html, /ease-out-quint/);
	assert.match(html, /active:scale-\[0\.995\]/);
});
