import type { ReactNode } from "react";
import { ScrollArea } from "../ui-shadcn/scroll-area";

/** 引导步骤与演示面板共用的滚动区，表单按内容高度排版，长列表在字段内单独虚拟化。 */
export function OnboardingScrollArea({ children, reel = false }: { children: ReactNode; reel?: boolean }) {
	// Radix 默认的 table 包装会被长路径撑宽。让内容以视口为准，演示面板仅在高度足够时居中。
	return (
		<ScrollArea className={`min-h-0 min-w-0 [&>[data-slot=scroll-area-viewport]>div]:flex! [&>[data-slot=scroll-area-viewport]>div]:min-h-full [&>[data-slot=scroll-area-viewport]>div]:flex-col ${reel ? "hidden border-l border-border-subtle bg-bg-page-raised lg:block" : "flex-1"}`}>
			<div className={`flex flex-col gap-3 ${reel ? "my-auto px-6 py-6 xl:px-9" : "pr-2"}`}>{children}</div>
		</ScrollArea>
	);
}
