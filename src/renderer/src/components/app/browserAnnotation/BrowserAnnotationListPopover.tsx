import { useState } from "react";
import { Camera, MapPin, MessageSquareText, Pencil, Trash2, TriangleAlert, X } from "lucide-react";
import { t } from "../../../i18n";
import { describeBrowserAnnotationTarget } from "../../../../../shared/browserAnnotation";
import type { BrowserAnnotation } from "../../../../../shared/types/browserAnnotation";
import { Button } from "../../ui-shadcn/button";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui-shadcn/popover";

type AnnotationListBodyProps = {
	items: readonly BrowserAnnotation[];
	onReveal?: (id: string) => void;
	onEdit?: (id: string) => void;
	onRemove: (id: string) => void;
	onClear: () => void;
	onClose: () => void;
};

function AnnotationListBody(props: AnnotationListBodyProps) {
	const { items, onReveal, onEdit, onRemove, onClear, onClose } = props;
	const staleCount = items.filter((item) => item.stale).length;

	return (
		<div className="text-xs text-text-primary">
			<div className="flex items-center justify-between gap-2 border-b border-border-subtle px-3 py-2">
				<div className="flex min-w-0 items-center gap-1.5 font-medium">
					<span>{t("browser.annotation.countPill", { count: items.length })}</span>
					{staleCount > 0 ? (
						<span className="inline-flex items-center gap-0.5 text-micro font-normal text-amber-600" title={t("browser.annotation.stale")}>
							<TriangleAlert size={11} aria-hidden="true" />
							{staleCount}
						</span>
					) : null}
				</div>
				{items.length > 0 ? (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						className="h-6 px-1.5 text-micro text-text-secondary hover:text-text-primary"
						onClick={() => {
							onClear();
							onClose();
						}}
					>
						{t("browser.annotation.clear")}
					</Button>
				) : null}
			</div>
			{items.length === 0 ? (
				<div className="px-3 py-4 text-center text-micro text-text-tertiary">{t("browser.annotation.listEmpty")}</div>
			) : (
				/* scroll-ok: transient —— Popover 浮层内的批注清单，关闭即卸载且条数受 BROWSER_ANNOTATION_LIMITS.maxAnnotations（100）上限约束。 */
				<div className="max-h-60 overflow-y-auto p-1.5">
					{items.map((item) => (
						<div key={item.id} className="group flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-bg-hover/70" data-browser-annotation-item={item.id}>
							{item.stale ? (
								<span className="mt-0.5 inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-600" title={t("browser.annotation.stale")}>
									<TriangleAlert size={10} aria-hidden="true" />
								</span>
							) : (
								<span className="mt-0.5 inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-primary px-1 text-widget-item font-semibold leading-none text-primary-foreground">{item.index}</span>
							)}
							<div className="min-w-0 flex-1">
								<div className="flex min-w-0 items-center gap-1">
									<span className="truncate font-medium text-text-primary" title={describeBrowserAnnotationTarget(item.target)}>
										{describeBrowserAnnotationTarget(item.target)}
									</span>
									{item.screenshot ? <Camera size={11} className="shrink-0 text-text-tertiary" aria-hidden="true" /> : null}
								</div>
								<div className="mt-0.5 line-clamp-2 break-words text-micro leading-4 text-text-secondary">{item.comment}</div>
							</div>
							<div className="flex shrink-0 items-center gap-0.5">
								{onReveal && item.target.kind === "element" && !item.stale ? (
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										className="size-5 rounded text-text-tertiary hover:text-text-primary"
										title={t("browser.annotation.reveal")}
										onClick={() => {
											onReveal(item.id);
											onClose();
										}}
									>
										<MapPin size={11} aria-hidden="true" />
									</Button>
								) : null}
								{onEdit ? (
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										className="size-5 rounded text-text-tertiary hover:text-text-primary"
										title={t("browser.annotation.edit")}
										onClick={() => {
											onEdit(item.id);
											onClose();
										}}
									>
										<Pencil size={11} aria-hidden="true" />
									</Button>
								) : null}
								<Button type="button" variant="ghost" size="icon-sm" className="size-5 rounded text-text-tertiary hover:text-red-500" title={t("browser.annotation.delete")} onClick={() => onRemove(item.id)}>
									<Trash2 size={11} aria-hidden="true" />
								</Button>
							</div>
						</div>
					))}
				</div>
			)}
		</div>
	);
}

/** 浏览器工具栏内的轻量批注计数角标（全屏模式下也能查看/编辑/清空批注清单）。 */
export function BrowserAnnotationToolbarBadge(props: { items: readonly BrowserAnnotation[]; onReveal: (id: string) => void; onEdit: (id: string) => void; onRemove: (id: string) => void; onClear: () => void }) {
	const [open, setOpen] = useState(false);
	if (props.items.length === 0) return null;
	const hasStale = props.items.some((item) => item.stale);

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					data-browser-annotation-count=""
					title={t("browser.annotation.countPill", { count: props.items.length })}
					className={`h-6 gap-1 rounded-full px-1.5 text-micro font-medium tabular-nums ${hasStale ? "bg-amber-500/15 text-amber-700 hover:bg-amber-500/20 dark:text-amber-400" : "bg-bg-subtle text-text-primary hover:bg-bg-hover"}`}
				>
					<MessageSquareText size={11} aria-hidden="true" />
					<span>{props.items.length}</span>
				</Button>
			</PopoverTrigger>
			<PopoverContent align="end" sideOffset={6} className="w-[min(320px,calc(100vw-24px))] rounded-xl border-border-subtle bg-bg-panel p-0">
				<AnnotationListBody items={props.items} onReveal={props.onReveal} onEdit={props.onEdit} onRemove={props.onRemove} onClear={props.onClear} onClose={() => setOpen(false)} />
			</PopoverContent>
		</Popover>
	);
}

/** 左侧聊天输入框附件条里的实时联动批注药丸（与图片缩略图/粘贴文件 chip 同列）。 */
export function ComposerBrowserAnnotationChip(props: { items: readonly BrowserAnnotation[]; onReveal?: (id: string) => void; onEdit?: (id: string) => void; onRemove: (id: string) => void; onClear: () => void }) {
	const [open, setOpen] = useState(false);
	if (props.items.length === 0) return null;
	const hasStale = props.items.some((item) => item.stale);

	return (
		<div className="inline-flex h-7 items-center gap-0.5 rounded-full border border-border-subtle bg-bg-subtle/90 pl-2 pr-1 text-xs font-medium text-text-primary animate-pideck-pop-in" data-composer-browser-annotations="">
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger asChild>
					<button type="button" className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap outline-none ${hasStale ? "text-amber-700 dark:text-amber-400" : "text-text-primary hover:text-[var(--color-accent)]"}`}>
						<MessageSquareText size={13} className="shrink-0" aria-hidden="true" />
						<span>{t("browser.annotation.countPill", { count: props.items.length })}</span>
					</button>
				</PopoverTrigger>
				<PopoverContent align="start" side="top" sideOffset={8} className="w-[min(340px,calc(100vw-24px))] rounded-xl border-border-subtle bg-bg-panel p-0">
					<AnnotationListBody items={props.items} onReveal={props.onReveal} onEdit={props.onEdit} onRemove={props.onRemove} onClear={props.onClear} onClose={() => setOpen(false)} />
				</PopoverContent>
			</Popover>
			<Button type="button" variant="ghost" size="icon" className="size-5 rounded-full text-text-tertiary hover:bg-bg-hover hover:text-text-primary" aria-label={t("browser.annotation.clear")} title={t("browser.annotation.clear")} onClick={props.onClear}>
				<X size={11} strokeWidth={2.4} aria-hidden="true" />
			</Button>
		</div>
	);
}
