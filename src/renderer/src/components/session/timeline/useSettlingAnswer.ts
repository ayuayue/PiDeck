import { useLayoutEffect, useRef, useState } from "react";

// The flat viewport can recycle the live row between the final text delta
// and the settled answer. Keep the edge above the virtualized rows.
export function useSettlingAnswer(sessionId: string, running: boolean, answerId?: string) {
	const prevLiveIdRef = useRef<{ sessionId: string; id: string } | undefined>(undefined);
	const [settled, setSettled] = useState<{ sessionId: string; id: string }>();
	useLayoutEffect(() => {
		const previous = prevLiveIdRef.current;
		prevLiveIdRef.current = running && answerId ? { sessionId, id: answerId } : undefined;
		if (running || !previous || previous.sessionId !== sessionId || previous.id !== answerId) {
			setSettled(undefined);
			return;
		}
		setSettled(previous);
		const timer = window.setTimeout(() => setSettled(undefined), 320);
		return () => window.clearTimeout(timer);
	}, [sessionId, running, answerId]);
	return !running && settled?.sessionId === sessionId && settled.id === answerId ? answerId : undefined;
}
