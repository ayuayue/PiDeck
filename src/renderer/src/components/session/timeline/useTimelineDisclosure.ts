import { useLayoutEffect, useRef, useState } from "react";
import { useAtom, useAtomValue } from "jotai";
import { readScope, newTurnCollapseTickBySessionIdAtomFamily } from "../../../atoms/session-timeline-atoms";
import type { RowId } from "./timelineVisibleRows";
/** Manual disclosure is branch scoped; a submission consumes its tick only once motion settles. */
export function useTimelineDisclosure(sessionId: string, branchKey: string) {
	const [manual, setManual] = useAtom(readScope(branchKey));
	const collapseTick = useAtomValue(newTurnCollapseTickBySessionIdAtomFamily(sessionId));
	const handledCollapseTick = useRef(collapseTick);
	const [submissionAnimating, setSubmissionAnimating] = useState(false);
	useLayoutEffect(() => {
		if (collapseTick === handledCollapseTick.current || submissionAnimating) return;
		handledCollapseTick.current = collapseTick;
		setManual((previous) => (previous.size ? new Set<RowId>() : previous));
	}, [collapseTick, setManual, submissionAnimating]);

	return { manual, setManual, setSubmissionAnimating };
}
