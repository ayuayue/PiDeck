import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const EXPECTED_KEYS = [
	"unmodifiedLines",
	"unknownUnmodifiedLines",
	"loadingUnchangedLines",
	"failedToLoadUnchangedLines",
	"expandAll",
	"expandLine",
	"noNewlineAtEndOfFile",
	"acceptCurrentChange",
	"acceptIncomingChange",
	"acceptBoth",
	"searchPlaceholder",
	"replacePlaceholder",
	"noSearchResults",
	"searching",
	"searchResultCount",
	"searchResultPosition",
	"matchCase",
	"wholeWord",
	"regularExpression",
	"replaceMatch",
	"replaceAllMatches",
	"previousMatch",
	"nextMatch",
	"closeSearch",
	"toggleReplace",
];

test("buildPierreI18nConfig maps all 25 DiffsMessageKey entries across zh-CN / zh-TW / en-US and syncs on locale change", async () => {
	const i18nApp = loadTsCommonJs("src/renderer/src/i18n.ts");
	await i18nApp.ensureI18nLocale("zh-TW");
	await i18nApp.ensureI18nLocale("en-US");

	const captured = [];
	const pierreI18nMock = {
		set: (cfg) => captured.push(cfg),
	};
	const { buildPierreI18nConfig, ensurePierreI18nSynced } = loadTsCommonJs("src/renderer/src/utils/pierreI18n.ts", {
		stubs: {
			"@pierre/diffs": { i18n: pierreI18nMock },
			"../i18n": i18nApp,
		},
	});

	for (const locale of ["zh-CN", "zh-TW", "en-US"]) {
		i18nApp.setI18nLocale(locale);
		const cfg = buildPierreI18nConfig(locale);
		assert.equal(cfg.locale, locale);
		for (const key of EXPECTED_KEYS) {
			assert.equal(typeof cfg.messages[key], "string", `${locale} missing ${key}`);
			assert.ok(cfg.messages[key].length > 0, `${locale} empty ${key}`);
		}
		assert.match(cfg.messages.unmodifiedLines, /\{count\}/);
		assert.match(cfg.messages.searchResultCount, /\{count\}/);
		assert.match(cfg.messages.searchResultPosition, /\{index\}.*\{count\}/);
	}

	// Verify real @pierre/diffs i18n compiles our messages cleanly without syntax errors
	const realPierre = await import("@pierre/diffs");
	i18nApp.setI18nLocale("zh-CN");
	realPierre.i18n.set(buildPierreI18nConfig("zh-CN"));
	assert.equal(realPierre.i18n.t("unmodifiedLines", { count: 12 }), "12 行未更改");
	assert.equal(realPierre.i18n.t("searchResultPosition", { index: 2, count: 5 }), "2/5");

	// Verify onI18nLocaleChange live re-syncs
	captured.length = 0;
	ensurePierreI18nSynced();
	assert.equal(captured.length, 1);
	i18nApp.setI18nLocale("en-US");
	assert.equal(captured.length, 2);
	assert.equal(captured[1].locale, "en-US");
	assert.equal(captured[1].messages.searchPlaceholder, "Search");
	i18nApp.setI18nLocale("zh-TW");
	assert.equal(captured.length, 3);
	assert.equal(captured[2].locale, "zh-TW");
	assert.match(captured[2].messages.unmodifiedLines, /未更改/);
});
