import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

const require = createRequire(import.meta.url);
const { Schema } = require("@tiptap/pm/model");
const { EditorState } = require("@tiptap/pm/state");
const schema = new Schema({
	nodes: {
		doc: { content: "block+" },
		paragraph: { content: "inline*", group: "block" },
		text: { group: "inline" },
		hardBreak: { inline: true, group: "inline" },
		mentionChip: { inline: true, group: "inline", atom: true, attrs: { raw: {} } },
	},
});

/** 保留真实编辑器 hook 与发送入口，只替换 DOM、计时器和 TipTap 的视图宿主。 */
function createComposer(initialDraft, { readContent = async () => "粘贴文件全文" } = {}) {
	const host = quickMessageHookHost();
	const atoms = { sessionDraftByIdAtom: {} };
	const listeners = new Map();
	const frames = [];
	const sent = [];
	const liveDomDraftRef = { current: { sessionId: "session-a", value: initialDraft } };
	let draft = initialDraft;
	let editorOptions;
	let interaction;
	const dom = {
		classList: { toggle() {}, add() {}, remove() {} },
		addEventListener: (name, callback) => listeners.set(name, callback),
		removeEventListener: (name) => listeners.delete(name),
	};
	const editor = {
		isDestroyed: false,
		view: { dom, composing: false },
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
			setTextSelection() {},
		},
	};
	const load = createTsSandbox({
		stubs: {
			react: host.react,
			"react-dom": {
				flushSync(callback) {
					callback();
					render();
				},
			},
			jotai: { useStore: () => ({ get: (atom) => (atom === atoms.sessionDraftByIdAtom ? { "session-a": draft } : "followUp") }) },
			"@tiptap/react": {
				useEditor(options) {
					editorOptions = options;
					if (!editor.state) editor.commands.setContent(options.content);
					return editor;
				},
			},
			"./tiptap/createComposerExtensions": { createComposerExtensions: () => [] },
			"../../../components/app/AppUtils": { detectTrigger: () => null },
			"../../../desktopApi": { desktopApi: { files: { readContent } } },
			"../../../atoms": atoms,
		},
		globals: {
			window: { setInterval: () => 1, clearInterval() {} },
			requestAnimationFrame: (callback) => frames.push(callback),
		},
	});
	const { useTipTapComposerEditor } = load("src/renderer/src/components/session/composer/useTipTapComposerEditor.ts");
	const { useComposerSendInteraction } = load("src/renderer/src/hooks/session/composer/useComposerSendInteraction.ts");
	const setDraft = (value) => {
		draft = value;
	};
	const options = {
		sessionId: "session-a",
		draft,
		setDraft,
		editorRef: { current: dom },
		liveDomDraftRef,
		caretRef: { current: null },
		mode: "normal",
		pasteFiles: [],
		setPasteFiles() {},
		send: async (behavior, override) => {
			sent.push({ text: override ?? draft, behavior });
			if (override === undefined) {
				draft = "";
				liveDomDraftRef.current = { sessionId: "session-a", value: "" };
			}
		},
		onPromoteSession() {},
		generateImage() {},
		submitVideo() {},
		validSessionRefs: new Set(),
		cursor: 0,
		setCursor() {},
		suggestionsOpen: false,
		suggestionItems: [],
		setSuggestionsOpen() {},
		selectedSuggestionIndex: 0,
		setSelectedSuggestionIndex() {},
		historyIndex: -1,
		setHistoryIndex() {},
		savedDraft: "",
		setSavedDraft() {},
		getPromptHistory: () => [],
		isBusy: false,
		isAcpBackend: false,
		sendShortcut: "enter-send",
	};
	const render = () =>
		host.render(() => {
			useTipTapComposerEditor({
				value: draft,
				onChange: (value, cursor) => interaction.onChange(value, cursor),
				onCursorChange() {},
				hostRef: options.editorRef,
				caretRef: options.caretRef,
			});
			interaction = useComposerSendInteraction({ ...options, draft });
		});
	render();
	return {
		options,
		sent,
		editor,
		liveDomDraftRef,
		render,
		get draft() {
			return draft;
		},
		get interaction() {
			return interaction;
		},
		compose(json) {
			editor.view.composing = true;
			editorOptions.editorProps.handleDOMEvents.compositionstart();
			listeners.get("compositionstart")?.();
			editor.commands.setContent(json);
			editorOptions.onUpdate({ editor });
			editor.view.composing = false;
			editorOptions.editorProps.handleDOMEvents.compositionend();
			listeners.get("compositionend")?.();
		},
		flushFrames() {
			while (frames.length) frames.shift()();
		},
		unmount: () => host.unmount(),
	};
}

const textDoc = (text) => ({ type: "doc", content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }] });

for (const prefix of ["已经同步的前半段", ""]) {
	test(`发送先同步输入法刚提交的完整正文，原草稿为 ${JSON.stringify(prefix)}`, async () => {
		const composer = createComposer(prefix);
		const fullText = `${prefix}最后输入的中文\n第二段也必须完整保留`;
		composer.compose({ type: "doc", content: fullText.split("\n").map((text) => textDoc(text).content[0]) });
		assert.equal(composer.draft, prefix, "复现前提：合成已提交，但下一帧草稿同步尚未执行");
		await composer.interaction.promoteAndSend("followUp");
		assert.deepEqual(composer.sent, [{ text: fullText, behavior: "followUp" }]);
		composer.render();
		assert.equal(composer.editor.state.doc.textContent, "", "发送清空不能被同步前的空草稿误判为无需更新");
		composer.flushFrames();
		assert.equal(composer.draft, "", "迟到的合成收尾不能把已发送文字恢复为草稿");
		composer.unmount();
	});
}

test("Enter 发送同样先同步完整正文", async () => {
	const composer = createComposer("前半段");
	composer.compose(textDoc("前半段和刚提交的全部中文"));
	composer.interaction.onKeyDown({
		key: "Enter",
		ctrlKey: false,
		metaKey: false,
		shiftKey: false,
		altKey: false,
		nativeEvent: { isComposing: false },
		preventDefault() {},
	});
	assert.deepEqual(composer.sent, [{ text: "前半段和刚提交的全部中文", behavior: undefined }]);
	composer.render();
	composer.flushFrames();
	assert.equal(composer.draft, "");
	composer.unmount();
});

test("发送同步保留引用 token、空行及末尾换行", async () => {
	const composer = createComposer("旧正文");
	composer.compose({
		type: "doc",
		content: [
			{
				type: "paragraph",
				content: [
					{ type: "text", text: "问题 " },
					{ type: "mentionChip", attrs: { raw: "#q:quote-id" } },
				],
			},
			{ type: "paragraph" },
			{ type: "paragraph", content: [{ type: "text", text: "补充中文" }, { type: "hardBreak" }] },
		],
	});
	await composer.interaction.promoteAndSend();
	assert.deepEqual(composer.sent, [{ text: "问题 #q:quote-id\n\n补充中文\n", behavior: undefined }]);
	composer.unmount();
});

test("快捷消息直发保留尚未同步的输入框内容", async () => {
	const composer = createComposer("原草稿");
	composer.compose(textDoc("原草稿和刚提交的中文"));
	await composer.interaction.promoteAndSend(undefined, "继续");
	assert.deepEqual(composer.sent, [{ text: "继续", behavior: undefined }]);
	assert.equal(composer.draft, "原草稿");
	assert.equal(composer.editor.state.doc.textContent, "原草稿和刚提交的中文");
	composer.flushFrames();
	assert.equal(composer.draft, "原草稿和刚提交的中文");
	composer.unmount();
});

test("发送读取粘贴文件时切换 tab，仍使用原会话的完整草稿", async () => {
	let finishRead;
	const composer = createComposer("前半段", {
		readContent: () =>
			new Promise((resolve) => {
				finishRead = resolve;
			}),
	});
	composer.options.pasteFiles = [{ path: "/paste.txt", inProject: false }];
	composer.render();
	composer.compose(textDoc("前半段和最后输入的完整中文"));
	const sending = composer.interaction.promoteAndSend("followUp");
	composer.liveDomDraftRef.current = { sessionId: "session-b", value: "另一个 tab 的草稿" };
	finishRead("粘贴文件全文");
	await sending;
	assert.deepEqual(composer.sent, [{ text: "前半段和最后输入的完整中文\n\n粘贴文件全文", behavior: "followUp" }]);
	composer.unmount();
});

test("粘贴文件折叠与忙碌排队使用同一份完整正文", async () => {
	const composer = createComposer("前半段");
	composer.options.pasteFiles = [{ path: "/paste.txt", inProject: false }];
	composer.render();
	composer.compose(textDoc("前半段以及最后输入的中文"));
	await composer.interaction.promoteAndSend("steer");
	assert.deepEqual(composer.sent, [{ text: "前半段以及最后输入的中文\n\n粘贴文件全文", behavior: "steer" }]);
	composer.unmount();
});
