import type { ImageContent } from "../../../shared/types";
import type { BrowserAnnotation, BrowserAnnotationPage, BrowserAnnotationTarget } from "../../../shared/types/browserAnnotation";
import { serializeBrowserAnnotationContext } from "../../../shared/browserAnnotation";
import { buildQuoteToken, createQuoteId, extractQuoteTokens, formatQuoteBlock, pruneUnreferencedQuotes, type QuoteSnippet } from "../components/session/composer/quoteChip";
import { attachmentBytes, COMPOSER_ATTACHMENT_BUDGET_BYTES } from "./composerImages";

export type PlanBrowserQuoteInsertionInput = {
	target: BrowserAnnotationTarget;
	page: BrowserAnnotationPage;
	existingDraft: string;
	existingQuotes: Readonly<Record<string, QuoteSnippet>>;
	label: string;
	createId?: () => string;
	now?: () => number;
};

export type PlannedBrowserQuoteInsertion = {
	id: string;
	draft: string;
	quotes: Record<string, QuoteSnippet>;
};

/** 路线 A「引用」：往当前草稿插入一枚可展开的网页元素引用 chip（零弹窗，不占用批注列表）。 */
export function planBrowserQuoteInsertion(input: PlanBrowserQuoteInsertionInput): PlannedBrowserQuoteInsertion {
	const createId = input.createId ?? createQuoteId;
	const now = input.now ?? (() => Date.now());
	const id = createId();
	const token = buildQuoteToken(id);
	const base = input.existingDraft;
	const draft = !base.trim() ? `${token} ` : /\s$/.test(base) ? `${base}${token} ` : `${base} ${token} `;
	const referencedIds = new Set(extractQuoteTokens(draft).map((occurrence) => occurrence.id));
	const quotes: Record<string, QuoteSnippet> = { ...pruneUnreferencedQuotes({ ...input.existingQuotes }, referencedIds) };
	quotes[id] = {
		id,
		label: input.label,
		text: serializeBrowserAnnotationContext({ target: input.target, page: input.page }),
		messageId: "browser-annotation",
		createdAt: now(),
	};
	return { id, draft, quotes };
}

export type PlanBrowserAnnotationSubmissionInput = {
	annotations: readonly BrowserAnnotation[];
	/** 已完成 expandQuoteTokens 后的消息正文（可为空：仅发网页批注）。 */
	message: string;
	existingImages: readonly ImageContent[];
	/** 为每个批注生成 `<quoted_context label="...">` 标签（渲染层注入本地化文案）。 */
	labelFor: (annotation: BrowserAnnotation) => string;
	attachmentBudgetBytes?: number;
};

export type PlannedBrowserAnnotationSubmission = {
	message: string;
	imagesToAdd: ImageContent[];
	skippedImages: number;
	count: number;
};

/**
 * 发送期自动打包挂在当前激活浏览器标签页上的未发送批注：
 * - 每条批注展开为自包含 `<quoted_context>` 块 + 序号 + 评论原文；
 * - 用户正文（若非空）置前，空正文时直接以批注块作为消息；
 * - 局部截图按 composer 附件预算追加，超预算的跳过并计数。
 */
export function planBrowserAnnotationSubmission(input: PlanBrowserAnnotationSubmissionInput): PlannedBrowserAnnotationSubmission | null {
	const usable = input.annotations.filter((annotation) => !annotation.stale && annotation.comment.trim().length > 0);
	if (usable.length === 0) return null;
	const budget = input.attachmentBudgetBytes ?? COMPOSER_ATTACHMENT_BUDGET_BYTES;
	const lines = usable.map((annotation, idx) => {
		const displayIndex = annotation.index > 0 ? annotation.index : idx + 1;
		const block = formatQuoteBlock(serializeBrowserAnnotationContext(annotation), {
			label: input.labelFor(annotation),
			messageId: "browser-annotation",
		});
		return `${block} ${displayIndex}. ${annotation.comment.trim()}`;
	});
	const annotationText = lines.join("\n");
	const message = input.message.trim() ? `${input.message.replace(/\s+$/, "")}\n\n${annotationText}` : annotationText;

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
	return { message, imagesToAdd, skippedImages, count: usable.length };
}
