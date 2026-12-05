import { FileSearch } from "lucide-react";
import type { SessionSearchResult } from "../../../../shared/types";
import { t } from "../../i18n";
import type { SessionContentSearchHitView } from "../../utils/sessionContentSearchHits";
import { TitleScrollText } from "./TitleScrollText";

/**
 * 侧栏跨会话正文搜索的**结果汇总**（搜索词非空时展示：命中的会话、命中数、首条片段）。
 *
 * 它只是信息条，不是可点列表：搜索面板（morphing search）打开时会铺一层
 * `fixed inset-0` 的透明遮罩接管全部指针事件，侧栏这一块在遮罩下层，鼠标点不到；
 * 而面板一关，搜索词被清空、这块也随之卸载。把它做成按钮只会留下「看得见点不到」
 * 的死点击路径（2026-12 实测：Playwright 报遮罩拦截点击）。
 *
 * 真正的跳转入口是命令面板里的会话项：正文命中经 `sidebarSearchItems` 注入成
 * 带 `jumpMessageId` 的条目，选中时先挂 pendingMessageJump 再打开会话
 * （判据 e2e/session-search-jump.spec.ts）。
 *
 * 结果（`result`）与映射好的命中（`hits`）由调用方传入：面板与这块共用同一份
 * 命中（hook 只能有一处调用，否则双倍 IPC）。
 */
export function SessionContentSearchResults(props: { result: SessionSearchResult | null; hits: SessionContentSearchHitView[] }) {
	const matched = props.hits;
	if (matched.length === 0) return null;

	return (
		<div className="session-content-search-results flex shrink-0 flex-col gap-1 rounded-lg border border-border-subtle bg-bg-panel/60 p-1.5" data-slot="session-content-search-results" aria-live="polite">
			<div className="flex items-center gap-1.5 px-1 text-micro text-text-tertiary">
				<FileSearch size={10} aria-hidden="true" />
				<span>{t("sidebar.sessionContentResults", { count: props.result?.totalHitSessions ?? matched.length })}</span>
				{props.result?.truncated ? <span className="truncate">{t("sidebar.sessionContentTruncated")}</span> : null}
			</div>
			{matched.map(({ record, matchCount, snippet }) => (
				<div key={record.id} className="flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left">
					<TitleScrollText text={record.title} className="w-full flex-none text-control font-medium text-foreground" />
					<span className="flex min-w-0 items-center gap-1.5 text-caption text-text-tertiary">
						<span className="shrink-0">{t("sidebar.sessionContentMatchCount", { count: matchCount })}</span>
						<span className="truncate text-text-secondary">{snippet}</span>
					</span>
				</div>
			))}
		</div>
	);
}
