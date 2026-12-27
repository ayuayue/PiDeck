/**
 * Bounded singleton Shiki plugin for Streamdown code blocks.
 *
 * Replaces `@streamdown/code`, whose internal Maps retain every highlighted
 * streaming snapshot forever (no LRU, byte cap, or TTL) and create a separate
 * Shiki Highlighter instance per (language, theme pair).
 */
import { bundledLanguages, bundledLanguagesInfo, createHighlighter, type BundledLanguage, type Highlighter, type TokensResult } from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import type { CodeHighlighterPlugin, HighlightOptions, ThemeInput } from "streamdown";
import { registerStreamdownCodeCacheSweeper } from "./streamdownCodeCacheSweep";

type HighlightResult = TokensResult;

export const STREAMDOWN_CODE_CACHE_MAX_ENTRIES = 120;
export const STREAMDOWN_CODE_CACHE_MAX_BYTES = 8 * 1024 * 1024;
export const STREAMDOWN_CODE_CACHE_TTL_MS = 15 * 60 * 1000;

const TOKEN_OVERHEAD_BYTES = 64;
const HTML_STYLE_ESTIMATE_BYTES = 64;
const LINE_OVERHEAD_BYTES = 16;

export interface BoundedHighlightCacheOptions {
	maxEntries: number;
	maxBytes: number;
	/** <= 0 disables TTL expiration. */
	ttlMs: number;
	now?: () => number;
}

export interface BoundedHighlightCache {
	get(key: string): HighlightResult | undefined;
	put(key: string, result: HighlightResult): boolean;
	size(): number;
	bytes(): number;
	sweepExpired(at?: number): number;
	clear(): void;
}

interface CacheEntry {
	result: HighlightResult;
	bytes: number;
	storedAt: number;
}

/**
 * Conservative byte estimate for a Shiki `TokensResult`.
 * Counts content in UTF-16 bytes plus fixed overhead per token/line and optional htmlStyle.
 */
export function estimateHighlightResultBytes(result: HighlightResult): number {
	let bytes = 0;
	for (const line of result.tokens) {
		bytes += LINE_OVERHEAD_BYTES;
		for (const token of line) {
			bytes += TOKEN_OVERHEAD_BYTES + token.content.length * 2;
			const style: unknown = token.htmlStyle;
			if (style) {
				bytes += typeof style === "string" ? style.length * 2 : HTML_STYLE_ESTIMATE_BYTES;
			}
		}
	}
	return bytes;
}

export function createBoundedHighlightCache(options: BoundedHighlightCacheOptions): BoundedHighlightCache {
	const { maxEntries, maxBytes, ttlMs, now = Date.now } = options;
	const entries = new Map<string, CacheEntry>();
	let totalBytes = 0;

	function remove(key: string): void {
		const entry = entries.get(key);
		if (!entry) return;
		entries.delete(key);
		totalBytes -= entry.bytes;
	}

	function isExpired(entry: CacheEntry, at: number): boolean {
		return ttlMs > 0 && at - entry.storedAt >= ttlMs;
	}

	function trim(): void {
		while (entries.size > maxEntries || totalBytes > maxBytes) {
			const oldestKey = entries.keys().next().value;
			if (oldestKey === undefined) return;
			remove(oldestKey);
		}
	}

	return {
		get(key) {
			const entry = entries.get(key);
			if (!entry) return undefined;
			if (isExpired(entry, now())) {
				remove(key);
				return undefined;
			}
			// Promote hit to MRU tail.
			entries.delete(key);
			entries.set(key, entry);
			return entry.result;
		},
		put(key, result) {
			remove(key);
			const at = now();
			for (const [existingKey, entry] of entries) {
				if (isExpired(entry, at)) remove(existingKey);
			}
			if (maxEntries <= 0 || maxBytes <= 0) return false;
			const bytes = estimateHighlightResultBytes(result);
			if (bytes > maxBytes) return false;
			entries.set(key, { result, bytes, storedAt: at });
			totalBytes += bytes;
			trim();
			return true;
		},
		size: () => entries.size,
		bytes: () => totalBytes,
		sweepExpired(at = now()) {
			let removed = 0;
			for (const [key, entry] of entries) {
				if (!isExpired(entry, at)) continue;
				remove(key);
				removed += 1;
			}
			return removed;
		},
		clear() {
			entries.clear();
			totalBytes = 0;
		},
	};
}

/** FNV-1a 32-bit hash over the full code string to prevent prefix/suffix collisions. */
function fnv1aHash(input: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < input.length; i += 1) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(36);
}

function themeNameOf(theme: ThemeInput): string {
	return typeof theme === "string" ? theme : (theme.name ?? "custom");
}

function buildCacheKey(code: string, lang: string, lightTheme: string, darkTheme: string): string {
	const prefix = code.slice(0, 100);
	const suffix = code.length > 100 ? code.slice(-100) : "";
	return `${lang}:${lightTheme}:${darkTheme}:${code.length}:${fnv1aHash(code)}:${prefix}:${suffix}`;
}

const langAliasMap: Record<string, string> = Object.fromEntries(bundledLanguagesInfo.flatMap((info) => (info.aliases ?? []).map((alias) => [alias, info.id])));
const supportedLanguageSet = new Set<string>(Object.keys(bundledLanguages));

function normalizeLanguage(language: string): string {
	const lower = language.trim().toLowerCase();
	return langAliasMap[lower] ?? lower;
}

const sharedTokenCache = createBoundedHighlightCache({
	maxEntries: STREAMDOWN_CODE_CACHE_MAX_ENTRIES,
	maxBytes: STREAMDOWN_CODE_CACHE_MAX_BYTES,
	ttlMs: STREAMDOWN_CODE_CACHE_TTL_MS,
});
registerStreamdownCodeCacheSweeper((at) => sharedTokenCache.sweepExpired(at));

const subscribersByKey = new Map<string, Set<(result: HighlightResult) => void>>();
const loadedThemes = new Set<string>();
const loadedLanguages = new Set<string>();
const themeLoads = new Map<string, Promise<void>>();
const languageLoads = new Map<string, Promise<void>>();
let singletonHighlighterPromise: Promise<Highlighter> | null = null;

function getSingletonHighlighter(): Promise<Highlighter> {
	if (!singletonHighlighterPromise) {
		const engine = createJavaScriptRegexEngine({ forgiving: true });
		singletonHighlighterPromise = createHighlighter({ themes: [], langs: [], engine }).catch((error) => {
			singletonHighlighterPromise = null;
			throw error;
		});
	}
	return singletonHighlighterPromise;
}

async function ensureThemeLoaded(highlighter: Highlighter, theme: ThemeInput): Promise<void> {
	const key = themeNameOf(theme);
	if (loadedThemes.has(key) || highlighter.getLoadedThemes().includes(key)) {
		loadedThemes.add(key);
		return;
	}
	let pending = themeLoads.get(key);
	if (!pending) {
		pending = Promise.resolve(highlighter.loadTheme(theme as Parameters<Highlighter["loadTheme"]>[0]))
			.then(() => {
				loadedThemes.add(key);
			})
			.finally(() => {
				themeLoads.delete(key);
			});
		themeLoads.set(key, pending);
	}
	await pending;
}

async function ensureLanguageLoaded(highlighter: Highlighter, lang: string): Promise<void> {
	if (lang === "text" || !supportedLanguageSet.has(lang)) return;
	if (loadedLanguages.has(lang) || highlighter.getLoadedLanguages().includes(lang)) {
		loadedLanguages.add(lang);
		return;
	}
	let pending = languageLoads.get(lang);
	if (!pending) {
		pending = Promise.resolve(highlighter.loadLanguage(lang as Parameters<Highlighter["loadLanguage"]>[0]))
			.then(() => {
				loadedLanguages.add(lang);
			})
			.finally(() => {
				languageLoads.delete(lang);
			});
		languageLoads.set(lang, pending);
	}
	await pending;
}

export interface BoundedCodePluginOptions {
	themes?: [ThemeInput, ThemeInput];
	cache?: BoundedHighlightCache;
}

const DEFAULT_THEMES: [ThemeInput, ThemeInput] = ["github-light", "github-dark"];

export function createBoundedCodePlugin(options: BoundedCodePluginOptions = {}): CodeHighlighterPlugin {
	const defaultThemes = options.themes ?? DEFAULT_THEMES;
	const cache = options.cache ?? sharedTokenCache;

	return {
		name: "shiki",
		type: "code-highlighter",
		supportsLanguage(language: BundledLanguage): boolean {
			return supportedLanguageSet.has(normalizeLanguage(language));
		},
		getSupportedLanguages(): BundledLanguage[] {
			return Array.from(supportedLanguageSet) as BundledLanguage[];
		},
		getThemes(): [ThemeInput, ThemeInput] {
			return defaultThemes;
		},
		highlight({ code, language, themes }: HighlightOptions, callback?: (result: HighlightResult) => void): HighlightResult | null {
			const lang = normalizeLanguage(language);
			const lightTheme = themeNameOf(themes[0]);
			const darkTheme = themeNameOf(themes[1]);
			const key = buildCacheKey(code, lang, lightTheme, darkTheme);
			const cached = cache.get(key);
			if (cached) return cached;

			const existingSubscribers = subscribersByKey.get(key);
			if (callback) {
				if (existingSubscribers) {
					existingSubscribers.add(callback);
					return null;
				}
				subscribersByKey.set(key, new Set([callback]));
			} else if (existingSubscribers) {
				return null;
			}

			const targetLang = supportedLanguageSet.has(lang) ? lang : "text";
			void getSingletonHighlighter()
				.then(async (highlighter) => {
					await Promise.all([ensureThemeLoaded(highlighter, themes[0]), ensureThemeLoaded(highlighter, themes[1]), ensureLanguageLoaded(highlighter, targetLang)]);
					const activeLang: BundledLanguage = (highlighter.getLoadedLanguages().includes(targetLang) ? targetLang : "text") as BundledLanguage;
					const result = highlighter.codeToTokens(code, {
						lang: activeLang,
						themes: { light: lightTheme, dark: darkTheme },
					});
					cache.put(key, result);
					const subscribers = subscribersByKey.get(key);
					if (subscribers) {
						for (const notify of subscribers) notify(result);
					}
				})
				.catch((error) => {
					console.error("[Streamdown Code] Failed to highlight code:", error);
				})
				.finally(() => {
					subscribersByKey.delete(key);
				});
			return null;
		},
	};
}

export const boundedCodePlugin: CodeHighlighterPlugin = createBoundedCodePlugin();

export function clearStreamdownCodeCache(): void {
	sharedTokenCache.clear();
}
