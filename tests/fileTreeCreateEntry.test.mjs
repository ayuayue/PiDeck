import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";

const menuSource = readFileSync("src/renderer/src/components/session/ComposerOverlayComponents.tsx", "utf8");
const appSource = rendererAppSource;

/** 从 indexOf(start) 到 indexOf(end) 之间截一段源码，缺失时直接失败而不是切出空串。 */
function sliceBetween(source, start, end) {
	const from = source.indexOf(start);
	assert.ok(from !== -1, `源码里找不到起点：${start}`);
	const to = source.indexOf(end, from);
	assert.ok(to > from, `源码里找不到终点：${end}`);
	return source.slice(from, to);
}

// 文件树右键「新建文件/新建文件夹」曾在文件侧栏重写时整体丢失（e8af29d01 引入、WorkspaceSurface 迁移时消失）。
// 这里守住两件事：入口回到菜单里，且点击后真的调用创建 API 并刷新树。
test("FileContextMenu：右键菜单在引用之前提供新建文件/新建文件夹", () => {
	assert.match(menuSource, /onCreate\?: \(targetDir: string \| ProjectFileTarget, kind: "file" \| "directory"\) => void;/);
	// 目标目录复用「粘贴」那条换算（目录=自身、文件=父目录）；节点没有可写目标时整组不出现
	const createBlock = sliceBetween(menuSource, "props.onCreate && targetDir && (", "<DropdownMenuItem onSelect={props.onAttach}>");
	assert.match(createBlock, /props\.onCreate\?\.\(targetDir, "file"\)[\s\S]*\{t\("drawer\.newFile"\)\}/);
	assert.match(createBlock, /props\.onCreate\?\.\(targetDir, "directory"\)[\s\S]*\{t\("drawer\.newFolder"\)\}/);
	// 新建与后续只读操作之间要分隔，避免误点
	assert.match(createBlock, /<DropdownMenuSeparator \/>/);
});

test("App：菜单回调打开新建对话框并按当前节点目标目录建条目", () => {
	const createHandler = sliceBetween(appSource, "onCreate={(target, kind) => {", "onDelete={() => {");
	assert.match(createHandler, /setCreatingFile\(\{ target, kind \}\)/);
	assert.match(createHandler, /setFileMenu\(null\)/);

	const dialog = sliceBetween(appSource, "fileCreate={", "fileRename={");
	assert.match(dialog, /api\.files\s*\.create\(creatingFile\.target, name, creatingFile\.kind\)/);
	// 建完必须刷新文件树（静默，不再叠一层「已刷新」提示），否则新条目看不见；失败要让用户看到原因
	assert.match(dialog, /refreshVisibleFiles\(undefined, true\)/);
	assert.match(dialog, /"app\.folderCreated" : "app\.fileCreated"/);
	assert.match(dialog, /"app\.fileCreateFailed"/);
});

async function submitCreate(kind, create) {
	const events = [];
	const target = { projectId: "p", relativePath: "notes" };
	const name = "draft";
	const { WorkbenchFileOverlays } = loadTsCommonJs("src/renderer/src/components/workbench/WorkbenchFileOverlays.tsx", {
		stubs: {
			"../../desktopApi": {
				desktopApi: {
					files: {
						create: (...args) => {
							assert.deepEqual(args, [target, name, kind]);
							return create();
						},
					},
				},
			},
			"../../i18n": { t: (key, params) => (params ? key + " " + params.error : key) },
			"../app/AppUtils": {},
			"../app/AppParts": {},
			"../RenameModals": { RenameModals: () => null },
		},
	});
	const view = WorkbenchFileOverlays({
		menu: {},
		resources: {},
		editing: { creatingFile: { target, kind }, creatingFileInput: name, rename: { renameModalsProps: {} } },
		events: {
			refreshVisibleFiles: (...args) => events.push(["refresh", ...args]),
			setCreatingFile: (next) => events.push(["dialog", next]),
			showToast: (message, _duration, kind) => events.push(["toast", message, kind]),
		},
	});
	const dialog = view.props.children.find((child) => child?.props.fileCreate);
	dialog.props.fileCreate.onConfirm(name);
	await new Promise((resolve) => setImmediate(resolve));
	return events;
}

test("同名文件被拒绝时保留输入并显示原因", async () => {
	const events = await submitCreate("file", async () => ({ ok: false, code: "EEXIST", outcome: "rejected" }));
	assert.deepEqual(events, [["toast", "app.fileCreateFailed remoteFileEntry.targetExists", "error"]]);
});

test("新建文件夹被拒绝时不刷新、不关闭，也不显示已创建", async () => {
	const events = await submitCreate("directory", async () => ({ ok: false, code: "EACCES", outcome: "rejected" }));
	assert.deepEqual(events, [["toast", "app.fileCreateFailed EACCES", "error"]]);
});

test("创建结果未确认时，关闭提交框并提示用户刷新核对", async () => {
	const events = await submitCreate("file", async () => ({ ok: false, code: "REMOTE_FILE_RESULT_UNCONFIRMED", outcome: "unknown" }));
	assert.deepEqual(events, [
		["dialog", null],
		["toast", "remoteFileEntry.unknown", "warning"],
	]);
});

test("IPC Promise 拒绝时仍展示错误原因", async () => {
	const events = await submitCreate("file", async () => {
		throw new Error("connection lost");
	});
	const toasts = events.filter(([type]) => type === "toast");
	assert.deepEqual(toasts, [["toast", "app.fileCreateFailed connection lost", "error"]]);
	assert.ok(!events.some(([type]) => type === "refresh"));
});

for (const [kind, successKey] of [
	["file", "app.fileCreated"],
	["directory", "app.folderCreated"],
]) {
	test("成功创建 " + kind + " 后静默刷新并显示对应提示", async () => {
		const events = await submitCreate(kind, async () => ({ ok: true, value: { projectId: "p", relativePath: "notes/draft" } }));
		assert.deepEqual(events, [
			["refresh", undefined, true],
			["dialog", null],
			["toast", successKey, undefined],
		]);
	});
}
