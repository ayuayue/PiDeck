import type { ReactNode } from "react";
import type { RenderMessage } from "../../app/AppUtils";
import { useEffect, useState, useContext } from "react";
import { TimelineDemandContext } from "./timelineDemandContext";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { InterimAnswer } from "../turn/InterimAnswer";
import type { TimelineBodySegment } from "./timelineStoredHistoryProjection";

type Result = { sessionId: string; body: readonly TimelineBodySegment[]; text: string | null };

interface StoredHistoryBodyProps {
	sessionId: string;
	text: string;
	messageId: string;
	body?: readonly TimelineBodySegment[];
	variant?: "process";
	isStreaming?: boolean;
	onOpenExternal: (url: string) => void;
	onOpenFile?: (path: string) => void;
}

/** Reads are owned by the mounted body, never by an ancestor or a header. */
export function useStoredHistoryBody(sessionId: string | undefined, body: readonly TimelineBodySegment[] | undefined) {
	const queue = useContext(TimelineDemandContext);
	const [result, setResult] = useState<Result>();
	useEffect(() => {
		if (!body || !sessionId) return;
		let active = true;
		const controller = new AbortController();
		const reads = body.map(async (segment) => {
			if (segment.kind === "inline") return segment.text;
			const request = { kind: "assistant-body", entryId: segment.entryId, part: segment.part } as const;
			const reply = queue ? await queue.readBody(request, controller.signal) : await desktopApi.sessions.readTimelineNode(sessionId, request);
			if (reply?.kind !== "assistant-body" || reply.value.status !== "ok") return null;
			return reply.value.value.text;
		});
		void Promise.all(reads).then(
			(parts) => {
				if (active) setResult({ sessionId, body, text: parts.includes(null) ? null : parts.join("\n") });
			},
			() => {
				if (active) setResult({ sessionId, body, text: null });
			},
		);
		return () => {
			active = false;
			controller.abort();
		};
	}, [body, sessionId, queue]);
	if (!sessionId || !body) return null;
	return result?.sessionId === sessionId && result.body === body ? result.text : undefined;
}

export function HistoryBodyStatus({ failed }: { failed: boolean }) {
	return (
		<div role={failed ? "alert" : "status"} className="min-h-9 px-2 py-1 text-sm text-muted-foreground">
			{t(failed ? "timeline.loadFailed" : "timeline.loadingMore")}
		</div>
	);
}

export function StoredHistoryBody({ body, sessionId, text, ...props }: StoredHistoryBodyProps) {
	const current = useStoredHistoryBody(sessionId, body);

	if (body && typeof current !== "string") return <HistoryBodyStatus failed={current === null} />;
	if (body && current !== undefined && current !== null) text = current;
	return <InterimAnswer mode="settled" hidden={false} text={text} {...props} />;
}

type Run = Extract<RenderMessage, { kind: "agent-run" }>;

/** 正文、复制、收藏和分叉必须看同一份已解析的最终回复；不改快照里的占位消息。 */
export function StoredTurnOutcome({ sessionId, run, messageId, body, render }: { sessionId: string; run: Run; messageId: string; body: readonly TimelineBodySegment[]; render: (run: Run) => ReactNode }) {
	const text = useStoredHistoryBody(sessionId, body);
	if (typeof text !== "string") return <HistoryBodyStatus failed={text === null} />;
	const items = run.items.map((item) => (item.kind === "message" && item.message.id === messageId ? { ...item, message: { ...item.message, text, meta: { ...item.message.meta, timelineDeferredText: false } } } : item));
	return render({ ...run, items });
}
