import type { VisionEventsInfo } from "../../../../shared/types";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { formatDuration } from "./TimelineFormat";

/** 视觉桥「请求详情」展开面板：展示最近一次 input 转换的模型/耗时/token/提示词与每张图结果。
 * 事件数据来自扩展写的 pi-deck-vision-events.jsonl（经 IPC 拉取），与消息文本里的图片 #N 序号同源。 */
export function VisionBridgeDetail(props: { events: VisionEventsInfo | null; loading: boolean }) {
	if (props.loading) {
		return <p className="mt-2 text-micro text-muted-foreground">…</p>;
	}
	const batch = props.events?.events.filter((e) => e.kind === "input").at(-1);
	if (!batch) {
		return <p className="mt-2 text-micro text-muted-foreground">{t("app.visionNoEvents")}</p>;
	}
	return (
		// scroll-ok: bounded —— 行数有硬上限（受控分页 / 上限常量 / 固定枚举），不随数据无限增长。
		<div className="mt-2 max-h-56 overflow-y-auto border-t border-border/60 pt-2 text-micro leading-relaxed text-muted-foreground">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
				<span className="font-mono text-foreground/80">{batch.model}</span>
				<span>{formatDuration(batch.totalDurationMs)}</span>
				<span>{t("app.imageAlt", { index: batch.items.length })}</span>
			</div>
			<ul className="mt-1 space-y-1">
				{batch.items.map((it) => (
					<li key={it.index} className={cn(it.ok ? "" : "text-danger", "break-words")}>
						{t("app.visionRequestItem", {
							index: it.index,
							duration: it.cached ? "" : `${formatDuration(it.durationMs)} · `,
							tokens: typeof it.outputTokens === "number" ? `${t("app.visionOutputTokens", { count: it.outputTokens })} · ` : "",
							status: it.cached ? t("app.visionCacheHit") : it.ok ? "" : t("app.visionRequestFailed", { error: it.error ?? "" }),
						})}
					</li>
				))}
			</ul>
			{/* 提示词完整显示：长模板换行展示，不再单行省略（用户反馈展开后内容看不全） */}
			<p className="mt-1 break-words whitespace-pre-wrap" title={batch.prompt}>
				{t("app.visionRequestPrompt")}：{batch.prompt}
			</p>
		</div>
	);
}
