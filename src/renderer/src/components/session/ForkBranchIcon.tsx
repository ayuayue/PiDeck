/**
 * 「从这条回复分叉」图标：主干向上箭头 + 左侧分出左箭头（无圆点）。
 *
 * 参考 ChatGPT「Branch in new chat」的图标语言（替代三叉圆点 GitFork），
 * 在 24×24 网格上居中（内容 x=6..18，y=4..20），stroke 参数与 Lucide 一致，
 * 在 14px 尺寸下与同行 Copy / Star / Share 视觉重量对齐。
 */
export function ForkBranchIcon(props: { size?: number; strokeWidth?: number; className?: string }) {
	const size = props.size ?? 14;
	return (
		<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={props.strokeWidth ?? 1.8} strokeLinecap="round" strokeLinejoin="round" className={props.className} aria-hidden="true">
			<path d="M15 20V4m-3 3 3-3 3 3" />
			<path d="M6 13h5a4 4 0 0 1 4 4" />
			<path d="m9 10-3 3 3 3" />
		</svg>
	);
}
