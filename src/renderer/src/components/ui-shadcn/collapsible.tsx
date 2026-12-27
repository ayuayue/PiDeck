import { Collapsible as CollapsiblePrimitive } from "radix-ui";
import { cn } from "../../lib/utils";

function Collapsible({ ...props }: React.ComponentProps<typeof CollapsiblePrimitive.Root>) {
	return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />;
}

function CollapsibleTrigger({ ...props }: React.ComponentProps<typeof CollapsiblePrimitive.CollapsibleTrigger>) {
	return <CollapsiblePrimitive.CollapsibleTrigger data-slot="collapsible-trigger" {...props} />;
}

/**
 * 折叠内容：高度 + 透明度平滑过渡（展开 280ms / 收起 200ms，
 * 走 --radix-collapsible-content-height，收起带 forwards 且同步归零外占间距），
 * Radix Presence 会等 exit 动画结束再卸载，开合是平滑渐变而非 display:none 突变。
 * overflow-hidden 是高度动画的裁剪前提；消费方若把 CollapsibleContent 放进限高 flex
 * 滚动列，须自行补 shrink-0（排版事故纪律）。
 * reduced-motion 下由全局 0.001ms 规则退回瞬时开合且保留 animationend。
 */
type CollapsibleContentProps = React.ComponentProps<typeof CollapsiblePrimitive.CollapsibleContent> & {
	/** 覆盖默认开合动画 utility（仍走 @theme token + Tailwind，不新增手写 CSS class）。 */
	motionClassName?: string;
};

function CollapsibleContent({ className, motionClassName, ...props }: CollapsibleContentProps) {
	return <CollapsiblePrimitive.CollapsibleContent data-slot="collapsible-content" className={cn("overflow-hidden", motionClassName ?? "motion-safe:data-[state=open]:animate-pideck-collapsible-down motion-safe:data-[state=closed]:animate-pideck-collapsible-up", className)} {...props} />;
}

export { Collapsible, CollapsibleTrigger, CollapsibleContent };
