import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const require = createRequire(import.meta.url);
const core = require("@tiptap/core");
const { EditorState, TextSelection } = require("@tiptap/pm/state");
const base = "src/renderer/src/components/session/composer/tiptap/";

const rootDataset = {};
const motion = { reduced: false };
const globals = {
	window: { matchMedia: () => ({ matches: motion.reduced }) },
	document: { documentElement: { dataset: rootDataset } },
	performance,
};
const { createSmoothTypingPlugin, smoothTypingKey } = loadTsCommonJs(`${base}smoothTyping.ts`, { globals });
const { createComposerExtensions } = loadTsCommonJs(`${base}createComposerExtensions.ts`);
const schema = core.getSchema(createComposerExtensions());

function freshState(text = "") {
	const doc = schema.nodes.doc.create(null, [schema.nodes.paragraph.create(null, text ? [schema.text(text)] : [])]);
	return EditorState.create({
		doc,
		selection: TextSelection.atEnd(doc),
		plugins: [createSmoothTypingPlugin()],
	});
}

function inkRanges(state) {
	const plugin = smoothTypingKey.get(state);
	assert.ok(plugin);
	return plugin.props.decorations?.(state)?.find() ?? [];
}

function reset() {
	motion.reduced = false;
	delete rootDataset.motion;
}

test("普通键入不重绘文字", () => {
	reset();
	let state = freshState("ab");
	state = state.apply(state.tr.insertText("c"));
	assert.deepEqual(inkRanges(state), []);
	assert.equal(state.doc.textContent, "abc");
});

test("输入法合成和上屏都不加装饰", () => {
	reset();
	let state = freshState();
	state = state.apply(state.tr.insertText("ni").setMeta("composition", 1));
	state = state.apply(state.tr.insertText("你", 1, 3).setMeta("composition", 1));
	assert.deepEqual(inkRanges(state), []);
	state = state.apply(state.tr.insertText("好"));
	assert.equal(state.doc.textContent, "你好");
	assert.deepEqual(inkRanges(state), []);
});

test("粘贴和大段插入不做淡入", () => {
	reset();
	let state = freshState();
	state = state.apply(state.tr.insertText("x".repeat(256)));
	assert.deepEqual(inkRanges(state), []);
	state = state.apply(state.tr.insertText("y").setMeta("uiEvent", "paste"));
	assert.deepEqual(inkRanges(state), []);
});

test("插入原子 chip 不包装饰", () => {
	reset();
	let state = freshState("a");
	const chip = schema.nodes.mentionChip.create({
		kind: "file",
		raw: "@a.ts",
		label: "a.ts",
	});
	state = state.apply(state.tr.insert(2, chip));
	assert.deepEqual(inkRanges(state), []);
});

test("减弱动效（设置或系统）下不加装饰", () => {
	reset();
	rootDataset.motion = "reduced";
	let state = freshState();
	state = state.apply(state.tr.insertText("a"));
	assert.deepEqual(inkRanges(state), []);
	reset();
	motion.reduced = true;
	state = state.apply(state.tr.insertText("b"));
	assert.deepEqual(inkRanges(state), []);
	reset();
});
