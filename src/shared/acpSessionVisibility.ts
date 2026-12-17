import type { AcpSessionProvenance } from "./types/acp";

/**
 * 侧栏 / Web 会话列表的 ACP 可见性唯一判据：
 * - 非 ACP 会话始终可见；
 * - 开启「自动显示外部 CLI 历史会话」时全部可见；
 * - 默认关闭时，仅展示 PiDeck 自建（pideck）与用户显式接入（imported）的会话，隐藏未认领的后台发现记录（discovered）。
 */
export function isAcpEntryVisible(entry: { backend?: string; acpProvenance?: AcpSessionProvenance }, showDiscovered: boolean): boolean {
	if (entry.backend !== "acp") return true;
	if (showDiscovered) return true;
	return entry.acpProvenance !== "discovered";
}
