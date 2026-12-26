import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const require = createRequire(import.meta.url);
const React = require("react");
const { renderToString } = require("react-dom/server");
const { Provider, createStore } = require("jotai");
const { ReadingSession, ReadingScope, nestedReadingScope, useReadingState, useResetReadingScope } = loadTsCommonJs("src/renderer/src/components/session/timeline/useReadingState.ts");

function readOrWrite(store, session, scope, field, id, action) {
	let value;
	let write;
	let reset;
	function Probe() {
		[value, write] = useReadingState(field, id);
		reset = useResetReadingScope(scope);
		return null;
	}
	renderToString(React.createElement(Provider, { store }, React.createElement(ReadingSession.Provider, { value: session }, React.createElement(ReadingScope.Provider, { value: scope }, React.createElement(Probe)))));
	if (action === "reset") reset();
	else if (action !== undefined) write(action);
	return value;
}

test("collapse clears only the descendant disclosure state of its own turn and session", () => {
	const store = createStore();
	const outerScope = ["reply"];
	const innerScope = nestedReadingScope(outerScope, "process-group", "middle");
	const target = ["session", outerScope, "expanded", "tool"];
	const nestedSteps = ["session", innerScope, "steps", "more-tools"];
	const unrelated = [
		["session", ["reply-other"], "expanded", "tool"],
		["another", outerScope, "expanded", "tool"],
		["session", undefined, "expanded", "tool"],
	];
	readOrWrite(store, ...target, true);
	readOrWrite(store, ...nestedSteps, { anchor: 7, batches: 1 });
	for (const args of unrelated) readOrWrite(store, ...args, true);
	assert.equal(readOrWrite(store, ...target), true, "ordinary remount keeps the open tool");
	assert.deepEqual(readOrWrite(store, ...nestedSteps), { anchor: 7, batches: 1 });
	readOrWrite(store, ...target, "reset");
	assert.equal(readOrWrite(store, ...target), undefined);
	assert.equal(readOrWrite(store, ...nestedSteps), undefined, "outer reset clears nested group state");
	for (const args of unrelated) assert.equal(readOrWrite(store, ...args), true);
});

test("middle group reset clears its nested folds without touching sibling groups", () => {
	const store = createStore();
	const toolsScope = nestedReadingScope(["reply"], "process-group", "tool-group");
	const thinkingScope = nestedReadingScope(["reply"], "process-group", "thinking-group");
	const tool = ["session", nestedReadingScope(toolsScope, "tool", "call-1"), "expanded", "call-1"];
	const sibling = ["session", nestedReadingScope(thinkingScope, "tool", "call-2"), "expanded", "call-2"];
	readOrWrite(store, ...tool, true);
	readOrWrite(store, ...sibling, true);
	readOrWrite(store, "session", toolsScope, "expanded", "call-1", "reset");
	assert.equal(readOrWrite(store, ...tool), undefined);
	assert.equal(readOrWrite(store, ...sibling), true);
});
