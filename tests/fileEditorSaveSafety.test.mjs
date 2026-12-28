import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

const CRLF_DEFAULT = "<template>one</template>\r\n<template>two</template>\r\n";

/** 与实现同一算法（`sha256:` + 内容哈希）；同步算完后在微任务里 resolve，测试不依赖 WebCrypto 的线程池调度。 */
const sha256Revision = (text) => "sha256:" + createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
const digestStub = { subtle: { digest: async (_algorithm, bytes) => createHash("sha256").update(Buffer.from(bytes)).digest() } };

/** 执行真实 PierreCodeEditor 的 effects/file sync/CRLF 规整/查找桥，不依赖浏览器布局。 */
function editorHarness(initialProps, find) {
	const host = quickMessageHookHost();
	let lastFileProps = null;
	const { PierreCodeEditor } = loadTsCommonJs("src/renderer/src/components/app/PierreCodeEditor.tsx", {
		globals: {
			navigator: { userAgent: "node-test", platform: "win32" },
			document: { addEventListener: () => {}, removeEventListener: () => {}, body: {} },
			window: {
				innerWidth: 1200,
				innerHeight: 800,
				location: { search: "", protocol: "file:" },
				localStorage: { getItem: () => null, setItem: () => {} },
				addEventListener: () => {},
				removeEventListener: () => {},
			},
			requestAnimationFrame: (cb) => {
				cb();
				return 0;
			},
			cancelAnimationFrame: () => {},
			KeyboardEvent: class MockKeyboardEvent {
				constructor(type, init) {
					this.type = type;
					Object.assign(this, init);
				}
			},
		},
		stubs: {
			react: { ...host.react, memo: (component) => component },
			"react-dom": { createPortal: (node) => node },
			"lucide-react": { MessageSquarePlus: () => null, Quote: () => null },
			"@pierre/diffs/react": {
				EditProvider: ({ children }) => children,
				Virtualizer: ({ children }) => children,
				WorkerPoolContextProvider: ({ children }) => children,
				File: (p) => {
					lastFileProps = p;
					return null;
				},
			},
			"@pierre/diffs/edit": { Editor: class MockEditor {} },
			"../../utils/pierreDiffsSetup": {
				...loadTsCommonJs("src/renderer/src/utils/pierreDiffsSetup.ts", {
					stubs: {
						react: host.react,
						"@pierre/diffs/worker/worker.js?worker": function MockWorker() {},
					},
				}),
				buildPierreBaseCSS: () => "",
				computeJsonMarkers: () => [],
				createSelectionActionElement: () => ({}),
				formatLineRangeBadge: (s, e) => (s === e ? `L${s}` : `L${s}–${e}`),
				isStrictJsonLanguage: () => false,
				PIERRE_HIGHLIGHTER_OPTIONS: { theme: { light: "one-light", dark: "one-dark-pro" } },
				PIERRE_WORKER_POOL_OPTIONS: { poolSize: 1, workerFactory: () => ({}) },
				resolvePierreLanguage: () => ({ name: "file.txt", lang: "text" }),
				useDocumentTheme: () => "light",
			},
			"../../utils/pierreI18n": { ensurePierreI18nSynced: () => {} },
			"./CodeReviewAnnotationCard": {
				useCodeReviewLineAnnotations: () => ({ openDraft: undefined, fileAnnotations: [], diffAnnotations: [], renderAnnotation: () => null }),
			},
			"./PierreReadOnlySearchBar": { PierreReadOnlySearchBar: () => null },
			...(find && { "../../utils/editorFindBridge": find.bridge }),
			"../session/timeline/selectionToolbarPolicy": { computeToolbarPosition: () => ({ top: 0, left: 0 }) },
			"../../i18n": { t: (key) => key },
			"../ui-shadcn/dropdown-menu": {},
		},
	});
	let props = initialProps;
	const render = (patch = {}) => {
		props = { ...props, ...patch };
		return host.render(() => {
			const tree = PierreCodeEditor(props);
			if (tree?.props?.ref) {
				tree.props.ref.current = find?.editor ?? { querySelector: () => null };
			}
			const walk = (node) => {
				if (!node || typeof node !== "object") return;
				if (typeof node.type === "function" && node.props?.file) node.type(node.props);
				for (const child of [node.props?.children].flat(Infinity)) walk(child);
			};
			walk(tree);
			return tree;
		});
	};
	render();
	return {
		render,
		get fileProps() {
			return lastFileProps;
		},
		edit(text) {
			lastFileProps?.editorOptions?.onChange?.({ file: { contents: text } });
		},
		unmount: host.unmount,
	};
}

function findElement(tree, predicate) {
	if (!tree || typeof tree !== "object") return undefined;
	if (predicate(tree)) return tree;
	for (const child of [tree.props?.children].flat(Infinity)) {
		const found = findElement(child, predicate);
		if (found) return found;
	}
	return undefined;
}

/** 执行 FileDiffViewer 的真实 load/change/save 与清理，替换的只有 UI 叶子和计时器。 */
function viewerHarness(initialProps = {}, find) {
	const host = quickMessageHookHost();
	const timers = new Map();
	const listeners = new Map();
	const dirtyChanges = [];
	const writes = [];
	let timerId = 0;
	let lazyId = 0;
	let preflightTasks = new Map();
	const setPreflight = (update) => {
		preflightTasks = update(preflightTasks);
	};
	const { FileDiffViewer } = loadTsCommonJs("src/renderer/src/components/app/FileDiffViewer.tsx", {
		globals: {
			navigator: { userAgent: "node-test" },
			window: {
				location: { search: "", protocol: "file:" },
				localStorage: { getItem: () => null, setItem: () => {} },
				addEventListener: (type, callback) => listeners.set(type, callback),
				removeEventListener: (type, callback) => {
					if (listeners.get(type) === callback) listeners.delete(type);
				},
			},
			setTimeout: (callback) => {
				const id = ++timerId;
				timers.set(id, callback);
				return id;
			},
			clearTimeout: (id) => timers.delete(id),
			crypto: digestStub,
		},
		stubs: {
			react: { ...host.react, lazy: () => "L" + ++lazyId, Suspense: "suspense" },
			jotai: { atom: (read, write) => ({ read, write }), useStore: () => ({ get: () => undefined }), useSetAtom: () => setPreflight },
			...(find && { "../../utils/editorFindBridge": find.bridge }),
			"../../i18n": { t: (key) => key },
			"../../atoms/update-install-preflight": { updateInstallPreflightTasksAtom: {} },
			"../ui-shadcn/button": { Button: "button" },
			"../ui-shadcn/ConfirmDialog": { ConfirmDialog: "confirm" },
			"./CodeReviewSummaryBar": { CodeReviewSummaryBar: "review-bar" },
			"../session/MarkdownStream": { MarkdownStream: "markdown" },
			"../session/MarkdownLinkCore": { defaultUrlTransform: (value) => value },
			"../session/markdownSanitize": { UNTRUSTED_MARKDOWN_REHYPE_PLUGINS: [] },
			"rehype-katex": {},
			"../../utils/markdownPlugins": { remarkGfmNoSingleTilde: {}, remarkRecoverBoldAutolinks: {} },
			"../session/composer/chips": { formatFilePathRef: (value) => value },
			"../../utils/notice": { showNotice() {} },
		},
	});
	let props = {
		// 用非 HTML/SVG 扩展名：上游新增的内容嗅探会把 .vue（以 <template> 开头）当 HTML 预览，
		// 此时根本不渲染编辑器，与这些用例要验的「编辑器自动保存」无关。
		filePath: "App.ts",
		activeTabId: "tab-1",
		mode: "view",
		theme: "dark",
		readContent: async () => CRLF_DEFAULT,
		saveContent: async (...args) => {
			writes.push(args);
		},
		onClose() {},
		onDirtyChange: (dirty) => dirtyChanges.push(dirty),
		...initialProps,
	};
	let tree;
	const render = (patch = {}) => {
		props = { ...props, ...patch };
		tree = host.render(() => {
			const result = FileDiffViewer(props);
			if (find && result.props.ref) result.props.ref.current = find.root;
			return result;
		});
		return tree;
	};
	return {
		render,
		writes,
		timers,
		listeners,
		dirtyChanges,
		preflight: () => [...preflightTasks.values()][0](),
		// lazy 桩给每个懒加载组件唯一名字（L1/L2/…）；编辑器是其中唯一带 onChange 的那个。
		editor: () => findElement(tree, (element) => typeof element.type === "string" && /^L\d+$/.test(element.type) && element.props?.onChange !== undefined),
		alert: () => findElement(tree, (element) => element.props?.role === "alert"),
		async settle() {
			await setImmediate();
			render();
		},
		async advance() {
			const pending = [...timers.values()];
			timers.clear();
			for (const callback of pending) callback();
			await setImmediate();
			render();
		},
		unmount: host.unmount,
	};
}

/** 同一窗口内先挂真实预览，收到查找请求后再挂懒加载的编辑器。 */
function findWindow() {
	const calls = [];
	const root = { isConnected: true, checkVisibility: () => true, contains: (node) => node?.root === root };
	const editable = { focus: () => calls.push("focus"), dispatchEvent: (event) => calls.push(`event:${event.type}:${event.key}`) };
	const container = { shadowRoot: { querySelector: () => editable } };
	const editor = {
		root,
		isConnected: true,
		checkVisibility: () => true,
		contains: (node) => node?.editor === editor,
		querySelector: (sel) => (sel === "diffs-container" ? container : null),
		dispatchEvent: (event) => calls.push(`event:${event.type}:${event.key}`),
	};
	const body = { closest: () => null };
	const document = { body, activeElement: body };
	const window = new EventTarget();
	const bridge = loadTsCommonJs("src/renderer/src/utils/editorFindBridge.ts", { globals: { document, window } });
	return { calls, root, editor, document, window, bridge };
}

for (const ext of ["md", "html", "svg", "csv"]) {
	test(`#667 ${ext} 预览：一次查找即切源码，懒加载完成打开并聚焦查找，不写盘`, async (t) => {
		const find = findWindow();
		const viewer = viewerHarness({ filePath: `demo.${ext}`, readContent: async () => "needle", saveContent: async () => ({ version: "v2" }) }, find);
		t.after(viewer.unmount);
		viewer.render();
		await viewer.settle();
		assert.equal(viewer.editor(), undefined);
		find.document.activeElement = { root: find.root, tagName: ext === "html" ? "IFRAME" : "DIV", closest: () => null };
		if (ext === "md" || ext === "csv") {
			const event = Object.assign(new Event("keydown", { cancelable: true }), { key: "f", metaKey: true });
			find.window.dispatchEvent(event);
			assert.equal(event.defaultPrevented, true);
		} else assert.equal(find.bridge.shouldOpenSessionSearch("Cmd+F", "darwin"), false);
		viewer.render();
		assert.equal(viewer.editor().props.value, "needle");
		assert.equal(viewer.editor().props.readOnly, false);
		const cm = editorHarness(viewer.editor().props, find);
		t.after(cm.unmount);
		assert.deepEqual(find.calls, ["focus", "event:keydown:f"]);
		assert.deepEqual(viewer.writes, []);
	});
}

test("外部 value 同步不是用户编辑：CRLF 载入和重读不触发 onChange", () => {
	const changes = [];
	const editor = editorHarness({ value: "first\r\nsecond\r\n", lineSeparator: "\r\n", onChange: (value) => changes.push(value) });
	try {
		assert.deepEqual(changes, []);
		editor.render({ value: "reloaded\r\nvalue\r\n" });
		assert.deepEqual(changes, []);
		editor.edit("edited reloaded\nvalue\n");
		assert.deepEqual(changes, ["edited reloaded\r\nvalue\r\n"]);
	} finally {
		editor.unmount();
	}
});

test("只打开 CRLF 文件并等待防抖：零保存；真实编辑保留 CRLF 并只保存一次", async () => {
	const viewer = viewerHarness();
	let editor;
	try {
		viewer.render();
		await viewer.settle();
		editor = editorHarness(viewer.editor().props);
		assert.equal(editor.fileProps.file.contents, viewer.editor().props.value);
		await viewer.advance();
		assert.equal(viewer.writes.length, 0);
		assert.deepEqual(viewer.dirtyChanges, []);
		editor.edit("edited <template>one</template>\n<template>two</template>\n");
		viewer.render();
		await viewer.advance();
		assert.equal(viewer.writes.length, 1);
		assert.equal(viewer.writes[0][1], "edited <template>one</template>\r\n<template>two</template>\r\n");
		// 乐观锁：首次保存必须带上「载入时读到的那份内容」的 sha256 基准。
		assert.equal(viewer.writes[0][3], sha256Revision(CRLF_DEFAULT));
		assert.deepEqual(viewer.dirtyChanges, [true, false]);
	} finally {
		editor?.unmount();
		viewer.unmount();
	}
});

/** 让真实的 useFileEditor 和 FileDiffViewer 共用同一个远端文本替身，预览仍只读正文。 */
async function remoteEditorHarness(t) {
	const host = quickMessageHookHost();
	const target = { projectId: "remote", relativePath: "demo.ts" };
	const project = { id: target.projectId, locator: { kind: "ssh", hostId: "host", remotePath: "/project" } };
	const versions = ["a".repeat(32), "b".repeat(32), "c".repeat(32)];
	const saves = [];
	let content = "original";
	let index = 0;
	const remoteHosts = {
		openProjectText: async () => ({ ok: true, value: { document: { content, version: versions[index] } } }),
		saveProjectText: async (projectId, path, text, version) => {
			assert.equal(projectId, target.projectId);
			assert.equal(path, target.relativePath);
			saves.push(version);
			if (version !== versions[index]) return { ok: false, code: "REMOTE_FILE_CHANGED" };
			content = text;
			return { ok: true, value: { version: versions[++index] } };
		},
	};
	const { useFileEditor } = loadTsCommonJs("src/renderer/src/hooks/useFileEditor.ts", {
		stubs: {
			react: host.react,
			jotai: { useSetAtom: () => () => {}, useStore: () => ({ get: (id) => (id === target.projectId ? project : undefined) }) },
			"../atoms/app-ui-atoms": { activeEditorFileAtom: {} },
			"../atoms/project-atoms": { projectByIdAtomFamily: (id) => id },
			"../desktopApi": { desktopApi: { remoteHosts } },
		},
	});
	const readFileContent = async () => (await remoteHosts.openProjectText()).value.document.content;
	const editor = host.render(() => useFileEditor({ contentOpenMode: "split", activeProjectId: "other", readFileContent, writeFileContent: async () => assert.fail("远端保存不能使用无版本回执的写入") }));
	const viewer = viewerHarness({ filePath: target.relativePath, fileTarget: target, readContent: editor.readEditorFileContent, saveContent: editor.saveEditorFileContent });
	t.after(() => {
		viewer.unmount();
		host.unmount();
	});
	viewer.render();
	await viewer.settle();
	function changeExternally() {
		content = "external";
		index++;
	}
	return { viewer, versions, saves, preview: readFileContent, changeExternally };
}

test("同一窗口预览了外部修改后，旧编辑仍按打开版本报冲突并保留未保存内容", async (t) => {
	const { viewer, changeExternally, preview, saves, versions } = await remoteEditorHarness(t);
	changeExternally();
	assert.equal(await preview(), "external");
	viewer.editor().props.onChange("my edit");
	viewer.render();
	await viewer.advance();
	assert.deepEqual(saves, [versions[0]]);
	assert.equal(await preview(), "external");
	assert.equal(viewer.editor().props.value, "my edit");
	assert.deepEqual(viewer.dirtyChanges, [true]);
	assert.ok(findElement(viewer.alert(), (node) => node.props?.title === "editor.fileChangedOnDisk"));
});

test("远端编辑连续保存时，下一次保存使用上一次成功返回的新版本", async (t) => {
	const { viewer, preview, saves, versions } = await remoteEditorHarness(t);
	for (const text of ["first", "second"]) {
		viewer.editor().props.onChange(text);
		viewer.render();
		await viewer.advance();
	}
	assert.deepEqual(saves, versions.slice(0, 2));
	assert.equal(await preview(), "second");
	assert.deepEqual(viewer.dirtyChanges, [true, false, true, false]);
});

test("保存进行中再次编辑：串行保存最新内容，安装前置任务等待最新内容落盘", async () => {
	const pending = [];
	const viewer = viewerHarness({
		readContent: async () => "original",
		saveContent: (path, content, scope, expectedRevision) => new Promise((resolve) => pending.push({ path, content, scope, expectedRevision, resolve })),
	});
	try {
		viewer.render();
		await viewer.settle();
		viewer.editor().props.onChange("first edit");
		viewer.render();
		await viewer.advance();
		assert.equal(pending.length, 1);
		assert.equal(pending[0].expectedRevision, sha256Revision("original"));
		viewer.editor().props.onChange("latest edit");
		viewer.render();
		let preflightDone = false;
		const preflight = viewer.preflight().then((result) => {
			preflightDone = true;
			return result;
		});
		await viewer.settle();
		assert.equal(pending.length, 1, "前一次保存结束前不得并发写入");
		assert.equal(preflightDone, false);
		pending[0].resolve();
		await viewer.settle();
		assert.equal(pending.length, 2);
		assert.equal(pending[1].content, "latest edit");
		// 基准随成功保存推进：第二次带的是第一次落盘内容的指纹，而不是最初的载入内容。
		assert.equal(pending[1].expectedRevision, sha256Revision("first edit"));
		assert.equal(preflightDone, false, "不能在旧内容落盘后就允许安装退出");
		assert.deepEqual(viewer.dirtyChanges, [true]);
		pending[1].resolve();
		assert.equal(await preflight, true);
		await viewer.settle();
		assert.deepEqual(viewer.dirtyChanges, [true, false]);
		await viewer.advance();
		assert.equal(pending.length, 2);
	} finally {
		for (const request of pending) request.resolve();
		viewer.unmount();
	}
});

test("保存期间撤回到原内容：仍需等待旧写入并把原内容真正保存回来", async () => {
	const pending = [];
	const viewer = viewerHarness({
		readContent: async () => "original",
		saveContent: (_path, content, _scope, expectedRevision) => new Promise((resolve) => pending.push({ content, expectedRevision, resolve })),
	});
	try {
		viewer.render();
		await viewer.settle();
		viewer.editor().props.onChange("temporary edit");
		viewer.render();
		await viewer.advance();
		viewer.editor().props.onChange("original");
		viewer.render();
		let done = false;
		const saved = viewer.preflight().then((result) => {
			done = true;
			return result;
		});
		await viewer.settle();
		assert.equal(done, false, "不能仅因内容等于旧基准就跳过正在进行的写入");
		pending[0].resolve();
		await viewer.settle();
		assert.equal(pending[1].content, "original");
		assert.equal(pending[1].expectedRevision, sha256Revision("temporary edit"), "撤回内容仍以最近一次成功落盘的指纹作基准");
		pending[1].resolve();
		assert.equal(await saved, true);
		await viewer.settle();
		assert.deepEqual(viewer.dirtyChanges, [true, false]);
	} finally {
		for (const request of pending) request.resolve();
		viewer.unmount();
	}
});

test("CRLF 编辑成单行后自动保存：保留编辑器 editStateKey 与 File 引用不回环重置", async () => {
	const viewer = viewerHarness({ readContent: async () => "first\r\nsecond\r\n" });
	let editor;
	try {
		viewer.render();
		await viewer.settle();
		editor = editorHarness(viewer.editor().props);
		const initialEditStateKey = editor.fileProps.editStateKey;
		const initialFile = editor.fileProps.file;
		editor.edit("single line");
		viewer.render();
		editor.render(viewer.editor().props);
		assert.equal(editor.fileProps.file, initialFile, "内部编辑回流不得新建 FileContents 触发重置");
		await viewer.advance();
		editor.render(viewer.editor().props);
		assert.equal(editor.fileProps.editStateKey, initialEditStateKey, "保存不得更换 editStateKey 销毁编辑会话");
		assert.equal(editor.fileProps.file, initialFile);
		assert.equal(viewer.writes[0][1], "single line");
	} finally {
		editor?.unmount();
		viewer.unmount();
	}
});

test("调整文件大小上限不打断待保存的编辑", async () => {
	const viewer = viewerHarness();
	try {
		viewer.render();
		await viewer.settle();
		viewer.editor().props.onChange("pending edit");
		viewer.render({ maxFileSizeMB: 10 });
		await viewer.settle();
		assert.equal(viewer.editor().props.value, "pending edit");
		await viewer.advance();
		assert.equal(viewer.writes.length, 1);
		assert.equal(viewer.writes[0][1], "pending edit");
		assert.deepEqual(viewer.dirtyChanges, [true, false]);
	} finally {
		viewer.unmount();
	}
});

test("提高文件大小上限会重试之前被上限拦下的文件", async () => {
	const limits = [];
	const viewer = viewerHarness({
		maxFileSizeMB: 1,
		readContent: async (_path, limit) => {
			limits.push(limit);
			if (limit < 2 * 1024 * 1024) throw new Error("FILE_TOO_LARGE:2097152:1048576");
			return "loaded";
		},
	});
	try {
		viewer.render();
		await viewer.settle();
		assert.equal(viewer.editor(), undefined);
		viewer.render({ maxFileSizeMB: 2 });
		await viewer.settle();
		await viewer.settle();
		assert.equal(viewer.editor().props.value, "loaded");
		assert.deepEqual(limits, [1024 * 1024, 2 * 1024 * 1024]);
	} finally {
		viewer.unmount();
	}
});

test("确认重读失败取消旧防抖，Ctrl+S/过期timer不得保存旧缓冲，脏状态保留", async () => {
	const viewer = viewerHarness();
	try {
		viewer.render();
		await viewer.settle();
		viewer.editor().props.onChange("unsaved edit");
		viewer.render();
		const staleTimer = [...viewer.timers.values()][0];
		const tree = viewer.render({
			maxFileSizeMB: 1,
			readContent: async () => {
				throw new Error("FILE_ACCESS_DENIED:EACCES");
			},
		});
		findElement(tree, (element) => element.props?.["aria-label"] === "editor.reload").props.onClick();
		findElement(viewer.render(), (element) => element.type === "confirm").props.onConfirm();
		viewer.render();
		assert.equal(viewer.timers.size, 0);
		await viewer.settle();
		assert.equal(viewer.editor(), undefined);
		staleTimer();
		viewer.listeners.get("keydown")({ key: "s", ctrlKey: true, preventDefault() {} });
		await viewer.advance();
		assert.equal(viewer.writes.length, 0);
		assert.deepEqual(viewer.dirtyChanges, [true]);
	} finally {
		viewer.unmount();
	}
});

test("首次加载失败不挂编辑器，Ctrl+S 也不会写盘", async () => {
	const viewer = viewerHarness({
		readContent: async () => {
			throw new Error("FILE_NOT_TEXT:128");
		},
	});
	try {
		viewer.render();
		await viewer.settle();
		assert.equal(viewer.editor(), undefined);
		viewer.listeners.get("keydown")({ key: "s", ctrlKey: true, preventDefault() {} });
		await viewer.advance();
		assert.equal(viewer.writes.length, 0);
		assert.deepEqual(viewer.dirtyChanges, []);
	} finally {
		viewer.unmount();
	}
});

test("保存被拒绝后展示可读错误并保留编辑内容和dirty，显式重试可成功", async () => {
	let attempts = 0;
	const revisions = [];
	const viewer = viewerHarness({
		saveContent: async (_path, _content, _scope, expectedRevision) => {
			revisions.push(expectedRevision);
			if (++attempts === 1) throw new Error("FILE_ACCESS_DENIED:EPERM");
		},
	});
	try {
		viewer.render();
		await viewer.settle();
		viewer.editor().props.onChange("keep unsaved content");
		viewer.render();
		await viewer.advance();
		assert.equal(viewer.editor().props.value, "keep unsaved content");
		assert.deepEqual(viewer.dirtyChanges, [true]);
		assert.ok(viewer.alert());
		assert.equal(JSON.stringify(viewer.alert()).includes("FILE_ACCESS_DENIED"), false);
		viewer.render({ maxFileSizeMB: 10 });
		await viewer.settle();
		assert.equal(viewer.editor().props.value, "keep unsaved content");
		assert.deepEqual(viewer.dirtyChanges, [true]);
		assert.ok(viewer.alert());
		viewer.listeners.get("keydown")({ key: "s", ctrlKey: true, preventDefault() {} });
		await viewer.settle();
		assert.equal(attempts, 2);
		// 失败的保存不推进基准指纹：重试仍按最初载入内容做乐观锁。
		assert.deepEqual(revisions, [sha256Revision(CRLF_DEFAULT), sha256Revision(CRLF_DEFAULT)]);
		assert.equal(viewer.alert(), undefined);
		assert.deepEqual(viewer.dirtyChanges, [true, false]);
	} finally {
		viewer.unmount();
	}
});

test("预览头部：宿主提供 renderFileActionMenu 时按解析后的目标渲染打开与定位入口", async () => {
	const seenTargets = [];
	const viewer = viewerHarness({
		filePath: "/repo/src/App.ts",
		renderFileActionMenu: (target) => {
			seenTargets.push(target);
			return { type: "locate-menu", props: { target } };
		},
	});
	try {
		const loadingTree = viewer.render();
		assert.equal(
			findElement(loadingTree, (element) => element.type === "locate-menu"),
			undefined,
			"加载完成前不渲染目标相关动作",
		);
		await viewer.settle();
		const tree = viewer.render();
		const menu = findElement(tree, (element) => element.type === "locate-menu");
		assert.ok(menu, "加载完成后头部应渲染宿主注入的打开与定位菜单");
		assert.equal(menu.props.target.kind, "local");
		assert.equal(menu.props.target.ipcPath, "/repo/src/App.ts");
		assert.equal(menu.props.target.localPath, "/repo/src/App.ts");
		assert.equal(seenTargets.at(-1).ipcPath, "/repo/src/App.ts");
	} finally {
		viewer.unmount();
	}
});
