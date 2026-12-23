import type { Terminal } from "@xterm/xterm";

/** 字体族兜底：xterm 需要具体字体串（canvas 测量），不能用 var() */
const TERMINAL_FALLBACK_FONT_FAMILY = '"Cascadia Mono", Consolas, monospace';
/** 字号兜底（px）：与 --font-size-control 的出厂值一致 */
const TERMINAL_FALLBACK_FONT_SIZE = 13;

/**
 * 字体解析（终端创建与热更新两处共用）：
 * - 字体族：设置为空则跟随外观的代码字体 token（--font-family-mono）；
 * - 字号：设置为 null 则跟随 UI 字号档（--font-size-control）。
 * xterm 走 canvas 测量，必须拿到具体字体串与像素值，不能传 var()。
 */
export function resolveTerminalFont(settings: { fontFamily: string; fontSize: number | null }): {
	fontFamily: string;
	fontSize: number;
} {
	const rootStyle = getComputedStyle(document.documentElement);
	return {
		fontFamily: settings.fontFamily.trim() || rootStyle.getPropertyValue("--font-family-mono").trim() || TERMINAL_FALLBACK_FONT_FAMILY,
		fontSize: settings.fontSize ?? (Number.parseFloat(rootStyle.getPropertyValue("--font-size-control")) || TERMINAL_FALLBACK_FONT_SIZE),
	};
}

/** Runtime refresh can remount xterm after the composer/editor already claimed keyboard input. */
export function focusWithoutStealingInput(terminal: Terminal, container: HTMLElement | null): void {
	const focused = document.activeElement;
	if (focused?.matches("input, textarea, [contenteditable='true']") && !container?.contains(focused)) return;
	terminal.focus();
}
