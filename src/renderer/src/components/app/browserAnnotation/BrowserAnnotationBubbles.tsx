import { Camera, LoaderCircle, MessageSquarePlus, Quote, Trash2 } from "lucide-react";
import { t } from "../../../i18n";
import { describeBrowserAnnotationTarget } from "../../../../../shared/browserAnnotation";
import { BROWSER_ANNOTATION_LIMITS, type BrowserAnnotationRect } from "../../../../../shared/types/browserAnnotation";
import { Button } from "../../ui-shadcn/button";
import type { BrowserAnnotationDraft } from "./browserAnnotationStorage";

type BoxSize = { width: number; height: number };

function clampPosition(targetRect: BrowserAnnotationRect, scaleX: number, scaleY: number, box: BoxSize, popWidth: number, estimatedHeight: number): { left: number; top: number } {
	const targetLeft = targetRect.x * scaleX;
	const targetTop = targetRect.y * scaleY;
	const targetBottom = (targetRect.y + targetRect.height) * scaleY;
	const left = Math.min(Math.max(8, targetLeft), Math.max(8, box.width - popWidth - 8));
	const below = targetBottom + 8;
	const above = targetTop - estimatedHeight - 8;
	const top = below + estimatedHeight <= box.height - 8 ? below : above >= 8 ? above : Math.max(8, box.height - estimatedHeight - 8);
	return { left, top };
}

/** 路线 A：选中目标后原地浮出的极简双键胶囊 [ 批注 C | 引用 ]。 */
export function BrowserAnnotationActionPill(props: { rect: BrowserAnnotationRect; scaleX: number; scaleY: number; box: BoxSize; onComment: () => void; onQuote: () => void }) {
	const pos = clampPosition(props.rect, props.scaleX, props.scaleY, props.box, 168, 36);
	return (
		<div
			data-browser-annotation-actions=""
			className="pointer-events-auto absolute z-40 inline-flex h-8 items-center rounded-full border border-border-subtle bg-bg-panel/95 p-0.5 text-xs text-text-primary shadow-[var(--shadow-popover)] backdrop-blur-md animate-pideck-pop-in"
			style={{ left: pos.left, top: pos.top }}
			onPointerDown={(event) => event.stopPropagation()}
			onClick={(event) => event.stopPropagation()}
		>
			<button type="button" data-browser-annotation-action-comment="" className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-text-primary transition-colors hover:bg-bg-hover" onClick={props.onComment}>
				<MessageSquarePlus size={12} aria-hidden="true" />
				<span>{t("browser.annotation.actionComment")}</span>
				<kbd className="rounded bg-bg-subtle px-1 py-px font-mono text-widget-item leading-none text-text-tertiary">C</kbd>
			</button>
			<span className="mx-0.5 h-3.5 w-px bg-border-subtle" aria-hidden="true" />
			<button type="button" data-browser-annotation-action-quote="" className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-xs font-medium text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary" onClick={props.onQuote}>
				<Quote size={11} aria-hidden="true" />
				<span>{t("browser.annotation.actionQuote")}</span>
			</button>
		</div>
	);
}

/** 极简批注输入气泡：同时支持新建与点击右上角小点后的原地编辑/删除。 */
export function BrowserAnnotationCommentBubble(props: { draft: BrowserAnnotationDraft; scaleX: number; scaleY: number; box: BoxSize; onCommentChange: (value: string) => void; onToggleScreenshot: () => void; onCancel: () => void; onSave: () => void; onDelete?: () => void }) {
	const { draft, box } = props;
	const width = Math.min(280, Math.max(200, box.width - 16));
	const pos = clampPosition(draft.target.rect, props.scaleX, props.scaleY, box, width, 128);
	const targetLabel = describeBrowserAnnotationTarget(draft.target);

	return (
		<div
			data-browser-annotation-popover=""
			className="pointer-events-auto absolute z-40 rounded-xl border border-border-subtle bg-bg-panel p-2.5 text-text-primary shadow-[var(--shadow-popover)] animate-pideck-pop-in"
			style={{ left: pos.left, top: pos.top, width }}
			onPointerDown={(event) => event.stopPropagation()}
			onClick={(event) => event.stopPropagation()}
		>
			<div className="flex items-center justify-between gap-2 text-micro">
				<span className="min-w-0 truncate font-medium text-text-secondary" title={targetLabel}>
					{targetLabel}
				</span>
				{draft.editingId && props.onDelete ? (
					<Button type="button" variant="ghost" size="icon-sm" data-browser-annotation-delete="" className="size-5 shrink-0 rounded text-text-tertiary hover:text-red-500" title={t("browser.annotation.delete")} disabled={draft.saving} onClick={props.onDelete}>
						<Trash2 size={11} aria-hidden="true" />
					</Button>
				) : null}
			</div>
			<textarea
				autoFocus
				rows={2}
				maxLength={BROWSER_ANNOTATION_LIMITS.maxCommentChars}
				value={draft.comment}
				disabled={draft.saving}
				placeholder={t("browser.annotation.commentPlaceholder")}
				data-browser-annotation-comment=""
				className="mt-1.5 w-full resize-none rounded-lg border border-border-subtle bg-bg-input px-2 py-1.5 text-xs text-text-primary outline-none focus-visible:border-[var(--color-accent)] focus-visible:ring-[2px] focus-visible:ring-ring/40 disabled:opacity-60"
				onChange={(event) => props.onCommentChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === "Escape") {
						event.preventDefault();
						event.stopPropagation();
						props.onCancel();
					} else if (event.key === "Enter" && (event.ctrlKey || event.metaKey || (!event.shiftKey && !event.nativeEvent.isComposing))) {
						event.preventDefault();
						props.onSave();
					}
				}}
			/>
			{draft.error ? <div className="mt-1 text-micro text-red-500">{draft.error}</div> : null}
			<div className="mt-1.5 flex items-center justify-between gap-1.5">
				<Button
					type="button"
					variant="ghost"
					size="sm"
					data-browser-annotation-screenshot=""
					aria-pressed={draft.includeScreenshot}
					disabled={draft.saving}
					title={t("browser.annotation.attachScreenshot")}
					className={`h-6 gap-1 rounded-full px-2 text-micro ${draft.includeScreenshot ? "bg-[var(--color-accent)]/12 text-[var(--color-accent)] hover:bg-[var(--color-accent)]/18" : "text-text-tertiary hover:bg-bg-hover hover:text-text-primary"}`}
					onClick={props.onToggleScreenshot}
				>
					<Camera size={12} aria-hidden="true" />
					<span>{t("browser.annotation.screenshotShort")}</span>
				</Button>
				<div className="flex items-center gap-1">
					<Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-micro" disabled={draft.saving} onClick={props.onCancel}>
						{t("browser.annotation.cancel")}
					</Button>
					<Button type="button" size="sm" className="h-6 gap-1 px-2.5 text-micro" data-browser-annotation-save="" disabled={draft.saving || !draft.comment.trim()} onClick={props.onSave}>
						{draft.saving ? <LoaderCircle className="animate-pideck-spin" size={11} aria-hidden="true" /> : null}
						{draft.saving ? t("browser.annotation.saving") : t("browser.annotation.save")}
					</Button>
				</div>
			</div>
		</div>
	);
}
