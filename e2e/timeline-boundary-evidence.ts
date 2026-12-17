export interface BoundaryFrame {
	at: number;
	observedAt?: number;
	visibleIds: readonly string[];
	answerVisible?: boolean;
	anchorY?: number;
	originY?: number;
	atPhysicalEdge?: boolean;
}

/** Compare one input's trace, never treating geometry changes alone as content progress. */
export function assessBoundary({
	inputAt,
	frames,
	expectedId,
	orderedIds,
	direction,
	terminal,
	expectedAnchorY,
	homeHeight,
	advanceBudget,
	frameBudget,
	landingWindowMs,
	anchorTolerance,
}: {
	inputAt: number;
	frames: readonly BoundaryFrame[];
	expectedId?: string;
	orderedIds: readonly string[];
	direction: -1 | 1;
	terminal: boolean;
	expectedAnchorY?: number;
	homeHeight?: number;
	advanceBudget: number;
	frameBudget: number;
	/** Single input only: require the target to remain visible at the last sample. */
	landingWindowMs?: number;
	anchorTolerance: number;
}) {
	const observedAt = (frame: BoundaryFrame) => frame.observedAt ?? frame.at;
	const before = frames.findLast((frame) => observedAt(frame) <= inputAt);
	const after = frames.filter((frame) => observedAt(frame) > inputAt);
	const advanced = expectedId === undefined || before?.visibleIds.includes(expectedId) ? undefined : after.find((frame) => frame.visibleIds.includes(expectedId));
	const advanceMs = advanced ? observedAt(advanced) - inputAt : null;
	// A fast landing followed by a freeze is not a smooth transition. Count both
	// the browser's frame timestamps and the actual callback gaps through the last sample.
	let beforeLandingMs = 0;
	let afterLandingMs = 0;
	let previous = before;
	let landed = false;
	for (const frame of after) {
		const gap = Math.max(frame.at - (previous?.at ?? inputAt), observedAt(frame) - (previous ? observedAt(previous) : inputAt));
		if (landed) afterLandingMs = Math.max(afterLandingMs, gap);
		else beforeLandingMs = Math.max(beforeLandingMs, gap);
		if (frame === advanced) landed = true;
		previous = frame;
	}
	const maxFrameMs = Math.max(beforeLandingMs, afterLandingMs);
	const ranks = new Map(orderedIds.map((id, index) => [id, index]));
	const checked = [...(before ? [before] : []), ...after];
	let prevRank: number | undefined;
	let outOfOrder = false;
	let idsUnverified = false;
	for (const frame of checked) {
		const visible = frame.visibleIds.map((id) => ranks.get(id));
		if ((!visible.length && !frame.answerVisible) || visible.some((rank) => rank === undefined)) idsUnverified = true;
		if (
			visible.some((rank, i) => {
				const previousRank = visible[i - 1];
				return previousRank !== undefined && rank !== undefined && rank !== previousRank + 1;
			})
		)
			outOfOrder = true;
		const lead = visible[0];
		if (lead !== undefined && prevRank !== undefined && (lead - prevRank) * direction < 0) outOfOrder = true;
		if (lead !== undefined) prevRank = lead;
	}
	const endpointId = direction < 0 ? orderedIds[0] : orderedIds.at(-1);
	const endpoint = before?.atPhysicalEdge && endpointId !== undefined && before.visibleIds.includes(endpointId);
	const endpointHeld = endpoint && after.every((frame) => frame.atPhysicalEdge);
	// One-shot jumps must hold after arrival. Continuous scroll has no fixed trajectory.
	const checkAnchor = homeHeight !== undefined || expectedAnchorY !== undefined || landingWindowMs !== undefined;
	// Home moves the previous page boundary by three viewports on this non-terminal fixture.
	const expectedOriginY = homeHeight !== undefined && homeHeight > 0 && before?.originY !== undefined ? before.originY + 3 * homeHeight : undefined;
	const referenceY = expectedAnchorY ?? advanced?.anchorY;
	const landedFrames = advanced && checkAnchor ? after.slice(after.indexOf(advanced)) : [];
	let landingAnchorDrift: number | null = null;
	let missingAnchor = false;
	for (const frame of landedFrames) {
		if (landingWindowMs === undefined && frame !== advanced) break;
		if (referenceY === undefined || frame.anchorY === undefined || !Number.isFinite(referenceY) || !Number.isFinite(frame.anchorY)) {
			missingAnchor = true;
			continue;
		}
		landingAnchorDrift = Math.max(landingAnchorDrift ?? 0, Math.abs(frame.anchorY - referenceY));
		if (homeHeight !== undefined) {
			if (frame.originY === undefined || !Number.isFinite(frame.originY) || expectedOriginY === undefined || !Number.isFinite(expectedOriginY)) missingAnchor = true;
			else landingAnchorDrift = Math.max(landingAnchorDrift, Math.abs(frame.originY - expectedOriginY));
		}
	}
	const last = after.at(-1);
	const observedUntil = last ? observedAt(last) : inputAt;
	const landingVerified = landingWindowMs === undefined || (observedUntil >= inputAt + landingWindowMs && expectedId !== undefined && last?.visibleIds.includes(expectedId));
	return {
		advanceMs,
		maxFrameMs,
		beforeLandingMs,
		afterLandingMs,
		landingAnchorDrift,
		observed: Boolean(before && !idsUnverified && (!terminal || endpointHeld) && landingVerified && observedUntil >= inputAt + advanceBudget),
		outOfOrder,
		stalled: !(terminal && endpointHeld) && (advanceMs === null || advanceMs > advanceBudget),
		longFrame: maxFrameMs > frameBudget,
		anchorUnverified: !terminal && checkAnchor && (!advanced || missingAnchor),
		anchorMoved: landingAnchorDrift !== null && landingAnchorDrift > anchorTolerance,
	};
}
