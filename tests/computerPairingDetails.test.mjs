import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { ComputerPairingDetails } = loadTsCommonJs("src/renderer/src/components/app/settings/ComputerPairingDetails.tsx", {
	stubs: {
		"../../../i18n": { t: (key, args) => key + (args?.seconds ?? "") },
		"../../../utils/clipboard": {},
		"../../../utils/notice": {},
	},
});
const { publicRelayBase, normalizeMobileServer } = loadTsCommonJs("src/shared/publicMobileRelay.ts");
const address = publicRelayBase("a".repeat(64));
const code = "b".repeat(43);
const render = (invite) => renderToStaticMarkup(createElement(ComputerPairingDetails, { address, invite, now: 1000, disabled: false, onAction() {} }));

test("远程电脑显示可直接配对的完整中继地址和独立的一次性配对码，而非手机 URI", () => {
	const html = render({ baseURL: address, code, uri: "pideck://pair?example", expiresAt: 120500 });
	const values = [...html.matchAll(/<code\b[^>]*>([^<]+)<\/code>/g)].map((match) => match[1]);
	assert.deepEqual(values, [address, code]);
	assert.equal(normalizeMobileServer(values[0]), address);
	assert.equal(html.match(/aria-label="common.copy /g)?.length, 2);
	assert.match(html, /computers.expires120/);
	assert.match(html, /computers.cancel/);
	assert.doesNotMatch(html, /pideck:|computers.create/);
});

test("没有有效邀请时仍可复制地址和生成新配对码", () => {
	const html = render(undefined);
	assert.ok(html.includes(address));
	assert.equal(html.match(/aria-label="common.copy /g)?.length, 1);
	assert.match(html, /computers.create/);
	assert.doesNotMatch(html, /computers.once|computers.cancel|computers.expires/);
});
