import type { ReactNode } from "react";
import { LogoMark } from "../app/LogoMark";
import { t } from "../../i18n";

/** 五点波浪的错峰延迟；走已有的 animate-pideck-dot（CSS keyframes，常驻不占 JS 主线程）。 */
const OPENING_DOT_DELAYS_MS = [0, 120, 240, 360, 480];

function OpeningDots() {
	return (
		<div className="flex items-center gap-1.5" aria-hidden="true">
			{OPENING_DOT_DELAYS_MS.map((delay) => (
				<span key={delay} className="size-1.5 rounded-full bg-primary animate-pideck-dot motion-reduce:animate-none" style={{ animationDelay: `${delay}ms` }} />
			))}
		</div>
	);
}

/** 会话开场动画：品牌标 + 呼吸光晕 + 错峰点阵 + 即将到来的消息骨架，统一给历史读盘与 ACP 恢复用。 */
function SessionOpeningHero(props: { label: ReactNode; skeleton?: boolean }) {
	return (
		<div className="flex w-full max-w-[520px] flex-col items-center gap-5 animate-pideck-surface-in">
			<div className="relative grid size-24 place-items-center">
				<span aria-hidden="true" className="absolute inset-0 rounded-full bg-primary animate-pideck-pulse" />
				<span aria-hidden="true" className="absolute inset-2 rounded-full border border-border-subtle/80" />
				<LogoMark size={64} />
			</div>
			<div className="flex flex-col items-center gap-2.5 text-center">
				<OpeningDots />
				<p className="text-body font-medium text-foreground">{props.label}</p>
			</div>
			{props.skeleton ? (
				<div aria-hidden="true" className="history-loading-placeholder flex w-full max-w-[380px] flex-col gap-2 rounded-lg border border-border-subtle/60 bg-bg-muted/40 px-4 py-3">
					<div className="skeleton-line" />
					<div className="skeleton-line" />
					<div className="skeleton-line" />
				</div>
			) : null}
		</div>
	);
}

/** 空时间线的加载反馈占据本栏剩余高度，不在页面/消息列表顶端另挂一条提示。 */
export function SessionTimelineOpeningState({ loading, children }: { loading: boolean; children?: ReactNode }) {
	return (
		<div role="status" data-testid="session-timeline-opening" className="flex flex-1 min-w-0 flex-col items-center justify-center py-6" aria-live="polite">
			{loading ? (
				<div className="history-loading flex w-full flex-col items-center gap-5">
					<SessionOpeningHero label={children ?? t("app.historyLoading")} />
					<div className="history-loading-placeholder w-full max-w-[520px]">
						<div className="skeleton-bubble" />
						<div className="skeleton-line" />
						<div className="skeleton-line" />
						<div className="skeleton-line" />
					</div>
					<div className="history-loading-placeholder w-full max-w-[520px]">
						<div className="skeleton-line" />
						<div className="skeleton-line" />
						<div className="skeleton-line" />
					</div>
				</div>
			) : (
				children
			)}
		</div>
	);
}

/**
 * ACP 历史恢复/初始化激活中的居中加载态。
 * 不复用 session-timeline-opening 测试锚点：ACP 激活期时间线必须保持空骨架语义，
 * 不得触发历史读盘骨架的宿主切换（见 e2e/acp-session-opening.spec.ts）。
 */
export function SessionAcpRestoreLoading(props: { toolName: string }) {
	return (
		<div role="status" data-testid="session-acp-restore-loading" aria-live="polite" className="flex flex-1 min-w-0 flex-col items-center justify-center px-6 py-8">
			<SessionOpeningHero label={t("acp.restoringHistory", { tool: props.toolName })} skeleton />
		</div>
	);
}

/**
 * 等到助手有内容可显示。占位行换成真实行时组件会重挂，避免重新从透明淡入。
 */
export function SessionReplyLoading() {
	return (
		<div role="status" data-testid="session-reply-loading" aria-live="polite" aria-label={t("agent.loading.waitingResponse")} className="flex min-w-0 flex-col items-start gap-3 py-1">
			<OpeningDots />
			<div aria-hidden="true" className="history-loading-placeholder flex w-full max-w-[380px] flex-col gap-2 rounded-lg border border-border-subtle/60 bg-bg-muted/40 px-4 py-3">
				<div className="skeleton-line" />
				<div className="skeleton-line" />
				<div className="skeleton-line" />
			</div>
		</div>
	);
}

/** IPC may prefix a thrown message. Keep paths and unrelated parse errors intact. */
export function SessionHistoryErrorDetail({ error }: { error?: string }) {
	if (!error) return null;
	const reason = error
		.trim()
		.replace(/^Error invoking remote method ['"][^'"]+['"]:\s*/, "")
		.replace(/^Error:\s*/, "");
	return <p className="max-w-[560px] whitespace-pre-wrap break-all text-xs text-muted-foreground">{reason === "history-changed" ? t("timeline.loadMoreRetryable") : error}</p>;
}
