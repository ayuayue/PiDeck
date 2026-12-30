import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const panel = readFileSync("src/renderer/src/components/workspace/RpcLogPanel.tsx", "utf8");

test("switching RPC log auto-scroll off also disables a later relock", () => {
	assert.match(panel, /if \(!autoScroll && following\) viewportRef\.current\?\.pauseFollow\(\);/);
	assert.match(panel, /\}, \[autoScroll, following\]\);/);
});
