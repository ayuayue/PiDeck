import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

test("App: attach refs read the authoritative Session draft atom (no stale previous)", () => {
	// setPromptForAgent（previous 权威源）已迁入 useSessionPromptDispatch。
	const app = readFileSync("src/renderer/src/hooks/session/useSessionPromptDispatch.ts", "utf8");
	// 回归：右键引用 → 删除 → 再引用不得把已删除的旧引用带回输入框。
	// previous 必须来自 draft atom（输入框编辑/删除的权威源），而不是只在
	// setPromptForAgent 内更新的 livePromptByAgentRef。
	assert.match(app, /import \{[^}]*sessionDraftByIdAtom/);
	assert.match(app, /previous = store\.get\(sessionDraftByIdAtom\)\[targetAgentId\] \?\? ""/);
	assert.doesNotMatch(app, /const previous = livePromptByAgentRef\.current\[targetAgentId\]/);
});

test("App: listens to composer-attach-refs and appends refs with spacer", () => {
	const app = rendererAppSource;
	assert.match(app, /window\.addEventListener\("composer-attach-refs"/);
	assert.match(app, /refs\.join\(" "\)/);
	// 与文件树右键 onAttach 相同的尾部追加 + 补空格语义
	assert.match(app, /endsWith\(" "\) \|\| current\.length === 0 \? "" : " "}/);
});

test("PierreCodeEditor & CodeDiffView: support selection attach, side-chat and right-click menu", () => {
	// 运行时校验 createSelectionActionElement 的 DOM 契约与点击回调
	function createMockEl(tag) {
		const attrs = new Map();
		const listeners = new Map();
		const children = [];
		return {
			tagName: tag.toUpperCase(),
			textContent: "",
			style: { cssText: "" },
			children,
			setAttribute: (k, v) => attrs.set(k, v),
			getAttribute: (k) => attrs.get(k) ?? null,
			appendChild: (child) => children.push(child),
			addEventListener: (type, fn) => listeners.set(type, fn),
			click: () => listeners.get("click")?.({ stopPropagation() {} }),
		};
	}
	const mockDocument = {
		createElement: (tag) => createMockEl(tag),
		createElementNS: (_ns, tag) => createMockEl(tag),
	};
	const { createSelectionActionElement } = loadTsCommonJs("src/renderer/src/utils/pierreDiffsSetup.ts", {
		globals: { document: mockDocument },
		stubs: {
			react: { useEffect: () => {}, useState: (init) => [typeof init === "function" ? init() : init, () => {}] },
			"@pierre/diffs/worker/worker.js?worker": function MockWorker() {},
		},
	});
	const events = [];
	const wrap = createSelectionActionElement({
		startLine: 5,
		endLine: 11,
		attachLabel: "引用",
		annotateLabel: "批注",
		sideChatLabel: "侧边提问",
		onAttach: () => events.push("attach"),
		onAnnotate: () => events.push("annotate"),
		onSideChat: () => events.push("side-chat"),
	});
	assert.equal(wrap.getAttribute("data-editor-selection-toolbar"), "true");
	const buttons = wrap.children.filter((c) => c.tagName === "BUTTON");
	assert.equal(buttons.length, 3);
	assert.equal(buttons[0].getAttribute("data-editor-action"), "attach");
	assert.equal(buttons[1].getAttribute("data-editor-action"), "annotate");
	assert.equal(buttons[2].getAttribute("data-editor-action"), "side-chat");
	buttons[0].click();
	buttons[1].click();
	buttons[2].click();
	assert.deepEqual(events, ["attach", "annotate", "side-chat"]);

	// 运行时校验 extractShadowSelectionLineRange（正向/反向/折叠选区/分栏右侧列锚点）
	const makeLineEl = (line, left = 10) => ({
		nodeType: 1,
		getAttribute: (name) => (name === "data-line" ? String(line) : null),
		hasAttribute: (name) => name === "data-line",
		closest: (sel) => (sel === "[data-line]" ? makeLineEl(line, left) : null),
		getBoundingClientRect: () => ({ left, top: line * 22, width: 200, height: 22 }),
	});
	const makeTextInLine = (line, left = 10) => ({ nodeType: 3, parentNode: makeLineEl(line, left) });
	let currentRange = null;
	const docForRange = {
		getSelection: () => ({
			getComposedRanges: () => (currentRange ? [currentRange] : []),
		}),
	};
	const { extractShadowSelectionLineRange } = loadTsCommonJs("src/renderer/src/components/app/EditorSelectionPill.tsx", {
		globals: { document: docForRange, window: { innerWidth: 1200, innerHeight: 800 } },
		stubs: {
			react: { useCallback: (fn) => fn, useEffect: () => {}, useState: (init) => [init, () => {}] },
			"react-dom": { createPortal: (node) => node },
			"lucide-react": { MessageSquarePlus: () => null, Quote: () => null },
			"../../utils/pierreDiffsSetup": { formatLineRangeBadge: (s, e) => (s === e ? `L${s}` : `L${s}–${e}`) },
			"../session/timeline/selectionToolbarPolicy": { computeToolbarPosition: () => ({ top: 0, left: 0 }) },
			"../../i18n": { t: (key) => key },
		},
	});
	const shadowRoot = {
		querySelector: (sel) => {
			const m = sel.match(/\[data-line="(\d+)"\]/);
			return m ? makeLineEl(Number(m[1]), 10) : null;
		},
	};
	const host = {
		querySelector: (sel) => (sel === "diffs-container" ? { shadowRoot } : null),
		getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
	};
	currentRange = { collapsed: true, startContainer: makeTextInLine(5), endContainer: makeTextInLine(5) };
	assert.equal(extractShadowSelectionLineRange(host), null);
	currentRange = { collapsed: false, startContainer: makeTextInLine(4), endContainer: makeTextInLine(9) };
	const forward = extractShadowSelectionLineRange(host);
	assert.equal(forward.startLine, 4);
	assert.equal(forward.endLine, 9);
	currentRange = { collapsed: false, startContainer: makeTextInLine(11), endContainer: makeTextInLine(5) };
	const backward = extractShadowSelectionLineRange(host);
	assert.equal(backward.startLine, 5);
	assert.equal(backward.endLine, 11);
	// 分栏右侧列（left=520）划选应锚定到右侧列自身，而不是左侧列（left=10）
	currentRange = { collapsed: false, startContainer: makeTextInLine(5, 520), endContainer: makeTextInLine(9, 520) };
	const rightSide = extractShadowSelectionLineRange(host);
	assert.equal(rightSide.rect.left, 520);
	currentRange = { collapsed: false, startContainer: makeTextInLine(12, 520), endContainer: makeTextInLine(8, 520) };
	const rightSideBackward = extractShadowSelectionLineRange(host);
	assert.equal(rightSideBackward.rect.left, 520);

	const editor = readFileSync("src/renderer/src/components/app/PierreCodeEditor.tsx", "utf8");
	const diff = readFileSync("src/renderer/src/components/app/CodeDiffView.tsx", "utf8");
	assert.match(editor, /onAttachSelection\?: \(startLine: number, endLine: number\) => void/);
	assert.match(editor, /onAskSelectionInSideChat\?: \(startLine: number, endLine: number\) => void/);
	assert.match(editor, /enabledSelectionAction:/);
	assert.match(editor, /enableLineSelection:\s*readOnly/);
	assert.doesNotMatch(editor, /enableGutterUtility/);
	assert.match(editor, /useShadowTextSelectionPill/);
	assert.match(diff, /useShadowTextSelectionPill/);
	assert.match(diff, /enableLineSelection:\s*hasSelectionActions/);
	assert.doesNotMatch(diff, /enableGutterUtility/);
});

test("FileDiffViewer: attach selection dispatches @path:start-end ref event", () => {
	const viewer = readFileSync("src/renderer/src/components/app/FileDiffViewer.tsx", "utf8");
	// 引用格式与 pi 的 read 语法对齐：@path:start-end（单行时 @path:start）
	assert.match(viewer, /formatFilePathRef\(props\.filePath\)/);
	assert.match(viewer, /`\$\{formatFilePathRef\(props\.filePath\)\}:\$\{range\}`/);
	assert.match(viewer, /composer-attach-refs/);
	assert.match(viewer, /onAttachSelection=\{handleAttachSelection\}/);
});
