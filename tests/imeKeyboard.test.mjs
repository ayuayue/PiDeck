import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { isComposingImeEvent } = loadTsCommonJs("src/renderer/src/utils/imeKeyboard.ts");

test("IME 合成中的 Enter（isComposing / keyCode 229 / key=Process）不算提交键", () => {
	assert.equal(isComposingImeEvent({ key: "Enter", isComposing: true }), true);
	assert.equal(isComposingImeEvent({ key: "Enter", nativeEvent: { isComposing: true } }), true);
	assert.equal(isComposingImeEvent({ key: "Enter", keyCode: 229 }), true);
	assert.equal(isComposingImeEvent({ key: "Enter", which: 229 }), true);
	assert.equal(isComposingImeEvent({ key: "Enter", nativeEvent: { keyCode: 229 } }), true);
	assert.equal(isComposingImeEvent({ key: "Process" }), true);
});

test("普通 Enter 不误判为合成中", () => {
	assert.equal(isComposingImeEvent({ key: "Enter", keyCode: 13, which: 13, isComposing: false, nativeEvent: { isComposing: false, keyCode: 13 } }), false);
	assert.equal(isComposingImeEvent({}), false);
});
