// Keep the tail and the midpoint jump region small without changing the turn count.
export function planTimelineScaleSeed(turns: number, gigabytes: number) {
	if (!Number.isSafeInteger(turns) || turns < 3) throw new RangeError("PIDECK_SCALE_TURNS must be an integer of at least 3");
	const targetBytes = Math.ceil(gigabytes * 1e9);
	if (!Number.isFinite(gigabytes) || gigabytes < 0 || !Number.isSafeInteger(targetBytes)) throw new RangeError("PIDECK_SCALE_GB must specify a finite safe byte budget");

	const end = Math.max(0, turns - 180);
	const midpoint = Math.floor(turns / 2);
	const gapStart = Math.min(end, Math.max(0, midpoint - 45));
	const gapEnd = Math.min(end, midpoint + 46);
	const paddedTurns = end - (gapEnd - gapStart);
	if (targetBytes && !paddedTurns) throw new RangeError("increase PIDECK_SCALE_TURNS to leave room for padded history");
	const base = paddedTurns ? Math.floor(targetBytes / paddedTurns) : 0;
	const extra = paddedTurns ? targetBytes % paddedTurns : 0;
	const maxPayload = base + Number(extra !== 0);
	// Session-store's maxScanLineBytes is 64 MiB. Leave a KiB for this fixture's short JSON envelope.
	if (maxPayload > 64 * 1024 * 1024 - 1024) throw new RangeError("increase PIDECK_SCALE_TURNS rather than making oversized history rows");
	return {
		targetBytes,
		paddedTurns,
		maxPayload,
		payloadBytes(turn: number) {
			if (turn < 0 || turn >= end || (turn >= gapStart && turn < gapEnd)) return 0;
			const ordinal = turn < gapStart ? turn : turn - (gapEnd - gapStart);
			return base + Number(ordinal < extra);
		},
	};
}
