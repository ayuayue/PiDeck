import { useCallback, useLayoutEffect, useRef } from "react";
import { useStore } from "jotai";
import { sessionMessagesCacheAtom } from "../atoms";
export function useHistoryRead(sessionId: string | undefined) {
	const store = useStore();
	// Keep version evidence only for the current read. A later request, session
	// change or completion releases its subscription and never retains messages.
	const stopRead = useRef<() => void>(() => {});
	useLayoutEffect(() => () => stopRead.current(), [store, sessionId]);
	const observeRead = useCallback(
		(id: string) => {
			stopRead.current();
			const entry = store.get(sessionMessagesCacheAtom)[id];
			const revision = entry?.revision;
			const versions = new Set<string>();
			const initial = entry?.historyBoundary;
			if (initial?.fileVersion) versions.add(initial.fileVersion);
			let unsubscribe: (() => void) | undefined;
			const finish = () => {
				unsubscribe?.();
				unsubscribe = undefined;
				if (stopRead.current === finish) stopRead.current = () => {};
			};
			if (entry?.source === "runtime" && initial && revision !== undefined) {
				unsubscribe = store.sub(sessionMessagesCacheAtom, () => {
					const next = store.get(sessionMessagesCacheAtom)[id];
					const boundary = next?.historyBoundary;
					if (!boundary || boundary.since > revision || boundary.generation !== initial.generation || boundary.agentId !== initial.agentId) {
						finish();
						return;
					}
					if (boundary.fileVersion) versions.add(boundary.fileVersion);
				});
			}
			stopRead.current = finish;
			return { revision, versions, finish };
		},
		[store],
	);

	return observeRead;
}
