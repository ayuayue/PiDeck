import { ipcMain } from "electron";
import { ipcChannels } from "../../shared/ipc";
import type { TimelineNodeReply, TimelineNodeRequest } from "../../shared/timelineNodeReads";
import type { TimelineProcessIndex } from "../sessions/timelineProcessIndex";
import type { ChatMessage, SessionMessagePage } from "../../shared/types";
import { isAutomationMessageId } from "../../shared/automationSessionEntries";
import { isRecord, parseSessionId } from "./sessionIpcInputGuards";
import type { SessionMessageReadIpcDeps } from "./sessionMessageReadIpc";

// Share exports retain fullText. Runtime and remote projections normally
// put the body in result, leaving only a status label in message.text.
function projectedToolBody(message: ChatMessage) {
	const meta = message.meta;
	for (const value of [meta?.fullText, meta?.result, meta?.detailText]) if (typeof value === "string") return value;
	return message.text;
}
function isTimelineKey(input: unknown): input is string {
	return typeof input === "string" && input.length > 0 && input.length <= 512;
}

export function parseTimelineNodeRequest(input: unknown): TimelineNodeRequest {
	if (!isRecord(input)) throw new Error("SESSION_TIMELINE_NODE_INVALID_REQUEST");
	const { kind } = input;
	if (kind === "groups" && isTimelineKey(input.replyId)) return { kind, replyId: input.replyId };
	if (kind === "assistant-body" && isTimelineKey(input.entryId) && (input.part === "text" || input.part === "thinking")) return { kind, entryId: input.entryId, part: input.part };
	if (kind === "tool-result" && isTimelineKey(input.entryId)) return { kind, entryId: input.entryId };
	const { groupId, revision } = input;
	if (isTimelineKey(groupId) && isTimelineKey(revision)) {
		if (kind === "children" && typeof input.start === "number" && Number.isSafeInteger(input.start) && input.start >= 0 && typeof input.count === "number" && Number.isSafeInteger(input.count) && input.count > 0 && input.count <= 128) {
			return { kind, groupId, revision, start: input.start, count: input.count };
		}
		if ((kind === "tool-header" || kind === "tool-body") && isTimelineKey(input.entryId)) {
			return { kind, groupId, revision, entryId: input.entryId };
		}
	}
	throw new Error("SESSION_TIMELINE_NODE_INVALID_REQUEST");
}

type CatalogEntry = NonNullable<ReturnType<SessionMessageReadIpcDeps["sessionCatalog"]["get"]>>;

function sameTimelineSource(before: CatalogEntry, after: CatalogEntry | undefined): boolean {
	if (!after || before.automationRun?.id !== after.automationRun?.id || before.id !== after.id || before.backend !== after.backend || before.filePath !== after.filePath || before.acpSessionId !== after.acpSessionId || before.dshSessionId !== after.dshSessionId) return false;
	const a = before.locator;
	const b = after.locator;
	if (a?.kind !== b?.kind) return false;
	return a?.kind !== "ssh" || (b?.kind === "ssh" && a.hostId === b.hostId && a.remotePath === b.remotePath && a.remoteSessionId === b.remoteSessionId);
}
export function registerSessionTimelineNodeIpc(
	{ sessionCatalog, agentManager }: Pick<SessionMessageReadIpcDeps, "sessionCatalog" | "agentManager">,
	readBodyPage: (sessionId: string, entryId: string, role: "tool" | "assistant") => Promise<SessionMessagePage>,
	readProcessIndex?: (entry: CatalogEntry, scheduled: boolean) => Promise<TimelineProcessIndex | undefined>,
) {
	ipcMain.handle(ipcChannels.sessionsCatalogReadTimelineNode, async (_event, rawSessionId: unknown, rawRequest: unknown): Promise<TimelineNodeReply> => {
		const sessionId = parseSessionId(rawSessionId);
		const request = parseTimelineNodeRequest(rawRequest);
		const entry = sessionCatalog.get(sessionId);
		const key = request.kind === "groups" ? request.replyId : "groupId" in request ? request.groupId : request.entryId;
		const scheduled = !!entry?.automationRun && isAutomationMessageId(key);
		if (scheduled || !entry?.filePath || entry.locator?.kind === "ssh" || (entry.backend !== undefined && entry.backend !== "pi")) {
			if (!entry) return { kind: "unsupported" };
			if (request.kind !== "tool-result" && request.kind !== "assistant-body") {
				const index = await readProcessIndex?.(entry, scheduled);
				if (!index) return { kind: "unsupported" };
				const { kind } = request;
				if (!sameTimelineSource(entry, sessionCatalog.get(sessionId))) {
					return kind === "groups" ? { kind, value: [] } : { kind, value: { status: "stale" } };
				}
				if (kind === "groups") return { kind, value: index.groupsForReply(request.replyId) };
				if (kind === "children") return { kind, value: index.children(request, request.start, request.count) };
				const head = index.toolHead(request);
				if (kind === "tool-header") return { kind, value: head };
				if (head.status !== "ok") return { kind, value: head };
				const message = head.value.message;
				if (!message) return { kind, value: { status: "not-found" } };
				return { kind, value: { status: "ok", value: { text: projectedToolBody(message) } } };
			}
			const role = request.kind === "tool-result" ? "tool" : "assistant";
			const page = await readBodyPage(sessionId, request.entryId, role);
			if (!sameTimelineSource(entry, sessionCatalog.get(sessionId))) return { kind: request.kind, value: { status: "stale" } };
			const message = page.messages.find((item) => item.role === role && item.meta?.entryId === request.entryId);
			if (!message) return { kind: request.kind, value: { status: "not-found" } };
			const text = request.kind === "assistant-body" ? (request.part === "thinking" ? (message.thinking ?? "") : message.text) : projectedToolBody(message);
			return { kind: request.kind, value: { status: "ok", value: { text } } };
		}
		const reader = agentManager.timelineNodes;
		const readLocal = async (path: string): Promise<TimelineNodeReply> => {
			const { kind } = request;
			if (kind === "assistant-body") return { kind, value: await reader.readTimelineAssistantBody(path, request.entryId, request.part) };
			if (kind === "tool-result") return { kind, value: await reader.readTimelineToolResult(path, request.entryId) };
			if (kind === "groups") return { kind, value: await reader.readTimelineProcessGroups(path, request.replyId) };
			if (kind === "children") return { kind, value: await reader.readTimelineProcessChildren(path, request, request.start, request.count) };
			if (kind === "tool-header") return { kind, value: await reader.readTimelineToolHeader(path, request) };
			return { kind, value: await reader.readTimelineToolBody(path, request) };
		};
		const reply = await readLocal(entry.filePath);
		if (sameTimelineSource(entry, sessionCatalog.get(sessionId))) return reply;
		return request.kind === "groups" ? { kind: "groups", value: [] } : { kind: request.kind, value: { status: "stale" } };
	});
}
