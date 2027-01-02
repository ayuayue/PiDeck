/**
 * Web 端会话历史首屏加载的判定（纯函数，供 WebChatApp 与单测共用）。
 *
 * 背景（2027-02 用户反馈）：ACP 会话的历史只存在 agent CLI 侧——PiDeck 侧只有
 * 运行时投影 / 落盘归档 / 内存快照。冷会话（应用重启后第一次打开、或从未启动过）
 * 没有 runtime 时，服务端读不到 agent 侧历史，直接返回空数组；前端没有加载态，
 * 用户看到的是「空白会话页」。桌面端选中会话即后台激活 runtime（session/load 重放），
 * Web 端此前没有这条链路。
 *
 * 另一个更隐蔽的空白来源：ACP runtime 启动/重连窗口内投影为空，一次空结果如果
 * 覆盖了本地已有缓存，切走再切回就会一直空白。历史在 ACP 里不可删除，所以空结果
 * 永远不是「历史被清空」的权威信号。
 */
import { firstAutomationCursor, isAutomationMessageId } from "../../../shared/automationSessionEntries";
import { isReplyRow } from "./webMessageParts";
import { stripThinkingTags } from "../components/session/TimelineFormat";
import { endsAnswer as isAnswerStop, joinHistory, historyDifference, historyKey, storedEntryId } from "../../../shared/historyIdentity";
import type { AgentBackend } from "../../../shared/types";
import type { UIMessage } from "ai";

export type HistoryMeta = { total: number; nextBefore: number | null; paged?: boolean; indexVersion?: string; automationVersion?: string; appendOrigin?: string };
export function canExtendWebHistory(prior: HistoryMeta, next: HistoryMeta) {
	if (prior.automationVersion !== next.automationVersion) return false;
	if (prior.indexVersion === next.indexVersion) return true;
	if (!prior.indexVersion || !next.indexVersion || !prior.appendOrigin || prior.appendOrigin !== next.appendOrigin) return false;
	return Number(next.indexVersion.split(":").at(-1)) > Number(prior.indexVersion.split(":").at(-1));
}
// The cursor at zero saved runs deliberately crosses into native history.
export function canPrependWebHistory(prior: HistoryMeta, page: HistoryMeta) {
	if (prior.nextBefore === firstAutomationCursor) return true;
	if (prior.nextBefore != null && prior.nextBefore < firstAutomationCursor && prior.paged && prior.automationVersion && !page.automationVersion) return canExtendWebHistory({ ...prior, automationVersion: undefined }, page);
	return canExtendWebHistory(prior, page);
}
// A mixed session refresh starts on the separately versioned automation tail. Confirm
// the retained Pi prefix independently before carrying its version forward.
export async function verifyMixedPrefix<T extends HistoryMeta>(prior: HistoryMeta | undefined, page: T, readNative: (before: number) => Promise<HistoryMeta>): Promise<T> {
	if (!prior?.paged || prior.automationVersion !== page.automationVersion || !prior.indexVersion || page.indexVersion || page.nextBefore == null || page.nextBefore < firstAutomationCursor) return page;
	const native = await readNative(firstAutomationCursor);
	if (native.indexVersion !== prior.indexVersion) return page;
	return { ...page, indexVersion: prior.indexVersion, appendOrigin: prior.appendOrigin };
}
export function webHistoryChanged(meta: HistoryMeta | undefined, page: HistoryMeta, previous: readonly WebHistoryRow[]) {
	if (meta) return !canExtendWebHistory(meta, page);
	// Restored Web caches contain rows but no cursor metadata.
	return previous.some((row) => isAutomationMessageId(storedEntryId(row.metadata) ?? row.id));
}
export function webPageMeta(page: HistoryMeta, prior?: HistoryMeta): HistoryMeta {
	const { total, nextBefore, indexVersion, appendOrigin } = page;
	const automationVersion = page.automationVersion ?? prior?.automationVersion;
	return { total, nextBefore, ...(automationVersion ? { automationVersion } : {}), ...(indexVersion ? { indexVersion } : {}), ...(appendOrigin ? { appendOrigin } : {}) };
}

type WebHistoryRow = { id: string; metadata?: unknown };
export function webKey(row: WebHistoryRow) {
	return historyKey(row.id, row.metadata);
}
// Mutations use the original transport ID. A stale or ambiguous
// handle cannot safely address a record, even if its text matches.
export function uniqueMessage(messages: readonly UIMessage[], id: string) {
	const index = messages.findIndex((m) => m.id === id);
	if (index < 0 || messages.some((m, i) => i !== index && m.id === id)) return;
	return messages[index];
}
export function prependHistory(older: UIMessage[], current: UIMessage[]) {
	return joinHistory(historyDifference(older, current, webKey), current, webKey);
}

/** 只有主动翻页才保留旧前缀；最新窗口本身也会随回合增长向前移动。 */
export function reconcileHistoryWindow(previous: UIMessage[], meta: HistoryMeta | undefined, incoming: UIMessage[], page: HistoryMeta, authoritative: boolean) {
	const rows = historyDifference(incoming, [], webKey).messages;
	const latest = { messages: rows, meta: webPageMeta(page) };
	if (!meta || authoritative || !canExtendWebHistory(meta, page)) return latest;
	if (meta.paged && page.nextBefore != null) {
		const head = rows[0] && webKey(rows[0]);
		const overlap = previous.findIndex((message) => webKey(message) === head);
		if (overlap >= 0) return { messages: prependHistory(previous.slice(0, overlap), rows), meta: { ...webPageMeta(page), paged: true, nextBefore: meta.nextBefore } };
		if (page.total <= meta.total) return null;
	}
	return latest;
}

function visibleParts(parts: UIMessage["parts"]) {
	return parts.flatMap((part) => (part.type === "text" ? [stripThinkingTags(part.text)] : [])).join("");
}

type ReplyPart = UIMessage["parts"][number];
function toolKey(part: ReplyPart) {
	return "toolCallId" in part ? part.toolCallId : undefined;
}
function replyTools(message: UIMessage) {
	const tools = new Map<string, ReplyPart>();
	for (const part of message.parts) {
		const id = toolKey(part);
		if (id) tools.set(id, part);
	}
	return tools;
}
function toolResult(part: ReplyPart) {
	return "state" in part && (part.state === "output-available" || part.state === "output-error") ? part.state : undefined;
}

// A call ID alone cannot resolve conflicting terminal results across turns.
// Structured stream payloads and disk previews may use different representations.
function conflictingResult(disk: ReplyPart, live: ReplyPart) {
	const state = toolResult(disk);
	if (!state || !toolResult(live)) return false;
	if (state !== toolResult(live)) return true;
	if (!("output" in disk) || !("output" in live)) return false;
	return typeof disk.output === "string" && typeof live.output === "string" && disk.output !== live.output;
}

function replyTime(row: UIMessage) {
	const value = (row.metadata as { timestamp?: unknown } | undefined)?.timestamp;
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

// A persisted stop ends the answer even before the following prompt arrives.
function endsAnswer(row: UIMessage) {
	return isAnswerStop((row.metadata as { stopReason?: unknown } | undefined)?.stopReason);
}

// Disk pages store separate assistant and tool rows. The stream bundles
// their parts. Compare only a contiguous assistant run anchored by a real
// call ID and leave all stored rows addressable during partial catch-up.
function projectedToolTurn(messages: UIMessage[], live: UIMessage, index: number, prior: number, tools: Map<string, ReplyPart>) {
	let start = index,
		end = index + 1;
	// A clipped page can begin with the preceding turn's assistant tail.
	// Only consume the text immediately preceding the matching tool, from right to left.
	const anchor = messages[index].parts.map(toolKey).find((id) => id && tools.has(id));
	const anchorIndex = anchor ? live.parts.findIndex((part) => toolKey(part) === anchor) : -1;
	const prefix = anchorIndex < 0 ? "" : visibleParts(live.parts.slice(0, anchorIndex));
	let cursor = prefix.length;
	while (start > prior + 1 && isReplyRow(messages[start - 1])) {
		const previous = messages[start - 1];
		if (endsAnswer(previous)) break;
		if (
			previous.parts.some((part) => {
				const key = toolKey(part);
				return key && !tools.has(key);
			})
		)
			break;
		const chunk = visibleParts(previous.parts);
		if (chunk && !prefix.endsWith(chunk, cursor)) break;
		cursor -= chunk.length;
		start--;
	}
	while (end < messages.length && isReplyRow(messages[end]) && !endsAnswer(messages[end - 1])) end++;
	if (end - start < 2) return;
	const rows = messages.slice(start, end);
	const stored = new Map<string, ReplyPart>();
	for (const row of rows)
		for (const [id, part] of replyTools(row)) {
			if (tools.has(id)) stored.set(id, part);
		}
	if (!stored.size) return;
	// Trim at the same part boundaries on both sides. A tool call
	// separates text chunks even when the producer leaves trailing spaces.
	const text = visibleParts(live.parts);
	const disk = rows.map((row) => visibleParts(row.parts)).join("");
	if (!text.startsWith(disk) && !disk.startsWith(text)) return { complete: false, projected: messages };
	const complete = disk.startsWith(text) && toolsCovered(tools, stored);
	if (complete) return { complete, projected: messages };
	// During persistence keep the original entries (including empty ones)
	// and append only the part of the stream that has not been recorded.
	let remaining = Math.min(text.length, disk.length);
	const parts: ReplyPart[] = [];
	const reasoning = rows.flatMap((row) => row.parts.filter((p) => p.type === "reasoning").map((p) => p.text)).join("");
	let thought = 0;
	for (const part of live.parts) {
		const key = toolKey(part);
		if (key && stored.has(key)) continue;
		if (part.type === "reasoning" && reasoning.startsWith(part.text, thought)) {
			thought += part.text.length;
			continue;
		}
		if (part.type === "text" && remaining) {
			const content = stripThinkingTags(part.text);
			const suffix = remaining < content.length ? content.slice(remaining) : "";
			remaining = Math.max(0, remaining - content.length);
			if (suffix) parts.push({ ...part, text: suffix });
		} else parts.push(part);
	}
	const projected = messages.slice();
	for (let i = start; i < end; i++) {
		const row = messages[i];
		const upgraded = row.parts.map((part) => {
			const key = toolKey(part);
			const next = key && tools.get(key);
			return next && toolResult(next) && !toolResult(part) ? next : part;
		});
		if (upgraded.some((part, n) => part !== row.parts[n])) projected[i] = { ...row, parts: upgraded };
	}
	if (parts.length) {
		const tail = projected[end - 1];
		projected[end - 1] = { ...tail, parts: [...tail.parts, ...parts] };
	}
	return { complete, projected };
}

function toolsCovered(tools: Map<string, ReplyPart>, diskTools: Map<string, ReplyPart>) {
	return [...tools].every(([id, part]) => {
		const disk = diskTools.get(id);
		return disk && (!toolResult(part) || toolResult(part) === toolResult(disk));
	});
}

// An evicted subscription boundary invalidates text-only fallback. Exact IDs
// still identify a replay, even when the cached frame was the boundary.
function externalReplyMatch(messages: UIMessage[], live: UIMessage, boundary?: string | { key: string }) {
	const matchesBoundary = (m: UIMessage) => (typeof boundary === "string" ? m.id === boundary : webKey(m) === boundary?.key);
	const prior = boundary ? messages.findIndex(matchesBoundary) : -1;
	const ambiguousBoundary = prior >= 0 && messages.some((m, i) => i !== prior && matchesBoundary(m));
	// A live frame may only have a transport ID. Once it carries a stored
	// entry, a different entry cannot be rescued by text or a tool call.
	const entry = storedEntryId(live.metadata);
	const exact = entry ? messages.findIndex((m) => isReplyRow(m) && webKey(m) === webKey(live)) : live.id ? messages.findIndex((m) => isReplyRow(m) && m.id === live.id) : -1;
	if (entry && exact < 0) return;
	if (!entry && exact >= 0 && !uniqueMessage(messages, live.id)) return;
	const text = visibleParts(live.parts);
	const tools = replyTools(live);
	let index = exact;
	if (index < 0) {
		const time = replyTime(live);
		const anchored = prior >= 0 && !ambiguousBoundary;
		let allowText = !boundary || anchored;
		let pastToolTurn = false;
		let timed = -1;
		let answered = false;
		let fallback = -1;
		for (let i = prior + 1; i < messages.length; i++) {
			const row = messages[i];
			if (answered && (!isReplyRow(row) || endsAnswer(messages[i - 1]))) {
				// Tool IDs are scoped to a turn. With no reliable boundary, check
				// the rest of the window for conflicting turns before claiming one.
				if (tools.size && anchored) break;
				if (index >= 0) pastToolTurn = true;
				allowText = false;
			}
			if (!isReplyRow(row)) continue;
			answered = true;
			if (tools.size && row.parts.some((part) => tools.has(toolKey(part) ?? ""))) {
				if (pastToolTurn || ambiguousBoundary) return;
				if (
					!anchored &&
					row.parts.some((part) => {
						const next = tools.get(toolKey(part) ?? "");
						return next && conflictingResult(part, next);
					})
				)
					return;
				if (index < 0) index = i;
				if (anchored) break;
				continue;
			}
			const candidate = visibleParts(row.parts);
			if (!text || !candidate || !(text.startsWith(candidate) || candidate.startsWith(text))) continue;
			// A moving window or a delayed refresh can span several turns.
			// Require unique corroboration outside the subscription turn.
			if (time !== undefined && replyTime(row) === time) timed = timed === -1 ? i : -2;
			if (allowText) fallback = i;
		}
		if (index < 0) index = timed === -1 ? fallback : timed;
	}
	if (index < 0) return;
	if (tools.size) {
		const turn = projectedToolTurn(messages, live, index, prior, tools);
		if (turn) return turn;
	}
	const row = messages[index];
	const stored = visibleParts(row.parts);
	const diskTools = replyTools(row);
	const complete = stored.startsWith(text) && toolsCovered(tools, diskTools);
	const longer = stored.length > text.length && stored.startsWith(text);
	return { index, complete, longer, tools, diskTools };
}

export function historyContainsReply(messages: UIMessage[], live: UIMessage, boundary?: string | { key: string }) {
	return externalReplyMatch(messages, live, boundary)?.complete ?? false;
}

export function withExternalReply(messages: UIMessage[], live: UIMessage | null, boundary?: string | { key: string }) {
	if (!live?.parts.length) return messages;
	const match = externalReplyMatch(messages, live, boundary);
	if (!match) return [...messages, live];
	if ("projected" in match) return match.projected;
	if (match.longer && match.complete) return messages;
	// Only empty placeholders are expendable. Separate tool output, system
	// records and later turns survive even if the stream arrives late.
	let end = match.index + 1;
	while (messages[end] && isReplyRow(messages[end]) && !messages[end].parts.length && !storedEntryId(messages[end].metadata)) end++;
	const row = messages[match.index];
	const base = match.longer ? row : live;
	const other = match.longer ? match.tools : match.diskTools;
	const retained = [...other].filter(([id]) => !(match.longer ? match.diskTools : match.tools).has(id)).map(([, part]) => part);
	const parts = base.parts.map((part) => {
		const stored = other.get(toolKey(part) ?? "");
		// Like multi-row projection, upgrade pending tools but keep completed disk results.
		return stored && toolResult(stored) && (!match.longer || !toolResult(part)) ? stored : part;
	});
	const merged = retained.length || parts.some((part, i) => part !== base.parts[i]) ? { ...base, parts: [...retained, ...parts] } : base;
	// Keep the stored address while the text is still streaming. Search,
	// virtual rows and fold state must survive the handoff back to disk.
	const projected = storedEntryId(row.metadata) || endsAnswer(row) ? { ...merged, id: row.id, metadata: row.metadata } : merged;
	return [...messages.slice(0, match.index), projected, ...messages.slice(end)];
}

/** 时间线首屏阶段：loading 显示骨架，error 显示重试入口。 */
export type WebHistoryPhase = "loading" | "error";

/**
 * 一次历史刷新结果是否可以覆盖本地缓存。
 *
 * - nextCount > 0：有内容，直接应用。
 * - 非 ACP：pi/DSH 的历史有本地权威源（JSONL / host 事件流），空结果就是真的空。
 * - ACP + runtime 未就绪（无 runtime / starting）：服务端只有空投影，保留已有内容，
 *   并让首屏继续停在 loading——激活完成后会重拉。
 * - ACP + 已有内容：空结果只能是瞬态（ACP 不支持删除历史），保留缓存。
 */
export function shouldApplyHistorySnapshot(input: { backend?: AgentBackend; nextCount: number; previousCount: number; acpRuntimePending: boolean }): boolean {
	if (input.nextCount > 0) return true;
	if (input.backend !== "acp") return true;
	if (input.acpRuntimePending) return false;
	return input.previousCount === 0;
}

/**
 * 磁盘快照是否「落后于在途流」（不可用来覆盖本地时间线）。
 *
 * 本端 SSE 还在收帧时，磁盘上的会话文件必然慢于已渲染内容（pi 通常在一段内容
 * 结束后才落盘）。此时拉到的窗口可能比本地还短——套用就会把正在出的回复抹掉
 * （用户报障：发消息后最新一条回复消失、过一会才又出现）。反过来说，磁盘比本地
 * 长就说明本地那轮流早就死了（手机后台节流、切网），正是落盘追赶该生效的场合。
 */
export function isStaleAgainstLiveStream(input: { localStreamLive: boolean; nextCount: number; previousCount: number }): boolean {
	return input.localStreamLive && input.nextCount < input.previousCount;
}

/**
 * 打开 ACP 会话时是否要后台激活 runtime 以恢复 agent 侧历史。
 *
 * 与桌面 ComposerArea 的 ACP 预热同源：选中即激活，握手时 session/load 重放历史。
 * 已有 runtime（starting/running/idle）时由它自己重放，不重复激活；
 * attempted 由调用方按会话记录，避免状态轮询让 effect 反复触发。
 */
export function shouldActivateAcpHistory(input: { backend?: AgentBackend; hasRuntime: boolean; attempted: boolean }): boolean {
	return input.backend === "acp" && !input.hasRuntime && !input.attempted;
}

/**
 * 历史快照落地判定（缓存 + 时间线共用）。返回 "skip" 时调用方**不得**写缓存、不得注入。
 *
 * 背景（用户报障：历史会话里发消息后，刚发出的消息与回复都看不见，刷新才恢复）：
 * 快照是异步请求，内容只代表「请求那一刻」的磁盘窗口。以下四种情况套用它都会丢内容：
 *
 * 1. 请求是在本轮流式期间发起的——窗口不含收尾内容（工具多的回合甚至条数更多）；
 * 2. 本端流还活着（submitted/streaming）而快照比本地短——pi 落盘滞后于在途帧；
 * 3. 快照比本地短，且本地存在快照里没有的消息——那是发送前取回的旧窗口（慢网/大会话），
 *    或刚刚乐观添加的用户消息 / 正在流式的回复；覆盖它等于把本轮凭空删掉；
 * 4. 本地已经向前翻过更早的分页，而快照是最新窗口——覆盖会丢掉已加载的旧页（滚动跳回）。
 *
 * `authoritative`（显式重载 / ACP 激活完成后的权威重拉）跳过以上护栏：这些调用方
 * 已经知道内容变了（编辑/删除/压缩），必须以磁盘为准。本地发送代际（epoch）护栏
 * 由调用方另行把关——那一条与 force 无关，发送期间的任何快照都不可信。
 */
// A complete first read may correct the interior of a restored cache. A
// display ID alone cannot prove the last stored event has been reached.
function sameStoredWindow(local: readonly WebHistoryRow[], incoming: readonly WebHistoryRow[]) {
	const end = storedEntryId(incoming.at(-1)?.metadata);
	if (!end || end !== storedEntryId(local.at(-1)?.metadata) || incoming.length < 2 || webKey(local[0]) !== webKey(incoming[0])) return false;
	const keys = local.map(webKey);
	if (new Set(keys).size !== keys.length) return false;
	let index = 0;
	for (const key of keys) {
		if (index < incoming.length && key === webKey(incoming[index])) index++;
	}
	return index === incoming.length;
}

export function decideHistorySnapshotApplication(input: {
	completeCacheRefresh?: boolean;
	localMessages: ReadonlyArray<WebHistoryRow>;
	incomingMessages: ReadonlyArray<WebHistoryRow>;
	/** 本端 SSE 是否还在收帧（submitted / streaming）。 */
	localStreamLive: boolean;
	/**
	 * 这份快照的请求是否在本轮流式期间发起。流式期间取的磁盘窗口不含收尾内容
	 * （工具多的回合里甚至可能比本地 UI 消息更多，条数护栏拦不住），一律不落地，
	 * 交给回合结束后由「收尾重拉」取一份新的。
	 */
	requestStartedWhileStreaming: boolean;
	/** 本地是否已翻过更早一页（nextBefore 比最新窗口更靠前）。 */
	hasOlderPagesLoaded: boolean;
	windowAdvanced?: boolean;
	/** 显式重载 / 权威快照：内容已变，按磁盘落地。 */
	authoritative: boolean;
}): "apply" | "skip" {
	if (input.authoritative) return "apply";
	if (input.requestStartedWhileStreaming) return "skip";
	if (input.hasOlderPagesLoaded) return "skip";
	const previousCount = input.localMessages.length;
	const incomingCount = input.incomingMessages.length;
	if (isStaleAgainstLiveStream({ localStreamLive: input.localStreamLive, nextCount: incomingCount, previousCount })) return "skip";
	if (incomingCount < previousCount && !input.windowAdvanced) {
		if (input.completeCacheRefresh && sameStoredWindow(input.localMessages, input.incomingMessages)) return "apply";
		const incomingIds = new Set(input.incomingMessages.map(webKey));
		// 本地有快照里不存在的消息 = 快照比本地旧（乐观/流式尾巴、发送前取回的旧窗口）。
		if (input.localMessages.some((message) => !incomingIds.has(webKey(message)))) return "skip";
	}
	return "apply";
}

/** 手机切回会话时磁盘可能还没落盘。返回 null 表示不再重试，改交给时间线的重试按钮。 */
export function catchUpRetryDelay(attempt: number): number | null {
	if (!Number.isInteger(attempt) || attempt < 0 || attempt >= 4) return null;
	return 800 * (attempt + 1);
}
