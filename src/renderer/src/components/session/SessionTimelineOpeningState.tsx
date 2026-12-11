import type { ReactNode } from "react";
import { t } from "../../i18n";

/** 空时间线的加载反馈占据本栏剩余高度，不在页面/消息列表顶端另挂一条提示。 */
export function SessionTimelineOpeningState({ loading, children }: { loading: boolean; children?: ReactNode }) {
	return (
		<div role="status" data-testid="session-timeline-opening" className="flex flex-1 min-w-0 flex-col items-center justify-center py-6" aria-live="polite">
			{loading ? (
				<div className="history-loading w-full">
					<div className="history-loading-placeholder w-full">
						<div className="skeleton-bubble" />
						<div className="skeleton-line" />
						<div className="skeleton-line" />
						<div className="skeleton-line" />
					</div>
					<div className="history-loading-placeholder w-full">
						<div className="skeleton-line" />
						<div className="skeleton-line" />
						<div className="skeleton-line" />
					</div>
					<div className="history-loading-placeholder w-full">
						<div className="skeleton-line" />
						<div className="skeleton-line" />
					</div>
					<div className="self-center pt-4 text-caption">{children ?? t("app.historyLoading")}</div>
				</div>
			) : (
				children
			)}
		</div>
	);
}
