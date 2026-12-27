import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function makeResult(text, htmlStyle) {
	return {
		tokens: [[{ content: text, offset: 0, ...(htmlStyle !== undefined ? { htmlStyle } : {}) }]],
	};
}

function loadPluginModule(stubs) {
	return loadTsCommonJs("src/renderer/src/components/session/markdown/boundedCodePlugin.ts", { stubs });
}

test("bounded highlight cache enforces LRU maxEntries and maxBytes and skips oversized entries", () => {
	let now = 1_000;
	const { createBoundedHighlightCache, estimateHighlightResultBytes } = loadPluginModule({
		shiki: { bundledLanguages: {}, bundledLanguagesInfo: [], createHighlighter: async () => ({}) },
		"shiki/engine/javascript": { createJavaScriptRegexEngine: () => ({}) },
	});
	const unit = makeResult("abcd");
	const unitBytes = estimateHighlightResultBytes(unit);
	const cache = createBoundedHighlightCache({ maxEntries: 2, maxBytes: unitBytes * 2, ttlMs: 10_000, now: () => now });

	assert.equal(cache.put("a", unit), true);
	assert.equal(cache.put("b", unit), true);
	assert.equal(cache.size(), 2);
	// Touch "a" so "b" becomes LRU
	assert.ok(cache.get("a"));
	assert.equal(cache.put("c", unit), true);
	assert.equal(cache.get("b"), undefined);
	assert.ok(cache.get("a"));
	assert.ok(cache.get("c"));

	// Oversized single entry is rejected without evicting existing entries
	const huge = makeResult("x".repeat(500));
	assert.equal(cache.put("huge", huge), false);
	assert.equal(cache.get("huge"), undefined);
	assert.equal(cache.size(), 2);

	// Byte-budget eviction when adding a smaller-than-max but larger-than-remaining item
	const tightCache = createBoundedHighlightCache({ maxEntries: 10, maxBytes: unitBytes * 2, ttlMs: 10_000, now: () => now });
	const medium = makeResult("0123456789abcdef");
	assert.equal(tightCache.put("old", unit), true);
	assert.equal(tightCache.put("mid", medium), true);
	assert.ok(tightCache.bytes() <= unitBytes * 2);
	assert.equal(tightCache.get("old"), undefined);
	assert.ok(tightCache.get("mid"));
});

test("bounded highlight cache expires entries on get and sweepExpired", () => {
	let now = 1_000;
	const { createBoundedHighlightCache } = loadPluginModule({
		shiki: { bundledLanguages: {}, bundledLanguagesInfo: [], createHighlighter: async () => ({}) },
		"shiki/engine/javascript": { createJavaScriptRegexEngine: () => ({}) },
	});
	const cache = createBoundedHighlightCache({ maxEntries: 10, maxBytes: 100_000, ttlMs: 5_000, now: () => now });
	cache.put("first", makeResult("one"));
	now += 3_000;
	cache.put("second", makeResult("two"));
	now += 2_500;
	assert.equal(cache.sweepExpired(), 1);
	assert.equal(cache.get("first"), undefined);
	assert.ok(cache.get("second"));
	now += 3_000;
	assert.equal(cache.get("second"), undefined);
	assert.equal(cache.size(), 0);
});

test("bounded code plugin reuses one singleton highlighter and avoids hash collisions", async () => {
	let createHighlighterCalls = 0;
	const loadedLangs = new Set();
	const loadedThemes = new Set();
	const loadLanguageCalls = [];
	const mockHighlighter = {
		getLoadedLanguages: () => [...loadedLangs],
		getLoadedThemes: () => [...loadedThemes],
		loadLanguage: async (lang) => {
			loadLanguageCalls.push(lang);
			loadedLangs.add(lang);
		},
		loadTheme: async (theme) => {
			loadedThemes.add(typeof theme === "string" ? theme : theme.name);
		},
		codeToTokens: (code, opts) => makeResult(`${opts.lang}:${code}`),
	};
	const mod = loadPluginModule({
		shiki: {
			bundledLanguages: { ts: () => null, js: () => null, py: () => null },
			bundledLanguagesInfo: [
				{ id: "ts", aliases: ["typescript"] },
				{ id: "js", aliases: ["javascript"] },
				{ id: "py", aliases: ["python"] },
			],
			createHighlighter: async () => {
				createHighlighterCalls += 1;
				return mockHighlighter;
			},
		},
		"shiki/engine/javascript": { createJavaScriptRegexEngine: () => ({}) },
	});
	mod.clearStreamdownCodeCache();

	const highlightAsync = (code, language) =>
		new Promise((resolve) => {
			const sync = mod.boundedCodePlugin.highlight({ code, language, themes: ["github-light", "github-dark"] }, resolve);
			if (sync) resolve(sync);
		});

	const rTs = await highlightAsync("const a = 1;", "typescript");
	const rJs = await highlightAsync("const b = 2;", "javascript");
	const rPy = await highlightAsync("x = 3", "python");

	assert.equal(createHighlighterCalls, 1, "must reuse a single Shiki highlighter across languages");
	assert.deepEqual(loadLanguageCalls.sort(), ["js", "py", "ts"]);
	assert.equal(rTs.tokens[0][0].content, "ts:const a = 1;");
	assert.equal(rJs.tokens[0][0].content, "js:const b = 2;");
	assert.equal(rPy.tokens[0][0].content, "py:x = 3");

	// Same length, identical first 100 and last 100 chars, different middle
	const head = "a".repeat(120);
	const tail = "z".repeat(120);
	const res1 = await highlightAsync(`${head}MIDDLE_1${tail}`, "ts");
	const res2 = await highlightAsync(`${head}MIDDLE_2${tail}`, "ts");
	assert.notEqual(res1.tokens[0][0].content, res2.tokens[0][0].content, "same prefix/suffix code blocks must not collide");
});

test("bounded code plugin registers sweeper in zero-dependency registry", async () => {
	let now = 1_000;
	const sweepRegistry = loadTsCommonJs("src/renderer/src/components/session/markdown/streamdownCodeCacheSweep.ts");
	assert.equal(sweepRegistry.sweepExpiredStreamdownCodeCache(now), 0);

	// Load boundedCodePlugin into a shared cache context with mocked registry
	let registered = null;
	loadTsCommonJs("src/renderer/src/components/session/markdown/boundedCodePlugin.ts", {
		stubs: {
			shiki: { bundledLanguages: {}, bundledLanguagesInfo: [], createHighlighter: async () => ({}) },
			"shiki/engine/javascript": { createJavaScriptRegexEngine: () => ({}) },
			"./streamdownCodeCacheSweep": {
				registerStreamdownCodeCacheSweeper: (fn) => {
					registered = fn;
				},
			},
		},
	});
	assert.equal(typeof registered, "function");
	assert.equal(registered(now), 0);
});
