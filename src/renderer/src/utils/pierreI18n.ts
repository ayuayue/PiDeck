import { i18n, type DiffsI18nConfig, type DiffsMessageKey } from "@pierre/diffs";
import { getI18nLocale, onI18nLocaleChange, t, type SupportedLocale } from "../i18n";

const PIERRE_MESSAGE_KEYS: Record<DiffsMessageKey, Parameters<typeof t>[0]> = {
	unmodifiedLines: "editor.pierre.unmodifiedLines",
	unknownUnmodifiedLines: "editor.pierre.unknownUnmodifiedLines",
	loadingUnchangedLines: "editor.pierre.loadingUnchangedLines",
	failedToLoadUnchangedLines: "editor.pierre.failedToLoadUnchangedLines",
	expandAll: "editor.pierre.expandAll",
	expandLine: "editor.pierre.expandLine",
	noNewlineAtEndOfFile: "editor.pierre.noNewlineAtEndOfFile",
	acceptCurrentChange: "editor.pierre.acceptCurrentChange",
	acceptIncomingChange: "editor.pierre.acceptIncomingChange",
	acceptBoth: "editor.pierre.acceptBoth",
	searchPlaceholder: "editor.pierre.searchPlaceholder",
	replacePlaceholder: "editor.pierre.replacePlaceholder",
	noSearchResults: "editor.pierre.noSearchResults",
	searching: "editor.pierre.searching",
	searchResultCount: "editor.pierre.searchResultCount",
	searchResultPosition: "editor.pierre.searchResultPosition",
	matchCase: "editor.pierre.matchCase",
	wholeWord: "editor.pierre.wholeWord",
	regularExpression: "editor.pierre.regularExpression",
	replaceMatch: "editor.pierre.replaceMatch",
	replaceAllMatches: "editor.pierre.replaceAllMatches",
	previousMatch: "editor.pierre.previousMatch",
	nextMatch: "editor.pierre.nextMatch",
	closeSearch: "editor.pierre.closeSearch",
	toggleReplace: "editor.pierre.toggleReplace",
};

/** 构造 @pierre/diffs 的内置文案配置（所有键均来自 PiDeck 词典，避免硬编码）。 */
export function buildPierreI18nConfig(locale: SupportedLocale = getI18nLocale()): DiffsI18nConfig {
	const effectiveLocale = locale === "pseudo" ? "en-US" : locale;
	const messages = {} as Record<DiffsMessageKey, string>;
	for (const [pierreKey, copyKey] of Object.entries(PIERRE_MESSAGE_KEYS) as Array<[DiffsMessageKey, Parameters<typeof t>[0]]>) {
		messages[pierreKey] = t(copyKey);
	}
	return { locale: effectiveLocale, messages };
}

/** 立即将当前 PiDeck 语言同步至 @pierre/diffs 全局 i18n 实例。 */
export function syncPierreI18n(): void {
	i18n.set(buildPierreI18nConfig(getI18nLocale()));
}

let subscribed = false;

/** 幂等初始化 @pierre/diffs 文案同步并监听语言切换（仅在懒加载编辑器/Diff chunk 内调用）。 */
export function ensurePierreI18nSynced(): void {
	syncPierreI18n();
	if (subscribed) return;
	subscribed = true;
	onI18nLocaleChange(() => {
		syncPierreI18n();
	});
}
