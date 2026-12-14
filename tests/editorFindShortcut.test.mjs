import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { isEditorFindShortcut } = loadTsCommonJs("src/renderer/src/utils/editorFindShortcut.ts");

test("ctrl/cmd+F is claimed regardless of letter case", () => {
	assert.equal(isEditorFindShortcut({ key: "f", ctrlKey: true }), true);
	assert.equal(isEditorFindShortcut({ key: "F", metaKey: true }), true);
});

test("other keys and modifier combos stay with their owners", () => {
	assert.equal(isEditorFindShortcut({ key: "f" }), false);
	for (const extra of [{ key: "v" }, { altKey: true }, { shiftKey: true }, { metaKey: true }, { isComposing: true }, { defaultPrevented: true }]) {
		assert.equal(isEditorFindShortcut({ key: "f", ctrlKey: true, ...extra }), false);
	}
});

/** 模拟不同焦点、标签可见性和事件，运行真实的快捷键注册与派发。 */
function harness() {
	class Element {
		isConnected = true;
		visible = true;
		constructor(options) {
			Object.assign(this, options);
		}
		checkVisibility() {
			return this.visible;
		}
		contains(node) {
			for (let current = node; current; current = current.parent) if (current === this) return true;
			return false;
		}
		closest(selector) {
			return this.selector && selector.includes(this.selector) ? this : null;
		}
	}
	const body = new Element();
	const document = { activeElement: body, body };
	const window = new EventTarget();
	const bridge = loadTsCommonJs("src/renderer/src/utils/editorFindBridge.ts", { globals: { document, window, Element } });
	const root = new Element();
	const editor = new Element({ parent: root });
	const calls = [];
	const native = (options = {}) => {
		const event = Object.assign(new Event("keydown", { cancelable: true }), { key: "f", ctrlKey: true, ...options });
		window.dispatchEvent(event);
		return event.defaultPrevented;
	};
	return { bridge, root, editor, document, window, Element, calls, native };
}

test("#667 host openSearch: focused .cm-content wins before editable guard and before later mounts", () => {
	const { bridge, editor, document, Element, calls } = harness();
	document.activeElement = new Element({ parent: editor, isContentEditable: true, selector: ".cm-content" });
	const unregister = bridge.registerEditorFind(editor, () => calls.push("focused"));
	bridge.registerEditorFind(new Element(), () => calls.push("unrelated"));
	for (const [key, platform] of [
		["Cmd+F", "darwin"],
		["Ctrl+F", "win32"],
		[undefined, "linux"],
	])
		assert.equal(bridge.shouldOpenSessionSearch(key, platform), false);
	assert.deepEqual(calls, ["focused", "focused", "focused"]);
	unregister();
	assert.equal(bridge.requestEditorFind(), false);
});

test("#667 inputs and composer keep their keys; another pane keeps session search", () => {
	const { bridge, document, root, Element, native } = harness();
	bridge.registerFileFind(root, () => assert.fail("file stole focus"));
	for (const options of [{ tagName: "INPUT", parent: root }, { tagName: "TEXTAREA" }, { tagName: "SELECT" }, { isContentEditable: true }]) {
		document.activeElement = new Element(options);
		assert.equal(bridge.shouldOpenSessionSearch("Ctrl+F", "win32"), false);
		assert.equal(native(), false);
	}
	document.activeElement = new Element({ tagName: "BUTTON" });
	assert.equal(bridge.shouldOpenSessionSearch("Ctrl+F", "win32"), true);
	assert.equal(native(), false);
});

test("#667 file tree and body target only the active visible file; rebound search stays global", () => {
	const { bridge, editor, document, root, Element, native, calls } = harness();
	assert.equal(bridge.requestEditorFind(), false);
	const unregister = bridge.registerFileFind(root, () => assert.fail("already in source"));
	bridge.registerEditorFind(editor, () => calls.push("source"));
	bridge.registerEditorFind(new Element({ visible: false }), () => calls.push("hidden"));
	assert.equal(bridge.shouldOpenSessionSearch("Cmd+K", "darwin"), true);
	assert.equal(native(), true);
	document.activeElement = new Element({ selector: ".files-panel" });
	assert.equal(bridge.requestEditorFind(), true);
	root.visible = false;
	assert.equal(bridge.requestEditorFind(), false);
	unregister();
	assert.equal(native(), false);
	assert.deepEqual(calls, ["source", "source"]);
});

test("#667 clicking non-focusable text in another pane must not route body keydown to the file", () => {
	const { bridge, root, window, Element, native } = harness();
	bridge.registerFileFind(root, () => assert.fail("file stole focus"));
	window.dispatchEvent(Object.defineProperty(new Event("pointerdown"), "target", { value: new Element() }));
	assert.equal(native(), false);
});

test("#667 deferred preview find cannot steal focus after a tab or pane change", () => {
	for (const switchTab of [true, false]) {
		const { bridge, editor, document, root, Element, calls } = harness();
		const unregister = bridge.registerFileFind(root, () => calls.push("source"));
		assert.equal(bridge.shouldOpenSessionSearch("Cmd+F", "darwin"), false);
		if (switchTab) unregister();
		else document.activeElement = new Element({ tagName: "TEXTAREA" });
		bridge.registerEditorFind(editor, () => calls.push("find"));
		assert.deepEqual(calls, ["source"]);
	}
});

test("file panel yields Ctrl+F to the editor before opening its own name search", () => {
	const surface = readFileSync("src/renderer/src/components/session/WorkspaceSurface.tsx", "utf8");
	assert.match(surface, /if \(requestEditorFind\(\)\) return;\s*setSearchOpen\(true\);/);
});
