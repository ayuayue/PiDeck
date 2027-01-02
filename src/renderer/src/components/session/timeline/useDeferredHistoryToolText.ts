import { useEffect, useState, useContext } from "react";
import { TimelineDemandContext } from "./timelineDemandContext";
import type { ChatMessage } from "../../../../../shared/types";
import type { TimelineToolReadRef } from "../../../../../shared/timelineNodeReads";
import { desktopApi } from "../../../desktopApi";

type DeferredText = { key: string; value: { status: "ready"; text: string } | { status: "unavailable" } };

/** Fetch the deferred result only while its tool card is disclosed. */
export function useDeferredHistoryToolText(sessionId: string | undefined, message: ChatMessage, expanded: boolean, scoped?: TimelineToolReadRef) {
	const queue = useContext(TimelineDemandContext);
	const deferred = message.meta?.timelineBodyDeferred === true;
	const entryId = typeof message.meta?.entryId === "string" ? message.meta.entryId : undefined;
	const groupId = scoped?.groupId;
	const revision = scoped?.revision;
	const scopeEntryId = scoped?.entryId;
	const key = JSON.stringify([sessionId, message.id, entryId, groupId, revision, scopeEntryId]);
	const [read, setRead] = useState<DeferredText>();
	useEffect(() => {
		if (!deferred || !expanded || !sessionId || !entryId) {
			setRead(undefined);
			return;
		}
		let active = true;
		const controller = new AbortController();
		if (scopeEntryId !== undefined && scopeEntryId !== entryId) {
			setRead({ key, value: { status: "unavailable" } });
			return;
		}
		const request = groupId !== undefined && revision !== undefined ? ({ kind: "tool-body", groupId, revision, entryId } as const) : ({ kind: "tool-result", entryId } as const);
		const result = queue ? queue.readBody(request, controller.signal) : desktopApi.sessions.readTimelineNode(sessionId, request);
		void result.then(
			(reply) => {
				if (!active) return;
				const value = (reply?.kind === "tool-result" || reply?.kind === "tool-body") && reply.value.status === "ok" ? { status: "ready" as const, text: reply.value.value.text } : { status: "unavailable" as const };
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
	}, [deferred, entryId, expanded, groupId, key, queue, revision, scopeEntryId, sessionId]);
	if (!deferred) return undefined;
	if (!sessionId || !entryId) return { status: "unavailable" } as const;
	return read?.key === key ? read.value : ({ status: "loading" } as const);
}
