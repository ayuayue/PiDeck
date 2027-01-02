type WindowRelation = "no-painted-authors" | "invalid-identities" | "not-in-source-window" | "different-order" | "missing-between-painted-authors" | "contiguous-interior" | "contiguous-newest";

/** Compare only authors whose DOM boxes intersect the sampled viewport. The result never contains source identities. */
export function compareTimelineAuthorWindow(sourceAuthors: readonly string[], paintedAuthors: readonly string[]) {
	const result = (relation: WindowRelation, matched: number) => ({ relation, matched, sourceAuthors: sourceAuthors.length, paintedAuthors: paintedAuthors.length });
	if (paintedAuthors.length === 0) return result("no-painted-authors", 0);
	const positions = new Map(sourceAuthors.map((id, index) => [id, index]));
	if (positions.size !== sourceAuthors.length || positions.has("") || new Set(paintedAuthors).size !== paintedAuthors.length || paintedAuthors.includes("")) return result("invalid-identities", 0);
	const order = paintedAuthors.flatMap((id) => {
		const position = positions.get(id);
		return position === undefined ? [] : [position];
	});
	if (order.length !== paintedAuthors.length) return result("not-in-source-window", order.length);
	if (order.some((value, index) => index > 0 && value < order[index - 1])) return result("different-order", order.length);
	if (order.some((value, index) => index > 0 && value !== order[index - 1] + 1)) return result("missing-between-painted-authors", order.length);
	return result(order.at(-1) === sourceAuthors.length - 1 ? "contiguous-newest" : "contiguous-interior", order.length);
}
