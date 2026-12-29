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
const { COMPOSER_SMOOTH_TYPING_ENABLED, createSmoothTypingPlugin, smoothTypingKey, SMOOTH_TYPING_MAX_INSERT } = loadTsCommonJs(`${base}smoothTyping.ts`, { globals });
const { insertComposerPlainText } = loadTsCommonJs(`${base}insertComposerPlainText.ts`);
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
	return smoothTypingKey
		.getState(state)
		.decos.find()
		.map((deco) => [deco.from, deco.to]);
}

function reset() {
	motion.reduced = false;
	delete rootDataset.motion;
}

test("普通键入只展开新字，连续输入不重置前一个字", () => {
	reset();
	let state = freshState("ab");
	state = state.apply(state.tr.insertText("c"));
	assert.deepEqual(inkRanges(state), [[3, 4]]);
	assert.equal(state.doc.textContent, "abc");
	const first = smoothTypingKey.getState(state).decos.find()[0].spec;
	state = state.apply(state.tr.insertText("d"));
	assert.deepEqual(inkRanges(state), [
		[3, 4],
		[4, 5],
	]);
	assert.equal(smoothTypingKey.getState(state).decos.find()[0].spec, first);
});

test("输入法合成期间不动 DOM，整词确认后按字素逐个展开", () => {
	reset();
	let state = freshState();
	state = state.apply(state.tr.insertText("ni").setMeta("composition", 1));
	state = state.apply(state.tr.insertText("你好👩‍💻e\u0301", 1, 3).setMeta("composition", 1));
	assert.deepEqual(inkRanges(state), []);
	assert.ok(smoothTypingKey.getState(state).pending);
	state = state.apply(state.tr.setMeta(smoothTypingKey, { type: "commit" }));
	assert.deepEqual(inkRanges(state), [
		[1, 2],
		[2, 3],
		[3, 8],
		[8, 10],
	]);
	assert.equal(smoothTypingKey.getState(state).pending, null);
});

test("合成确认后紧接下一次输入，不得把新字符重复包进前一个词", () => {
	reset();
	let state = freshState();
	state = state.apply(state.tr.insertText("你").setMeta("composition", 1));
	state = state.apply(state.tr.insertText("!"));
	assert.deepEqual(inkRanges(state), [
		[1, 2],
		[2, 3],
	]);
});

test("粘贴、草稿回填和大段插入立即显示", () => {
	reset();
	let state = freshState();
	state = state.apply(state.tr.insertText("x".repeat(SMOOTH_TYPING_MAX_INSERT + 1)));
	assert.deepEqual(inkRanges(state), []);
	state = state.apply(state.tr.insertText("y").setMeta("uiEvent", "paste"));
	assert.deepEqual(inkRanges(state), []);
	state = state.apply(state.tr.insertText("草稿").setMeta("preventUpdate", true));
	assert.deepEqual(inkRanges(state), []);
	insertComposerPlainText({ state, dispatch: (transaction) => (state = state.apply(transaction)) }, "短粘贴");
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

test("expire 摘掉过期装饰", () => {
	reset();
	let state = freshState();
	state = state.apply(state.tr.insertText("a"));
	assert.equal(inkRanges(state).length, 1);
	state = state.apply(
		state.tr.setMeta(smoothTypingKey, {
			type: "expire",
			before: performance.now() + 1000,
		}),
	);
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

test("打字机动画在代码里关闭：composer 扩展表不挂 SmoothTyping（无设置开关）", () => {
	// 产品决策：Windows 关掉系统动画时输入框表现异常，先在代码里整体关闭，
	// 也不开放设置项；恢复只需把 COMPOSER_SMOOTH_TYPING_ENABLED 改回 true。
	assert.equal(COMPOSER_SMOOTH_TYPING_ENABLED, false);
	assert.equal(
		createComposerExtensions().some((ext) => ext.name === "composerSmoothTyping"),
		false,
	);
});
