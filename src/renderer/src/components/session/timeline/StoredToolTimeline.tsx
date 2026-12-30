import { ProcessGroupHead } from "../turn/ProcessGroupHead";
import { TimelineDemandContext } from "./timelineDemandContext";
import { useCallback, useMemo, type ReactNode } from "react";
import type { TimelineNodeRequest } from "../../../../../shared/timelineNodeReads";
import { desktopApi } from "../../../desktopApi";
import { t } from "../../../i18n";
import { FlatTimelineTree, type FlatTimelineTreeProps } from "./FlatTimelineTree";
import type { StoredToolRow } from "./timelineStoredToolRows";
import type { TimelineToolCompanion } from "./timelineToolBranch";
import type { TimelineNodeLocator } from "./timelineTreeNavigation";
import type { RowId, VisibleTimelineRow } from "./timelineVisibleRows";
import { useStoredTimelineTools } from "./useStoredTimelineTools";

interface StoredToolTimelineProps extends Omit<FlatTimelineTreeProps, "estimateRow" | "nodeDemand" | "renderRow" | "onWindow"> {
	onWindow?: (locator: TimelineNodeLocator, ...window: Parameters<NonNullable<FlatTimelineTreeProps["onWindow"]>>) => void;
	sessionId: string;
	replies: ReadonlyMap<RowId, string>;
	companions?: ReadonlyMap<RowId, readonly TimelineToolCompanion[]>;
	toggle: (id: RowId, tree: FlatTimelineTreeProps["tree"]) => void;
	renderHistoryRow: (row: VisibleTimelineRow, onToggle: () => void, toggleBranch: (id: RowId) => void) => ReactNode;
}

const estimateRow = ({ kind, depth }: VisibleTimelineRow) => (kind === "body" ? 100 : depth === 0 ? 56 : 36);

function StoredNode({ content, open, onToggle }: { content: StoredToolRow; open: boolean; onToggle: () => void }) {
	if (content.kind === "group") {
		return <ProcessGroupHead group={{ counts: content.group.activityCounts ?? [], extensionCount: 0, members: [] }} running={false} open={open} onToggle={onToggle} />;
	}
	if (content.kind === "header" && content.header) {
		return (
			<button className="min-h-9 w-full text-left font-mono text-sm" type="button" aria-expanded={open} onClick={onToggle}>
				{content.header.toolName ?? t("common.unknown")}
			</button>
		);
	}
	if (content.kind === "body" && content.text !== undefined) return <pre className="min-w-0 wrap-anywhere whitespace-pre-wrap py-2 text-xs">{content.text || t("timeline.toolResultEmpty")}</pre>;
	return (
		<div role={content.failed ? "alert" : "status"} className="flex min-h-9 items-center text-xs text-muted-foreground">
			{t(content.failed ? "timeline.loadFailed" : "timeline.loadingMore")}
		</div>
	);
}

/** The caller keys this view by the session and branch and supplies only the
 * history roots that are represented by the same branch/index snapshot. */
export function StoredToolTimeline({ sessionId, replies, companions, tree, expanded, toggle, renderHistoryRow, onWindow, ...viewport }: StoredToolTimelineProps) {
	const read = useCallback((request: TimelineNodeRequest) => desktopApi.sessions.readTimelineNode(sessionId, request), [sessionId]);
	const { structure, rows, demand } = useStoredTimelineTools(replies, read, companions);
	const composed = useMemo<FlatTimelineTreeProps["tree"]>(
		() => ({
			children(id) {
				if (id === null) return tree.children(id);
				if (replies.has(id)) return [...structure.children(id), ...tree.children(id)];
				return structure.parentOf(id) !== undefined ? structure.children(id) : tree.children(id);
			},
			parentOf: (id) => structure.parentOf(id) ?? tree.parentOf(id),
		}),
		[replies, structure, tree],
	);
	return (
		<TimelineDemandContext value={demand.queue}>
			<FlatTimelineTree
				{...viewport}
				onWindow={(...window) => onWindow?.(composed, ...window)}
				tree={composed}
				expanded={expanded}
				estimateRow={estimateRow}
				nodeDemand={demand}
				renderRow={(row) => {
					const content = rows.content(row.id);
					const onToggle = () => toggle(row.id, composed);
					if (content === undefined) return renderHistoryRow(row, onToggle, (id) => toggle(id, composed));
					return (
						<div className={content.kind === "group" ? "min-w-0" : "min-w-0 ml-5 border-l-2 border-border-subtle pl-3"} data-process-group-id={content.kind === "group" ? content.group.groupId : undefined} data-stored-timeline-row={content.kind}>
							<StoredNode content={content} open={expanded.has(row.id)} onToggle={onToggle} />
						</div>
					);
				}}
			/>
		</TimelineDemandContext>
	);
}
