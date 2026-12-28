import { useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { MessageSquareText, Send, Trash2 } from "lucide-react";
import { clearCodeReviewAnnotationsAtom, codeReviewAnnotationsAtom, formatCodeReviewAnnotationsPrompt, removeCodeReviewAnnotationAtom } from "../../atoms/code-review-annotations-atoms";
import { t } from "../../i18n";
import { Button } from "../ui-shadcn/button";
import { Popover, PopoverContent, PopoverTrigger } from "../ui-shadcn/popover";

const formatRangeBadge = (startLine: number, endLine: number) => (startLine === endLine ? `L${startLine}` : `L${startLine}–${endLine}`);

export type ComposerReviewAnnotationsEventDetail = {
	text: string;
	count: number;
	mode: "send" | "insert";
	onDone?: (ok: boolean) => void;
};

/** 顶栏待发送批注汇总控件：无批注时零占用，有批注时可查看清单、填入输入框或一键汇总发给 Agent。 */
export function CodeReviewSummaryBar() {
	const annotations = useAtomValue(codeReviewAnnotationsAtom);
	const removeAnnotation = useSetAtom(removeCodeReviewAnnotationAtom);
	const clearAll = useSetAtom(clearCodeReviewAnnotationsAtom);
	const [open, setOpen] = useState(false);

	if (annotations.length === 0) return null;

	const dispatch = (mode: "send" | "insert") => {
		const text = formatCodeReviewAnnotationsPrompt(annotations, {
			header: t("editor.review.promptHeader"),
			deletedSide: t("editor.review.deletedSide"),
		});
		if (!text) return;
		window.dispatchEvent(
			new CustomEvent<ComposerReviewAnnotationsEventDetail>("composer-review-annotations", {
				detail: {
					text,
					count: annotations.length,
					mode,
					onDone: (ok) => {
						if (ok) {
							clearAll(undefined);
							setOpen(false);
						}
					},
				},
			}),
		);
	};

	return (
		<div className="mr-1 inline-flex shrink-0 items-center overflow-hidden rounded-md border border-border-default bg-bg-panel shadow-xs">
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger asChild>
					<button type="button" data-code-review-count="" className="inline-flex h-7 cursor-pointer items-center gap-1 px-2 text-caption font-medium text-text-primary transition-colors hover:bg-bg-hover">
						<MessageSquareText size={13} className="text-primary" aria-hidden="true" />
						<span className="tabular-nums">{t("editor.review.countPill", { count: annotations.length })}</span>
					</button>
				</PopoverTrigger>
				<PopoverContent align="end" sideOffset={6} className="w-80 p-0">
					<div className="flex items-center justify-between gap-2 border-b border-border-subtle px-3 py-2">
						<span className="text-caption font-medium text-text-primary tabular-nums">{t("editor.review.listTitle", { count: annotations.length })}</span>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="h-6 px-1.5 text-micro text-text-secondary hover:text-text-primary"
							onClick={() => {
								clearAll(undefined);
								setOpen(false);
							}}
						>
							{t("editor.review.clearAll")}
						</Button>
					</div>
					{/* scroll-ok: transient —— Popover 浮层清单，关闭即卸载。 */}
					<div className="max-h-64 overflow-y-auto p-1.5">
						{annotations.map((item, idx) => {
							const fileName = item.filePath.split(/[/\\]/).pop() ?? item.filePath;
							return (
								<div key={item.id} className="group flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-bg-hover/70">
									<span className="mt-0.5 shrink-0 font-mono text-micro font-semibold text-primary tabular-nums">#{idx + 1}</span>
									<div className="min-w-0 flex-1">
										<div className="flex items-center gap-1.5 text-micro text-text-tertiary">
											<span className="min-w-0 truncate font-medium text-text-secondary" title={item.filePath}>
												{fileName}
											</span>
											<span className="shrink-0 font-mono tabular-nums">{formatRangeBadge(item.startLine, item.endLine)}</span>
											{item.side === "deletions" ? <span className="shrink-0 rounded-xs bg-danger-soft px-1 text-danger">{t("editor.review.deletedSide")}</span> : null}
										</div>
										<p className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-caption text-text-primary">{item.comment}</p>
									</div>
									<button
										type="button"
										title={t("editor.review.delete")}
										aria-label={t("editor.review.delete")}
										onClick={() => removeAnnotation(item.id)}
										className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-xs text-text-tertiary opacity-70 transition-colors hover:bg-bg-hover hover:text-destructive hover:opacity-100"
									>
										<Trash2 size={12} aria-hidden="true" />
									</button>
								</div>
							);
						})}
					</div>
					<div className="flex items-center justify-end gap-1.5 border-t border-border-subtle px-3 py-2">
						<Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-caption" onClick={() => dispatch("insert")}>
							{t("editor.review.insertToComposer")}
						</Button>
						<Button type="button" size="sm" className="h-7 gap-1 px-2.5 text-caption" onClick={() => dispatch("send")}>
							<Send size={12} aria-hidden="true" />
							{t("editor.review.sendToAgent")}
						</Button>
					</div>
				</PopoverContent>
			</Popover>
			<span className="h-4 w-px bg-border-subtle" aria-hidden="true" />
			<button type="button" data-code-review-send="" onClick={() => dispatch("send")} className="inline-flex h-7 cursor-pointer items-center gap-1 bg-primary px-2 text-caption font-medium text-primary-foreground transition-opacity hover:opacity-90">
				<Send size={11} aria-hidden="true" />
				<span className="whitespace-nowrap">{t("editor.review.sendToAgent")}</span>
			</button>
		</div>
	);
}
