/**
 * IME（输入法）合成阶段判定：合成中的 Enter 是「选字上屏」，不是提交/确认/跳转。
 *
 * 同时兼容 React 合成事件（带 nativeEvent）与 DOM 原生 KeyboardEvent（如 TipTap 桥接）：
 * 部分 Chromium/macOS 输入法只报 keyCode/which 229，没有 isComposing。
 */
export type ImeKeyboardEventLike = {
	key?: string;
	keyCode?: number;
	which?: number;
	isComposing?: boolean;
	nativeEvent?: {
		key?: string;
		keyCode?: number;
		which?: number;
		isComposing?: boolean;
	};
};

export function isComposingImeEvent(event: ImeKeyboardEventLike): boolean {
	if (event.isComposing || event.nativeEvent?.isComposing) return true;
	if (event.key === "Process" || event.nativeEvent?.key === "Process") return true;
	return event.keyCode === 229 || event.which === 229 || event.nativeEvent?.keyCode === 229 || event.nativeEvent?.which === 229;
}
