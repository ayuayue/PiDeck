import { Search } from "lucide-react";
import type { SessionRecord } from "../../../../shared/types";
import { t } from "../../i18n";
import { TitleScrollText } from "./TitleScrollText";

/**
 * 侧栏 DSH 全文命中（G9）：搜索词非空时展示匹配的 DSH 会话（标题 + 命中片段）。
 *
 * 只是信息条，不是可点列表：搜索面板打开时 `fixed inset-0` 遮罩接管全部指针事件，
 * 这块在遮罩下层；面板一关搜索词清空、这块卸载。做成按钮就是死点击路径
 * （与 SessionContentSearchResults 同一结论，2026-12 实测）。
 *
 * 跳转入口是命令面板里的会话项：DSH 片段经 buildSidebarSearchItems 注入成 keywords，
 * 命中会话因此能在面板里选中并打开（sidebarSearchItems 的 dshSnippets）。
 *
 * 结果与记录由调用方传入：hook 只能在 SidebarContent 调一次，面板与这块共用一份
 * （否则双倍 IPC），映射也在调用方做一次。
 */
export function DshSearchResults(props: { results: ReadonlyArray<{ sessionId: string; snippet: string }>; records: Readonly<Record<string, SessionRecord>> }) {
	const matched = props.results
		.map((result) => {
			const record = Object.values(props.records).find((candidate) => candidate.dshSessionId === result.sessionId);
			return record ? { record, snippet: result.snippet } : undefined;
		})
		.filter((item): item is { record: SessionRecord; snippet: string } => Boolean(item));
	if (matched.length === 0) return null;

	return (
		<div className="dsh-search-results flex shrink-0 flex-col gap-1 rounded-lg border border-border-subtle bg-bg-panel/60 p-1.5" data-slot="dsh-search-results" aria-live="polite">
			<div className="flex items-center gap-1.5 px-1 text-micro text-text-tertiary">
				<Search size={10} aria-hidden="true" />
				<span>{t("sidebar.dshSearchResults")}</span>
			</div>
			{matched.map(({ record, snippet }) => (
				<div key={record.id} className="flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left">
					<TitleScrollText text={record.title} className="w-full flex-none text-control font-medium text-foreground" />
					<span className="truncate text-caption text-text-secondary">{snippet}</span>
				</div>
			))}
		</div>
	);
}
