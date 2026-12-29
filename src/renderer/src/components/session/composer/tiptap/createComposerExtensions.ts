/**
 * Composer TipTap 扩展组装：StarterKit 裁剪 + mention。
 * 数学 / mermaid 后续只在本文件追加，避免散落 configure。
 */

import StarterKit from "@tiptap/starter-kit";
import { MentionChip } from "./mentionChip";
import { COMPOSER_SMOOTH_TYPING_ENABLED, SmoothTyping } from "./smoothTyping";

export function createComposerExtensions() {
	return [
		StarterKit.configure({
			heading: false,
			bold: false,
			italic: false,
			strike: false,
			code: false,
			codeBlock: false,
			blockquote: false,
			bulletList: false,
			orderedList: false,
			listItem: false,
			horizontalRule: false,
			// 禁用 link：粘贴 HTML 时不要把 URL/实体解析成可点链接（composer 只认纯文本）
			link: false,
			// 保留 document / paragraph / hardBreak / history
		}),
		MentionChip,
		// 打字机动画按 COMPOSER_SMOOTH_TYPING_ENABLED 在代码里关闭：不挂扩展即完全退回原生光标与
		// 零装饰（不只是 motionAllowed() 的运行时降级，避免系统关动画时的异常表现）。
		...(COMPOSER_SMOOTH_TYPING_ENABLED ? [SmoothTyping] : []),
	];
}
