import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const RealURL = globalThis.URL;

function loadParser(transformCustomSchemeUrl) {
	// Only custom schemes misbehave in affected WebViews; https URLs still use standard parsing.
	class WebViewURL extends RealURL {
		constructor(input, base) {
			const text = String(input);
			if (/^pideck:/i.test(text)) {
				const replacement = transformCustomSchemeUrl(text);
				if (replacement instanceof Error) throw replacement;
				if (replacement && typeof replacement === "object") return replacement;
			}
			super(text, base);
		}
	}
	return loadTsCommonJs("src/renderer/src/mobile/mobileConnection.ts", { globals: { URL: WebViewURL } }).parseMobileInvitation;
}

const dns = "win-9hob0d8defg.tailefc555.ts.net";
const origin = `https://${dns}:18443`;
const code43 = "quhmC3AWARcRJSG2nWZO3BCxiUtmr2PID7eL9VwifyE";
const uri = (query) => `pideck://pair?${query}`;

test("invitation URI parses even when a WebView parses custom schemes non-standardly", () => {
	// Legacy KURL-style parser: host is empty and "//pair" lands in pathname.
	const parseLegacyFields = loadParser((text) => {
		const url = new RealURL(text);
		return { protocol: "pideck:", host: "", hostname: "", username: "", password: "", pathname: "//pair", hash: url.hash, searchParams: new url.searchParams.constructor() };
	});
	const check = (actual, expected) => {
		assert.equal(actual.origin, expected.origin);
		assert.equal(actual.code, expected.code);
	};
	check(parseLegacyFields(uri(`url=${encodeURIComponent(origin)}&code=${code43}`)), { origin, code: code43 });
	check(parseLegacyFields(uri(`code=12345678&url=${encodeURIComponent(origin)}`)), { origin, code: "12345678" });
	check(parseLegacyFields(`  ${uri(`url=${encodeURIComponent(origin)}&code=${code43}`)}\n`), { origin, code: code43 });

	// WebView that rejects non-http(s) URLs outright with `new URL`.
	const parseRejectsCustom = loadParser(() => new TypeError("Invalid URL"));
	check(parseRejectsCustom(uri(`url=${encodeURIComponent(origin)}&code=${code43}`)), { origin, code: code43 });
});

test("invitation parser keeps strict query and HTTPS origin boundaries in every WebView", () => {
	for (const parse of [loadParser((text) => text), loadParser(() => ({ protocol: "pideck:", host: "", pathname: "//pair", hash: "", searchParams: {} })), loadParser(() => new TypeError("Invalid URL"))]) {
		// Official relay base path stays accepted.
		const relay = "https://pideck-relay.caoayu.eu.org/h/" + "a".repeat(64);
		assert.equal(parse(uri(`url=${encodeURIComponent(relay)}&code=12345678`)).origin, relay);

		const invalid = [
			`https://desktop.test/?code=12345678`,
			uri(`url=${encodeURIComponent(origin)}`),
			uri(`code=${code43}`),
			uri(`url=${encodeURIComponent(origin)}&code=${code43}&v=2`),
			uri(`url=${encodeURIComponent(origin)}&url=${encodeURIComponent(origin)}&code=${code43}`),
			uri(`url=${encodeURIComponent(origin)}&code=12345678&code=12345678`),
			uri(`url=${encodeURIComponent(origin)}&code=1234567`),
			uri(`url=${encodeURIComponent(origin)}&code=1234567a`),
			uri(`url=${encodeURIComponent(origin)}&code=`),
			uri(`url=${encodeURIComponent(origin)}&code=${code43}#frag`),
			uri(`url=${encodeURIComponent(origin)}&code=${code43}&`),
			"pideck://user:pw@pair?url=" + encodeURIComponent(origin) + `&code=${code43}`,
			"pideck://pair/extra?url=" + encodeURIComponent(origin) + `&code=${code43}`,
			"pideck://pair/?url=" + encodeURIComponent(origin) + `&code=${code43}`,
			uri(`url=${encodeURIComponent("http://" + dns + ":18443")}&code=${code43}`),
			uri(`url=${encodeURIComponent(origin + "?x=1")}&code=${code43}`),
			uri(`url=${encodeURIComponent(origin + "/path")}&code=${code43}`),
			uri(`url=%ZZ&code=${code43}`),
		];
		for (const value of invalid) {
			assert.throws(() => parse(value), /Invalid mobile invitation|requires a clean HTTPS/, `should reject: ${value}`);
		}
	}
});
