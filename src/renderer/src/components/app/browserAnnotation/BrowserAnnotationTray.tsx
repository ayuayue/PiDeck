import { useState } from "react";
import { ChevronDown, ChevronUp, LoaderCircle, MapPin, MessageSquarePlus, Pencil, Trash2, TriangleAlert } from "lucide-react";
import { t } from "../../../i18n";
import { Button } from "../../ui-shadcn/button";
import { describeBrowserAnnotationTarget } from "../../../../../shared/browserAnnotation";
import { BROWSER_ANNOTATION_LIMITS } from "../../../../../shared/types/browserAnnotation";
import type { UseBrowserAnnotationsReturn } from "./useBrowserAnnotations";

/** 批注列表浮层：查看/编辑/删除/定位，以及一键带入当前会话草稿。 */
export function BrowserAnnotationTray(props: { annotation: UseBrowserAnnotationsReturn }) {
	const { annotation } = props;
	const { items, editing, adding, staleCount, canAddToConversation, currentSessionId } = annotation;
	const [expanded, setExpanded] = useState(true);
	if (items.length === 0) return null;
	const usableCount = items.filter((item) => !item.stale && item.comment.trim()).length;

	return (
		<div className="pointer-events-auto absolute bottom-3 left-1/2 z-30 w-[min(560px,calc(100%-24px))] -translate-x-1/2 rounded-xl border border-border-subtle bg-bg-panel/95 text-text-primary shadow-[var(--shadow-popover)] backdrop-blur-md" data-browser-annotation-tray="">
			<div className="flex flex-wrap items-center gap-1.5 px-3 py-2 text-xs">
				<MessageSquarePlus size={14} className="shrink-0 text-[var(--color-accent)]" aria-hidden="true" />
				<span className="font-medium">{t("browser.annotation.trayTitle")}</span>
				<span className="rounded-full bg-bg-subtle px-1.5 py-0.5 text-[11px] text-text-secondary">{items.length}</span>
				{staleCount > 0 ? (
					<span className="inline-flex items-center gap-1 text-[11px] text-amber-600" title={t("browser.annotation.stale")}>
						<TriangleAlert size={12} aria-hidden="true" />
						{staleCount}
					</span>
				) : null}
				<Button type="button" variant="ghost" size="icon-sm" className="size-6 text-text-tertiary hover:text-text-primary" title={expanded ? t("browser.annotation.trayCollapse") : t("browser.annotation.trayExpand")} aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
					{expanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronUp size={13} aria-hidden="true" />}
				</Button>
				<div className="ml-auto flex items-center gap-1">
					<Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs text-text-secondary hover:text-text-primary" disabled={adding} onClick={annotation.clearAnnotations}>
						{t("browser.annotation.clear")}
					</Button>
					<Button type="button" size="sm" className="h-7 gap-1 px-2 text-xs" data-browser-annotation-add="" disabled={adding || !canAddToConversation} title={!currentSessionId ? t("browser.annotation.noSession") : undefined} onClick={() => void annotation.addToConversation()}>
						{adding ? <LoaderCircle className="animate-pideck-spin" size={12} aria-hidden="true" /> : <MessageSquarePlus size={12} aria-hidden="true" />}
						{adding ? t("browser.annotation.adding") : t("browser.annotation.addToChat")}
					</Button>
				</div>
			</div>
			{expanded ? (
				<>
					{!currentSessionId ? <div className="border-t border-border-subtle px-3 py-1.5 text-[11px] text-amber-600">{t("browser.annotation.noSession")}</div> : null}
					<div className="max-h-52 overflow-y-auto border-t border-border-subtle px-2 py-1.5">
						{items.map((item) => {
							const isEditing = editing?.id === item.id;
							return (
								<div key={item.id} className="flex items-start gap-2 rounded-lg px-1.5 py-1.5 hover:bg-bg-hover/60" data-browser-annotation-item={item.id}>
									{item.stale ? (
										<span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-600" title={t("browser.annotation.stale")}>
											<TriangleAlert size={12} aria-hidden="true" />
										</span>
									) : (
										<span className="mt-0.5 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[#2563eb] px-1 text-[11px] font-bold leading-none text-white">{item.index}</span>
									)}
									<div className="min-w-0 flex-1">
										<div className="flex min-w-0 items-center gap-1.5 text-xs">
											<span className="truncate font-medium text-text-primary" title={describeBrowserAnnotationTarget(item.target)}>
												{describeBrowserAnnotationTarget(item.target)}
											</span>
											{item.stale ? <span className="shrink-0 text-[11px] text-amber-600">{t("browser.annotation.stale")}</span> : null}
										</div>
										{isEditing && editing ? (
											<div className="mt-1 space-y-1">
												<textarea
													autoFocus
													rows={2}
													maxLength={BROWSER_ANNOTATION_LIMITS.maxCommentChars}
													value={editing.comment}
													onChange={(event) => annotation.updateEditingComment(event.target.value)}
													onKeyDown={(event) => {
														if (event.key === "Escape") {
															event.preventDefault();
															event.stopPropagation();
															annotation.cancelEdit();
														} else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
															event.preventDefault();
															annotation.saveEdit();
														}
													}}
													className="w-full resize-y rounded-md border border-border-subtle bg-bg-input px-2 py-1 text-xs text-text-primary outline-none focus-visible:border-[var(--color-accent)] focus-visible:ring-[3px] focus-visible:ring-ring/50"
												/>
												<div className="flex justify-end gap-1">
													<Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-[11px]" onClick={annotation.cancelEdit}>
														{t("browser.annotation.cancel")}
													</Button>
													<Button type="button" size="sm" className="h-6 px-1.5 text-[11px]" disabled={!editing.comment.trim()} onClick={annotation.saveEdit}>
														{t("browser.annotation.saveEdit")}
													</Button>
												</div>
											</div>
										) : (
											<div className="mt-0.5 whitespace-pre-wrap break-words text-xs text-text-secondary">{item.comment}</div>
										)}
										{item.screenshot ? <img src={`data:${item.screenshot.mimeType};base64,${item.screenshot.data}`} alt={t("browser.annotation.screenshotAlt")} className="mt-1.5 h-14 w-auto max-w-[180px] rounded border border-border-subtle object-cover" /> : null}
									</div>
									<div className="flex shrink-0 items-center gap-0.5">
										{item.target.kind === "element" && !item.stale ? (
											<Button type="button" variant="ghost" size="icon-sm" className="size-6 text-text-tertiary hover:text-text-primary" title={t("browser.annotation.reveal")} onClick={() => void annotation.revealAnnotation(item.id)}>
												<MapPin size={12} aria-hidden="true" />
											</Button>
										) : null}
										{!isEditing ? (
											<Button type="button" variant="ghost" size="icon-sm" className="size-6 text-text-tertiary hover:text-text-primary" title={t("browser.annotation.edit")} onClick={() => annotation.startEdit(item.id)}>
												<Pencil size={12} aria-hidden="true" />
											</Button>
										) : null}
										<Button type="button" variant="ghost" size="icon-sm" className="size-6 text-text-tertiary hover:text-red-500" title={t("browser.annotation.delete")} onClick={() => annotation.removeAnnotation(item.id)}>
											<Trash2 size={12} aria-hidden="true" />
										</Button>
									</div>
								</div>
							);
						})}
					</div>
				</>
			) : null}
			{usableCount === 0 ? <div className="border-t border-border-subtle px-3 py-1.5 text-[11px] text-text-tertiary">{t("browser.annotation.noUsable")}</div> : null}
		</div>
	);
}
