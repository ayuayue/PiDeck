import { Buffer } from "node:buffer";
import type { FetchedModel } from "../../shared/types/fetchedModel";
import type { MainProcessTranslationKey } from "../../shared/i18n/mainProcessCopy";
import { sortModelRows } from "../../shared/modelOrder";
import { getAppLogger } from "../logging/sharedLogger";
import { modelHttpRequest } from "../modelHttp/request";
import type { ConfigProxyTarget } from "../sessions/sessionProxyPolicy";
import { needsSessionBaseUrlVersionHint, suggestNormalizedBaseUrl } from "./baseUrlPath";
import type { ConfigCopy, TestRequest } from "./configModelTypes";

const MODEL_LIST_TIMEOUT_MS = 10_000;
const MODEL_LIST_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MODEL_LIST_MAX_PAGES = 20;
const MODEL_LIST_TOTAL_TIMEOUT_MS = 30_000;
// These protocols have no generic model/deployment listing; do not probe OpenAI-shaped URLs.
const NO_MODEL_LIST_APIS = new Set(["azure-openai-responses", "google-vertex", "google-interactions", "bedrock-converse-stream", "pi-messages"]);

/** Existing ConfigManager helpers retain request construction, API aliases and secret redaction. */
export interface ProviderModelListingOptions {
	baseUrl: string;
	apiType?: string;
	normalizedApi: string;
	proxyTarget?: ConfigProxyTarget;
	buildRequests: () => TestRequest[];
	parseModels: (body: unknown) => FetchedModel[];
	redactUrl: (url: string) => string;
	translate: ConfigCopy;
}

export interface ProviderModelListingResult {
	success: boolean;
	models?: FetchedModel[];
	error?: string;
	debugDetails?: string;
	requestUrl?: string;
	sessionBaseUrlNeedsVersion?: boolean;
	suggestedBaseUrl?: string;
}

/** Redact URL query values as well as explicit key spellings (form encoding uses `+`). */
function redactSensitiveText(value: string, redactUrl: (url: string) => string): string {
	return redactUrl(value).replace(/([?&](?:key|api[_-]?key|token|access_token|pageToken|after_id)=)[^&#\s]*/gi, "$1***");
}

/** Classify only known network codes; raw provider/network text must never cross IPC. */
function networkFailureKey(detail: string): MainProcessTranslationKey {
	if (/ERR_SSL|ERR_CERT|SSL_ERROR/i.test(detail)) return "mainConfig.fetchTlsBlocked";
	if (/ERR_CONNECTION_TIMED_OUT|ERR_TIMED_OUT|ETIMEDOUT|ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED/i.test(detail)) return "mainConfig.fetchUnreachable";
	return "mainConfig.fetchModelsFailed";
}

type PageCursor = { cursor?: string; error?: string };

/**
 * Follow only official cursor contracts, never guessed next URLs or OpenAI-compatible fields.
 * Google: https://ai.google.dev/api/rest/v1beta/models/list
 * Anthropic: https://github.com/anthropics/anthropic-sdk-typescript/blob/main/src/core/pagination.ts
 * (Models.list uses Page<ModelInfo>, with last_id -> after_id when has_more is true.)
 */
function pageCursor(body: unknown, api: string): PageCursor {
	if (!body || typeof body !== "object" || Array.isArray(body)) return {};
	if (api === "google-generative-ai" && "nextPageToken" in body) {
		const token = body.nextPageToken;
		if (token === undefined || token === null || token === "") return {};
		if (typeof token !== "string" || !token.trim()) return { error: "Google model pagination returned an invalid cursor" };
		return { cursor: token };
	}
	if (api === "anthropic-messages" && "has_more" in body) {
		if (typeof body.has_more !== "boolean") return { error: "Anthropic model pagination returned an invalid has_more flag" };
		if (body.has_more === true) {
			if (!("last_id" in body) || typeof body.last_id !== "string" || !body.last_id.trim()) return { error: "Anthropic model pagination is missing a valid last_id cursor" };
			return { cursor: body.last_id };
		}
	}
	return {};
}

/** Fetch complete candidate listings; fallback never resets the whole-listing resource budget. */
export async function fetchProviderModelListing(options: ProviderModelListingOptions): Promise<ProviderModelListingResult> {
	const { baseUrl, apiType, normalizedApi, proxyTarget, buildRequests, parseModels, redactUrl, translate } = options;
	const requestedApi = typeof apiType === "string" ? apiType.trim() : "";
	if (NO_MODEL_LIST_APIS.has(requestedApi)) {
		return {
			success: false,
			error: translate("mainConfig.fetchModelsUnsupportedApi", { api: requestedApi }),
			debugDetails: `api "${requestedApi}" has no generic model listing endpoint`,
		};
	}
	let lastError: string | undefined;
	let lastDebugDetails: string | undefined;
	let lastRequestUrl: string | undefined;
	const requests = buildRequests();
	const startedAt = Date.now();
	let totalResponseBytes = 0;
	let totalRequests = 0;
	requestLoop: for (const request of requests) {
		const pageModels: FetchedModel[] = [];
		const seenCursors = new Set<string>();
		let pageUrl = request.url;
		while (true) {
			const remainingMs = MODEL_LIST_TOTAL_TIMEOUT_MS - (Date.now() - startedAt);
			if (remainingMs <= 0) {
				lastError = translate("mainConfig.fetchTimeout");
				lastDebugDetails = `Model list pagination exceeded ${MODEL_LIST_TOTAL_TIMEOUT_MS}ms`;
				break requestLoop;
			}
			if (totalRequests >= MODEL_LIST_MAX_PAGES) {
				lastError = translate("mainConfig.fetchModelsFailed");
				lastDebugDetails = "Model list pagination page limit exceeded";
				break requestLoop;
			}
			totalRequests += 1;
			lastRequestUrl = redactSensitiveText(pageUrl, redactUrl);
			// Chromium transport retains desktop proxy semantics and refuses credential-bearing redirects.
			const result = await modelHttpRequest(pageUrl, {
				method: request.method ?? "GET",
				headers: request.headers,
				timeoutMs: Math.min(MODEL_LIST_TIMEOUT_MS, remainingMs),
				maxBytes: MODEL_LIST_MAX_RESPONSE_BYTES,
				...(proxyTarget ? { proxyTarget } : {}),
			});
			if ("error" in result) {
				if (result.error === "timeout") {
					lastError = translate("mainConfig.fetchTimeout");
					continue requestLoop;
				}
				const detail = result.detail ?? "";
				void getAppLogger()?.error("config", "Provider model list request failed", { error: redactSensitiveText(detail, redactUrl) });
				lastError = translate(networkFailureKey(detail));
				continue requestLoop;
			}
			// Count all HTTP bodies, including failed candidates; fallback cannot replenish this budget.
			totalResponseBytes += Buffer.byteLength(result.raw, "utf8");
			if (totalResponseBytes > MODEL_LIST_MAX_RESPONSE_BYTES) {
				lastDebugDetails = `Model list pagination exceeds ${MODEL_LIST_MAX_RESPONSE_BYTES} total bytes`;
				void getAppLogger()?.warn("config", "Provider model list pages exceed total response cap", { requestUrl: lastRequestUrl });
				lastError = translate("mainConfig.fetchModelsFailed");
				break requestLoop;
			}
			if (result.status < 200 || result.status >= 300) {
				lastDebugDetails = `HTTP ${result.status}: ${redactSensitiveText(result.statusText, redactUrl)}`;
				void getAppLogger()?.warn("config", "Provider model list request failed", { status: result.status, requestUrl: lastRequestUrl });
				lastError = translate("mainConfig.fetchModelsFailed");
				continue requestLoop;
			}
			// WAFs can return HTTP 200 HTML; classify before parsing to retain actionable errors.
			const contentType = result.header("content-type") ?? "";
			if (/text\/html/i.test(contentType)) {
				lastDebugDetails = `HTTP ${result.status} text/html (WAF/anti-bot page)`;
				void getAppLogger()?.warn("config", "Provider returned an HTML page instead of JSON", { requestUrl: lastRequestUrl, contentType: redactUrl(contentType) });
				lastError = translate("mainConfig.fetchBlockedByHtml");
				continue requestLoop;
			}
			if (result.truncated) {
				lastDebugDetails = `HTTP ${result.status} body exceeds ${MODEL_LIST_MAX_RESPONSE_BYTES} bytes`;
				void getAppLogger()?.warn("config", "Provider model list response exceeds cap", { requestUrl: lastRequestUrl });
				lastError = translate("mainConfig.fetchModelsFailed");
				continue requestLoop;
			}
			let body: unknown;
			try {
				body = JSON.parse(result.raw);
			} catch {
				lastDebugDetails = `HTTP ${result.status} non-JSON body`;
				lastError = translate("mainConfig.fetchBlockedByHtml");
				continue requestLoop;
			}
			pageModels.push(...parseModels(body));
			const { cursor, error } = pageCursor(body, normalizedApi);
			if (error) {
				lastError = translate("mainConfig.fetchModelsFailed");
				lastDebugDetails = error;
				break requestLoop;
			}
			if (cursor !== undefined) {
				if (seenCursors.has(cursor)) {
					lastError = translate("mainConfig.fetchModelsFailed");
					// A broken cursor chain is a protocol error, not evidence that another
					// endpoint will work. Never expose the cursor or return partial models.
					lastDebugDetails = "Model list pagination repeated cursor";
					break requestLoop;
				}
				seenCursors.add(cursor);
				const nextUrl = new URL(pageUrl);
				nextUrl.searchParams.set(normalizedApi === "google-generative-ai" ? "pageToken" : "after_id", cursor);
				pageUrl = nextUrl.toString();
				continue;
			}
			// Sort the complete listing once; preserve duplicate ids exactly as reported.
			const models = sortModelRows(pageModels);
			if (models.length === 0) {
				lastError = translate("mainConfig.emptyModelList");
				continue requestLoop;
			}
			// Anthropic adds its own version path in sessions; preserve the original API for hints.
			return {
				success: true,
				models,
				requestUrl: lastRequestUrl,
				sessionBaseUrlNeedsVersion: needsSessionBaseUrlVersionHint(baseUrl, request.url, apiType),
				suggestedBaseUrl: suggestNormalizedBaseUrl(baseUrl, request.url, apiType) ?? undefined,
			};
		}
	}
	return {
		success: false,
		error: lastError ?? translate("mainConfig.fetchModelsFailed"),
		...(lastDebugDetails ? { debugDetails: lastDebugDetails } : {}),
		requestUrl: lastRequestUrl,
		sessionBaseUrlNeedsVersion: needsSessionBaseUrlVersionHint(baseUrl, lastRequestUrl, apiType),
		suggestedBaseUrl: suggestNormalizedBaseUrl(baseUrl, lastRequestUrl, apiType) ?? undefined,
	};
}
