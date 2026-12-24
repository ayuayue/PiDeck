import type { ImageContent } from "../../../shared/types";
import type { BrowserAnnotation } from "../../../shared/types/browserAnnotation";
import { serializeBrowserAnnotationContext } from "../../../shared/browserAnnotation";
import { buildQuoteToken, createQuoteId, extractQuoteTokens, pruneUnreferencedQuotes, type QuoteSnippet } from "../components/session/composer/quoteChip";
import { attachmentBytes, COMPOSER_ATTACHMENT_BUDGET_BYTES } from "./composerImages";

export type PlanBrowserAnnotationConversationInput = {
	annotations: readonly BrowserAnnotation[];
	existingDraft: string;
	existingQuotes: Readonly<Record<string, QuoteSnippet>>;
	existingImages: readonly ImageContent[];
	/** 为每个批注生成 chip 展示标签（渲染层注入本地化文案，纯函数层不依赖 i18n）。 */
	labelFor: (annotation: BrowserAnnotation) => string;
	createId?: () => string;
	/** 测试可注入固定时间/预算，默认沿用 composer 的 32MB 总预算。 */
	now?: () => number;
	attachmentBudgetBytes?: number;
};

export type PlannedBrowserAnnotationConversation = {
	draft: string;
	quotes: Record<string, QuoteSnippet>;
	imagesToAdd: ImageContent[];
	skippedImages: number;
	count: number;
};

/**
 * 把批注批量带进当前会话草稿的纯逻辑：
 * - 每条批注 = `#q token`（可展开的自包含网页上下文） + 序号 + 用户评论原文；
 * - 原有草稿/引用快照保留，只清理不再被引用的旧快照；
 * - 所选局部截图按 composer 附件预算追加，超预算的跳过并计数（不静默丢）。
 */
export function planBrowserAnnotationConversation(input: PlanBrowserAnnotationConversationInput): PlannedBrowserAnnotationConversation | null {
	const usable = input.annotations.filter((annotation) => !annotation.stale && annotation.comment.trim().length > 0);
	if (usable.length === 0) return null;
	const createId = input.createId ?? createQuoteId;
	const now = input.now ?? (() => Date.now());
	const budget = input.attachmentBudgetBytes ?? COMPOSER_ATTACHMENT_BUDGET_BYTES;
	const snippets: QuoteSnippet[] = [];
	const lines: string[] = [];
	for (const annotation of usable) {
		const id = createId();
		const snippet: QuoteSnippet = {
			id,
			label: input.labelFor(annotation),
			text: serializeBrowserAnnotationContext(annotation),
			messageId: "browser-annotation",
			createdAt: now(),
		};
		snippets.push(snippet);
		const displayIndex = annotation.index > 0 ? annotation.index : snippets.length;
		lines.push(`${buildQuoteToken(id)} ${displayIndex}. ${annotation.comment.trim()}`);
	}
	const addition = lines.join("\n");
	const draft = input.existingDraft.trim() ? `${input.existingDraft.replace(/\s+$/, "")}\n\n${addition}` : addition;
	const referencedIds = new Set(extractQuoteTokens(draft).map((occurrence) => occurrence.id));
	const quotes: Record<string, QuoteSnippet> = { ...pruneUnreferencedQuotes({ ...input.existingQuotes }, referencedIds) };
	for (const snippet of snippets) quotes[snippet.id] = snippet;

	const imagesToAdd: ImageContent[] = [];
	let skippedImages = 0;
	let totalBytes = attachmentBytes(input.existingImages);
	for (const annotation of usable) {
		if (!annotation.screenshot) continue;
		const image: ImageContent = { type: "image", data: annotation.screenshot.data, mimeType: annotation.screenshot.mimeType };
		const bytes = attachmentBytes([image]);
		if (totalBytes + bytes > budget) {
			skippedImages += 1;
			continue;
		}
		totalBytes += bytes;
		imagesToAdd.push(image);
	}
	return { draft, quotes, imagesToAdd, skippedImages, count: usable.length };
}
