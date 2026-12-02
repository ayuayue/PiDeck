import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const require = createRequire(import.meta.url);
const core = require("@tiptap/core");
const { EditorState, TextSelection } = require("@tiptap/pm/state");
const base = "src/renderer/src/components/session/composer/tiptap/";
const { createComposerExtensions } = loadTsCommonJs(`${base}createComposerExtensions.ts`);
const { buildComposerEditorProps } = loadTsCommonJs(`${base}buildComposerEditorProps.ts`);
const { serializeComposerEditorJson } = loadTsCommonJs(`${base}plainTextCodec.ts`);
const schema = core.getSchema(createComposerExtensions());

const text = (value) => schema.text(value);
const paragraph = (...content) => schema.nodes.paragraph.create(null, content);
const hardBreak = () => schema.nodes.hardBreak.create();
const chip = (kind, raw, label) => schema.nodes.mentionChip.create({ kind, raw, label });
const doc = (...content) => schema.nodes.doc.create(null, content);
const props = (handlers = {}) => buildComposerEditorProps({ composingRef: { current: false }, ...handlers }, {});

function viewFor(document, from = 1, to = document.content.size - 1) {
	return {
		state: EditorState.create({ doc: document, selection: TextSelection.create(document, from, to) }),
		dispatch(transaction) {
			this.state = this.state.apply(transaction);
		},
	};
}

// Use TipTap's actual fallback plugin, matching EditorView's direct-props-first lookup.
function defaultClipboardSerializer(view, options = {}) {
	const extension = core.extensions.ClipboardTextSerializer;
	const plugins = extension.config.addProseMirrorPlugins.call({ editor: { state: view.state, schema }, options: { ...extension.options, ...options } });
	return plugins[0].props.clipboardTextSerializer;
}

function copySelection(view, editorProps = props()) {
	const serializer = editorProps.clipboardTextSerializer ?? defaultClipboardSerializer(view);
	return serializer(view.state.selection.content(), view);
}

function paste(view, plain, html = "", editorProps = props()) {
	const reads = [];
	const event = {
		defaultPrevented: false,
		clipboardData: {
			getData(type) {
				reads.push(type);
				return type === "text/plain" ? plain : type === "text/html" ? html : "";
			},
		},
		preventDefault() {
			this.defaultPrevented = true;
		},
	};
	const handled = editorProps.handlePaste(view, event);
	return { handled, event, reads, result: serializeComposerEditorJson(view.state.doc.toJSON()) };
}

const mentions = [
	["file", "@/tmp/a.ts", "a.ts"],
	["file", '@"/tmp/project notes/a.ts"', "a.ts"],
	["skill", "/skill:review", "review"],
	["skill", "/compact", "compact"],
	["session", "&alpha", "Session display name"],
	["quote", "#q3f2a1b0c", "Short quote preview"],
];

for (const [kind, raw, label] of mentions) {
	test(`TipTap fallback serializes ${kind} chip raw text: ${raw}`, () => {
		const source = viewFor(doc(paragraph(text("before "), chip(kind, raw, label), text(" after"))));
		assert.equal(defaultClipboardSerializer(source)(source.state.selection.content(), source), `before ${raw} after`);
	});

	for (const operation of ["copy", "cut"]) {
		test(`${operation}/paste preserves mixed ${kind} chip raw text: ${raw}`, () => {
			const source = viewFor(doc(paragraph(text("before "), chip(kind, raw, label), text(" after"))));
			const copied = copySelection(source);
			if (operation === "cut") {
				source.dispatch(source.state.tr.deleteSelection());
				assert.equal(serializeComposerEditorJson(source.state.doc.toJSON()), "");
			}
			const target = viewFor(doc(paragraph()));
			const result = paste(target, copied, `<p>before <span data-type="${kind}" data-raw="${raw}">${label}</span> after</p>`);
			assert.equal(result.handled, true);
			assert.equal(result.event.defaultPrevented, true);
			assert.equal(result.result, `before ${raw} after`);
			assert.deepEqual(result.reads, ["text/plain"]);
		});
	}
}

const newlineCases = [
	["paragraphs", () => doc(paragraph(text("a")), paragraph(text("b"))), "a\nb"],
	["hard breaks", () => doc(paragraph(text("a"), hardBreak(), text("b"))), "a\nb"],
	["empty paragraph", () => doc(paragraph(text("a")), paragraph(), paragraph(text("b"))), "a\n\nb"],
	["consecutive hard breaks", () => doc(paragraph(text("a"), hardBreak(), hardBreak(), text("b"))), "a\n\nb"],
	["leading/trailing empty paragraphs", () => doc(paragraph(), paragraph(text("a")), paragraph()), "\na\n"],
	["leading/trailing hard breaks", () => doc(paragraph(hardBreak(), text("a"), hardBreak())), "\na\n"],
	["mixed paragraphs and hard breaks", () => doc(paragraph(text("a"), hardBreak()), paragraph(), paragraph(hardBreak(), text("b"))), "a\n\n\n\nb"],
	["only empty paragraphs", () => doc(paragraph(), paragraph(), paragraph()), "\n\n"],
	["chip and mixed line breaks", () => doc(paragraph(text("a"), hardBreak(), chip("file", "@/tmp/a.ts", "a.ts")), paragraph(text("b"))), "a\n@/tmp/a.ts\nb"],
];

for (const [name, makeDoc, expected] of newlineCases) {
	test(`clipboard round trip preserves ${name}`, () => {
		const source = viewFor(makeDoc());
		assert.equal(serializeComposerEditorJson(source.state.doc.toJSON()), expected);
		const copied = copySelection(source);
		assert.equal(copied, expected);
		const result = paste(viewFor(doc(paragraph())), copied);
		assert.equal(result.handled, true);
		assert.equal(result.result, expected);
	});
}

test("partial selection preserves selected chip and paragraph boundary without surrounding text", () => {
	const source = viewFor(doc(paragraph(text("prefix "), chip("file", "@/tmp/a.ts", "a.ts"), text(" suffix")), paragraph(text("next tail"))), 8, 22);
	assert.equal(copySelection(source), "@/tmp/a.ts suffix\nnext");
	assert.equal(paste(viewFor(doc(paragraph())), copySelection(source)).result, "@/tmp/a.ts suffix\nnext");
});

test("paste replaces the selected range and preserves surrounding target text", () => {
	const source = viewFor(doc(paragraph(text("before "), chip("file", "@/tmp/a.ts", "a.ts"), text(" after"))));
	const target = viewFor(doc(paragraph(text("left replace right"))), 6, 13);
	assert.equal(paste(target, copySelection(source)).result, "left before @/tmp/a.ts after right");
});

test("external plain text wins over stale HTML and normalizes Windows newlines", () => {
	const result = paste(viewFor(doc(paragraph())), "A & B &amp; C\r\n\r\nD\r", '<p>stale <span data-raw="@/old.ts" data-type="file">old.ts</span></p>');
	assert.equal(result.result, "A & B &amp; C\n\nD\n");
	assert.deepEqual(result.reads, ["text/plain"]);
});

test("HTML-only external paste keeps the existing plain-text conversion", () => {
	const result = paste(viewFor(doc(paragraph())), "", '<p>A &amp; B<br>C</p><p><span data-raw="@/tmp/a.ts" data-type="file">a.ts</span></p>');
	assert.equal(result.result, "A & B\nC\na.ts");
	assert.equal(result.handled, true);
	assert.deepEqual(result.reads, ["text/plain", "text/html"]);
});

test("controller-handled paste is not inserted again", () => {
	const target = viewFor(doc(paragraph(text("kept"))), 5, 5);
	const result = paste(target, "ignored", "", props({ onPaste: (event) => event.preventDefault() }));
	assert.equal(result.handled, true);
	assert.equal(result.result, "kept");
	assert.deepEqual(result.reads, []);
});

test("empty clipboard falls through without consuming the event", () => {
	const result = paste(viewFor(doc(paragraph())), "");
	assert.equal(result.handled, false);
	assert.equal(result.event.defaultPrevented, false);
	assert.equal(result.result, "");
});
