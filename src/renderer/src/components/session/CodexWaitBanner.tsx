import { useAtomValue } from "jotai";
import { Timer, TimerReset } from "lucide-react";
import { useEffect, useState } from "react";
import type { CodexWaitNotice } from "../../../../shared/types/agent";
import { sessionRuntimeBySessionIdAtomFamily } from "../../atoms/session-selectors";
import { t } from "../../i18n";
import { Alert, AlertDescription, AlertTitle } from "../ui-shadcn/alert";
import { Button } from "../ui-shadcn/button";
import { useSessionPaneServices } from "./SessionPaneServices";

/** 分屏各自绑定本栏运行实例，切换会话后也能从快照恢复倒计时。 */
export function CodexWaitBanner({ sessionId, sessionTitle }: { sessionId: string; sessionTitle: string }) {
	const runtime = useAtomValue(sessionRuntimeBySessionIdAtomFamily(sessionId));
	const notice = runtime?.state?.codexWait;
	if (!notice || !runtime?.agentId || !runtime.state?.isTurnActive || runtime.status !== "running") return null;
	return <Countdown key={notice.requestId} notice={notice} title={sessionTitle || sessionId} target={{ sessionId, agentId: runtime.agentId, runtimeGeneration: runtime.runtimeGeneration }} />;
}

function Countdown({ notice, title, target }: { notice: CodexWaitNotice; title: string; target: { sessionId: string; agentId: string; runtimeGeneration: number } }) {
	const { api } = useSessionPaneServices();
	const [now, setNow] = useState(Date.now);
	const [status, setStatus] = useState<"ready" | "pending" | "failed" | "done">("ready");
	const remaining = Math.ceil((notice.deadline - now) / 1000);
	const expired = remaining <= 0 || status === "done";
	useEffect(() => {
		if (expired) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [expired]);
	if (expired) return null;
	const respond = async (confirmed: boolean) => {
		if (Date.now() >= notice.deadline || status === "pending") return;
		setStatus("pending");
		try {
			await api.sessions.sendUiResponse({ ...target, requestId: notice.requestId, response: { confirmed } });
			setStatus("done");
		} catch {
			setStatus("failed");
		}
	};
	return (
		<div className="shrink-0 px-3 py-1">
			<Alert role="status" className="min-w-0 grid-cols-[auto_minmax(0,1fr)] px-3 py-2">
				<Timer aria-hidden="true" />
				<AlertTitle className="min-w-0 tracking-normal" title={title}>
					{t(`acp.wait.${notice.phase}`)} · {title}
				</AlertTitle>
				<AlertDescription className="min-w-0">
					<div className="flex w-full flex-wrap items-center gap-x-3 gap-y-1">
						<span role="timer" aria-live="off" className="tabular-nums">
							{t("acp.wait.remaining", { silent: Math.max(0, Math.floor((now - notice.lastProgressAt) / 1000)), remaining })}
						</span>
						{notice.actionable && (
							<div className="flex flex-wrap gap-1">
								<Button type="button" size="xs" variant="outline" disabled={status === "pending"} onClick={() => void respond(true)}>
									<TimerReset aria-hidden="true" />
									{t("acp.wait.extend")}
								</Button>
								<Button type="button" size="xs" variant="ghost" disabled={status === "pending"} onClick={() => void respond(false)}>
									{t("acp.wait.keep")}
								</Button>
							</div>
						)}
					</div>
					{status === "failed" && <span className="text-warning">{t("acp.wait.failed")}</span>}
				</AlertDescription>
			</Alert>
		</div>
	);
}
