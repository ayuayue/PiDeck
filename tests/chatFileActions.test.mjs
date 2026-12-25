// 会话修改文件卡片 / 文件预览「打开与定位」动作的运行时行为测试（issue #790）。
//
// 覆盖三层：
//  1. 目标解析：卡片原始相对路径、预览 tab 的 ProjectFileTarget / 绝对路径 / 旧项目 scope，
//     在本地项目、远端项目与项目外路径下分别落到预期目标；
//  2. 动作执行：定位 / 打开方式 / 复制路径走既有 IPC 形状（不新增通道），
//     项目外路径必须先过安全等级门，远端项目不提供本机动作；
//  3. 能力门禁：可执行脚本类后缀不提供外部编辑器入口。

import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const HOME = "/home/tester";
const actions = loadTsCommonJs("src/renderer/src/utils/chatFileActions.ts");
const { resolveFileActionTarget, resolveViewerFileActionTarget, canRevealFileTarget, canOpenFileTargetWithEditor, canCopyFileTargetPath, hasFileOpenLocateActions, resolveMenuTriggerAnchor, createFileActionHandlers } = actions;

const flush = () => new Promise((resolve) => setImmediate(resolve));
/** VM 沙箱里创建的对象原型属于另一 realm，先克隆回宿主机再 strict 比较。 */
const plain = (value) => structuredClone(value);

function makeAdapter(overrides = {}) {
	const calls = { stat: [], open: [], showInFolder: [], gate: [], copy: [], notify: [], editor: [] };
	const adapter = {
		context: {},
		openExternalEditor: (targetPath, anchor) => calls.editor.push([targetPath, anchor]),
		stat: async (path, scope) => {
			calls.stat.push([path, scope]);
			return { exists: true, isDirectory: false };
		},
		open: async (path, scope) => {
			calls.open.push([path, scope]);
		},
		showInFolder: async (path, scope) => {
			calls.showInFolder.push([path, scope]);
		},
		requestExternalPathOpen: (request) => {
			calls.gate.push(request);
		},
		copyText: async (text) => {
			calls.copy.push(text);
			return true;
		},
		notify: (message, kind) => {
			calls.notify.push([message, kind]);
		},
		t: (key, params) => (params ? `${key}:${params.path ?? params.error ?? ""}` : key),
		...overrides,
	};
	return { adapter, calls };
}

test("resolveFileActionTarget：项目内相对路径带项目 scope 解析成绝对路径", () => {
	const context = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" }, sessionId: "s1" };
	const target = resolveFileActionTarget("src/app.ts", context, HOME);
	assert.deepEqual(plain(target), {
		kind: "local",
		ipcPath: "/repo/src/app.ts",
		ipcScope: { projectId: "p1" },
		localPath: "/repo/src/app.ts",
		displayPath: "/repo/src/app.ts",
	});
});

test("resolveFileActionTarget：~ 按传入家目录展开；展开后仍在项目内则保留 scope", () => {
	const inside = resolveFileActionTarget("~/proj/src/a.ts", { baseDir: "/home/tester/proj", projectRoot: "/home/tester/proj", scope: { projectId: "p1" } }, HOME);
	assert.equal(inside.kind, "local");
	assert.equal(inside.ipcPath, "/home/tester/proj/src/a.ts");
	assert.deepEqual(plain(inside.ipcScope), { projectId: "p1" });

	const outside = resolveFileActionTarget("~/notes/todo.md", { baseDir: "/home/tester/proj", projectRoot: "/home/tester/proj", scope: { projectId: "p1" } }, HOME);
	assert.equal(outside.kind, "external");
	assert.equal(outside.ipcPath, "/home/tester/notes/todo.md");
	assert.equal(outside.ipcScope, undefined);
});

test("resolveFileActionTarget：项目外绝对路径不带项目 scope", () => {
	const context = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" } };
	const target = resolveFileActionTarget("/tmp/report.md", context, HOME);
	assert.deepEqual(plain(target), {
		kind: "external",
		ipcPath: "/tmp/report.md",
		ipcScope: undefined,
		localPath: "/tmp/report.md",
		displayPath: "/tmp/report.md",
	});
});

test("resolveFileActionTarget：远端项目只产生远端显示路径，不产生本机路径", () => {
	const context = { baseDir: "/remote/ws", remoteRoot: "/remote/ws", scope: { projectId: "r1" }, sessionId: "s2" };
	const target = resolveFileActionTarget("src/index.ts", context, HOME);
	assert.equal(target.kind, "remote");
	assert.equal(target.ipcPath, null);
	assert.equal(target.localPath, null);
	assert.equal(target.displayPath, "/remote/ws/src/index.ts");
	assert.equal(canRevealFileTarget(target), false);
	assert.equal(canOpenFileTargetWithEditor(target), false);
	assert.equal(canCopyFileTargetPath(target), true);
});

test("resolveFileActionTarget：空路径与缺少基准目录的相对路径不可解析", () => {
	assert.equal(resolveFileActionTarget("   ", {}, HOME).kind, "unresolved");
	assert.equal(resolveFileActionTarget("src/app.ts", {}, HOME).kind, "unresolved");
	assert.equal(hasFileOpenLocateActions(resolveFileActionTarget("", {}, HOME)), false);
});

test("resolveViewerFileActionTarget：本地项目 fileTarget 用 ProjectFileTarget 走 IPC 且不混 scope", () => {
	const fileTarget = { projectId: "p1", relativePath: "src/App.tsx" };
	const context = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" }, sessionId: "s1" };
	const target = resolveViewerFileActionTarget({ filePath: "/repo/src/App.tsx", fileTarget, context, homeDir: HOME });
	assert.deepEqual(plain(target), {
		kind: "local",
		ipcPath: fileTarget,
		ipcScope: undefined,
		localPath: "/repo/src/App.tsx",
		displayPath: "/repo/src/App.tsx",
	});
	assert.equal(canRevealFileTarget(target), true);
	assert.equal(canOpenFileTargetWithEditor(target), true);
});

test("resolveViewerFileActionTarget：远端项目 fileTarget 返回远端目标", () => {
	const fileTarget = { projectId: "r1", relativePath: "src/App.tsx" };
	const context = { baseDir: "/remote/ws", remoteRoot: "/remote/ws", scope: { projectId: "r1" } };
	const target = resolveViewerFileActionTarget({ filePath: "/remote/ws/src/App.tsx", fileTarget, context, homeDir: HOME });
	assert.equal(target.kind, "remote");
	assert.equal(target.ipcPath, fileTarget);
	assert.equal(target.localPath, null);
	assert.equal(target.displayPath, "/remote/ws/src/App.tsx");
	assert.equal(canRevealFileTarget(target), false);
	assert.equal(canOpenFileTargetWithEditor(target), false);
});

test("resolveViewerFileActionTarget：焦点切到别的项目后仍保留旧 tab 固化的 fileAccessScope", () => {
	const context = { baseDir: "/other", projectRoot: "/other", scope: { projectId: "p2" } };
	const target = resolveViewerFileActionTarget({ filePath: "/repo/src/App.tsx", fileAccessScope: { projectId: "p1" }, context, homeDir: HOME });
	assert.equal(target.kind, "local");
	assert.equal(target.ipcPath, "/repo/src/App.tsx");
	assert.deepEqual(plain(target.ipcScope), { projectId: "p1" });
	assert.equal(target.localPath, "/repo/src/App.tsx");
});

test("resolveViewerFileActionTarget：相对路径按上下文项目解析，项目外绝对路径不带 scope", () => {
	const context = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" } };
	const local = resolveViewerFileActionTarget({ filePath: "src/a.ts", context, homeDir: HOME });
	assert.equal(local.kind, "local");
	assert.equal(local.ipcPath, "/repo/src/a.ts");
	assert.deepEqual(plain(local.ipcScope), { projectId: "p1" });

	const external = resolveViewerFileActionTarget({ filePath: "/tmp/out.txt", context, homeDir: HOME });
	assert.equal(external.kind, "external");
	assert.equal(external.ipcScope, undefined);
	assert.equal(external.localPath, "/tmp/out.txt");
});

test("resolveViewerFileActionTarget：远端上下文里的字符串路径按远端根解析", () => {
	const context = { baseDir: "/remote/ws", remoteRoot: "/remote/ws", scope: { projectId: "r1" } };
	const target = resolveViewerFileActionTarget({ filePath: "notes.md", context, homeDir: HOME });
	assert.equal(target.kind, "remote");
	assert.equal(target.localPath, null);
	assert.equal(target.displayPath, "/remote/ws/notes.md");
});

test("resolveViewerFileActionTarget：空路径不可解析", () => {
	const target = resolveViewerFileActionTarget({ filePath: "  ", context: { baseDir: "/repo", projectRoot: "/repo" }, homeDir: HOME });
	assert.equal(target.kind, "unresolved");
	assert.equal(canCopyFileTargetPath(target), false);
});

test("canOpenFileTargetWithEditor：项目外可执行/脚本类后缀不提供编辑器入口", () => {
	const projectContext = { baseDir: "/repo", projectRoot: "/repo" };
	const script = resolveFileActionTarget("/tmp/run.sh", projectContext, HOME);
	assert.equal(script.kind, "external");
	assert.equal(canRevealFileTarget(script), true);
	assert.equal(canOpenFileTargetWithEditor(script), false);

	const prose = resolveFileActionTarget("/tmp/notes.md", projectContext, HOME);
	assert.equal(canOpenFileTargetWithEditor(prose), true);
});

test("revealTarget：本地文件走 stat + showInFolder，目录走 stat + open，均带项目 scope", async () => {
	const context = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" } };
	const target = resolveFileActionTarget("src/a.ts", context, HOME);

	const { adapter, calls } = makeAdapter({ context });
	createFileActionHandlers(adapter).revealTarget(target);
	await flush();
	assert.deepEqual(plain(calls.stat), [["/repo/src/a.ts", { projectId: "p1" }]]);
	assert.deepEqual(plain(calls.showInFolder), [["/repo/src/a.ts", { projectId: "p1" }]]);
	assert.deepEqual(plain(calls.open), []);
	assert.deepEqual(calls.gate, []);

	const dir = makeAdapter({ context, stat: async () => ({ exists: true, isDirectory: true }) });
	createFileActionHandlers(dir.adapter).revealTarget(target);
	await flush();
	assert.deepEqual(plain(dir.calls.open), [["/repo/src/a.ts", { projectId: "p1" }]]);
	assert.deepEqual(plain(dir.calls.showInFolder), []);
});

test("revealTarget：文件不存在提示 fileLinkNotFound，stat 失败提示 openFileFailed", async () => {
	const context = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" } };
	const target = resolveFileActionTarget("src/a.ts", context, HOME);

	const missing = makeAdapter({ context, stat: async () => ({ exists: false, isDirectory: false }) });
	createFileActionHandlers(missing.adapter).revealTarget(target);
	await flush();
	assert.deepEqual(plain(missing.calls.showInFolder), []);
	assert.deepEqual(plain(missing.calls.open), []);
	assert.deepEqual(plain(missing.calls.notify), [["app.fileLinkNotFound:/repo/src/a.ts", "error"]]);

	const failing = makeAdapter({
		context,
		stat: async () => {
			throw new Error("disk offline");
		},
	});
	createFileActionHandlers(failing.adapter).revealTarget(target);
	await flush();
	assert.deepEqual(plain(failing.calls.notify), [["app.openFileFailed:disk offline", "error"]]);
});

test("revealTarget：项目外文件先过 kind=reveal 安全门，确认后才调用无 scope IPC", async () => {
	const context = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" }, sessionId: "s1" };
	const target = resolveFileActionTarget("/tmp/report.md", context, HOME);
	const { adapter, calls } = makeAdapter({ context });
	createFileActionHandlers(adapter).revealTarget(target);
	await flush();
	assert.equal(calls.gate.length, 1);
	const request = calls.gate[0];
	assert.equal(request.kind, "reveal");
	assert.equal(request.path, "/tmp/report.md");
	assert.equal(request.sessionId, "s1");
	assert.equal(request.cwd, "/repo");
	assert.equal(request.projectRoot, "/repo");
	assert.equal(typeof request.proceed, "function");
	assert.deepEqual(plain(calls.stat), []);

	request.proceed();
	await flush();
	assert.deepEqual(plain(calls.stat), [["/tmp/report.md", undefined]]);
	assert.deepEqual(plain(calls.showInFolder), [["/tmp/report.md", undefined]]);
});

test("resolveViewerFileActionTarget：远端 fileTarget 切到本机项目后仍判定为 remote，未知归属保守隐藏本机动作", () => {
	const projects = {
		p1: { projectRoot: "/repo" },
		r1: { remoteRoot: "/remote/ws" },
	};
	const resolveProject = (id) => (Object.hasOwn(projects, id) ? projects[id] : undefined);
	const localFocus = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" }, resolveProject };
	const remoteFocus = { baseDir: "/remote/ws", remoteRoot: "/remote/ws", scope: { projectId: "r1" }, resolveProject };

	const remoteTab = resolveViewerFileActionTarget({
		filePath: "/remote/ws/src/App.tsx",
		fileTarget: { projectId: "r1", relativePath: "src/App.tsx" },
		context: localFocus,
		homeDir: HOME,
	});
	assert.equal(remoteTab.kind, "remote");
	assert.equal(remoteTab.localPath, null);
	assert.equal(remoteTab.displayPath, "/remote/ws/src/App.tsx");
	assert.equal(canRevealFileTarget(remoteTab), false);
	assert.equal(canOpenFileTargetWithEditor(remoteTab), false);
	assert.equal(canCopyFileTargetPath(remoteTab), true);

	const localTab = resolveViewerFileActionTarget({
		filePath: "/repo/src/App.tsx",
		fileTarget: { projectId: "p1", relativePath: "src/App.tsx" },
		context: remoteFocus,
		homeDir: HOME,
	});
	assert.equal(localTab.kind, "local");
	assert.equal(localTab.localPath, "/repo/src/App.tsx");
	assert.equal(localTab.ipcScope, undefined);
	assert.equal(canRevealFileTarget(localTab), true);
	assert.equal(canOpenFileTargetWithEditor(localTab), true);

	const unknownTab = resolveViewerFileActionTarget({
		filePath: "/some/path.ts",
		fileTarget: { projectId: "deleted-proj", relativePath: "path.ts" },
		context: localFocus,
		homeDir: HOME,
	});
	assert.equal(unknownTab.kind, "unresolved");
	assert.equal(canRevealFileTarget(unknownTab), false);
	assert.equal(canOpenFileTargetWithEditor(unknownTab), false);

	// 未提供 resolveProject 且目标 projectId 与当前项目不同：同样保守不判为 local
	const unknownWithoutLookup = resolveViewerFileActionTarget({
		filePath: "/remote/ws/src/App.tsx",
		fileTarget: { projectId: "r1", relativePath: "src/App.tsx" },
		context: { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" } },
		homeDir: HOME,
	});
	assert.equal(unknownWithoutLookup.kind, "unresolved");
	assert.equal(canRevealFileTarget(unknownWithoutLookup), false);
	assert.equal(canOpenFileTargetWithEditor(unknownWithoutLookup), false);

	// fileTarget 相对路径越出 matchingRoot 时，词法 containment 兜底返回 null
	const escaped = resolveViewerFileActionTarget({
		filePath: "src/App.tsx",
		fileTarget: { projectId: "p1", relativePath: "../secret.env" },
		context: localFocus,
		homeDir: HOME,
	});
	assert.equal(escaped.kind, "local");
	assert.equal(escaped.localPath, null);
	assert.equal(canOpenFileTargetWithEditor(escaped), false);

	// 字符串路径携带 remote 项目 fileAccessScope 切到本机项目后仍判为 remote
	const scopedRemote = resolveViewerFileActionTarget({
		filePath: "/remote/ws/notes.md",
		fileAccessScope: { projectId: "r1" },
		context: localFocus,
		homeDir: HOME,
	});
	assert.equal(scopedRemote.kind, "remote");
	assert.equal(scopedRemote.localPath, null);
	assert.equal(canOpenFileTargetWithEditor(scopedRemote), false);

	const scopedUnknown = resolveViewerFileActionTarget({
		filePath: "/repo/notes.md",
		fileAccessScope: { projectId: "deleted-proj" },
		context: localFocus,
		homeDir: HOME,
	});
	assert.equal(scopedUnknown.kind, "unresolved");
});

test("resolveMenuTriggerAnchor：指针事件取点击坐标，键盘事件回退触发元素矩形", () => {
	assert.deepEqual(plain(resolveMenuTriggerAnchor({ clientX: 100, clientY: 200 })), { x: 96, y: 204 });
	assert.deepEqual(
		plain(
			resolveMenuTriggerAnchor({
				clientX: 0,
				clientY: 0,
				currentTarget: { getBoundingClientRect: () => ({ left: 120.4, bottom: 240.2 }) },
			}),
		),
		{ x: 120, y: 244 },
	);
	assert.deepEqual(plain(resolveMenuTriggerAnchor({ clientX: 0, clientY: 0 }, { x: 10, y: 20 })), { x: 10, y: 20 });
});

test("openTargetWithEditor：本地文件先经 stat 校验并透传锚点", async () => {
	const context = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" } };
	const target = resolveFileActionTarget("src/a.ts", context, HOME);
	const anchor = { x: 12, y: 34 };
	const { adapter, calls } = makeAdapter({ context });
	createFileActionHandlers(adapter).openTargetWithEditor(target, anchor);
	await flush();
	assert.deepEqual(plain(calls.stat), [["/repo/src/a.ts", { projectId: "p1" }]]);
	assert.deepEqual(plain(calls.editor), [["/repo/src/a.ts", anchor]]);
	assert.deepEqual(calls.gate, []);
});

test("openTargetWithEditor：不存在、目录、符号链接越界均被 stat 拦截且不打开编辑器", async () => {
	const context = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" } };
	const target = resolveFileActionTarget("src/a.ts", context, HOME);

	const missing = makeAdapter({ context, stat: async () => ({ availability: "missing", exists: false, isDirectory: false, code: "ENOENT" }) });
	createFileActionHandlers(missing.adapter).openTargetWithEditor(target);
	await flush();
	assert.deepEqual(plain(missing.calls.editor), []);
	assert.deepEqual(plain(missing.calls.notify), [["app.fileLinkNotFound:/repo/src/a.ts", "error"]]);

	const directory = makeAdapter({ context, stat: async () => ({ availability: "present", exists: true, isDirectory: true }) });
	createFileActionHandlers(directory.adapter).openTargetWithEditor(target);
	await flush();
	assert.deepEqual(plain(directory.calls.editor), []);
	assert.deepEqual(plain(directory.calls.notify), [["app.openFileFailed:EISDIR", "error"]]);

	const symlinkEscape = makeAdapter({ context, stat: async () => ({ availability: "unavailable", exists: false, isDirectory: false, code: "FILE_OUTSIDE_PROJECT" }) });
	createFileActionHandlers(symlinkEscape.adapter).openTargetWithEditor(target);
	await flush();
	assert.deepEqual(plain(symlinkEscape.calls.editor), []);
	assert.deepEqual(plain(symlinkEscape.calls.notify), [["app.openFileFailed:FILE_OUTSIDE_PROJECT", "error"]]);

	const statReject = makeAdapter({
		context,
		stat: async () => {
			throw new Error("FILE_OUTSIDE_PROJECT");
		},
	});
	createFileActionHandlers(statReject.adapter).openTargetWithEditor(target);
	await flush();
	assert.deepEqual(plain(statReject.calls.editor), []);
	assert.deepEqual(plain(statReject.calls.notify), [["app.openFileFailed:FILE_OUTSIDE_PROJECT", "error"]]);
});

test("openTargetWithEditor：项目外文件先校验存在性与非目录，再过 kind=default-app 安全门", async () => {
	const context = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" }, sessionId: "s1" };
	const target = resolveFileActionTarget("/tmp/notes.md", context, HOME);
	const anchor = { x: 5, y: 6 };
	const { adapter, calls } = makeAdapter({ context });
	createFileActionHandlers(adapter).openTargetWithEditor(target, anchor);
	await flush();
	assert.deepEqual(plain(calls.stat), [["/tmp/notes.md", undefined]]);
	assert.equal(calls.gate.length, 1);
	const request = calls.gate[0];
	assert.equal(request.kind, "default-app");
	assert.equal(request.path, "/tmp/notes.md");
	assert.equal(request.sessionId, "s1");
	assert.equal(request.cwd, "/repo");
	assert.equal(request.projectRoot, "/repo");
	assert.deepEqual(plain(calls.editor), []);

	request.proceed();
	assert.deepEqual(plain(calls.editor), [["/tmp/notes.md", anchor]]);

	// 项目外目录绝不能绕过安全门（directory 分支免确认）后再被当成单文件交给编辑器
	const extDir = makeAdapter({ context, stat: async () => ({ availability: "present", exists: true, isDirectory: true }) });
	createFileActionHandlers(extDir.adapter).openTargetWithEditor(resolveFileActionTarget("/tmp/folder", context, HOME), anchor);
	await flush();
	assert.deepEqual(extDir.calls.gate, []);
	assert.deepEqual(plain(extDir.calls.editor), []);
	assert.deepEqual(plain(extDir.calls.notify), [["app.openFileFailed:EISDIR", "error"]]);
});

test("openTargetWithEditor：项目外可执行脚本不触发 stat/安全门，也不打开编辑器", async () => {
	const context = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" } };
	const target = resolveFileActionTarget("/tmp/run.sh", context, HOME);
	const { adapter, calls } = makeAdapter({ context });
	createFileActionHandlers(adapter).openTargetWithEditor(target);
	await flush();
	assert.deepEqual(plain(calls.stat), []);
	assert.deepEqual(calls.gate, []);
	assert.deepEqual(plain(calls.editor), []);
});

test("openTargetWithEditor：宿主未提供外部编辑器选择器时什么也不做", () => {
	const context = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" } };
	const target = resolveFileActionTarget("src/a.ts", context, HOME);
	const { adapter, calls } = makeAdapter({ context, openExternalEditor: undefined });
	createFileActionHandlers(adapter).openTargetWithEditor(target);
	assert.deepEqual(calls.gate, []);
	assert.deepEqual(plain(calls.editor), []);
});

test("远端目标：不触发本机定位或编辑器，只允许复制远端绝对路径", async () => {
	const context = { baseDir: "/remote/ws", remoteRoot: "/remote/ws", scope: { projectId: "r1" } };
	const target = resolveFileActionTarget("src/a.ts", context, HOME);
	const { adapter, calls } = makeAdapter({ context });
	const handlers = createFileActionHandlers(adapter);
	handlers.revealTarget(target);
	handlers.openTargetWithEditor(target);
	await flush();
	assert.deepEqual(plain(calls.stat), []);
	assert.deepEqual(calls.gate, []);
	assert.deepEqual(plain(calls.editor), []);

	handlers.copyTargetPath(target);
	await flush();
	assert.deepEqual(plain(calls.copy), ["/remote/ws/src/a.ts"]);
	assert.deepEqual(plain(calls.notify), [["app.pathCopied", undefined]]);
});

test("copyTargetPath：复制失败不提示成功", async () => {
	const context = { baseDir: "/repo", projectRoot: "/repo", scope: { projectId: "p1" } };
	const target = resolveFileActionTarget("src/a.ts", context, HOME);
	const { adapter, calls } = makeAdapter({
		context,
		copyText: async (text) => {
			calls.copy.push(text);
			return false;
		},
	});
	createFileActionHandlers(adapter).copyTargetPath(target);
	await flush();
	assert.deepEqual(plain(calls.copy), ["/repo/src/a.ts"]);
	assert.deepEqual(plain(calls.notify), []);
});

test("不可解析目标：所有动作都安全空转", async () => {
	const { adapter, calls } = makeAdapter();
	const handlers = createFileActionHandlers(adapter);
	const target = resolveFileActionTarget("relative.ts", {}, HOME);
	handlers.revealTarget(target);
	handlers.openTargetWithEditor(target);
	handlers.copyTargetPath(target);
	await flush();
	assert.deepEqual(plain(calls.stat), []);
	assert.deepEqual(calls.gate, []);
	assert.deepEqual(plain(calls.editor), []);
	assert.deepEqual(plain(calls.copy), []);
	assert.deepEqual(plain(calls.notify), []);
});
