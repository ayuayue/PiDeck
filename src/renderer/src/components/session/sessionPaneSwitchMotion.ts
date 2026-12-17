export type SessionPaneSwitchMotionInput = {
	previousSessionId: string | undefined;
	nextSessionId: string | undefined;
	previousInSplit: boolean;
	nextInSplit: boolean;
	navigationMode: string;
	reducedMotion: boolean;
};

/**
 * 单栏切 Tab 不播整区淡入。淡入从 opacity 0 开始，已经留在内存里的时间线也会先闪没再出现。
 * 分屏进出仍播：布局真的变了。分屏内部换焦点、简洁模式、减少动效都不播。
 */
export function shouldAnimateSessionPaneSwitch(input: SessionPaneSwitchMotionInput): boolean {
	if (!input.nextSessionId || input.previousSessionId === input.nextSessionId) return false;
	if (input.navigationMode === "simple" || input.reducedMotion) return false;
	if (input.previousInSplit === input.nextInSplit) return false;
	return true;
}
