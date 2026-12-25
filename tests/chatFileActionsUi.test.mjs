// 会话修改文件卡片右键菜单与文件预览「打开与定位」菜单的运行时渲染测试（issue #790）。
// 复用 tests/helpers/quickMessageHookHost.mjs 的确定性渲染器加载真实组件与真实 useChatFileActions，验证：
//  chip 右键菜单顺序与动作（打开方式透传 targetKind: "file"）、远端/无选择器降级、FileOpenLocateMenu 锚点与门禁、
//  ExternalEditorOverlay 在 targetKind === "file" 时隐藏文件管理器入口且编辑器项标题切为 app.openWithEditor。

import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { collectByType, createTreeRenderer, textOfTree } from "./helpers/quickMessageHookHost.mjs";

const utils = loadTsCommonJs("src/renderer/src/utils/chatFileActions.ts");
const plain = (value) => structuredClone(value);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const t = (key) => key;
const texts = (nodes) => nodes.map((node) => textOfTree(node));
const titles = (tree) => collectByType(tree, "button").map((button) => button.props.title);
const hasHeader = (tree, label) => collectByType(tree, "p").some((node) => textOfTree(node) === label);
const renderer = createTreeRenderer();

const passthrough = ({ children }) => children;
const item = (props) => ({ type: "menuitem", props });
const contextMenuStubs = { ContextMenu: passthrough, ContextMenuTrigger: passthrough, ContextMenuContent: passthrough, ContextMenuItem: item, ContextMenuSeparator: () => ({ type: "separator", props: {} }) };
const dropdownMenuStubs = { DropdownMenu: passthrough, DropdownMenuTrigger: passthrough, DropdownMenuContent: passthrough, DropdownMenuLabel: ({ children }) => ({ type: "menulabel", props: { children } }), DropdownMenuItem: item };

// ---------- TurnFileChanges 卡片右键菜单（真实 useChatFileActions + 桩适配器） ----------

let turnState;
function resetTurn(context, paneServices) {
	turnState = { context, paneServices, entries: [{ path: "src/a.ts", count: 1, originalContent: "old line", content: "new line" }], stat: [], showInFolder: [], clipboard: [], notices: [], gateRequests: [], chooser: [] };
}
const chooserService = () => ({ openExternalEditorChooser: (...args) => turnState.chooser.push(args) });

const { TurnFileChanges } = loadTsCommonJs("src/renderer/src/components/session/turn/TurnFileChanges.tsx", {
	stubs: {
		react: renderer.react,
		"lucide-react": { ChevronDown: "ChevronDown", ChevronUp: "ChevronUp", FileText: "FileText" },
		"../../ui-shadcn/context-menu": contextMenuStubs,
		"../TimelineFormat": { collectRunFileChanges: () => turnState.entries, fileChangeDelta: () => ({ added: 1, removed: 0 }) },
		"../../../../../shared/fileChanges": { hasFileChangePayload: () => true },
		"../../../fileIcons": { getFileIconColor: () => "#fff", getFileIconSeti: () => ({ svg: "<svg/>", colorName: "ts" }) },
		"./chipRowFit": { fitOneRow: (widths) => widths.length },
		"../../../i18n": { t },
		"../i18n": { t },
		"../desktopApi": { desktopApi: { files: { stat: async (...args) => (turnState.stat.push(args), { exists: true, isDirectory: false }), open: async () => {}, showInFolder: async (...args) => void turnState.showInFolder.push(args) } } },
		"../utils/clipboard": { writeClipboard: async (text) => (turnState.clipboard.push(text), true) },
		"../utils/notice": { showNotice: (message, _duration, kind) => turnState.notices.push([message, kind]) },
		"./useExternalPathOpenGate": { useExternalPathOpenGate: () => ({ requestExternalPathOpen: (request) => (turnState.gateRequests.push(request.kind), request.proceed()), dialog: "EXTERNAL_DIALOG" }) },
		"../FileLinkBase": { useFileLinkContext: () => turnState.context },
		"../SessionPaneServices": { useOptionalSessionPaneServices: () => turnState.paneServices },
	},
});

function renderTurn() {
	renderer.reset();
	const calls = { onOpenFile: [], onDiffFile: [] };
	const tree = renderer.render({ type: TurnFileChanges, props: { run: {}, onOpenFile: (path) => calls.onOpenFile.push(path), onDiffFile: (...args) => calls.onDiffFile.push(args) } });
	return { tree, calls };
}

test("TurnFileChanges：chip 右键菜单追加定位/打开方式/复制路径，并透传 targetKind=file", async () => {
	const context = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" }, sessionId: "s1" };
	resetTurn(context, chooserService());
	const { tree, calls } = renderTurn();
	const visibleChip = collectByType(tree, "button").find((node) => node.props["data-file-chip"] && typeof node.props.onContextMenu === "function");
	assert.ok(visibleChip, "visible chip should be a button with a context-menu anchor handler");
	assert.equal(typeof visibleChip.props.onClick, "function");
	const items = collectByType(tree, "menuitem");
	assert.deepEqual(texts(items), ["sessionFiles.openInDiffViewer", "sessionFiles.previewFile", "menu.revealFile", "app.openWithEditor", "menu.copyPath"]);
	assert.equal(collectByType(tree, "separator").length, 1, "新增动作与原有入口之间应有分隔线");

	// 原有入口行为不变
	items[0].props.onSelect();
	items[1].props.onSelect();
	assert.deepEqual(calls.onDiffFile, [["src/a.ts", "old line", "new line"]]);
	assert.deepEqual(calls.onOpenFile, ["src/a.ts"]);

	// 新入口：定位走 stat → showInFolder；打开方式拿右键锚点并透传 targetKind；复制写剪贴板
	visibleChip.props.onContextMenu({ clientX: 50, clientY: 60 });
	items[2].props.onSelect();
	items[3].props.onSelect();
	items[4].props.onSelect();
	await tick();
	assert.deepEqual(
		plain(turnState.stat),
		plain([
			["/repo/src/a.ts", { projectId: "p1" }],
			["/repo/src/a.ts", { projectId: "p1" }],
		]),
	);
	assert.deepEqual(plain(turnState.showInFolder), plain([["/repo/src/a.ts", { projectId: "p1" }]]));
	assert.deepEqual(plain(turnState.chooser), plain([["/repo/src/a.ts", { x: 46, y: 64 }, "file"]]));
	assert.deepEqual(turnState.clipboard, ["/repo/src/a.ts"]);
	assert.deepEqual(turnState.notices, [["app.pathCopied", undefined]]);
	assert.deepEqual(turnState.gateRequests, [], "项目内目标不经过项目外安全门");
	assert.equal(textOfTree(tree).includes("EXTERNAL_DIALOG"), true, "项目外安全门弹层随卡片一起挂载");
});

test("TurnFileChanges：远端项目只保留复制路径，隐藏本机定位与打开方式", async () => {
	const context = { baseDir: "/remote/ws", remoteRoot: "/remote/ws", scope: { projectId: "r1" }, sessionId: "s1" };
	resetTurn(context, chooserService());
	const { tree } = renderTurn();
	const items = collectByType(tree, "menuitem");
	assert.deepEqual(texts(items), ["sessionFiles.openInDiffViewer", "sessionFiles.previewFile", "menu.copyPath"]);
	items[2].props.onSelect();
	await tick();
	assert.deepEqual(turnState.clipboard, ["/remote/ws/src/a.ts"]);
	assert.deepEqual([turnState.stat, turnState.showInFolder, turnState.chooser, turnState.gateRequests], [[], [], [], []]);
});

test("TurnFileChanges：键盘触发右键菜单时按触发元素矩形计算锚点", async () => {
	const context = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" }, sessionId: "s1" };
	resetTurn(context, chooserService());
	const { tree } = renderTurn();
	const visibleChip = collectByType(tree, "button").find((node) => node.props["data-file-chip"] && typeof node.props.onContextMenu === "function");
	visibleChip.props.onKeyDown({ key: "F10", shiftKey: true, currentTarget: { getBoundingClientRect: () => ({ left: 140, bottom: 260 }) } });
	const items = collectByType(tree, "menuitem");
	items[3].props.onSelect();
	await tick();
	assert.deepEqual(plain(turnState.chooser), plain([["/repo/src/a.ts", { x: 140, y: 264 }, "file"]]));
});

test("TurnFileChanges：宿主未提供编辑器选择器时隐藏「打开方式」", () => {
	resetTurn({ baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" } }, undefined);
	const { tree } = renderTurn();
	assert.deepEqual(texts(collectByType(tree, "menuitem")), ["sessionFiles.openInDiffViewer", "sessionFiles.previewFile", "menu.revealFile", "menu.copyPath"]);
});

// ---------- FileOpenLocateMenu 预览头部菜单 ----------

const { FileOpenLocateMenu } = loadTsCommonJs("src/renderer/src/components/app/FileOpenLocateMenu.tsx", {
	stubs: {
		react: renderer.react,
		"lucide-react": { Code2: "Code2", FolderSearch: "FolderSearch", Link2: "Link2" },
		"../../i18n": { t },
		"../ui-shadcn/button": { Button: "button" },
		"../ui-shadcn/dropdown-menu": dropdownMenuStubs,
	},
});

function renderPreviewMenu(target, extraProps = {}) {
	renderer.reset();
	const actions = [];
	const tree = renderer.render({ type: FileOpenLocateMenu, props: { target, onAction: (...args) => actions.push(args), ...extraProps } });
	return { tree, actions };
}

test("FileOpenLocateMenu：canOpenWithEditor=false 时隐藏「打开方式」，键盘触发回退按钮矩形锚点", () => {
	const target = utils.resolveFileActionTarget("src/App.tsx", { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" } });
	const hidden = renderPreviewMenu(target, { canOpenWithEditor: false });
	assert.deepEqual(texts(collectByType(hidden.tree, "menuitem")), ["menu.revealFile", "menu.copyPath"]);

	const shown = renderPreviewMenu(target);
	const trigger = collectByType(shown.tree, "button")[0];
	trigger.props.onKeyDown({ key: "Enter", currentTarget: { getBoundingClientRect: () => ({ left: 220, bottom: 48 }) } });
	collectByType(shown.tree, "menuitem")[1].props.onSelect();
	assert.deepEqual(plain(shown.actions), plain([["open-with-editor", target, { x: 220, y: 52 }]]));
});

test("FileOpenLocateMenu：本地文件展示定位/打开方式/复制路径，并按触发点传出锚点", () => {
	const target = utils.resolveFileActionTarget("src/App.tsx", { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" } });
	const { tree, actions } = renderPreviewMenu(target);
	const trigger = collectByType(tree, "button")[0];
	assert.equal(trigger.props.title, "menu.group.open");
	assert.equal(trigger.props["aria-label"], "menu.group.open");
	const items = collectByType(tree, "menuitem");
	assert.deepEqual(texts(items), ["menu.revealFile", "app.openWithEditor", "menu.copyPath"]);
	items[0].props.onSelect();
	trigger.props.onPointerDown({ clientX: 100, clientY: 200 });
	items[1].props.onSelect();
	items[2].props.onSelect();
	const expected = plain([
		["reveal", target],
		["open-with-editor", target, { x: 96, y: 204 }],
		["copy-path", target],
	]);
	assert.deepEqual(plain(actions), expected);
});

test("FileOpenLocateMenu：远端目标只展示复制路径，不可解析目标不渲染入口", () => {
	const remoteTarget = utils.resolveFileActionTarget("src/App.tsx", { baseDir: "/remote/ws", remoteRoot: "/remote/ws", scope: { projectId: "r1" } });
	const { tree, actions } = renderPreviewMenu(remoteTarget);
	const items = collectByType(tree, "menuitem");
	assert.deepEqual(texts(items), ["menu.copyPath"]);
	items[0].props.onSelect();
	assert.equal(actions[0][0], "copy-path");
	assert.equal(actions[0][1].kind, "remote");
	assert.equal(renderPreviewMenu(utils.resolveFileActionTarget("relative.ts", {})).tree, null);
});

// ---------- ExternalEditorOverlay：文件目标隐藏文件管理器入口 ----------

let detectFileManagerCalls = 0;
const { ExternalEditorOverlay } = loadTsCommonJs("src/renderer/src/components/workspace/ExternalEditorOverlay.tsx", {
	globals: { document: { addEventListener: () => {}, removeEventListener: () => {} }, window: { addEventListener: () => {}, removeEventListener: () => {}, innerWidth: 1200, innerHeight: 800 }, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} },
	// 打包器专用语法：vm 脚本模式不支持 import.meta，换成固定 file 基准（只影响 logo URL 求值）。
	rewriteSource: (source) => source.replaceAll("import.meta.url", JSON.stringify("file:///app/overlay.tsx")),
	stubs: {
		react: renderer.react,
		"../../i18n": { t },
		"../../desktopApi": {
			desktopApi: {
				files: {
					detectFileManager: async () => {
						detectFileManagerCalls += 1;
						return { id: "dolphin", name: "Dolphin" };
					},
					openFileManager: async () => {},
				},
			},
		},
	},
});

async function renderOverlay(props) {
	renderer.reset();
	const element = { type: ExternalEditorOverlay, props: { open: true, editors: [{ id: "vscode", name: "VS Code" }], anchor: { x: 10, y: 20 }, projectPath: "/repo", onClose: () => {}, onOpenProject: () => {}, ...props } };
	renderer.render(element);
	await tick();
	return renderer.render(element);
}

test("ExternalEditorOverlay：targetKind=file 时跳过文件管理器探测且隐藏入口，编辑器项标题切为 app.openWithEditor", async () => {
	detectFileManagerCalls = 0;
	const fileTree = await renderOverlay({ targetKind: "file" });
	assert.equal(detectFileManagerCalls, 0, "文件目标不得触发 detectFileManager IPC");
	assert.deepEqual(titles(fileTree), ["app.openWithEditor"]);
	assert.ok(hasHeader(fileTree, "app.openWithEditor"), "标题为 app.openWithEditor");
	assert.equal(textOfTree(fileTree).includes("Dolphin"), false, "文件目标不展示文件管理器入口");
	const projectTree = await renderOverlay({ targetKind: "project" });
	assert.equal(detectFileManagerCalls, 1, "项目目标需触发 detectFileManager IPC");
	assert.deepEqual(titles(projectTree), ["app.openProjectInEditor", "app.openInFileManager"]);
	assert.equal(textOfTree(projectTree).includes("Dolphin"), true, "项目目标保留文件管理器入口");
});
