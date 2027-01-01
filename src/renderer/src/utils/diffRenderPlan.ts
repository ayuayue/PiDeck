/**
 * 大文件 diff 渲染分档策略（纯函数，可单测）。
 *
 * 分档依据两条独立维度：
 * - 规模（两侧行数）：决定整份文件进内存与可渲染上限；
 * - 改动量（变更行数，来自已解析 hunk）：决定行内词级 diff、tokenize 与行数成本。
 *   只按行数分档会让「大而大改」的文件（lockfile 重生成、格式化、minify）绕过降级。
 *
 * @pierre/diffs 支持 GitHub 式 hunk 渲染：未变化段超过 collapsedContextThreshold
 * 时折叠为展开条（点击才加载该段），配合虚拟化（只挂载可视区行）与 worker
 * 高亮（Shiki tokenize 在 worker 线程），行数不再是「能不能渲染」的硬门槛，
 * 只影响质量档位：
 *
 * - hunk：默认档。完整能力：行内 word 级 diff、默认高亮额度、单次展开 200 行。
 * - hunk-limited：超大/大改文件降质档。关闭行内 diff、不提交 worker 整份高亮
 *   （按窗口纯文本渲染）、单次展开 100 行 —— 保证 worker 内存与计算量可控。
 * - fallback：超出安全上限，不渲染，提示用 git diff 查看。
 *
 * 注意：diff 解析本身由 `pierreDiffParseWorker` 在 worker 线程执行（带超时），
 * 这里的分档只决定「解析完成后怎么渲染」，不承担取消主线程解析的职责。
 */

/** 两侧行数均不超过该值时使用完整 hunk 档。 */
export const HUNK_RENDER_MAX_LINES = 50_000;

/** 任一侧行数超过该值时放弃渲染（防整份文件与 hunk 数据内存失控）。 */
export const HUNK_LIMITED_MAX_LINES = 200_000;

/** 变更行数（+ 与 - 行之和）不超过该值时保留完整能力档。 */
export const HUNK_RENDER_MAX_CHANGED_LINES = 5_000;

/** 变更行数超过该值时放弃渲染（行内词级 diff / 高亮 / hunk 数量都会失控）。 */
export const HUNK_LIMITED_MAX_CHANGED_LINES = 50_000;

/** 完整档高亮额度：@pierre/diffs 的 tokenizeMaxLength 是**行数**阈值（超过即整份降级纯文本），不是 token 数。 */
export const TOKENIZE_MAX_LENGTH_DEFAULT = 100_000;

/**
 * 降质档高亮额度 = 0：任何非空 diff 都被库判为 massive，直接按窗口纯文本渲染，
 * 不提交整份 diff 的 worker 高亮任务（大改/大文件的高亮成本与回传体积不可控）。
 */
export const TOKENIZE_MAX_LENGTH_LIMITED = 0;

/** 完整档单次展开行数（GitHub 单次展开约 20 行，此处取 200 兼顾大文件）。 */
export const EXPANSION_LINE_COUNT_DEFAULT = 200;

/** 降质档单次展开行数。 */
export const EXPANSION_LINE_COUNT_LIMITED = 100;

export type DiffRenderPlan =
	| {
			mode: "hunk";
			tokenizeMaxLength: number;
			expansionLineCount: number;
	  }
	| {
			mode: "hunk-limited";
			tokenizeMaxLength: number;
			expansionLineCount: number;
	  }
	| { mode: "fallback" };

export function getDiffRenderPlan(oldLineCount: number, newLineCount: number, changedLineCount = 0): DiffRenderPlan {
	const maxSide = Math.max(oldLineCount, newLineCount);
	const changed = Math.max(0, changedLineCount);
	if (maxSide > HUNK_LIMITED_MAX_LINES || changed > HUNK_LIMITED_MAX_CHANGED_LINES) {
		return { mode: "fallback" };
	}
	if (maxSide > HUNK_RENDER_MAX_LINES || changed > HUNK_RENDER_MAX_CHANGED_LINES) {
		return {
			mode: "hunk-limited",
			tokenizeMaxLength: TOKENIZE_MAX_LENGTH_LIMITED,
			expansionLineCount: EXPANSION_LINE_COUNT_LIMITED,
		};
	}
	return {
		mode: "hunk",
		tokenizeMaxLength: TOKENIZE_MAX_LENGTH_DEFAULT,
		expansionLineCount: EXPANSION_LINE_COUNT_DEFAULT,
	};
}

/** 已解析 diff 的变更行数（所有 change 块的 additions + deletions 之和）。 */
export function countChangedLines(fileDiff: {
	readonly hunks: readonly {
		readonly hunkContent: readonly { readonly type: string; readonly deletions?: number; readonly additions?: number }[];
	}[];
}): number {
	let changed = 0;
	for (const hunk of fileDiff.hunks) {
		for (const content of hunk.hunkContent) {
			if (content.type !== "change") continue;
			changed += (content.deletions ?? 0) + (content.additions ?? 0);
		}
	}
	return changed;
}
