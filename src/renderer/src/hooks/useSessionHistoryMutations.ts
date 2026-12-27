import { useCallback, useEffect, useRef, useState } from "react";
import { useSetAtom } from "jotai";
import type { ChatMessage, ImageContent, SessionRuntimeTarget } from "../../../shared/types";
import { desktopApi as api } from "../desktopApi";
import { t } from "../i18n";
import { cacheSessionMessagesAtom, setSessionHistoryMutationOverlayAtom, setSessionMessageLoadStateAtom, type PendingHistoryMutation, type PendingHistoryMutationKind, type SessionHistoryMutationOverlayKind } from "../atoms/session-atoms";
import { requireSessionCommand, sessionCommandFailureToast } from "../utils/sessionCommands";
import { setSessionQuotesAtom } from "../atoms/composer-atoms";
import { extractQuoteTokens, pruneUnreferencedQuotes, rehydrateDraftFromMessage } from "../components/session/composer/quoteChip";
import { resolveHistoryMutationPath, shouldShowResendRollbackHint } from "../utils/sessionHistoryMutationPolicy";
import { sessionHistoryUnavailableState } from "../utils/sessionHistoryAvailability";
import { sessionDiskPageCursor } from "../utils/sessionDiskPageCursor";
import type { NoticeKind } from "../utils/notice";
import { messageEntryId } from "../utils/sessionCommands";
import { useSessionMessageImageRemoval } from "./useSessionMessageImageRemoval";
import { runInPlaceResend } from "../utils/userTurnUndo";
type ConfirmConfig = {
	title: string;
	message: string;
	onConfirm: () => void;
	danger?: boolean;
	confirmLabel?: string;
};
export interface SessionHistoryMutationsDeps {
	currentSessionId: string | undefined;
	getRuntimeTargetForSession: (sessionId: string | undefined) => SessionRuntimeTarget | undefined;
	getRuntimeTargetForAgent: (agentId: string | undefined) => SessionRuntimeTarget | undefined;
	/** 会话运行时是否 live（starting/idle/running）：决定改文件前是否需要先停 Agent。 */
	isSessionRuntimeLive: (sessionId: string) => boolean;
	showConfirm: (config: ConfirmConfig) => void;
	clearConfirm: () => void;
	showToast: (message: string, duration?: number, kind?: NoticeKind) => void;
	translateAgentErrorMessage: (message: string) => string;
	submitPromptSnapshot: (sessionId: string, message: string, images?: ImageContent[], options?: { requireAppliedModel?: boolean }) => Promise<boolean | "unknown">;
	openReplacedRuntimeSession: (projectId: string | undefined, targetSessionId: string | undefined) => Promise<void>;
	setPromptForAgent: (sessionId: string, text: string) => void;
	setCurrentSessionIdRef: (sessionId: string) => void;
	isAgentCurrentlyBusy: (sessionId?: string) => boolean;
	resolveProjectId: (sessionId: string) => string | undefined;
	/** 有会话文件才走 catalog JSONL；匿名会话没有文件，仍用 runtime 命令。 */
	hasPersistedSessionFile: (sessionId: string) => boolean;
	/** 会话是否为生图 draft（无 pi JSONL、直连生图 API，重发目标不是 pi 会话文件）。 */
	isImageGenSession?: (sessionId: string) => boolean;
	/** DSH 会话判定：fork 化重发/编辑只服务 pi 后端，DSH 维持 legacy 路径。 */
	isDshSession?: (sessionId: string) => boolean;
	/** 远端 SSH 会话判定：编辑/重发仍走 catalog（主机上的会话文件原地改写），不 fork。 */
	isRemoteSession?: (sessionId: string) => boolean;
	/** 目标消息是否是会话最后一条用户消息：决定 fork 后旧会话隐藏（替换）还是保留可见（分支）。 */
	isLastUserMessage?: (sessionId: string, message: ChatMessage) => boolean;
	/** 生图重发：把失败消息的提示词（+参考图）放回输入框供一键重试，代替对不存在的 pi 文件做截断。 */
	restoreImageGenTurn?: (sessionId: string, text: string, images?: ImageContent[]) => void;
}
/**
 * pi 历史消息改写：用户消息编辑/重发走 fork 化重试（fork 到目标 entry → 子会话立即重发，旧分支完整保留在原文件，旧会话记录打 supersededBy 从列表隐藏）；
 * 删除与 assistant 编辑走 catalog 追加 context_edit（有 runtime 先停 writer）；DSH 不迁移（策略层返回 catalog legacy，且入口按
 * backend 隐藏）。**远端 SSH 会话也不迁移**：会话文件在主机上，编辑/重发走 catalog →
 * RemoteSessionHistoryWriter 原地改写与外部改动冲突检测；pi 的 fork RPC 只接受 user 条目，
 * 编辑目标（assistant 回复）走 fork 化会被 pi 拒绝。匿名会话无文件：编辑/删除明确不支持，
 * 重发退化为重新提交。
 */
export function useSessionHistoryMutations(deps: SessionHistoryMutationsDeps) {
	const setOverlay = useSetAtom(setSessionHistoryMutationOverlayAtom);
	const cacheMessages = useSetAtom(cacheSessionMessagesAtom);
	const setLoadState = useSetAtom(setSessionMessageLoadStateAtom);
	const setQuotes = useSetAtom(setSessionQuotesAtom);
	const [pendingHistoryMutation, setPendingHistoryMutation] = useState<PendingHistoryMutation | null>(null);
	const forkingRef = useRef(false);
	const resendingIdsRef = useRef<Set<string>>(new Set());
	const overlaySessionsRef = useRef<Set<string>>(new Set());
	const depsRef = useRef(deps);
	depsRef.current = deps;
	const showOverlay = useCallback(
		(sessionId: string, kind: SessionHistoryMutationOverlayKind) => {
			overlaySessionsRef.current.add(sessionId);
			setOverlay({ sessionId, kind });
		},
		[setOverlay],
	);
	const hideOverlay = useCallback(
		(sessionId: string) => {
			overlaySessionsRef.current.delete(sessionId);
			setOverlay({ sessionId, kind: null });
		},
		[setOverlay],
	);
	const beginPending = useCallback((sessionId: string, messageId: string, kind: PendingHistoryMutationKind) => {
		setPendingHistoryMutation({ sessionId, messageId, kind });
	}, []);
	const clearPending = useCallback(() => {
		setPendingHistoryMutation(null);
	}, []);
	useEffect(() => {
		return () => {
			for (const sessionId of overlaySessionsRef.current) setOverlay({ sessionId, kind: null });
			overlaySessionsRef.current.clear();
		};
	}, [setOverlay]);
	const failToast = useCallback((prefix: string, error: unknown) => {
		const latest = depsRef.current;
		latest.showToast(`${prefix}: ${sessionCommandFailureToast(error, latest.translateAgentErrorMessage)}`, 5000);
	}, []);
	const reloadTimelineFromDisk = useCallback(
		async (sessionId: string) => {
			showOverlay(sessionId, "reloading");
			setLoadState({ sessionId, state: { status: "loading" } });
			const page = await api.sessions.readRecordMessagePage(sessionId, undefined, 100);
			// 与 App 的重载同源：DSH host 被手动停止时读到的是「暂时读不了」的空页，
			// force 写进去会把刚改过的会话显示成空白（编辑/删除/重发后立刻触发，最迷惑）。
			const unavailable = sessionHistoryUnavailableState(page);
			if (unavailable) {
				setLoadState({ sessionId, state: unavailable });
				return;
			}
			cacheMessages({
				sessionId,
				messages: page.messages,
				source: "disk",
				expectedRevision: 0,
				page: sessionDiskPageCursor(page),
				force: true,
			});
			setLoadState({ sessionId, state: { status: "ready" } });
		},
		[cacheMessages, setLoadState, showOverlay],
	);
	/** live 运行时（starting/idle/running）才先停：error/closed 终态进程已死，先 stop 会误报（且产品上无需停）。 */
	const stopIfRunning = useCallback(
		async (sessionId: string) => {
			// 按 runtime status 而非 target 判定：主进程 requireStoppedForFileMutation 的 getTarget
			// 对 error/closed 有解绑副作用（返回 undefined），即终态不 BUSY、无需停。渲染层
			// getRuntimeTargetForSession 对 error/closed 仍保留 agentId（有 target），若用它判定
			// 会对已死进程误发 stop，并让删除文案误显「先停止 Agent」（见 after-crash e2e 回归）。
			if (!depsRef.current.isSessionRuntimeLive(sessionId)) return;
			const target = depsRef.current.getRuntimeTargetForSession(sessionId);
			if (!target) return;
			showOverlay(sessionId, "stopping");
			requireSessionCommand(await api.sessions.stopRuntime(target));
		},
		[showOverlay],
	);
	const confirmStopIfRunning = useCallback((sessionId: string, copy: { title: string; message: string; confirmLabel: string }, onConfirmed: () => Promise<void>) => {
		const latest = depsRef.current;
		// live 运行时（starting/idle/running）才需先停：error/closed 终态进程已死，直接改文件即可。
		// 主进程 getTarget 对 error/closed 有解绑副作用（返回 undefined）→ 不会 BUSY，无需停。
		const live = latest.isSessionRuntimeLive(sessionId);
		if (!live) {
			void onConfirmed();
			return;
		}
		latest.showConfirm({
			title: copy.title,
			message: copy.message,
			danger: true,
			confirmLabel: copy.confirmLabel,
			onConfirm: () => {
				latest.clearConfirm();
				void onConfirmed();
			},
		});
	}, []);
	const runFileMutation = useCallback(
		async (sessionId: string, work: () => Promise<void>, overlayKind: SessionHistoryMutationOverlayKind = "mutating") => {
			try {
				await stopIfRunning(sessionId);
				showOverlay(sessionId, overlayKind);
				await work();
				await reloadTimelineFromDisk(sessionId);
			} finally {
				hideOverlay(sessionId);
			}
		},
		[hideOverlay, reloadTimelineFromDisk, showOverlay, stopIfRunning],
	);
	const removeMessageImage = useSessionMessageImageRemoval({ deps, runFileMutation, onFailure: failToast });
	/**
	 * 解析 fork 锚点 entryId。
	 * - pi：优先 meta.entryId，其次消息 id 的 "-history-" 后缀，最后 getForkMessages 文本回退匹配。
	 * - DSH：消息 id 形如 "dsh:<seq>"，seq 即 fork 锚点（session.fork 的 atSeq），直接解析，
	 *   不依赖文本匹配（重复/空文本消息也能 fork）。
	 * target 由调用方传入（而非按 agentId 反查），避免「刚 activateRuntime 完、
	 * 渲染层 agentId→sessionId 映射尚未落库」的竞态导致回退匹配拿不到 target。
	 */
	const resolveForkEntryId = useCallback(async (message: ChatMessage, target?: SessionRuntimeTarget): Promise<string | undefined> => {
		if (typeof message.meta?.entryId === "string" && message.meta.entryId) {
			return message.meta.entryId;
		}
		const marker = "-history-";
		const historyIndex = message.id.lastIndexOf(marker);
		if (historyIndex >= 0) {
			const fromId = message.id.slice(historyIndex + marker.length).trim();
			if (fromId && fromId !== String(message.meta?._piDeckMsgSeq ?? "") && !/^\d+$/.test(fromId)) {
				return fromId;
			}
		}
		// DSH：直接按消息 id 解析 seq 锚点（乐观上屏的 randomUUID id 不命中，走下方文本回退）。
		const dshMatch = /^dsh:(\d+)$/.exec(message.id);
		if (dshMatch) return `seq:${dshMatch[1]}`;
		if (!target) return undefined;
		try {
			const wrapped = requireSessionCommand(await api.sessions.getRuntimeForkMessages(target));
			// IPC 形状是 SessionTargetedValue<Array>；兼容误拆一层的数组。
			const forkMessages = Array.isArray(wrapped) ? wrapped : wrapped.value;
			const targetText = message.text.trim();
			if (!targetText || !Array.isArray(forkMessages)) return undefined;
			for (let i = forkMessages.length - 1; i >= 0; i -= 1) {
				const item = forkMessages[i];
				if (item?.entryId && item.text?.trim() === targetText) return item.entryId;
			}
		} catch {
			// 交给上层 toast
		}
		return undefined;
	}, []);
	/**
	 * fork 化重试（重发/编辑迁移，zcode retryTurn 同构）：fork 到该消息 entry → 子会话
	 * 立即以原文（重发）或新文本（编辑）重发。旧分支完整留在原文件（不截断、不丢数据），
	 * 主进程把旧会话记录打 supersededBy 从列表隐藏（文件保留可恢复）。失败语义：fork 前
	 * /中任何一步失败会话保持原状，天然可重试；发送失败仅补状态 toast（旧历史无恙）。
	 */
	const runForkMutation = useCallback(
		async (sessionId: string, kind: "resend" | "edit", message: ChatMessage, newText?: string) => {
			const latest = depsRef.current;
			const overlayKind: SessionHistoryMutationOverlayKind = kind === "resend" ? "resending" : "editing";
			// 点击即时反馈：第一个 await 之前同步挂遮罩 + 按钮 spinner（热会话 fork 约 0.3s，
			// 不挂遮罩就会表现为「点了没反应、过一会儿会话自己换了」）。遮罩样式本身是
			// 纯淡入 + spinner，不动布局、不拦截滚轮之外的重操作。
			showOverlay(sessionId, overlayKind);
			beginPending(sessionId, message.id, kind);
			let activeOverlaySessionId = sessionId;
			try {
				// 确认弹窗等待期间可切焦点；必须传入发起方会话，不能把原消息的 entryId 送进新会话。
				// error/closed 终态可能仍保留旧 target，只有 live 才能复用，否则先激活新 runtime。
				let target = latest.isSessionRuntimeLive(sessionId) ? latest.getRuntimeTargetForSession(sessionId) : undefined;
				if (!target) {
					// 冷会话：fork 走 runtime 命令，必须先有活进程（standby 池摊薄激活成本）
					showOverlay(sessionId, "activating");
					const activated = requireSessionCommand(await api.sessions.activateRuntime(sessionId));
					target = {
						sessionId,
						agentId: activated.agentId,
						runtimeGeneration: activated.runtimeGeneration,
					};
				}
				showOverlay(sessionId, overlayKind);
				const entryId = await resolveForkEntryId(message, target);
				if (!entryId) {
					latest.showToast(t("app.forkMissingEntryId"), 4000);
					return;
				}
				const result = requireSessionCommand(
					await api.sessions.forkRuntimeSession(target, entryId, {
						mutationFork: true,
						// 分支模式：fork 锚点不是最后一条用户消息 → 旧会话还有独属它的后续轮次，
						// 不隐藏（带 (fork) 后缀两会话并存）；尾部替换才打 supersededBy。
						branchMode: latest.isLastUserMessage ? !latest.isLastUserMessage(sessionId, message) : false,
					}),
				);
				if (result.cancelled) {
					latest.showToast(t("app.forkCancelled"), 3500);
					return;
				}
				const projectId = latest.resolveProjectId(sessionId);
				const targetSessionId = result.targetSessionId;
				// 平滑切换：新会话首帧之前先把遮罩接到新会话上（切走再挂会裸露一帧空时间线），
				// 源会话遮罩随即收掉；新会话的内容在遮罩下就绪、提交完成后由 SessionSurfaceStage
				// 的 CSS 淡出 + 时间线入场接手，不再「砰」一下换屏。
				if (targetSessionId && targetSessionId !== sessionId) {
					showOverlay(targetSessionId, overlayKind);
					activeOverlaySessionId = targetSessionId;
					hideOverlay(sessionId);
				}
				await latest.openReplacedRuntimeSession(projectId, targetSessionId);
				if (targetSessionId) latest.setCurrentSessionIdRef(targetSessionId);
				// 目标消息属于旧会话；切到新会话后不再标它（新会话若 id 撞车会误转 spinner）。
				clearPending();
				// 重发用 pi fork 返回的原文（与落盘一致），缺失时回退时间线文本；编辑用新文本。
				// 都不发引用重建（rehydrateDraftFromMessage）：fork 的上下文已在子会话前缀里，
				// 原样重发才是同一上下文。
				const promptText = kind === "edit" && newText !== undefined ? newText : typeof result.text === "string" && result.text.length > 0 ? result.text : (message.text ?? "");
				const delivered = await depsRef.current.submitPromptSnapshot(targetSessionId ?? sessionId, promptText, message.images, { requireAppliedModel: true });
				if (shouldShowResendRollbackHint(delivered)) {
					// 发送失败：旧分支无恙（无需回滚提示），但列表已切到子会话且没有新轮次，
					// 不说明会像「重发/编辑坏了」。
					latest.showToast(t(kind === "edit" ? "message.editSendFailedRolledBack" : "message.resendSendFailedRolledBack"), undefined, "warning");
				}
			} finally {
				hideOverlay(activeOverlaySessionId);
				clearPending();
			}
		},
		[beginPending, clearPending, hideOverlay, resolveForkEntryId, showOverlay],
	);
	const editMessage = useCallback(
		async (message: ChatMessage, newText: string) => {
			const latest = depsRef.current;
			const sessionId = latest.currentSessionId;
			if (!sessionId) return;
			// 匿名/--no-session 没有 JSONL：pi 的 editMessage 要求 sessionPath，缺失即报
			// “Session not persisted”，旧逻辑调必然失败的 runtime 命令。这里改为明确告知不支持。
			const path = resolveHistoryMutationPath({
				kind: "edit",
				messageRole: message.role,
				live: latest.isSessionRuntimeLive(sessionId),
				persisted: latest.hasPersistedSessionFile(sessionId),
				isDshSession: latest.isDshSession?.(sessionId),
				// 远端会话的编辑必须走 catalog：pi 的 fork 只接受 user 条目，编辑目标是 assistant 回复。
				isRemoteSession: latest.isRemoteSession?.(sessionId) === true,
			});
			if (path.path === "unsupported-anonymous") {
				latest.showToast(t("message.anonymousEditUnsupported"), 4000);
				return;
			}
			// fork 化编辑（pi）：fork 到该消息 + 立即以新文本重发。pi 的 fork 全程在同一进程内
			// 完成——teardownCurrent 先 abort 当前 turn 并落盘，再 createBranchedSession 换会话
			// 文件，不停进程、不改原文件，与 CLI 双击 Esc 选树是同一条路径。运行中由 pi 自己
			// 中断当前 turn，因此这里不再需要「停止后编辑」确认弹窗。
			if (path.path === "fork-mutation") {
				try {
					await runForkMutation(sessionId, "edit", message, newText);
				} catch (error) {
					failToast(t("message.editFailed"), error);
				} finally {
					// 与 resend 的 fork 分支对称：runForkMutation 内部 showOverlay 后有多个早退路径
					// （激活失败/entryId 缺失/cancelled/成功切会话），finally 里必须清 overlay，
					// 否则全遮罩永久挂死（overlay atom 无自动清除机制）。
					hideOverlay(sessionId);
				}
				return;
			}
			// assistant 编辑及 DSH/远端走 catalog；live 时先停 writer，再由主进程按后端契约追加编辑。
			confirmStopIfRunning(
				sessionId,
				{
					title: t("message.historyStopToEditTitle"),
					message: latest.isAgentCurrentlyBusy(sessionId) ? t("message.historyStopToEditBody") : t("message.historyStopToEditBodyIdle"),
					confirmLabel: t("app.stop"),
				},
				async () => {
					beginPending(sessionId, message.id, "edit");
					try {
						await runFileMutation(
							sessionId,
							async () => {
								requireSessionCommand(await api.sessions.editCatalogMessage(sessionId, message.id, newText, messageEntryId(message)));
							},
							"editing",
						);
					} catch (error) {
						failToast(t("message.editFailed"), error);
					} finally {
						clearPending();
					}
				},
			);
		},
		[beginPending, clearPending, confirmStopIfRunning, failToast, hideOverlay, runFileMutation, runForkMutation],
	);
	const deleteMessage = useCallback(
		(messageId: string, entryId?: string) => {
			const latest = depsRef.current;
			const sessionId = latest.currentSessionId;
			if (!sessionId) return;
			// 匿名会话无文件可删：旧逻辑弹「删除后需要重新加载会话才能生效」的误导确认后调
			// deleteRuntimeMessage，必然报 “Session not persisted”。改为明确告知不支持。
			const path = resolveHistoryMutationPath({
				kind: "delete",
				live: latest.isSessionRuntimeLive(sessionId),
				persisted: latest.hasPersistedSessionFile(sessionId),
			});
			if (path.path === "unsupported-anonymous") {
				latest.showToast(t("message.anonymousDeleteUnsupported"), 4000);
				return;
			}
			// kind 为 delete 时策略只会给出 unsupported-anonymous 或 catalog，这里收窄类型
			if (path.path !== "catalog") return;
			// 文案与 stopIfRunning 同口径：按 runtime status 判定是否需先停。error/closed 终态进程
			// 已死（主进程 getTarget 对终态有解绑副作用，返回 undefined 不 BUSY），直接删除即可；
			// live（starting/idle/running）才提示「先停止 Agent」。
			const live = latest.isSessionRuntimeLive(sessionId);
			latest.showConfirm({
				title: t("message.deleteTitle"),
				message: live ? (latest.isAgentCurrentlyBusy(sessionId) ? t("message.historyStopToDeleteBody") : t("message.historyStopToDeleteBodyIdle")) : t("message.deleteReloadPrompt"),
				danger: true,
				confirmLabel: live ? t("app.stop") : t("common.delete"),
				onConfirm: async () => {
					latest.clearConfirm();
					beginPending(sessionId, messageId, "delete");
					try {
						await runFileMutation(
							sessionId,
							async () => {
								requireSessionCommand(await api.sessions.deleteCatalogMessage(sessionId, messageId, entryId));
							},
							"deleting",
						);
					} catch (error) {
						failToast(t("message.deleteFailed"), error);
					} finally {
						clearPending();
					}
				},
			});
		},
		[beginPending, clearPending, failToast, runFileMutation],
	);
	const resendUserMessage = useCallback(
		(message: ChatMessage) => {
			const latest = depsRef.current;
			const sessionId = latest.currentSessionId;
			if (!sessionId) return;
			if (resendingIdsRef.current.has(message.id)) return;
			const path = resolveHistoryMutationPath({
				kind: "resend",
				live: latest.isSessionRuntimeLive(sessionId),
				persisted: latest.hasPersistedSessionFile(sessionId),
				isImageGenSession: latest.isImageGenSession?.(sessionId),
				// DSH 兜底：正常 UI 已按 backend 隐藏重发入口，这里仅防御冷 DSH 误入
				isDshSession: latest.isDshSession?.(sessionId),
				// 远端会话重发改写主机上的会话文件（远端 writer），不做 pi fork。
				isRemoteSession: latest.isRemoteSession?.(sessionId) === true,
			});
			// 匿名重发：没有文件可截断旧轮次（prepareRuntimeResend 必然报 “Session not
			// persisted”），直接把原消息文本重新提交（submitPromptSnapshot 会自动激活
			// runtime）；旧轮次保留为历史，新轮次即新尝试。
			if (path.path === "runtime-anonymous-resend") {
				resendingIdsRef.current.add(message.id);
				setTimeout(() => resendingIdsRef.current.delete(message.id), 30_000);
				// 即时反馈：重新提交前先挂遮罩 + 按钮 spinner（冷激活可能数秒，不挂就是干等）。
				showOverlay(sessionId, "resending");
				beginPending(sessionId, message.id, "resend");
				void latest
					.submitPromptSnapshot(sessionId, message.text ?? "", message.images)
					.catch((error) => failToast(t("message.resendFailed"), error))
					.finally(() => {
						resendingIdsRef.current.delete(message.id);
						hideOverlay(sessionId);
						clearPending();
					});
				return;
			}
			// 生图 draft：无 runtime、无 pi JSONL，重发目标不是「截断 pi 文件消息」，而是把失败的
			// 提示词（+参考图）放回输入框供一键重产生（历史由 ImageSessionStore 兜底，不依赖 pi 文件）。
			if (path.path === "imagegen-resend") {
				if (!latest.restoreImageGenTurn) return;
				resendingIdsRef.current.add(message.id);
				setTimeout(() => resendingIdsRef.current.delete(message.id), 30_000);
				try {
					latest.restoreImageGenTurn(sessionId, message.text ?? "", message.images);
				} finally {
					resendingIdsRef.current.delete(message.id);
				}
				return;
			}
			// 原地重发（本机持久化 pi）：与「撤销」同一条原地 treeRewind 链路退回这句之前，再自动投递原话。
			// 不新建分支文件、不换 sessionId、不隐藏旧会话（与原地撤销只差「自动发 vs 回填输入框手动发」）。
			if (path.path === "fork-mutation") {
				const run = async () => {
					resendingIdsRef.current.add(message.id);
					setTimeout(() => resendingIdsRef.current.delete(message.id), 30_000);
					beginPending(sessionId, message.id, "resend");
					try {
						await runInPlaceResend(
							{
								sessionId,
								isLive: () => depsRef.current.isSessionRuntimeLive(sessionId),
								getLiveTarget: () => depsRef.current.getRuntimeTargetForSession(sessionId),
								activateRuntime: async (sid) => {
									const a = requireSessionCommand(await api.sessions.activateRuntime(sid));
									return { sessionId: sid, agentId: a.agentId, runtimeGeneration: a.runtimeGeneration };
								},
								treeRewind: async (t, eid) => requireSessionCommand(await api.sessions.treeRewindRuntimeSession(t, eid, { stopIfRunning: true })),
								getForkMessages: async (t) => {
									const w = requireSessionCommand(await api.sessions.getRuntimeForkMessages(t));
									return Array.isArray(w) ? w : w.value;
								},
								submitPrompt: (text, images) => depsRef.current.submitPromptSnapshot(sessionId, text, images, { requireAppliedModel: true }),
								showToast: depsRef.current.showToast,
								setOverlay: (kind) => setOverlay({ sessionId, kind }),
								formatError: (e) => sessionCommandFailureToast(e, depsRef.current.translateAgentErrorMessage),
							},
							message,
						);
					} finally {
						resendingIdsRef.current.delete(message.id);
						clearPending();
						hideOverlay(sessionId);
					}
				};
				void run();
				return;
			}
			// legacy catalog 路径（DSH 兜底；UI 已对 DSH 隐藏重发入口，正常不会到达）：
			// 保持迁移前的 prepare/truncate 流程。
			const run = async () => {
				resendingIdsRef.current.add(message.id);
				setTimeout(() => resendingIdsRef.current.delete(message.id), 30_000);
				beginPending(sessionId, message.id, "resend");
				try {
					let snapshot: { text: string; images?: ImageContent[] } | undefined;
					await runFileMutation(
						sessionId,
						async () => {
							snapshot = requireSessionCommand(await api.sessions.prepareCatalogResend(sessionId, message.id, messageEntryId(message)));
						},
						"resending",
					);
					if (!snapshot) return;
					showOverlay(sessionId, "activating");
					const delivered = await depsRef.current.submitPromptSnapshot(sessionId, snapshot.text, snapshot.images);
					if (shouldShowResendRollbackHint(delivered)) {
						// 发送失败前历史已截断：仅靠 submitPromptSnapshot 内部的 API 错误 toast，
						// 用户看不出时间线为什么变短（「重发坏了」类反馈多源于此），补状态说明。
						latest.showToast(t("message.resendSendFailedRolledBack"), undefined, "warning");
					}
				} catch (error) {
					failToast(t("message.resendFailed"), error);
				} finally {
					resendingIdsRef.current.delete(message.id);
					hideOverlay(sessionId);
					clearPending();
				}
			};
			confirmStopIfRunning(
				sessionId,
				{
					title: t("message.historyStopToResendTitle"),
					message: latest.isAgentCurrentlyBusy(sessionId) ? t("message.historyStopToResendBody") : t("message.historyStopToResendBodyIdle"),
					confirmLabel: t("app.stop"),
				},
				run,
			);
		},
		[beginPending, clearPending, confirmStopIfRunning, failToast, hideOverlay, runFileMutation, runForkMutation, showOverlay],
	);
	/** 显式分支的共享生命周期：消息锚点解析与分支树条目都绑定发起时的会话快照。 */
	const runExplicitFork = useCallback(
		async (entryOrMessage: string | ChatMessage, fallbackText: string, busyKey: string, images?: ImageContent[]) => {
			const latest = depsRef.current;
			const sessionId = latest.currentSessionId;
			if (!sessionId || latest.isAgentCurrentlyBusy(sessionId) || forkingRef.current) return;
			// state 只负责呈现；首次 await 前同步加锁，覆盖冷启动、锚点解析和同一轮重复点击。
			forkingRef.current = true;
			beginPending(sessionId, busyKey, "fork");
			showOverlay(sessionId, "forking");
			let activeOverlaySessionId = sessionId;
			// fork 是「慢 + 多步 + 易失败」的用户动作（冷会话要先激活远端 runtime 8–16s）。
			// 缺轨迹时只能靠 240s 后的 e2e 超时反推，实测把一次 1ms 的确定性拒绝误诊成「挂起」一整天。
			// 里程碑进 renderer:log info、失败进 warn，与主进程 Session fork * 日志配对使用。
			const forkStartedAt = Date.now();
			const forkLog = (level: "info" | "warn", message: string, detail?: Record<string, unknown>) => {
				void window.piDesktop?.app.rendererLog?.(level, "session", message, { sessionId, ...detail }).catch(() => undefined);
			};
			forkLog("info", "Fork started", { entryOrMessage: typeof entryOrMessage === "string" ? entryOrMessage : entryOrMessage.id });
			try {
				let target = latest.isSessionRuntimeLive(sessionId) ? latest.getRuntimeTargetForSession(sessionId) : undefined;
				if (!target) {
					showOverlay(sessionId, "activating");
					const activated = requireSessionCommand(await api.sessions.activateRuntime(sessionId));
					target = {
						sessionId,
						agentId: activated.agentId,
						runtimeGeneration: activated.runtimeGeneration,
					};
					forkLog("info", "Fork runtime activated", { agentId: target.agentId, runtimeGeneration: target.runtimeGeneration, elapsedMs: Date.now() - forkStartedAt });
				}
				const entryId = typeof entryOrMessage === "string" ? entryOrMessage : await resolveForkEntryId(entryOrMessage, target);
				if (!entryId) {
					latest.showToast(t("app.forkMissingEntryId"), 4000);
					return;
				}
				forkLog("info", "Fork entry resolved", { entryId, elapsedMs: Date.now() - forkStartedAt });
				showOverlay(sessionId, "forking");
				const result = requireSessionCommand(await api.sessions.forkRuntimeSession(target, entryId));
				forkLog("info", "Fork rpc returned", { entryId, cancelled: result.cancelled === true, targetSessionId: result.targetSessionId ?? null, elapsedMs: Date.now() - forkStartedAt });
				if (result.cancelled) {
					latest.showToast(t("app.forkCancelled"), 3500);
					return;
				}
				const rawPromptText = typeof result.text === "string" && result.text.length > 0 ? result.text : fallbackText;
				// 还原引用块：直接把 <quoted_context> 等 XML 塞回输入框会露出原文，
				// quote 重建快照 + #q token，session/skill/template 还原为 mention 文本。
				const { draft: promptText, quotes } = rehydrateDraftFromMessage(rawPromptText);
				const projectId = latest.resolveProjectId(sessionId);
				const targetSessionId = result.targetSessionId;
				forkLog("info", "Fork rebind started", { targetSessionId: targetSessionId ?? null, projectId: projectId ?? null });
				// 与重发/编辑同源：新会话首帧前把遮罩接过来，避免切屏裸露一帧再淡入。
				if (targetSessionId && targetSessionId !== sessionId) {
					showOverlay(targetSessionId, "forking");
					activeOverlaySessionId = targetSessionId;
					hideOverlay(sessionId);
				}
				await latest.openReplacedRuntimeSession(projectId, targetSessionId);
				forkLog("info", "Fork rebind completed", { targetSessionId: targetSessionId ?? null, elapsedMs: Date.now() - forkStartedAt });
				const draftTarget = targetSessionId ?? sessionId;
				if (targetSessionId) latest.setCurrentSessionIdRef(targetSessionId);
				if (quotes.length > 0) {
					const referencedIds = new Set(extractQuoteTokens(promptText).map((occurrence) => occurrence.id));
					setQuotes({
						sessionId: draftTarget,
						value: (current) => ({
							...pruneUnreferencedQuotes(current, referencedIds),
							...Object.fromEntries(quotes.map((snippet) => [snippet.id, snippet])),
						}),
					});
				}
				latest.setPromptForAgent(draftTarget, promptText);
				window.dispatchEvent(new CustomEvent("user-message-edit", { detail: { text: promptText, images } }));
				latest.showToast(t("app.forkDone"), 3500);
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				forkLog("warn", "Fork failed", { error: msg, elapsedMs: Date.now() - forkStartedAt });
				latest.showToast(t("app.forkFailed", { error: latest.translateAgentErrorMessage(msg) }), 5000);
			} finally {
				forkingRef.current = false;
				clearPending();
				hideOverlay(activeOverlaySessionId);
			}
		},
		[beginPending, clearPending, hideOverlay, resolveForkEntryId, showOverlay],
	);
	/** 分支树直接给出条目 ID，与消息入口共用防重入及清理边界。 */
	const forkAtEntry = useCallback((entryId: string, fallbackText: string, busyKey: string, images?: ImageContent[]) => runExplicitFork(entryId, fallbackText, busyKey, images), [runExplicitFork]);
	/** 时间线入口在同一快照内完成激活、解析和分支，不在 await 后重新读取焦点。 */
	const forkFromUserMessage = useCallback((message: ChatMessage) => runExplicitFork(message, message.text, message.id, message.images), [runExplicitFork]);
	/** 供 App 派生兼容：旧的 forkingMessageId 只读自 fork 进行中的消息（测试与未来调用方共用）。 */
	const forkingMessageId = pendingHistoryMutation?.kind === "fork" ? pendingHistoryMutation.messageId : null;
	return {
		editMessage,
		deleteMessage,
		removeMessageImage,
		resendUserMessage,
		forkFromUserMessage,
		forkAtEntry,
		pendingHistoryMutation,
		forkingMessageId,
	};
}
