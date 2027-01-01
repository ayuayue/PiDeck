import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { UIMessage } from "ai";
import type { SessionRuntimeTarget } from "../../../shared/types";
import { t } from "@/i18n";
import type { WebSessionRowAction } from "./WebSidebar";
import { uiMessageImages } from "./WebTimeline";
import { forkPromptText, isLastUserMessageIn, resolveWebForkEntryId } from "./webForkMutation";
import { activateRuntime, cloneRuntime, compactRuntime, copySession, deleteRuntimeMessage, deleteSession, downloadSessionHtml, editRuntimeMessage, forkRuntimeSession, getForkMessages, prepareResend, renameSession, restartRuntime, setRuntimePermission, setSessionSecurityLevel } from "./webApi";
import { sessionUiMessagesToMarkdown } from "./webMarkdown";
import { removeMessageOptimistic, replaceMessageTextOptimistic } from "./webMessageOptimistic";
import { type HistoryMeta, uniqueMessage, webKey } from "./webHistoryLoad";
import type { WebSession, WebState } from "./webTypes";

type PendingMessageAction = { kind: "edit" | "delete" | "resend"; id: string };
type RenameDraft = { sessionId: string; title: string };
type RefreshingSessionEntry = { epoch: number; startedWhileStreaming: boolean; promise: Promise<UIMessage[] | undefined> };
type PendingSend = { sessionId: string; text: string; images?: string[]; agentMessage?: string };

interface UseWebMessageActionsOptions {
	state: WebState;
	setState: Dispatch<SetStateAction<WebState>>;
	activeSessionId: string;
	setActiveSessionId: (sessionId: string) => void;
	activeSessionIdRef: MutableRefObject<string>;
	activeSession: WebSession | undefined;
	activeTarget: SessionRuntimeTarget | undefined;
	messages: UIMessage[];
	messagesBySessionRef: MutableRefObject<Record<string, UIMessage[]>>;
	historyMetaRef: MutableRefObject<Record<string, HistoryMeta>>;
	loadedSessionsRef: MutableRefObject<Set<string>>;
	refreshingSessionsRef: MutableRefObject<Map<string, RefreshingSessionEntry>>;
	acpActivationAttemptedRef: MutableRefObject<Set<string>>;
	pendingSendRef: MutableRefObject<PendingSend | null>;
	flashTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
	pendingMessageAction: PendingMessageAction | null;
	setPendingMessageAction: Dispatch<SetStateAction<PendingMessageAction | null>>;
	setExitingMessageIds: Dispatch<SetStateAction<ReadonlySet<string>>>;
	setFlashMessageId: Dispatch<SetStateAction<string | null>>;
	renameDraft: RenameDraft | null;
	setRenameDraft: Dispatch<SetStateAction<RenameDraft | null>>;
	renameValue: string;
	setRenameValue: Dispatch<SetStateAction<string>>;
	deleteConfirmId: string | null;
	setDeleteConfirmId: Dispatch<SetStateAction<string | null>>;
	setPrefill: Dispatch<SetStateAction<{ text: string; nonce: number } | null>>;
	setCommandError: (error: string | null) => void;
	markSessionLoaded: (id: string, freshDraft?: boolean) => void;
	refreshNow: () => Promise<void>;
	reloadActiveHistory: () => Promise<void>;
	applyLocalMessages: (sessionId: string, updater: (messages: UIMessage[]) => UIMessage[]) => void;
}

/**
 * 会话、runtime 与消息操作（供 Header 溢出菜单 / 侧栏菜单 / 时间线 hover）。
 */
export function useWebMessageActions(options: UseWebMessageActionsOptions) {
	const {
		state,
		setState,
		activeSessionId,
		setActiveSessionId,
		activeSessionIdRef,
		activeSession,
		activeTarget,
		messages,
		messagesBySessionRef,
		historyMetaRef,
		loadedSessionsRef,
		refreshingSessionsRef,
		acpActivationAttemptedRef,
		pendingSendRef,
		flashTimerRef,
		pendingMessageAction,
		setPendingMessageAction,
		setExitingMessageIds,
		setFlashMessageId,
		renameDraft,
		setRenameDraft,
		renameValue,
		setRenameValue,
		deleteConfirmId,
		setDeleteConfirmId,
		setPrefill,
		setCommandError,
		markSessionLoaded,
		refreshNow,
		reloadActiveHistory,
		applyLocalMessages,
	} = options;

	const runSessionAction = async (action: WebSessionRowAction, sessionId: string) => {
		setCommandError(null);
		try {
			if (action === "rename") {
				const session = state.sessions.find((item) => item.id === sessionId);
				setRenameDraft({ sessionId, title: session?.title ?? "" });
				setRenameValue(session?.title ?? "");
				return;
			}
			if (action === "duplicate") {
				const newId = await copySession(sessionId);
				if (newId) markSessionLoaded(newId);
				await refreshNow();
				return;
			}
			if (action === "export") {
				await downloadSessionHtml(sessionId);
				return;
			}
			setDeleteConfirmId(sessionId);
		} catch (error) {
			setCommandError(error instanceof Error ? error.message : String(error));
		}
	};

	const confirmRename = async () => {
		if (!renameDraft) return;
		const title = renameValue.trim();
		if (!title) return;
		try {
			await renameSession(renameDraft.sessionId, title);
			setState((current) => ({ ...current, sessions: current.sessions.map((session) => (session.id === renameDraft.sessionId ? { ...session, title } : session)) }));
			setRenameDraft(null);
		} catch (error) {
			setCommandError(error instanceof Error ? error.message : String(error));
		}
	};

	const forgetSession = (sessionId: string) => {
		refreshingSessionsRef.current.delete(sessionId);
		acpActivationAttemptedRef.current.delete(sessionId);
		delete messagesBySessionRef.current[sessionId];
		delete historyMetaRef.current[sessionId];
		loadedSessionsRef.current.delete(sessionId);
		if (activeSessionIdRef.current === sessionId) {
			activeSessionIdRef.current = "";
			setActiveSessionId("");
		}
	};

	const confirmDeleteSession = async () => {
		const sessionId = deleteConfirmId;
		if (!sessionId) return;
		setDeleteConfirmId(null);
		setCommandError(null);
		try {
			await deleteSession(sessionId);
			forgetSession(sessionId);
			await refreshNow();
		} catch (error) {
			setCommandError(error instanceof Error ? error.message : String(error));
		}
	};

	const runRuntimeAction = async (action: "restart" | "compact" | "clone") => {
		if (!activeTarget) return;
		setCommandError(null);
		try {
			if (action === "restart") {
				await restartRuntime(activeTarget.sessionId, activeTarget);
			} else if (action === "compact") {
				await compactRuntime(activeTarget.sessionId, activeTarget);
			} else {
				const cloned = await cloneRuntime(activeTarget.sessionId, activeTarget);
				const newId = typeof cloned.targetSessionId === "string" ? cloned.targetSessionId : "";
				if (newId) markSessionLoaded(newId);
				await refreshNow();
				if (newId) setActiveSessionId(newId);
				return;
			}
			await refreshNow();
			await reloadActiveHistory();
		} catch (error) {
			setCommandError(error instanceof Error ? error.message : String(error));
		}
	};

	const handleCopyMarkdown = async () => {
		if (!activeSessionId) return;
		const markdown = sessionUiMessagesToMarkdown(messagesBySessionRef.current[activeSessionId] ?? []);
		try {
			await navigator.clipboard.writeText(markdown || "");
		} catch {
			setCommandError(t("web.copyFailed"));
		}
	};

	/** fork 化重试（与桌面 runForkMutation 同构）：fork 到该消息 entry → 子会话以原文（重发）
	 * 或新文本（编辑）重发；旧会话打 supersededBy 从列表隐藏（文件保留，与桌面语义一致）。
	 * 策略（锚点解析/尾部判定/重投文本）在 webForkMutation.ts 纯函数层，此处只做接线与状态反馈。
	 * 失败时旧会话无恙（fork 前任何一步失败直接回滚 UI）；发送投递交给 pendingSendRef 机制
	 * （切到子会话空闲后自动 sendMessage，复用首页直发链路）。 */
	const runForkMutation = async (kind: "edit" | "resend", message: UIMessage, newText?: string) => {
		const sessionId = activeSessionIdRef.current;
		if (!sessionId || pendingMessageAction) return;
		setCommandError(null);
		setPendingMessageAction({ kind, id: message.id });
		try {
			// 冷会话：fork 是 runtime 命令，先激活（与桌面 activateRuntime 同源）；
			// 激活可能耗时数秒（pi 进程握手），期间气泡操作行显示进行中状态。
			let target = activeTarget;
			if (!target) target = await activateRuntime(sessionId);
			const entryId = await resolveWebForkEntryId(message, target, (t) => getForkMessages(sessionId, t));
			if (activeSessionIdRef.current !== sessionId) return;
			if (!entryId || !stillCurrent(sessionId, message)) {
				setCommandError(t("web.forkMissingEntryId"));
				return;
			}
			const result = await forkRuntimeSession(sessionId, target, entryId, {
				mutationFork: true,
				// 锚点不是最后一条用户消息 → 旧会话还有独属后续轮次，分支模式不隐藏（带 (fork) 后缀并存）
				branchMode: !isLastUserMessageIn(messagesBySessionRef.current[sessionId] ?? [], message.id),
			});
			if (result.cancelled) {
				setCommandError(t("web.forkCancelled"));
				return;
			}
			const newId = typeof result.targetSessionId === "string" ? result.targetSessionId : "";
			if (!newId) {
				setCommandError(t("web.forkMissingEntryId"));
				return;
			}
			const promptText = forkPromptText(kind, result, message, newText);
			const images = uiMessageImages(message);
			// 先切到子会话再排队投递：pendingSendRef 消费 effect 在会话就绪且空闲后自动 sendMessage
			markSessionLoaded(newId);
			await refreshNow();
			setActiveSessionId(newId);
			pendingSendRef.current = { sessionId: newId, text: promptText, images: images.length > 0 ? images : undefined };
		} catch (error) {
			// fork 前/中失败：旧会话无恙，刷新回服务端真相 + toast
			await reloadActiveHistory();
			setCommandError(error instanceof Error ? error.message : String(error));
		} finally {
			setPendingMessageAction(null);
		}
	};

	/** 查找消息（优先活跃 useChat 列表，回退历史缓存）——操作回调只带显示 ID，歧义时禁止猜测。 */
	const findActiveMessage = (messageId: string): UIMessage | undefined => {
		const cached = messagesBySessionRef.current[activeSessionIdRef.current] ?? [];
		const source = messages.some((item) => item.id === messageId) ? messages : cached;
		return uniqueMessage(source, messageId);
	};
	const stillCurrent = (sessionId: string, expected: UIMessage) => {
		if (activeSessionIdRef.current !== sessionId) return false;
		const current = uniqueMessage(messagesBySessionRef.current[sessionId] ?? [], expected.id);
		return !!current && webKey(current) === webKey(expected);
	};

	const handleEditMessage = async (messageId: string, newText: string) => {
		if (pendingMessageAction) return;
		const message = findActiveMessage(messageId);
		if (!message || !stillCurrent(activeSessionId, message)) return;
		// pi 会话：fork 化（与桌面同语义，冷会话也可用——自动激活）；
		// DSH：保留原地编辑命令（runtime 必须存活）。
		if (activeSession?.backend !== "dsh") {
			await runForkMutation("edit", message, newText);
			return;
		}
		if (!activeTarget) return;
		setCommandError(null);
		setPendingMessageAction({ kind: "edit", id: messageId });
		// 乐观替换文本 + 确认色环：不等服务端回包（runtime 编辑要走 pi 重载，耗时数秒，干等旧文本就是本入口要修的问题）。
		applyLocalMessages(activeTarget.sessionId, (messages) => replaceMessageTextOptimistic(messages, messageId, newText));
		setFlashMessageId(messageId);
		if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
		flashTimerRef.current = setTimeout(() => setFlashMessageId(null), 1200);
		try {
			await editRuntimeMessage(activeTarget.sessionId, activeTarget, messageId, newText);
			// 服务端终态与乐观一致，静默对齐（顺带刷新 entryId 锚点），无视觉跳动。
			await reloadActiveHistory();
		} catch (error) {
			// 失败回滚到服务端真相
			await reloadActiveHistory();
			setCommandError(error instanceof Error ? error.message : String(error));
		} finally {
			setPendingMessageAction(null);
		}
	};

	const handleDeleteMessage = async (messageId: string) => {
		if (!activeTarget || pendingMessageAction) return;
		const expected = findActiveMessage(messageId);
		if (!expected) return;
		setCommandError(null);
		setPendingMessageAction({ kind: "delete", id: messageId });
		// 先播放退场动画，播完才从本地列表摘除（与服务端墓碑语义一致：只摘目标一条，回复保留）。
		setExitingMessageIds(new Set([messageId]));
		await new Promise((resolve) => setTimeout(resolve, 190));
		if (!stillCurrent(activeTarget.sessionId, expected)) {
			setExitingMessageIds(new Set());
			setPendingMessageAction(null);
			return;
		}
		applyLocalMessages(activeTarget.sessionId, (messages) => removeMessageOptimistic(messages, messageId));
		setExitingMessageIds(new Set());
		try {
			await deleteRuntimeMessage(activeTarget.sessionId, activeTarget, messageId);
			await reloadActiveHistory();
		} catch (error) {
			// 失败回滚到服务端真相
			await reloadActiveHistory();
			setCommandError(error instanceof Error ? error.message : String(error));
		} finally {
			setPendingMessageAction(null);
		}
	};

	const handleResendMessage = async (messageId: string) => {
		if (pendingMessageAction) return;
		const message = findActiveMessage(messageId);
		if (!message || !stillCurrent(activeSessionId, message)) return;
		// pi 会话：fork 化重发（与桌面同语义；旧会话隐藏、子会话自动重投，冷会话也可用）；
		// DSH：保留 prepare-resend 填回 composer（DSH 无 fork 化命令）。
		if (activeSession?.backend !== "dsh") {
			await runForkMutation("resend", message);
			return;
		}
		if (!activeTarget) return;
		setCommandError(null);
		try {
			const prepared = await prepareResend(activeTarget.sessionId, activeTarget, messageId);
			setPrefill({ text: prepared.text ?? "", nonce: Date.now() });
		} catch (error) {
			setCommandError(error instanceof Error ? error.message : String(error));
		}
	};

	const handlePermissionChange = async (preset: string) => {
		if (!activeTarget || !activeSessionId) return;
		setCommandError(null);
		try {
			await setRuntimePermission(activeTarget, preset);
			// 先乐观更新本地记录，事件流确认后由轮询收敛
			setState((current) => ({ ...current, sessions: current.sessions.map((session) => (session.id === activeSessionId ? { ...session, permissionPreset: preset } : session)) }));
		} catch (error) {
			setCommandError(error instanceof Error ? error.message : String(error));
		}
	};

	// Pi 会话安全等级：服务端写 SecurityStore（策略快照），返回最新配置；
	// 不乐观改本地状态——校验/写盘失败必须让菜单停在真实等级。
	const handleSecurityLevelChange = async (levelId: string | null) => {
		if (!activeSessionId) return;
		setCommandError(null);
		try {
			const security = await setSessionSecurityLevel(activeSessionId, levelId);
			setState((current) => ({ ...current, security }));
		} catch (error) {
			setCommandError(error instanceof Error ? error.message : String(error));
		}
	};

	return {
		runSessionAction,
		confirmRename,
		forgetSession,
		confirmDeleteSession,
		runRuntimeAction,
		handleCopyMarkdown,
		handleEditMessage,
		handleDeleteMessage,
		handleResendMessage,
		handlePermissionChange,
		handleSecurityLevelChange,
	};
}
