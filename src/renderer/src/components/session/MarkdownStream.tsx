/**
 * MarkdownStream 的按需加载入口。
 *
 * 真正的渲染实现（Streamdown + math/katex + code/mermaid 插件）在
 * MarkdownStreamImpl.tsx：让首屏/未打开任何会话的窗口不必在启动时解析整份
 * markdown 渲染实现；首次真正渲染正文时才拉取动态 chunk，Suspense fallback 只占位不解析。
 * 调用方仍从 "./MarkdownStream" 导入，组件契约与 memo 优化留在实现内。
 */
import { Component, lazy, Suspense, type ReactNode } from "react";
import type { MarkdownStreamProps } from "./MarkdownStreamImpl";

export { STREAM_LIGHT_MAX_CHARS } from "./markdownStreamPolicy";
export type { MarkdownStreamPreset, MarkdownStreamProps } from "./MarkdownStreamImpl";

// Chunk 读取失败在 Electron/杀软环境下偶发；lazy 会缓存 rejected promise，
// 因此局部兜底为纯文本，绝不让异常冒泡到根 AppErrorBoundary（会整页重载丢草稿）。
class MarkdownStreamBoundary extends Component<{ text: string; children: ReactNode }, { failed: boolean }> {
	override state = { failed: false };

	static getDerivedStateFromError() {
		return { failed: true };
	}

	override render() {
		if (this.state.failed) return <div className="answer-section whitespace-pre-wrap">{this.props.text}</div>;
		return this.props.children;
	}
}

const LazyMarkdownStream = lazy(async () => {
	try {
		const module = await import("./MarkdownStreamImpl");
		return { default: module.MarkdownStream };
	} catch {
		// 瞬时读取失败重试一次；仍失败则交给局部 ErrorBoundary 降级纯文本。
		const module = await import("./MarkdownStreamImpl");
		return { default: module.MarkdownStream };
	}
});

function MarkdownStreamFallback(props: MarkdownStreamProps) {
	// 保留原文而非零高度占位：首次解析期间仍可读、可滚动，跳转/行高测量也有几何。
	return (
		<div className="answer-section whitespace-pre-wrap" data-markdown-pending="1">
			{props.text}
		</div>
	);
}

export function MarkdownStream(props: MarkdownStreamProps) {
	return (
		<MarkdownStreamBoundary text={props.text}>
			<Suspense fallback={<MarkdownStreamFallback {...props} />}>
				<LazyMarkdownStream {...props} />
			</Suspense>
		</MarkdownStreamBoundary>
	);
}
