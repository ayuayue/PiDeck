import { storedEntryId } from "../../../shared/historyIdentity";
/**
 * webExternalStream — 订阅「别处发起」的回复流，在 Web 端实时渲染。
 *
 * 背景：/api/chat 的 SSE 是 useChat 自己 POST 建立的一次性流，只覆盖「本端发送」。
 * 桌面端（或另一台设备）发起的回复，Web 端过去只能靠轮询追赶（1s state 轮询发现
 * runtime busy → 5s 防抖拉磁盘快照）。本模块复用已存在的按会话订阅端点
 * GET /api/sessions/:id/stream（A1 兜底页同源；服务端 WebEventStreamRouter 支持
 * 同 session 多订阅者），把 UIMessageStream 帧合并成一条 UIMessage 打字机渲染，
 * 与桌面端 IPC 推送同等的实时性。
 *
 * 与 useChat 的协作：
 * - useChat 活跃（本端发送）时由调用方置 enabled=false，关流防止双路渲染同一轮；
 * - 流结束（finish / [DONE] / runtime 转 idle 兜底）后由调用方磁盘重拉权威终态。
 */
import { useEffect, useRef, useState } from "react";
import type { UIMessage } from "ai";
import { getWebToken } from "./webApi";
import { historyContainsReply, webKey } from "./webHistoryLoad";

/** AI SDK UIMessageStream 单帧（与服务端 WebEventStream 产出的形状一致）。 */
export type ExternalStreamFrame = Record<string, unknown>;

/** 合并器维护的一条外部流式消息的形态（UIMessage parts 形状对齐 WebTimeline 的消费口径）。 */
export type ExternalReplyPart =
	| { type: "text"; text: string }
	| { type: "reasoning"; text: string; state: "streaming" | "done" }
	| { type: "tool-invocation"; toolCallId: string; toolName: string; state: "input-streaming" | "input-available" | "output-available" | "output-error"; input?: unknown; output?: unknown; errorText?: string };

/** 合并结果快照：null = 尚无帧到达。 */
export type ExternalReplySnapshot = { message: UIMessage; finished: boolean; errorText: string | null };

/**
 * ExternalReplyMerger — UIMessageStream 帧 → 单条 UIMessage 的合并纯函数。
 *
 * 只处理展示所需的最小子集（text / reasoning / tool / start / start-step / finish / error），
 * 分帧语义与服务端 PiEventToUiMessageStream 一一对应；tool 帧的双路径去重服务端已做，
 * 这里再防一层（重放/重连时的 input 重发会把已 settle 的工具卡拍回 running）。
 */
export class ExternalReplyMerger {
	private messageId: string | null = null;
	/** 本轮回复的墙钟时间（第一个 start 帧的 messageMetadata.timestamp）。 */
	private startedAt = 0;
	private entryId?: string;
	private parts: ExternalReplyPart[] = [];
	private finished = false;
	private errorText: string | null = null;
	private inputSentToolCallIds = new Set<string>();
	private settledToolCallIds = new Set<string>();

	/** 是否已收到任何帧（用于区分「订阅已建立但别处没在跑」与「流进行中」）。 */
	hasContent(): boolean {
		return this.messageId !== null;
	}

	isFinished(): boolean {
		return this.finished;
	}

	/** 当前快照；未收到任何帧时返回 null。内部可变 part 映射成 SDK 的严格判别联合（state 与必填字段绑定）。 */
	snapshot(): ExternalReplySnapshot | null {
		if (this.messageId === null) return null;
		const parts: UIMessage["parts"] = [];
		for (const part of this.parts) {
			if (part.type === "text") {
				parts.push({ type: "text", text: part.text });
			} else if (part.type === "reasoning") {
				parts.push({ type: "reasoning", text: part.text, state: part.state });
			} else if (part.state === "output-available") {
				parts.push({ type: "dynamic-tool", toolCallId: part.toolCallId, toolName: part.toolName, state: "output-available", input: part.input, output: part.output });
			} else if (part.state === "output-error") {
				parts.push({ type: "dynamic-tool", toolCallId: part.toolCallId, toolName: part.toolName, state: "output-error", input: part.input, errorText: part.errorText ?? "Tool failed" });
			} else {
				parts.push({ type: "dynamic-tool", toolCallId: part.toolCallId, toolName: part.toolName, state: part.state, input: part.input });
			}
		}
		return {
			// metadata.timestamp：本轮回复的墙钟时间（时间线行头），与服务端 start 帧的
			// messageMetadata 同源；useChat 侧由 AI SDK 自动并进 UIMessage.metadata。
			message: { id: this.messageId, role: "assistant", parts, metadata: { timestamp: this.startedAt, ...(this.entryId ? { entryId: this.entryId } : {}) } },
			finished: this.finished,
			errorText: this.errorText,
		};
	}

	/** 应用一帧；返回更新后的快照。 */
	applyFrame(frame: ExternalStreamFrame): ExternalReplySnapshot | null {
		const type = String(frame.type ?? "");
		if (this.finished) return this.snapshot();

		if (type === "start") {
			if (this.messageId === null) this.messageId = typeof frame.messageId === "string" && frame.messageId ? frame.messageId : `external_${Date.now()}`;
			// 服务端在 start 帧带本轮开始时间；缺省（旧服务端/中途接入的旧帧）用到达时刻。
			const metadata = frame.messageMetadata && typeof frame.messageMetadata === "object" ? (frame.messageMetadata as { timestamp?: unknown }) : undefined;
			this.entryId ??= storedEntryId(metadata);
			this.startedAt = typeof metadata?.timestamp === "number" && Number.isFinite(metadata.timestamp) ? metadata.timestamp : Date.now();
			// start-step：同一条消息内的下一跳（工具循环），不再拆消息。
			return this.snapshot();
		}

		if (type === "text-start") {
			this.ensureMessage();
			this.parts.push({ type: "text", text: "" });
			return this.snapshot();
		}
		if (type === "text-delta") {
			this.ensureMessage();
			const delta = typeof frame.delta === "string" ? frame.delta : "";
			const last = this.parts.at(-1);
			if (last?.type === "text") {
				last.text += delta;
			} else {
				this.parts.push({ type: "text", text: delta });
			}
			return this.snapshot();
		}
		if (type === "text-end") {
			return this.snapshot();
		}

		if (type === "reasoning-start") {
			this.ensureMessage();
			this.parts.push({ type: "reasoning", text: "", state: "streaming" });
			return this.snapshot();
		}
		if (type === "reasoning-delta") {
			this.ensureMessage();
			const delta = typeof frame.delta === "string" ? frame.delta : "";
			const last = this.parts.at(-1);
			if (last?.type === "reasoning") {
				last.text += delta;
			} else {
				this.parts.push({ type: "reasoning", text: delta, state: "streaming" });
			}
			return this.snapshot();
		}
		if (type === "reasoning-end") {
			// 关闭最后一个开着的 reasoning 块（thinking_end 兜底补全量文本的场景服务端已并入 delta）。
			for (let index = this.parts.length - 1; index >= 0; index -= 1) {
				const part = this.parts[index];
				if (part.type === "reasoning") {
					if (part.state === "streaming") part.state = "done";
					break;
				}
			}
			return this.snapshot();
		}

		if (type === "tool-input-start" || type === "tool-input-available") {
			const toolCallId = typeof frame.toolCallId === "string" ? frame.toolCallId : "";
			const toolName = typeof frame.toolName === "string" ? frame.toolName : "tool";
			if (!toolCallId || this.settledToolCallIds.has(toolCallId)) return this.snapshot();
			this.ensureMessage();
			const existing = this.parts.find((candidate): candidate is Extract<ExternalReplyPart, { type: "tool-invocation" }> => candidate.type === "tool-invocation" && candidate.toolCallId === toolCallId);
			if (existing) {
				// input-start → input-available 是同一张卡的输入阶段收口：更新状态与完整入参，不建新卡。
				if (type === "tool-input-available") {
					existing.state = "input-available";
					existing.input = frame.input;
				}
				return this.snapshot();
			}
			this.inputSentToolCallIds.add(toolCallId);
			this.parts.push({
				type: "tool-invocation",
				toolCallId,
				toolName,
				state: type === "tool-input-available" ? "input-available" : "input-streaming",
				input: frame.input,
			});
			return this.snapshot();
		}
		if (type === "tool-output-available" || type === "tool-output-error") {
			const toolCallId = typeof frame.toolCallId === "string" ? frame.toolCallId : "";
			if (!toolCallId || !this.inputSentToolCallIds.has(toolCallId) || this.settledToolCallIds.has(toolCallId)) return this.snapshot();
			this.settledToolCallIds.add(toolCallId);
			this.inputSentToolCallIds.delete(toolCallId);
			const part = this.parts.find((candidate): candidate is Extract<ExternalReplyPart, { type: "tool-invocation" }> => candidate.type === "tool-invocation" && candidate.toolCallId === toolCallId);
			if (part) {
				part.state = type === "tool-output-error" ? "output-error" : "output-available";
				if (type === "tool-output-available") part.output = frame.output;
				else part.errorText = typeof frame.errorText === "string" ? frame.errorText : "Tool failed";
			}
			return this.snapshot();
		}

		if (type === "error" || type === "abort" || (type === "finish" && (frame.finishReason === "error" || frame.finishReason === "abort"))) {
			this.errorText = typeof frame.errorText === "string" ? frame.errorText : "Agent 运行失败";
			return this.finish();
		}
		if (type === "finish") {
			return this.finish();
		}
		return this.snapshot();
	}

	/** 主动收尾（[DONE] / runtime 转 idle 兜底）：关闭所有开着的块。 */
	finish(): ExternalReplySnapshot | null {
		this.finished = true;
		for (const part of this.parts) {
			if (part.type === "reasoning" && part.state === "streaming") part.state = "done";
		}
		return this.snapshot();
	}

	/** 重置（新的一轮外部回复）：断线重连且上一轮已结束时由调用方触发。 */
	reset(): void {
		this.messageId = null;
		this.startedAt = 0;
		this.entryId = undefined;
		this.parts = [];
		this.finished = false;
		this.errorText = null;
		this.inputSentToolCallIds.clear();
		this.settledToolCallIds.clear();
	}

	private ensureMessage(): void {
		if (this.messageId === null) this.messageId = `external_${Date.now()}`;
	}
}

/** 会话流订阅 URL（带可选 token：EventSource 无法携带 Authorization header）。 */
export function externalStreamUrl(sessionId: string): string {
	const token = getWebToken();
	const base = `/api/sessions/${encodeURIComponent(sessionId)}/stream`;
	return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}

/**
 * useExternalSessionStream — 活跃会话的常驻流订阅。
 *
 * 生命周期：
 * - 开流条件：enabled（= 有活跃会话且 useChat 空闲）且页面可见；切会话/不可见/禁用时关流；
 * - 帧到达 → 合并器更新 → liveMessage 状态驱动时间线打字机渲染；
 * - 收尾三路：finish 帧 + [DONE]（正常）、EventSource error（网络断，浏览器自动重连，
 *   重连后由服务端回放重建已渲染内容）、runtimeBusy=false 兜底（收尾帧丢失时由状态通道收口）；
 * - 跨轮保活（对齐服务端 keepAlive）：一轮 [DONE] 后不再关流——服务端已把会话级
 *   翻译器换成新实例，下一轮的 start 帧到达时重置合并器继续打字机。旧实现 settle 即
 *   closeStream 且 effect 依赖不变永不重开，导致第一轮外部回复之后的所有后续轮次
 *   全部丢帧（用户反馈「Ask 回答之后看不到渲染」）；
 * - 中途接入/重连：服务端在订阅时回放本轮已产出的帧（工具/正文全量），因此每次
 *   onopen 都重置合并器从零重建——修「手机点开正在跑的会话只看到本轮尾巴、工具卡
 *   数量从 1 重算」与「切后台回来已渲染内容消失」；
 * - 页面可见性：切后台关流省电，回前台立即重开（旧实现只关不开，后台切回后永久断流）。
 *
 * @param onSettled 一轮外部回复结束（含兜底收口）后回调；调用方负责磁盘重拉权威终态。
 */
export function useExternalSessionStream(options: { sessionId: string; messages: UIMessage[]; enabled: boolean; runtimeBusy: boolean; onSettled: (sessionId: string) => Promise<UIMessage[] | undefined> }) {
	const { sessionId, enabled, runtimeBusy, onSettled } = options;
	const [reply, setReply] = useState<{ sessionId: string; message: UIMessage; streaming: boolean } | null>(null);
	const liveMessage = enabled && reply?.sessionId === sessionId ? reply.message : null;
	const externalStreaming = Boolean(liveMessage && reply?.streaming);
	/** 页面可见性作为开流条件之一：后台关流省电，回前台重开（进 effect 依赖）。 */
	const [visible, setVisible] = useState(() => (typeof document === "undefined" ? true : document.visibilityState === "visible"));
	const settleRef = useRef<(() => void) | null>(null);
	const invalidateRef = useRef<(() => void) | null>(null);
	const lastReply = useRef<UIMessage | null>(null);
	const boundary = useRef<{ id: string | undefined; priorBoundary: { key: string } | undefined } | undefined>(undefined);
	const tailKey = useRef<string | undefined>(undefined);
	const tail = options.messages?.at(-1);
	tailKey.current = tail ? webKey(tail) : undefined;
	const onSettledRef = useRef(onSettled);
	onSettledRef.current = onSettled;

	const clearLive = () => {
		invalidateRef.current?.();
		lastReply.current = null;
		boundary.current = undefined;
		setReply(null);
	};
	useEffect(clearLive, [enabled, sessionId]);

	useEffect(() => {
		if (!enabled || !sessionId || typeof document === "undefined" || !visible) return;
		const merger = new ExternalReplyMerger();
		let closed = false;
		let settled = false;
		let revision = 0;
		let retry: ReturnType<typeof setTimeout> | undefined;
		const catchUp = async (request: number, attempt = 0, interrupted = false) => {
			const live = lastReply.current;
			const history = await onSettledRef.current(sessionId).catch(() => undefined);
			if (closed || revision !== request || lastReply.current !== live) return;
			// A successful refresh after an explicit error/abort is authoritative
			// once retries are spent. Silence or a failed read is not a deletion.
			const exhausted = attempt >= 4;
			if (history && ((interrupted && exhausted) || !live || !live.parts.length || (Array.isArray(history) && historyContainsReply(history, live, boundary.current?.priorBoundary)))) {
				lastReply.current = null;
				setReply(null);
			} else if (!exhausted) {
				retry = setTimeout(() => void catchUp(request, attempt + 1, interrupted), 300 * 2 ** attempt);
			}
		};
		const settle = () => {
			if (closed || settled) return;
			settled = true;
			const snapshot = merger.finish();
			setReply((current) => (current ? { ...current, streaming: false } : null));
			clearTimeout(retry);
			void catchUp(++revision, 0, snapshot?.errorText != null);
		};
		settleRef.current = settle;
		invalidateRef.current = () => {
			revision++;
			clearTimeout(retry);
			settled = true;
			merger.finish();
		};

		const es = new EventSource(externalStreamUrl(sessionId));
		es.onopen = () => {
			if (closed) return;
			// 每条连接的服务端流都从「本轮开头」开始：外部流是 keepAlive 订阅，中途接入/断线重连时
			// 服务端先整段回放本轮已产出的帧（见 WebEventStreamRouter.replayRun）。所以连接建立一律
			// 重置本地合并器，让回放从零重建；保留 liveMessage 直到第一帧到达，避免闪断。
			// 不重置的话重连后新旧内容会叠加（工具卡重复、正文翻倍）。
			settled = false;
			merger.reset();
			clearTimeout(retry);
			void catchUp(++revision);
		};
		es.onmessage = (event: MessageEvent<string>) => {
			if (closed) return;
			if (event.data === "[DONE]") {
				settle();
				return;
			}
			let frame: ExternalStreamFrame;
			try {
				frame = JSON.parse(event.data) as ExternalStreamFrame;
			} catch {
				return;
			}
			// 跨轮保活：同一连接上新一轮的 start 帧 → 重置合并器与收尾标记，继续打字机。
			// （服务端 keepAlive 在 [DONE] 后换了新翻译器，start 是新一轮的第一个帧。）
			if (merger.isFinished()) {
				if (frame.type !== "start") return;
				merger.reset();
				settled = false;
			}
			// 历史追上后会释放 live 正文，但同一条 SSE 消息仍可被重放。
			// 它的起点不能移到已落盘的回答之后；不同消息即使正文相同也必须另起边界。
			if (!merger.hasContent()) {
				const id = typeof frame.messageId === "string" ? frame.messageId : undefined;
				if (!id || id !== boundary.current?.id) boundary.current = { id, priorBoundary: tailKey.current ? { key: tailKey.current } : undefined };
			}
			const snapshot = merger.applyFrame(frame);
			if (snapshot) {
				clearTimeout(retry);
				lastReply.current = snapshot.message;
				setReply({ sessionId, message: snapshot.message, streaming: !snapshot.finished });
			}
			if (merger.isFinished()) settle();
		};
		// 网络断开：浏览器自动重连；本地保留已合并内容（重连后继续追加）。
		// enabled 变化（useChat 起流/切会话）时由清理函数主动关流。
		return () => {
			closed = true;
			clearTimeout(retry);
			settleRef.current = null;
			invalidateRef.current = null;
			es.close();
		};
		// runtimeBusy 不在依赖里：它只通过下方边沿 effect 参与收口，不重建连接。
	}, [enabled, sessionId, visible]);

	// 页面可见性：后台关流（省电/省连接额度），回前台重开——visible 进上方 effect 依赖。
	useEffect(() => {
		const onVisibility = () => setVisible(document.visibilityState === "visible");
		document.addEventListener("visibilitychange", onVisibility);
		return () => document.removeEventListener("visibilitychange", onVisibility);
	}, []);

	// runtimeBusy→false 边沿兜底：收尾帧在断线间隙丢失时（finish 没送达但 pi 已跑完），
	// 由状态通道的 idle 信号收口这轮打字机；短轮（busy 翻转极快）也由这里统一清理。
	useEffect(() => {
		if (runtimeBusy || !externalStreaming || !visible) return;
		// 等一个宏任务再收口：正常路径的 [DONE] 可能紧随其后到达，优先走带磁盘重拉的 settle。
		const timer = setTimeout(() => settleRef.current?.(), 600);
		return () => clearTimeout(timer);
	}, [runtimeBusy, externalStreaming, liveMessage, visible]);

	return { liveMessage, externalStreaming, priorBoundary: boundary.current?.priorBoundary, clearLive };
}
