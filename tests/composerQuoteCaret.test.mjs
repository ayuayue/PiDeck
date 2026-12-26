import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

const require = createRequire(import.meta.url);
const core = require("@tiptap/core");
const { EditorState, TextSelection } = require("@tiptap/pm/state");

const tiptapBase = "src/renderer/src/components/session/composer/tiptap/";
const { createComposerExtensions } = loadTsCommonJs(`${tiptapBase}createComposerExtensions.ts`);
const { plainTextToComposerDoc, serializeComposerEditorJson } = loadTsCommonJs(`${tiptapBase}plainTextCodec.ts`);
const { extractQuoteTokens } = loadTsCommonJs("src/renderer/src/components/session/composer/quoteChip.ts");
const { resolveSmoothCaretCoords } = loadTsCommonJs(`${tiptapBase}smoothTyping.ts`);

const extensions = createComposerExtensions();
const schema = core.getSchema(extensions);
const validQuotes = new Map([
	["q00000001", "button.submit · localhost:3000"],
	["q00000002", "div.header · localhost:3000"],
]);

/** vm 跨 realm 时 deepEqual 会因原型不同误报，统一 JSON 比较（同 quoteChip.test.mjs）。 */
function assertJsonEqual(actual, expected) {
	assert.equal(JSON.stringify(actual), JSON.stringify(expected));
}

function createStateWithMentionPlugin(text, pos = 1) {
	const mentionExt = extensions.find((ext) => ext.name === "mentionChip");
	const plugins = mentionExt.config.addProseMirrorPlugins.call(mentionExt);
	const doc = schema.nodeFromJSON(plainTextToComposerDoc(text, { validQuotes }));
	return EditorState.create({
		doc,
		selection: TextSelection.create(doc, pos),
		plugins,
	});
}

function makeMockView(state, extra = {}) {
	const view = {
		state,
		composing: false,
		dom: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 80, width: 400, height: 80 }) },
		nodeDOM: () => null,
		posAtCoords: () => null,
		coordsAtPos: () => ({ left: 10, top: 10, bottom: 30, right: 10 }),
		dispatch(tr) {
			view.state = view.state.apply(tr);
		},
		...extra,
	};
	return view;
}

test("MentionChip disables NodeSelection so clicking or ArrowRight never traps cursor", () => {
	assert.equal(schema.nodes.mentionChip.spec.selectable, false);
});

test("MentionChip End / Shift+End jumps past leading chip and respects hardBreak", () => {
	const cases = [
		{ text: "#q00000001 ", shiftKey: false, expectFrom: 3, expectTo: 3 },
		{ text: "#q00000001 hello", shiftKey: false, expectFrom: 8, expectTo: 8 },
		{ text: "#q00000001 line1\nline2", shiftKey: false, expectFrom: 8, expectTo: 8 },
		{ text: "#q00000001 #q00000002 ", shiftKey: false, expectFrom: 5, expectTo: 5 },
		{ text: "#q00000001 hello", shiftKey: true, expectFrom: 1, expectTo: 8 },
	];
	for (const item of cases) {
		const view = makeMockView(createStateWithMentionPlugin(item.text, 1));
		const plugin = view.state.plugins[0];
		let prevented = false;
		const handled = plugin.props.handleKeyDown(view, {
			key: "End",
			ctrlKey: false,
			metaKey: false,
			altKey: false,
			shiftKey: item.shiftKey,
			preventDefault: () => {
				prevented = true;
			},
		});
		assert.equal(handled, true, item.text);
		assert.equal(prevented, true, item.text);
		assert.equal(view.state.selection.from, item.expectFrom, `${item.text} from`);
		assert.equal(view.state.selection.to, item.expectTo, `${item.text} to`);
	}

	// 非行首（前面已有普通文本）放行浏览器原生 End，不误拦截
	const midView = makeMockView(createStateWithMentionPlugin("abc #q00000001 def", 5));
	const midHandled = midView.state.plugins[0].props.handleKeyDown(midView, {
		key: "End",
		ctrlKey: false,
		metaKey: false,
		altKey: false,
		shiftKey: false,
		preventDefault() {},
	});
	assert.equal(midHandled, false);
});

test("MentionChip text input preserves quote token boundaries around quote chips", () => {
	// 1) 光标落在 chip 与后继空格之间（pos 2），输入英文字母时跨过已有空格，避免拼成 #q00000001h
	const afterWithSpace = makeMockView(createStateWithMentionPlugin("#q00000001 ", 2));
	assert.equal(afterWithSpace.state.plugins[0].props.handleTextInput(afterWithSpace, 2, 2, "h"), true);
	const text1 = serializeComposerEditorJson(afterWithSpace.state.doc.toJSON());
	assert.equal(text1, "#q00000001 h");
	assertJsonEqual(
		extractQuoteTokens(text1).map((t) => t.id),
		["q00000001"],
	);

	// 2) chip 后无空格（pos 2），输入英文字母自动补一个空格
	const afterNoSpace = makeMockView(createStateWithMentionPlugin("#q00000001", 2));
	assert.equal(afterNoSpace.state.plugins[0].props.handleTextInput(afterNoSpace, 2, 2, "f"), true);
	const text2 = serializeComposerEditorJson(afterNoSpace.state.doc.toJSON());
	assert.equal(text2, "#q00000001 f");
	assertJsonEqual(
		extractQuoteTokens(text2).map((t) => t.id),
		["q00000001"],
	);

	// 3) 光标在 chip 前（pos 1），输入英文字母自动在 chip 前留空格，光标留在新字与空格之间方便连续输入
	const beforeChip = makeMockView(createStateWithMentionPlugin("#q00000001 ", 1));
	assert.equal(beforeChip.state.plugins[0].props.handleTextInput(beforeChip, 1, 1, "h"), true);
	assert.equal(beforeChip.state.selection.from, 2);
	// 紧接输入下一个字母时，后方已是空格不再拦截
	assert.equal(beforeChip.state.plugins[0].props.handleTextInput(beforeChip, 2, 2, "i"), false);
	beforeChip.dispatch(beforeChip.state.tr.insertText("i", 2, 2));
	const text3 = serializeComposerEditorJson(beforeChip.state.doc.toJSON());
	assert.equal(text3, "hi #q00000001 ");
	assertJsonEqual(
		extractQuoteTokens(text3).map((t) => t.id),
		["q00000001"],
	);

	// 4) 输入中文或空格不干预
	const cnView = makeMockView(createStateWithMentionPlugin("#q00000001 ", 2));
	assert.equal(cnView.state.plugins[0].props.handleTextInput(cnView, 2, 2, "你"), false);
	assert.equal(cnView.state.plugins[0].props.handleTextInput(cnView, 2, 2, " "), false);
});

test("resolveSmoothCaretCoords recovers geometry when coordsAtPos degenerates after an atom chip", () => {
	const state = createStateWithMentionPlugin("#q00000001", 2);
	const chipRect = { left: 33, top: 28, right: 145, bottom: 48, width: 112, height: 20 };
	const view = makeMockView(state, {
		coordsAtPos: () => ({ left: 146, top: 44, bottom: 44, right: 146 }),
		nodeDOM: (pos) => (pos === 1 ? { getBoundingClientRect: () => chipRect } : null),
	});
	const recovered = resolveSmoothCaretCoords(view, 2, false);
	assertJsonEqual(recovered, { left: 146, top: 28, bottom: 48 });

	// 退化坐标且无法从邻接原子节点恢复时返回 null（交还原生光标，不画 1px 不可见小点）
	const emptyDoc = schema.nodeFromJSON(plainTextToComposerDoc("", { validQuotes }));
	const emptyView = makeMockView(EditorState.create({ doc: emptyDoc, selection: TextSelection.create(emptyDoc, 1) }), {
		coordsAtPos: () => ({ left: 10, top: 20, bottom: 20, right: 10 }),
	});
	assert.equal(resolveSmoothCaretCoords(emptyView, 1, false), null);
});

test("useTipTapComposerEditor syncs DOM selection on programmatic focus after blurred external quote sync", () => {
	const host = quickMessageHookHost();
	const listeners = new Map();
	let focused = false;
	let focusCalls = 0;
	let draft = "";
	const dom = {
		classList: { toggle() {}, add() {}, remove() {} },
		addEventListener(name, cb) {
			const list = listeners.get(name) ?? [];
			list.push(cb);
			listeners.set(name, list);
		},
		removeEventListener(name, cb) {
			const list = listeners.get(name) ?? [];
			listeners.set(
				name,
				list.filter((fn) => fn !== cb),
			);
		},
		emit(name) {
			for (const cb of listeners.get(name) ?? []) cb({});
		},
	};
	const editor = {
		isDestroyed: false,
		state: EditorState.create({ doc: schema.nodeFromJSON(plainTextToComposerDoc("", { validQuotes })) }),
		view: {
			dom,
			composing: false,
			get state() {
				return editor.state;
			},
			hasFocus: () => focused,
			focus() {
				focusCalls += 1;
				focused = true;
			},
			dispatch(tr) {
				editor.state = editor.state.apply(tr);
			},
		},
		get isEmpty() {
			return !editor.state.doc.textContent;
		},
		getJSON: () => editor.state.doc.toJSON(),
		setEditable() {},
		setOptions() {},
		commands: {
			setContent(json) {
				editor.state = EditorState.create({ doc: schema.nodeFromJSON(json) });
			},
			setTextSelection(pos) {
				editor.state = editor.state.apply(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)));
			},
		},
	};

	const load = createTsSandbox({
		stubs: {
			react: host.react,
			"react-dom": { flushSync: (cb) => cb() },
			"@tiptap/react": {
				useEditor(opts) {
					editor.commands.setContent(opts.content);
					return editor;
				},
			},
			"./tiptap/createComposerExtensions": { createComposerExtensions: () => [] },
		},
		globals: {
			window: { setInterval: () => 1, clearInterval() {} },
			requestAnimationFrame: () => 1,
		},
	});
	const { useTipTapComposerEditor } = load("src/renderer/src/components/session/composer/useTipTapComposerEditor.ts");

	const render = () =>
		host.render(() =>
			useTipTapComposerEditor({
				value: draft,
				onChange: (next) => {
					draft = next;
				},
				onCursorChange() {},
				hostRef: { current: null },
				validQuotes,
			}),
		);

	render();
	// 失焦状态下外部写入引用草稿（如内置浏览器点击「引用」）
	focused = false;
	draft = "#q00000001 ";
	render();
	assert.equal(editor.state.selection.from, 3);
	assert.equal(focusCalls, 0);

	// 调用方随后用原生 dom.focus() 聚焦：capture focus 必须同步调 view.focus() 写入真实 DOM 选区
	dom.emit("focus");
	assert.equal(focusCalls, 1);
	assert.equal(editor.state.selection.from, 3);

	// 再次在失焦态写入新引用，但这次用户通过鼠标点进编辑器：不强制覆盖用户点击落点
	focused = false;
	draft = "#q00000002 ";
	render();
	dom.emit("pointerdown");
	dom.emit("focus");
	assert.equal(focusCalls, 1);
});
