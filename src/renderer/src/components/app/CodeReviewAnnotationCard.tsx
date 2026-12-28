import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import type { DiffLineAnnotation, LineAnnotation } from "@pierre/diffs";
import { Pencil, Trash2 } from "lucide-react";
import { addCodeReviewAnnotationAtom, codeReviewAnnotationsAtom, removeCodeReviewAnnotationAtom, updateCodeReviewAnnotationAtom, type CodeReviewAnnotation, type CodeReviewSide } from "../../atoms/code-review-annotations-atoms";
import { t } from "../../i18n";
import { formatLineRangeBadge } from "../../utils/pierreDiffsSetup";
import { Button } from "../ui-shadcn/button";

export type CodeReviewDraft = {
	startLine: number;
	endLine: number;
	side?: CodeReviewSide;
};

export type CodeReviewSlotItem = { kind: "draft"; draft: CodeReviewDraft } | { kind: "saved"; item: CodeReviewAnnotation; index: number };

function stopCardEvents(event: React.SyntheticEvent) {
	event.stopPropagation();
}

function CodeReviewDraftCard(props: { draft: CodeReviewDraft; initialComment?: string; title?: string; onSave: (comment: string) => void; onCancel: () => void }) {
	const [text, setText] = useState(props.initialComment ?? "");
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);

	useEffect(() => {
		const id = requestAnimationFrame(() => textareaRef.current?.focus());
		return () => cancelAnimationFrame(id);
	}, []);

	const submit = () => {
		if (!text.trim()) return;
		props.onSave(text);
	};

	return (
		<div data-code-review-card="draft" className="mx-2 my-1.5 min-w-0 rounded-md border border-border-default border-l-2 border-l-primary bg-bg-popover p-2 font-sans text-caption text-text-primary shadow-sm" onPointerDown={stopCardEvents} onMouseDown={stopCardEvents} onClick={stopCardEvents} onKeyDown={stopCardEvents}>
			<div className="mb-1.5 flex items-center gap-1.5 text-micro text-text-tertiary">
				<span className="font-medium text-text-secondary">{props.title ?? t("editor.review.addTitle")}</span>
				<span className="rounded-xs bg-bg-muted px-1.5 py-0.5 font-mono tabular-nums text-text-tertiary">{formatLineRangeBadge(props.draft.startLine, props.draft.endLine)}</span>
				{props.draft.side === "deletions" ? <span className="rounded-xs bg-danger-soft px-1.5 py-0.5 text-danger">{t("editor.review.deletedSide")}</span> : null}
			</div>
			<textarea
				ref={textareaRef}
				rows={2}
				value={text}
				placeholder={t("editor.review.placeholder")}
				onChange={(e) => setText(e.target.value)}
				onKeyDown={(e) => {
					e.stopPropagation();
					if (e.key === "Escape") {
						e.preventDefault();
						props.onCancel();
						return;
					}
					if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
						e.preventDefault();
						submit();
					}
				}}
				className="w-full resize-y rounded-sm border border-border-subtle bg-transparent px-2 py-1.5 font-sans text-caption text-text-primary outline-none placeholder:text-text-tertiary focus:border-border-strong"
			/>
			<div className="mt-1.5 flex flex-wrap items-center justify-end gap-1.5">
				<Button type="button" variant="ghost" size="sm" className="h-6 shrink-0 px-2 text-micro" onClick={props.onCancel}>
					{t("common.cancel")}
				</Button>
				<Button type="button" size="sm" className="h-6 shrink-0 px-2.5 text-micro" disabled={!text.trim()} onClick={submit}>
					{t("editor.review.save")}
				</Button>
			</div>
		</div>
	);
}

function CodeReviewSavedCard(props: { item: CodeReviewAnnotation; index: number; onUpdate: (id: string, comment: string) => void; onRemove: (id: string) => void }) {
	const [editing, setEditing] = useState(false);

	if (editing) {
		return (
			<CodeReviewDraftCard
				draft={{ startLine: props.item.startLine, endLine: props.item.endLine, side: props.item.side }}
				initialComment={props.item.comment}
				title={t("editor.review.edit")}
				onSave={(comment) => {
					props.onUpdate(props.item.id, comment);
					setEditing(false);
				}}
				onCancel={() => setEditing(false)}
			/>
		);
	}

	return (
		<div data-code-review-card="saved" className="mx-2 my-1.5 min-w-0 rounded-md border border-border-subtle border-l-2 border-l-primary bg-bg-muted/70 px-2 py-1.5 font-sans text-caption text-text-primary" onPointerDown={stopCardEvents} onMouseDown={stopCardEvents} onClick={stopCardEvents} onKeyDown={stopCardEvents}>
			<div className="flex items-start justify-between gap-2">
				<div className="min-w-0 flex-1">
					<div className="mb-1 flex items-center gap-1.5 text-micro text-text-tertiary">
						<span className="font-mono font-semibold text-primary tabular-nums">#{props.index + 1}</span>
						<span className="rounded-xs bg-bg-panel px-1.5 py-0.5 font-mono tabular-nums text-text-secondary">{formatLineRangeBadge(props.item.startLine, props.item.endLine)}</span>
						{props.item.side === "deletions" ? <span className="rounded-xs bg-danger-soft px-1.5 py-0.5 text-danger">{t("editor.review.deletedSide")}</span> : null}
					</div>
					<p className="whitespace-pre-wrap break-words text-caption leading-snug text-text-primary">{props.item.comment}</p>
				</div>
				<div className="flex shrink-0 items-center gap-0.5">
					<button type="button" title={t("editor.review.edit")} aria-label={t("editor.review.edit")} onClick={() => setEditing(true)} className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-xs text-text-tertiary transition-colors hover:bg-bg-hover hover:text-text-primary">
						<Pencil size={12} aria-hidden="true" />
					</button>
					<button type="button" title={t("editor.review.delete")} aria-label={t("editor.review.delete")} onClick={() => props.onRemove(props.item.id)} className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-xs text-text-tertiary transition-colors hover:bg-bg-hover hover:text-destructive">
						<Trash2 size={12} aria-hidden="true" />
					</button>
				</div>
			</div>
		</div>
	);
}

/** 托管当前文件/Diff 的行内批注草稿与已保存卡片，复用 @pierre/diffs 原生 lineAnnotations slot。 */
export function useCodeReviewLineAnnotations(opts: { filePath?: string; mode: "file" | "diff" }) {
	const { filePath } = opts;
	const allAnnotations = useAtomValue(codeReviewAnnotationsAtom);
	const addAnnotation = useSetAtom(addCodeReviewAnnotationAtom);
	const updateAnnotation = useSetAtom(updateCodeReviewAnnotationAtom);
	const removeAnnotation = useSetAtom(removeCodeReviewAnnotationAtom);
	const [draft, setDraft] = useState<CodeReviewDraft | null>(null);

	useEffect(() => {
		setDraft(null);
	}, [filePath]);

	const openDraft = useCallback((startLine: number, endLine: number, side?: CodeReviewSide) => {
		setDraft({
			startLine: Math.min(startLine, endLine),
			endLine: Math.max(startLine, endLine),
			side,
		});
	}, []);

	const cancelDraft = useCallback(() => setDraft(null), []);

	const fileItems = useMemo(() => {
		if (!filePath) return [];
		return allAnnotations.map((item, globalIndex) => ({ item, globalIndex })).filter((entry) => entry.item.filePath === filePath);
	}, [allAnnotations, filePath]);

	const fileAnnotations = useMemo<LineAnnotation<CodeReviewSlotItem>[]>(() => {
		if (!filePath) return [];
		const list: LineAnnotation<CodeReviewSlotItem>[] = fileItems.map(({ item, globalIndex }) => ({
			lineNumber: item.endLine,
			metadata: { kind: "saved", item, index: globalIndex },
		}));
		if (draft) {
			list.push({ lineNumber: draft.endLine, metadata: { kind: "draft", draft } });
		}
		return list;
	}, [draft, fileItems, filePath]);

	const diffAnnotations = useMemo<DiffLineAnnotation<CodeReviewSlotItem>[]>(() => {
		if (!filePath) return [];
		const list: DiffLineAnnotation<CodeReviewSlotItem>[] = fileItems.map(({ item, globalIndex }) => ({
			side: item.side ?? "additions",
			lineNumber: item.endLine,
			metadata: { kind: "saved", item, index: globalIndex },
		}));
		if (draft) {
			list.push({
				side: draft.side ?? "additions",
				lineNumber: draft.endLine,
				metadata: { kind: "draft", draft },
			});
		}
		return list;
	}, [draft, fileItems, filePath]);

	const renderAnnotation = useCallback(
		(annotation: { metadata?: CodeReviewSlotItem }) => {
			const meta = annotation.metadata;
			if (!meta) return null;
			if (meta.kind === "draft") {
				return (
					<CodeReviewDraftCard
						draft={meta.draft}
						onSave={(comment) => {
							if (!filePath) return;
							addAnnotation({
								filePath,
								startLine: meta.draft.startLine,
								endLine: meta.draft.endLine,
								side: meta.draft.side,
								comment,
							});
							setDraft(null);
						}}
						onCancel={cancelDraft}
					/>
				);
			}
			return <CodeReviewSavedCard item={meta.item} index={meta.index} onUpdate={(id, comment) => updateAnnotation({ id, comment })} onRemove={(id) => removeAnnotation(id)} />;
		},
		[addAnnotation, cancelDraft, filePath, removeAnnotation, updateAnnotation],
	);

	return {
		openDraft: filePath ? openDraft : undefined,
		fileAnnotations,
		diffAnnotations,
		renderAnnotation,
	};
}
