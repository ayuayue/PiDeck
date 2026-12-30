import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { rpcPanelFixture } from "./helpers/rpcPanelFixture.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const panel = readFileSync("src/renderer/src/components/workspace/RpcLogPanel.tsx", "utf8");

test("switching RPC log auto-scroll off also disables a later relock", () => {
	const fixture = rpcPanelFixture();
	const { RpcLogPanel } = loadTsCommonJs("src/renderer/src/components/workspace/RpcLogPanel.tsx", fixture.options);
	const mounted = fixture.render(RpcLogPanel);
	let pauses = 0;
	mounted.viewport.ref.current = { pauseFollow: () => pauses++ };
	mounted.toggle.onClick();
	assert.equal(fixture.render(RpcLogPanel).viewport.openAtEnd, false);
	mounted.viewport.onFollowChange(false);
	fixture.render(RpcLogPanel);
	mounted.viewport.onFollowChange(true);
	fixture.render(RpcLogPanel);
	assert.equal(pauses, 2);
	fixture.unmount();
	assert.match(panel, /if \(!autoScroll && following\) viewportRef\.current\?\.pauseFollow\(\);/);
	assert.match(panel, /\}, \[autoScroll, following\]\);/);
});
