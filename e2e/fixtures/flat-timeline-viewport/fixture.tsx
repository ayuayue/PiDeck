import { useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { FlatTimelineTree, type FlatTimelineTreeProps } from "../../../src/renderer/src/components/session/timeline/FlatTimelineTree";
import type { FlatTimelineViewportHandle } from "../../../src/renderer/src/components/session/timeline/FlatTimelineViewport";
import type { TimelineRowRange } from "../../../src/renderer/src/components/session/timeline/timelineRowGeometry";
import { TimelineNodeDemand } from "../../../src/renderer/src/components/session/timeline/timelineNodeDemand";

const foldHeaderId = "75";
const open = new Set([foldHeaderId]);
const closed = new Set<string>();
const isChild = (id: string) => Number(id) > 75 && Number(id) <= 96;
const estimateRow = () => 40;

function fixtureTree(ids: readonly number[]): FlatTimelineTreeProps["tree"] {
	const toRows = (parentId: string | null) =>
		ids
			.map(String)
			.filter((id) => isChild(id) === (parentId !== null))
			.map((id, order) => ({ id, parentId, order, kind: "header" as const, expandable: id === foldHeaderId }));
	const root = toRows(null);
	return { children: (id) => (id === null ? root : id === foldHeaderId ? toRows(foldHeaderId) : []), parentOf: (id) => (isChild(id) ? foldHeaderId : null) };
}

export interface FlatTimelineFixture {
	replacePage: (start: number, end: number) => void;
	revealMeasurement: (id?: string, height?: number) => void;
	scrollToRow: (id: string, align?: "start" | "center") => boolean;
	followEnd: () => void;
	setFolded: (folded: boolean) => void;
	demand: () => { issued: string[]; received: string[] };
	finishReads: () => void;
	range?: TimelineRowRange;
}

function indexes(start: number, end: number) {
	return Array.from({ length: end - start }, (_, i) => start + i);
}

function App() {
	const [ids, setIds] = useState(() => indexes(0, 100));
	const [heights, setHeights] = useState<Record<string, number>>({});
	const [folded, setFolded] = useState(false);
	const [reader] = useState(() => {
		const issued: string[] = [];
		const received: string[] = [];
		const pending: Array<() => void> = [];
		const queue = new TimelineNodeDemand(
			(request) =>
				new Promise((resolve) => {
					if (!("entryId" in request)) throw new Error("Unexpected fixture request");
					issued.push(request.entryId);
					pending.push(() => resolve({ kind: "tool-body", value: { status: "ok", value: { text: request.entryId } } }));
				}),
			(result) => {
				if (result.kind === "reply" && "entryId" in result.request) received.push(result.request.entryId);
			},
		);
		return { issued, received, pending, queue };
	});
	const viewport = useRef<FlatTimelineViewportHandle>(null);
	const tree = useMemo(() => fixtureTree(ids), [ids]);
	const fixture: FlatTimelineFixture = {
		replacePage: (start, end) => flushSync(() => setIds(indexes(start, end))),
		followEnd: () => flushSync(() => viewport.current?.followEnd()),
		revealMeasurement: (id = "49", height = 160) => flushSync(() => setHeights((previous) => ({ ...previous, [id]: height }))),
		setFolded: (next) => flushSync(() => setFolded(next)),
		demand: () => ({ issued: [...reader.issued], received: [...reader.received] }),
		finishReads: () => {
			for (const finish of reader.pending.splice(0)) finish();
		},
		scrollToRow: (id, align = "start") => {
			let found = false;
			flushSync(() => {
				found = viewport.current?.scrollToRow(id, align) ?? false;
			});
			return found;
		},
	};
	(window as Window & { flatTimelineFixture?: FlatTimelineFixture }).flatTimelineFixture = fixture;
	return (
		<FlatTimelineTree
			ref={viewport}
			className="panel"
			tree={tree}
			expanded={folded ? closed : open}
			estimateRow={estimateRow}
			nodeDemand={{
				queue: reader.queue,
				plan: (rows) => rows.filter(({ id }) => isChild(id)).map(({ id }) => ({ kind: "tool-body", groupId: foldHeaderId, revision: "fixture", entryId: id })),
			}}
			onWindow={(paint) => {
				fixture.range = paint.range;
			}}
			overscanPx={80}
			renderRow={({ id }) => <div style={{ height: heights[id] ?? 40 }}>{id}</div>}
		/>
	);
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
createRoot(root).render(<App />);
