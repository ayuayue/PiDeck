/** 统一的行号栏 + 选区 + Diff 视觉语言（Scheme B「纸墨制图台」）：
 * - 去掉生硬分隔竖线，改用留白与 tabular-nums 色阶分层；
 * - @pierre/diffs 中 [data-gutter]/[data-content] 为兄弟列，data-selected-line /
 *   data-editor-active-line / data-line-type 直接落在 [data-column-number] 自身上，必须用扁平属性选择器；
 * - 选中行号联动 2px 主题色连续细竖条，不叠脏 activeLine 双色；
 * - 字体跟随外观设置（--font-family-mono）。 */
export function buildPierreBaseCSS(mode: "file" | "diff", opts?: { readOnly?: boolean }): string {
	const readOnlySelectionCSS =
		mode === "diff" || opts?.readOnly
			? `
	::selection {
		background-color: var(--diffs-editor-selection-bg) !important;
		color: inherit !important;
	}
	:host([data-theme="dark"]) ::selection {
		background-color: color-mix(in srgb, var(--color-accent) 22%, transparent) !important;
		color: inherit !important;
	}`
			: "";
	const common = `
	:root, :host {
		--diffs-font-family: var(--font-family-mono);
		--diffs-header-font-family: var(--font-family-base);
		--diffs-font-size: 13px;
		--diffs-line-height: 22px;
		--diffs-bg: var(--color-bg-panel);
		--diffs-gap-style: none;
		--diffs-fg-number-override: var(--color-text-faint);
		--diffs-selection-base: var(--color-accent);
		--diffs-modified-color-override: var(--color-accent);
		--diffs-bg-caret-override: var(--color-accent);
		--diffs-editor-selection-bg: color-mix(in srgb, var(--color-accent) 12%, transparent);
		--diffs-bg-selection-number-override: transparent;
		--diffs-scrollbar-gutter-override: 6px;
		--diffs-scrollbar-thumb: color-mix(in srgb, var(--color-border-strong) 70%, transparent);
		--diffs-scrollbar-thumb-hover: var(--color-text-tertiary);
		--diffs-bg-search-match-override: rgba(245, 158, 11, 0.28);
		--diffs-bg-search-match-current-override: rgba(245, 158, 11, 0.62);
		--diffs-fg-search-match-override: inherit;
		--diffs-fg-search-match-current-override: var(--color-text-primary);
	}
	:host([data-theme="dark"]) {
		--diffs-bg-search-match-override: rgba(251, 191, 36, 0.25);
		--diffs-bg-search-match-current-override: rgba(251, 191, 36, 0.55);
		--diffs-fg-search-match-override: inherit;
		--diffs-fg-search-match-current-override: #121212;
	}
	[data-line-annotation],
	[data-gutter-buffer="annotation"] {
		background-color: transparent !important;
	}
	[data-overflow="wrap"],
	[data-overflow="wrap"] [data-code] {
		--diffs-overflow-override: hidden;
		overflow-x: hidden !important;
	}
	/* 覆盖全局继承的 scrollbar-color，避免 Chromium 121+ 忽略 ::-webkit-scrollbar 而回退到 Windows 12px 箭头滚动条 */
	[data-code] {
		scrollbar-color: auto !important;
		scrollbar-width: auto !important;
	}
	[data-code]::-webkit-scrollbar {
		width: 0;
		height: 6px;
	}
	[data-code]::-webkit-scrollbar-button {
		display: none !important;
		width: 0;
		height: 0;
	}
	[data-code]::-webkit-scrollbar-track {
		background: transparent;
	}
	[data-code]::-webkit-scrollbar-thumb {
		background-color: var(--diffs-scrollbar-thumb) !important;
		border-radius: 3px;
	}
	[data-code]::-webkit-scrollbar-thumb:hover {
		background-color: var(--diffs-scrollbar-thumb-hover) !important;
	}
	[data-column-number] {
		font-variant-numeric: tabular-nums;
		padding-right: 12px !important;
		border-right: none !important;
		background-color: transparent !important;
		transition: color 0.12s ease;
	}
	[data-gutter] {
		background-color: var(--color-bg-panel) !important;
		border-right: none !important;
	}
	/* 选中区间：行号加粗提亮 + 内缩 2px 主题色细竖条，消灭双色叠加 */
	[data-column-number][data-selected-line] {
		color: var(--color-text-primary) !important;
		font-weight: 500;
		box-shadow: inset -2px 0 0 var(--color-accent) !important;
		background-color: transparent !important;
	}
	/* 避免光标所在行在选中态再叠一层不同色相 */
	[data-column-number][data-editor-active-line]:not([data-selected-line]) {
		color: var(--color-text-primary) !important;
		background-color: transparent !important;
	}
	[data-line][data-editor-active-line]:not([data-selected-line]) {
		--diffs-computed-editor-active-line-bg: color-mix(in srgb, var(--color-text-primary) 3%, transparent);
	}
	[data-line][data-selected-line][data-editor-active-line] {
		--diffs-computed-editor-active-line-bg: var(--diffs-computed-selected-line-bg);
	}
	${readOnlySelectionCSS}
	`;

	if (mode === "file") {
		return `
		${common}
		:host([data-theme="dark"]) {
			--diffs-editor-selection-bg: color-mix(in srgb, var(--color-accent) 22%, transparent);
		}
		[data-selection-action-popover] {
			background-color: var(--color-bg-popover, #ffffff) !important;
			border: 1px solid var(--color-border-strong, rgba(13, 13, 13, 0.16)) !important;
			box-shadow: var(--shadow-popover, 0 4px 12px -2px rgba(9, 9, 11, 0.12)) !important;
			border-radius: var(--radius-md, 8px) !important;
			padding: 3px !important;
			gap: 2px !important;
			z-index: 120 !important;
		}
		[data-line] {
			padding-left: 8px;
		}
		[data-line][data-selected-line] {
			background-color: color-mix(in srgb, var(--color-accent) 10%, transparent) !important;
		}
		:host([data-theme="dark"]) [data-line][data-selected-line] {
			background-color: color-mix(in srgb, var(--color-accent) 18%, transparent) !important;
		}
		`;
	}

	return `
	${common}
	:root, :host {
		--diffs-addition-base: var(--color-success);
		--diffs-deletion-base: var(--color-danger);
		--diffs-bg-addition-override: color-mix(in srgb, var(--color-success) 10%, var(--color-bg-panel));
		--diffs-bg-deletion-override: color-mix(in srgb, var(--color-danger) 10%, var(--color-bg-panel));
		--diffs-bg-addition-emphasis-override: color-mix(in srgb, var(--color-success) 20%, transparent);
		--diffs-bg-deletion-emphasis-override: color-mix(in srgb, var(--color-danger) 20%, transparent);
		--diffs-bg-separator-override: var(--color-bg-muted);
		--diffs-bg-buffer-override: color-mix(in srgb, var(--color-text-primary) 5%, transparent);
		--diffs-bg-context-gutter-override: transparent;
	}
	:host([data-theme="dark"]) {
		--diffs-bg-addition-override: color-mix(in srgb, var(--color-success) 14%, var(--color-bg-panel));
		--diffs-bg-deletion-override: color-mix(in srgb, var(--color-danger) 15%, var(--color-bg-panel));
		--diffs-bg-addition-emphasis-override: color-mix(in srgb, var(--color-success) 26%, transparent);
		--diffs-bg-deletion-emphasis-override: color-mix(in srgb, var(--color-danger) 26%, transparent);
	}
	[data-line][data-line-type="change-addition"],
	[data-column-number][data-line-type="change-addition"],
	[data-gutter-buffer][data-line-type="change-addition"]:not([data-gutter-buffer="buffer"]) {
		background-color: var(--diffs-bg-addition-override) !important;
	}
	[data-line][data-line-type="change-deletion"],
	[data-column-number][data-line-type="change-deletion"],
	[data-gutter-buffer][data-line-type="change-deletion"]:not([data-gutter-buffer="buffer"]) {
		background-color: var(--diffs-bg-deletion-override) !important;
	}
	[data-column-number][data-line-type="change-addition"] {
		color: var(--color-success) !important;
	}
	[data-column-number][data-line-type="change-deletion"] {
		color: var(--color-danger) !important;
	}
	/* 统一 3px 实色变更竖条，替换库默认的 4px 斑马纹删除条 */
	[data-indicators="bars"] [data-column-number][data-line-type="change-addition"]:before {
		width: 3px !important;
		background-color: var(--color-success) !important;
		background-image: none !important;
	}
	[data-indicators="bars"] [data-column-number][data-line-type="change-deletion"]:before {
		width: 3px !important;
		background-color: var(--color-danger) !important;
		background-image: none !important;
	}
	/* 分栏中缝极细分隔线 */
	[data-diff-type="split"][data-overflow="scroll"] [data-additions],
	[data-diff-type="split"][data-overflow="wrap"] [data-additions] [data-gutter] {
		border-left: 1px solid var(--color-border-subtle) !important;
	}
	[data-separator="line-info"] {
		height: 28px !important;
		font-size: 12px !important;
	}
	[data-separator-content] {
		color: var(--color-text-tertiary) !important;
		font-variant-numeric: tabular-nums;
	}
	[data-expand-button] {
		color: var(--color-text-tertiary) !important;
		border-right: 1px solid var(--color-bg-panel) !important;
		transition: color 0.12s ease, background-color 0.12s ease;
	}
	[data-expand-button]:hover {
		color: var(--color-text-primary) !important;
		background-color: var(--color-bg-hover) !important;
	}
	[data-gutter-buffer="buffer"] {
		background: var(--color-bg-panel) !important;
	}
	[data-line-type="context"][data-column-number],
	[data-line-type="metadata"][data-column-number],
	[data-line-type="expanded"][data-column-number] {
		background-color: transparent !important;
	}
	[data-line][data-selected-line][data-line-type="context"] {
		background-color: color-mix(in srgb, var(--color-accent) 10%, transparent) !important;
	}
	:host([data-theme="dark"]) [data-line][data-selected-line][data-line-type="context"] {
		background-color: color-mix(in srgb, var(--color-accent) 18%, transparent) !important;
	}
	[data-column-number][data-selected-line] {
		color: var(--color-text-primary) !important;
		font-weight: 500;
		box-shadow: inset -2px 0 0 var(--color-accent) !important;
	}
	`;
}
