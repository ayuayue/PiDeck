import { atom } from "jotai";
import { formatFilePathRef } from "../components/session/composer/chips";

export type CodeReviewSide = "additions" | "deletions";

export type CodeReviewAnnotation = {
	id: string;
	filePath: string;
	startLine: number;
	endLine: number;
	side?: CodeReviewSide;
	comment: string;
	createdAt: number;
};

export type AddCodeReviewAnnotationInput = {
	filePath: string;
	startLine: number;
	endLine: number;
	side?: CodeReviewSide;
	comment: string;
};

function makeAnnotationId(): string {
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
		return crypto.randomUUID();
	}
	return `cr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 当前待汇总发送给 Agent 的行内代码/Diff 批注清单（内存会话级，发送后清空）。 */
export const codeReviewAnnotationsAtom = atom<CodeReviewAnnotation[]>([]);

export const addCodeReviewAnnotationAtom = atom(null, (get, set, input: AddCodeReviewAnnotationInput): CodeReviewAnnotation | null => {
	const comment = input.comment.trim();
	if (!comment) return null;
	const startLine = Math.max(1, Math.min(input.startLine, input.endLine));
	const endLine = Math.max(1, Math.max(input.startLine, input.endLine));
	const created: CodeReviewAnnotation = {
		id: makeAnnotationId(),
		filePath: input.filePath,
		startLine,
		endLine,
		side: input.side,
		comment,
		createdAt: Date.now(),
	};
	set(codeReviewAnnotationsAtom, [...get(codeReviewAnnotationsAtom), created]);
	return created;
});

export const updateCodeReviewAnnotationAtom = atom(null, (get, set, input: { id: string; comment: string }): boolean => {
	const comment = input.comment.trim();
	if (!comment) return false;
	const current = get(codeReviewAnnotationsAtom);
	let changed = false;
	const next = current.map((item) => {
		if (item.id !== input.id) return item;
		changed = true;
		return { ...item, comment };
	});
	if (changed) set(codeReviewAnnotationsAtom, next);
	return changed;
});

export const removeCodeReviewAnnotationAtom = atom(null, (get, set, id: string) => {
	set(
		codeReviewAnnotationsAtom,
		get(codeReviewAnnotationsAtom).filter((item) => item.id !== id),
	);
});

export const clearCodeReviewAnnotationsAtom = atom(null, (get, set, filePath?: string) => {
	if (!filePath) {
		set(codeReviewAnnotationsAtom, []);
		return;
	}
	set(
		codeReviewAnnotationsAtom,
		get(codeReviewAnnotationsAtom).filter((item) => item.filePath !== filePath),
	);
});

/** 将待发送批注按 `@path:start-end` 语法汇总成可直接发给 Agent 的提示词。 */
export function formatCodeReviewAnnotationsPrompt(
	annotations: readonly CodeReviewAnnotation[],
	labels: {
		header: string;
		deletedSide: string;
	},
): string {
	if (annotations.length === 0) return "";
	const blocks = annotations.map((item, idx) => {
		const range = item.startLine === item.endLine ? String(item.startLine) : `${item.startLine}-${item.endLine}`;
		const sideSuffix = item.side === "deletions" ? ` (${labels.deletedSide})` : "";
		const indented = item.comment
			.split(/\r?\n/)
			.map((line) => `   ${line}`)
			.join("\n");
		return `${idx + 1}. ${formatFilePathRef(item.filePath)}:${range}${sideSuffix}\n${indented}`;
	});
	return `${labels.header}\n\n${blocks.join("\n\n")}`;
}
