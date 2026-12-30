import { useEffect, useState, useContext } from "react";
import { TimelineDemandContext } from "./timelineDemandContext";
import type { ChatMessage } from "../../../../../shared/types";
import { desktopApi } from "../../../desktopApi";

type DeferredText = { key: string; value: { status: "ready"; text: string } | { status: "unavailable" } };

/** Unmigrated rows or a closed session may share the same cached page. Fetch
 * deferred text only when that legacy result is mounted and disclosed. */
export function useDeferredHistoryToolText(sessionId: string | undefined, message: ChatMessage, expanded: boolean) {
	const queue = useContext(TimelineDemandContext);
	const deferred = message.meta?.timelineBodyDeferred === true;
	const entryId = typeof message.meta?.entryId === "string" ? message.meta.entryId : undefined;
	const key = JSON.stringify([sessionId, message.id, entryId]);
	const [read, setRead] = useState<DeferredText>();
	useEffect(() => {
		if (!deferred || !expanded || !sessionId || !entryId) {
			setRead(undefined);
			return;
		}
		let active = true;
		const controller = new AbortController();
		const request = { kind: "tool-result", entryId } as const;
		const result = queue ? queue.readBody(request, controller.signal) : desktopApi.sessions.readTimelineNode(sessionId, request);
		void result.then(
			(reply) => {
				if (!active) return;
				const value = reply?.kind === "tool-result" && reply.value.status === "ok" ? { status: "ready" as const, text: reply.value.value.text } : { status: "unavailable" as const };
				setRead({ key, value });
			},
			() => {
				if (active) setRead({ key, value: { status: "unavailable" } });
			},
		);
		return () => {
			active = false;
			controller.abort();
		};
	}, [deferred, entryId, expanded, key, sessionId, queue]);
	if (!deferred) return undefined;
	if (!sessionId || !entryId) return { status: "unavailable" } as const;
	return read?.key === key ? read.value : ({ status: "loading" } as const);
}
