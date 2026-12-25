import { useSetAtom, useStore } from "jotai";
import { useRef } from "react";
import type { ChatMessage, ComposerAgentMode, ImageContent, SendSessionPromptInput, SendSessionPromptResult, SessionRuntimeTarget } from "../../../shared/types";
import { classifyComposerSlashCommand } from "../utils/composerSlashCommand";
import {
	activeBrowserAnnotationsAtom,
	bindSessionRuntimeAtom,
	bumpNewTurnCollapseTickAtom,
	cacheSessionMessagesAtom,
	consumeActiveBrowserAnnotations,
	currentSessionIdAtom,
	getUsableBrowserAnnotations,
	restoreActiveBrowserAnnotations,
	type ActiveBrowserAnnotationsSnapshot,
	sessionAttachmentsByIdAtom,
	sessionMessagesCacheAtom,
	sessionComposerModeByIdAtom,
	sessionDraftByIdAtom,
	sessionQuotesByIdAtom,
	sessionRecordsAtom,
	sessionRuntimeByIdAtom,
	sessionSendStateByIdAtom,
	setSessionAttachmentsAtom,
	setSessionDraftAtom,
	setSessionQuotesAtom,
	type SessionQuoteMap,
	setSessionSendStateAtom,
	sideChatPendingContextByIdAtom,
	upsertSessionAtom,
	dshRuntimeStatusAtom,
	openSettingsAtom,
	removePendingUserMessages,
} from "../atoms";
import { applyDshGoalSendTransform, buildComposerPromptSubmission, deriveComposerAgentMode, expandPromptTemplates } from "../composerBehavior";
import { describeBrowserAnnotationTarget } from "../../../shared/browserAnnotation";
import { planBrowserAnnotationSubmission } from "../utils/browserAnnotationDraft";
import { expandQuoteTokens, stripQuoteTokens } from "../components/session/composer/quoteChip";
import { t, translateI18nDescriptor } from "../i18n";
import { DSH_INSTALL_SETTINGS_TARGET, maybeHintMissingDshRunnerNode, showDshRuntimeBlockHint } from "../utils/dshRuntimeHint";
import { toSessionRuntimeTarget } from "../utils/sessionCommands";
import { sessionReloadingByIdAtom } from "../atoms/session-commands-atoms";
import { logFromRenderer } from "../utils/rendererLog";
import { shouldMarkRuntimeRunningAfterSend } from "../utils/sessionActivityClock";
import { composeSideChatPendingContext } from "../utils/sideChatPrompt";
import { dshSendBlockReason } from "../../../shared/types/dshRuntime";
import { classifySessionPromptResult, createSessionSendLock, isInterruptedTurn } from "./session/composerSendGuards";
import { PromptCancelledError } from "../utils/promptErrors";

export { classifySessionPromptResult, createSessionSendLock };

export type EnqueuePromptSnapshot = {
	displayText: string;
	message: string;
	images?: ImageContent[];
	agentMode: string;
	/** 排队投递策略，决定在 agent busy/idle 哪个阶段排空。 */
	behavior?: "steer" | "followUp";
	/** 排到队首（跨停止边界用户刚发的那条）：它成为下一个回合的首条，并解除「停止后暂停」。 */
	atFront?: boolean;
};

type PromptTemplate = {
	name: string;
	path: string;
	description: string;
	content: string;
	argumentHint?: string;
};

type SessionPromptApi = (input: SendSessionPromptInput) => Promise<SendSessionPromptResult>;

export type UseSessionSendOptions = {
	/** Stable public identity for every draft, request, queue entry, and runtime binding. */
	sessionId: string;
	sendPrompt: SessionPromptApi;
	/** Promotes a renderer-only pre-send surface to a persistent Session. */
	ensureSessionId?: (sessionId: string) => Promise<string>;
	/**
	 * 模板清单的**读取函数**而不是快照：模板表在 runtime 刚绑定/首次加载完成前可能是空的，
	 * 发送时按最新清单展开，避免「打开会话立刻发 /模板名 → 退回给 pi 展开 → 模板名丢失」。
	 */
	getTemplates: () => PromptTemplate[];
	/**
	 * 发送前补齐模板表（`/名称` 命中未知模板时补拉）。
	 *
	 * 队列也在入队前补齐，避免刚打开会话时将未展开的 `/模板名` 原样排队。
	 * 入队与直发随后共用 prepareMessage 和模板展开管线。
	 */
	ensureTemplates?: (message: string) => Promise<void>;
	/**
	 * 后端已接管的命令名（pi 扩展命令 / 技能、DSH host 命令）：这些 `/名称` 不能本地展开。
	 *
	 * 为什么必须传：展开成 `<prompt_template>` 后消息不再以 `/` 开头，pi 的扩展命令与
	 * DSH 的 slash 桥（`hostEntry.ts` 的 agent/pre-step 钩子）都不会再触发——
	 * 命令被静默降级成普通提示词文字。来源见 `collectReservedCommandNames`。
	 */
	getReservedCommandNames?: () => ReadonlySet<string>;
	prepareMessage?: (message: string) => Promise<string>;
	onDraftMutation?: (sessionId: string) => void;
	compact: (target: SessionRuntimeTarget, prompt?: string) => Promise<void>;
	/** `/new`：桌面拦截后新建 Agent 会话（不发给 pi）。 */
	createNewSession?: () => Promise<void>;
	/** `/login [providerId]`：桌面拦截后打开登录供应商弹框（pi 的登录只在它的 CLI 层，走认证例外通道）。 */
	openProviderLogin?: (providerId?: string) => void;
	/** `/reload`：桌面拦截后热重载 pi 资源（不写用户气泡、不占发送锁）。 */
	reloadResources?: (target: SessionRuntimeTarget) => Promise<void>;
	resetComposerUi?: () => void;
	recordPromptHistory?: (sessionId: string, message: string) => void;
	refreshProject?: (projectId: string) => void;
	showError?: (message: string, duration?: number) => void;
	showUnknown?: (message?: string) => void;
	/** ACP 首启失败回收（可选）：会话激活从未成功（仍 draft 且被 agent 拒收）时由外层
	 *  删除会话并回收草稿到引导页；返回 true 表示已清理，发送链路立即结算。 */
	pruneFailedAcpDraft?: (sessionId: string) => Promise<boolean> | boolean;
	/** Called when streamingBehavior is "steer" before sending. Returns true if enqueued. */
	enqueue?: (sessionId: string, snapshot: EnqueuePromptSnapshot) => boolean;
};

export function mergeRejectedComposerDraft(rejectedDraft: string, currentDraft: string): string {
	return [rejectedDraft, currentDraft].filter((text) => text.trim()).join("\n\n");
}

export function mergeRejectedComposerImages(rejectedImages: ImageContent[] | undefined, currentImages: ImageContent[]): ImageContent[] {
	return rejectedImages?.length ? [...rejectedImages, ...currentImages] : currentImages;
}

export function hasComposerSubmission(message: string, images: ImageContent[] | undefined): boolean {
	return Boolean(message.trim() || images?.length);
}

export function useSessionSend(options: UseSessionSendOptions) {
	const store = useStore();
	const setDraft = useSetAtom(setSessionDraftAtom);
	const setAttachments = useSetAtom(setSessionAttachmentsAtom);
	const setQuotes = useSetAtom(setSessionQuotesAtom);
	const setCacheMessages = useSetAtom(cacheSessionMessagesAtom);
	const setSendState = useSetAtom(setSessionSendStateAtom);
	const bindRuntime = useSetAtom(bindSessionRuntimeAtom);
	const upsertSession = useSetAtom(upsertSessionAtom);
	const activeSendRequestIdsRef = useRef<Map<string, string>>(new Map());

	/** 返回停止动作开始时所拥有的发送 token，供异步 abort 回包做归属校验。 */
	const getActiveSendRequestId = (targetSessionId: string) => activeSendRequestIdsRef.current.get(targetSessionId) ?? store.get(sessionSendStateByIdAtom)[targetSessionId]?.requestId;

	/**
	 * 外部中断（停止会话 / 重启 runtime）后复位本地发送状态。
	 *
	 * 调用方必须传入开始停止时捕获的 requestId。abort 回包可能晚于旧发送的 finally，
	 * 也可能晚于下一次发送；只有 token 仍属于同一条发送时，才能释放锁和清空状态。
	 */
	const resetActiveSend = (targetSessionId: string, expectedRequestId?: string) => {
		if (!expectedRequestId) return;
		const currentState = store.get(sessionSendStateByIdAtom)[targetSessionId];
		const activeRequestId = activeSendRequestIdsRef.current.get(targetSessionId);
		// 组件重挂载后 ref 可能没有旧锁，但 atom 仍保留 requestId；此时以 atom 作为
		// 归属来源。只要两处都存在，就必须同时指向同一条发送。
		if (currentState?.requestId !== expectedRequestId || (activeRequestId && activeRequestId !== expectedRequestId)) return;
		activeSendRequestIdsRef.current.delete(targetSessionId);
		setSendState({ sessionId: targetSessionId, state: { status: "idle" } });
	};

	// 本地发送只改消息内容，不替换宿主维护的分页窗口。
	function updateLocalMessages(sessionId: string, update: (previous: ChatMessage[]) => ChatMessage[]) {
		const entry = store.get(sessionMessagesCacheAtom)?.[sessionId];
		const previous = entry?.messages ?? [];
		const messages = update(previous);
		if (messages === previous) return;
		setCacheMessages({ sessionId, messages, source: "runtime", windowStart: entry?.windowStart, windowStartFilePos: entry?.windowStartFilePos, cardCount: entry?.cardCount, history: entry?.history });
	}

	function clearSnapshot(targetSessionId: string, onConsume?: () => void) {
		options.onDraftMutation?.(targetSessionId);
		setDraft({ sessionId: targetSessionId, value: "" });
		setAttachments({ sessionId: targetSessionId, value: [] });
		setQuotes({ sessionId: targetSessionId, value: {} });
		onConsume?.();
	}
	function restoreRejectedSnapshot(targetSessionId: string, message: string, imageSnapshot?: ImageContent[], quoteSnapshot?: SessionQuoteMap, onRestore?: () => void) {
		options.onDraftMutation?.(targetSessionId);
		setDraft({ sessionId: targetSessionId, value: (current) => [message, current].filter((text) => text.trim()).join("\n\n") });
		if (imageSnapshot) setAttachments({ sessionId: targetSessionId, value: (current) => [...imageSnapshot, ...current] });
		if (quoteSnapshot) setQuotes({ sessionId: targetSessionId, value: (current) => ({ ...quoteSnapshot, ...current }) });
		onRestore?.();
	}

	/**
	 * 投递被拒：撤掉这次请求的乐观用户气泡。
	 *
	 * 气泡只在「宿主确认后」才有资格留在时间线上——拒绝意味着它永远不会被写进会话日志，
	 * 留着会变成幽灵消息（下次读盘/切回又凭空消失）。文字已由 restoreRejectedSnapshot
	 * 回填草稿，用户可直接改完重发。
	 */
	function dropPendingUserMessage(targetSessionId: string, pendingRequestId: string) {
		updateLocalMessages(targetSessionId, (messages) => {
			const remaining = removePendingUserMessages(messages, pendingRequestId);
			return remaining.length === messages.length ? messages : remaining;
		});
	}

	/** 模板正文为空时统一的拦截提示：error 状态 + toast（带模板名，便于定位编辑）。 */
	function rejectEmptyTemplate(targetSessionId: string, templateName: string) {
		const message = t("app.promptTemplateEmptyBody", { name: templateName });
		setSendState({
			sessionId: targetSessionId,
			state: { status: "error", error: message },
		});
		options.showError?.(message, 4500);
	}

	/**
	 * 发送收尾时清空草稿快照。
	 * keepDraft=true（快捷消息直发）时跳过：那条路径消费的是外部文本，
	 * 用户正在写的草稿/附件/引用必须原样保留。
	 */
	function clearComposerSnapshot(targetSessionId: string, keepDraft: boolean, onConsume?: () => void) {
		if (!keepDraft) clearSnapshot(targetSessionId, onConsume);
	}
	function resetComposerEphemeralUi(keepDraft: boolean) {
		if (!keepDraft) options.resetComposerUi?.();
	}
	function restoreRejectedPrompt(targetSessionId: string, keepDraft: boolean, message: string, imageSnapshot?: ImageContent[], quoteSnapshot?: SessionQuoteMap, onRestore?: () => void) {
		if (!keepDraft) restoreRejectedSnapshot(targetSessionId, message, imageSnapshot, quoteSnapshot, onRestore);
	}

	const sendSessionPrompt = async function sendSessionPrompt(streamingBehavior?: "steer" | "followUp", overrideText?: string) {
		const sourceSessionId = options.sessionId;
		// atom 随 bootstrap 提升且跨 Composer 重挂载保留；局部 ref 只守当前实例。
		const existingSend = store.get(sessionSendStateByIdAtom)[sourceSessionId];
		// 忙碌排队必须在发送锁之前判定：ACP 的 sessions.sendPrompt 是「整回合 IPC」
		// （等 session/prompt 返回才 resolve，见下方 ACP 注释），回合期间 activeSendRequestIdsRef
		// 与 sendState=sending 恒为真。若让锁先返回，回合中第二次发送会被静默丢弃——既不排队
		// 也无任何提示，用户只能等回合结束再重发。锁只约束「空闲直发」。
		const queueingWhileBusy = Boolean(options.enqueue && (streamingBehavior === "steer" || streamingBehavior === "followUp"));
		const activeSendRequestId = activeSendRequestIdsRef.current.get(sourceSessionId);
		if (!queueingWhileBusy && (activeSendRequestId || existingSend?.status === "activating" || existingSend?.status === "sending")) return;
		const ownsSendLock = !queueingWhileBusy;
		const requestId = crypto.randomUUID();
		const releaseSendLock = () => {
			if (ownsSendLock && activeSendRequestIdsRef.current.get(sourceSessionId) === requestId) activeSendRequestIdsRef.current.delete(sourceSessionId);
		};
		// 热重载会拆掉扩展运行时；期间禁止并发发送（含再次 /reload），避免把 handler 拆掉或让命令排队。
		if (store.get(sessionReloadingByIdAtom)[sourceSessionId]) {
			options.showError?.(t("sessionCommand.reloadResourcesBusy"), 3000);
			return;
		}

		// overrideText 有值 = 快捷消息直发：正文来自弹框条目而非当前草稿。
		// 这里固定三条约束（下面所有分支都靠 keepDraft 收口）：草稿/附件不参与本次发送、
		// 发送后不清空草稿、被拒时不回填草稿——用户可能正写到一半，直发一条「继续」
		// 把他的草稿清掉或把他贴的图一起发出去都不可接受。
		const keepDraft = overrideText !== undefined;
		const rawDraft = overrideText ?? store.get(sessionDraftByIdAtom)[sourceSessionId] ?? "";
		const attachmentSnapshot = keepDraft ? [] : (store.get(sessionAttachmentsByIdAtom)[sourceSessionId] ?? []);
		const originalImages = attachmentSnapshot.length ? [...attachmentSnapshot] : undefined;
		const activeBrowserSession = store.get(currentSessionIdAtom);
		const pendingAnns = !keepDraft && (!activeBrowserSession || activeBrowserSession === sourceSessionId) ? getUsableBrowserAnnotations(store.get(activeBrowserAnnotationsAtom).items) : [];
		if (!hasComposerSubmission(rawDraft, originalImages) && pendingAnns.length === 0) return;
		const quoteMap = store.get(sessionQuotesByIdAtom)[sourceSessionId];
		const baseMessage = expandQuoteTokens(rawDraft, (id) => quoteMap?.[id]) ?? rawDraft;
		if (!stripQuoteTokens(rawDraft).trim() && !originalImages && pendingAnns.length === 0) {
			options.showError?.(t("app.quoteNeedsQuestion"), 4000);
			return;
		}

		// DSH 会话在 runtime 不可用（未安装/损坏）时拦截发送：DSH host fork 依赖
		// @deepseek-ai/dsh-base 产物，runtime 缺失时主进程只会抛模块解析的裸报错。
		// 发送前给「去安装」提示（含直达入口），避免乐观气泡 + 失败回滚的体验；
		// checking 不算拦截——状态未定时不误拦正常发送。
		const recordAtEntry = store.get(sessionRecordsAtom)[sourceSessionId];
		const runtimeAtEntry = store.get(sessionRuntimeByIdAtom)[sourceSessionId];
		if (recordAtEntry?.backend === "dsh" || runtimeAtEntry?.backend === "dsh") {
			const dshStatusAtEntry = store.get(dshRuntimeStatusAtom);
			if (dshSendBlockReason(dshStatusAtEntry.state)) {
				const blockMessage =
					dshStatusAtEntry.state === "broken"
						? t("dsh.runtime.sendBroken", { reason: dshStatusAtEntry.reason ?? "" })
						: dshStatusAtEntry.state === "outdated"
							? t("dsh.runtime.sendOutdated", {
									installed: dshStatusAtEntry.runtimeVersion ?? "",
									declared: dshStatusAtEntry.declaredRuntimeVersion ?? "",
								})
							: t("dsh.runtime.sendNotInstalled");
				setSendState({
					sessionId: sourceSessionId,
					state: { status: "error", error: blockMessage },
				});
				showDshRuntimeBlockHint(() => store.set(openSettingsAtom, DSH_INSTALL_SETTINGS_TARGET), dshStatusAtEntry.state, dshStatusAtEntry.reason, {
					installed: dshStatusAtEntry.runtimeVersion,
					declared: dshStatusAtEntry.declaredRuntimeVersion,
				});
				return;
			}
			maybeHintMissingDshRunnerNode(() => store.set(openSettingsAtom, { tab: "dev", section: "dsh-runner-node" }));
		}

		const resolveSendMode = (targetSessionId: string): ComposerAgentMode => {
			const record = store.get(sessionRecordsAtom)[targetSessionId];
			const liveRuntime = store.get(sessionRuntimeByIdAtom)[targetSessionId];
			return deriveComposerAgentMode({
				// 真实 backend 透传（不能折叠成 pi/dsh 二选一）：deriveComposerAgentMode 对
				// acp 有「恒普通模式」守卫，折叠会把残留的 pi 会话 plan/goal 选择带进发送。
				backend: record?.backend ?? liveRuntime?.backend,
				localMode: store.get(sessionComposerModeByIdAtom)[targetSessionId],
				planModeActive: liveRuntime?.state?.planModeActive === true,
				goalPhase: liveRuntime?.state?.goal?.phase,
			});
		};

		// 队列路径不拥有空闲发送锁；只有直发请求注册自己的 requestId，迟到 finally 才能
		// 只释放自己那一代，不能删除随后开始的发送。
		if (ownsSendLock) activeSendRequestIdsRef.current.set(sourceSessionId, requestId);
		const slashCommand = classifyComposerSlashCommand(baseMessage.trim());
		const isChromeSlash = slashCommand.kind === "login" || slashCommand.kind === "hotkeys" || slashCommand.kind === "reload" || slashCommand.kind === "new" || slashCommand.kind === "compact";
		const annPlan = !isChromeSlash && pendingAnns.length > 0 ? planBrowserAnnotationSubmission({ annotations: pendingAnns, message: baseMessage, existingImages: originalImages ?? [], labelFor: (a) => t("browser.annotation.chipLabel", { target: describeBrowserAnnotationTarget(a.target) }) }) : null;
		const message = annPlan ? annPlan.message : baseMessage;
		const imageSnapshot = annPlan?.imagesToAdd.length ? [...(originalImages ?? []), ...annPlan.imagesToAdd] : originalImages;
		if (annPlan && annPlan.skippedImages > 0) options.showError?.(t("browser.annotation.addedSkippedImages", { count: annPlan.skippedImages }), 5000);
		let consumedAnns: ActiveBrowserAnnotationsSnapshot | null = null;
		const consumeAnns = () => {
			if (annPlan) consumedAnns = consumeActiveBrowserAnnotations(store);
		};
		const restoreAnns = () => {
			if (consumedAnns) {
				restoreActiveBrowserAnnotations(store, consumedAnns);
				consumedAnns = null;
			}
		};
		if (slashCommand.kind === "login") {
			// `/login` 同样不是发给模型的消息：不写乐观用户气泡、不 ensureSessionId，
			// 也不占 sending 锁（弹框里的登录与后续发送互不干扰）。
			clearComposerSnapshot(sourceSessionId, keepDraft);
			resetComposerEphemeralUi(keepDraft);
			releaseSendLock();
			options.openProviderLogin?.(slashCommand.providerId);
			return;
		}
		if (slashCommand.kind === "hotkeys") {
			// `/hotkeys` 跳设置里的快捷键页：pi 的 builtin 斜杠命令在 RPC 模式下不执行，
			// 发下去只会得到「命令被模型回答了」。同样不写乐观气泡、不占 sending 锁。
			clearComposerSnapshot(sourceSessionId, keepDraft);
			resetComposerEphemeralUi(keepDraft);
			releaseSendLock();
			store.set(openSettingsAtom, { tab: "shortcuts" });
			return;
		}
		if (slashCommand.kind === "reload") {
			// `/reload` 由桌面转成专用 IPC：主进程用内部扩展命令热重载 pi 资源，
			// 不写乐观用户气泡、不进模型消息流。
			clearComposerSnapshot(sourceSessionId, keepDraft);
			resetComposerEphemeralUi(keepDraft);
			releaseSendLock();
			const target = toSessionRuntimeTarget(sourceSessionId, runtimeAtEntry);
			if (!target) {
				options.showError?.(t("sessionCommand.runtimeUnavailable"), 4000);
				return;
			}
			if (!options.reloadResources) {
				options.showError?.(t("sessionCommand.reloadResourcesUnsupported"), 4000);
				return;
			}
			try {
				await options.reloadResources(target);
			} catch (error) {
				options.showError?.(error instanceof Error ? error.message : String(error), 5000);
			}
			return;
		}
		const isNewCommand = slashCommand.kind === "new";
		const isCompactCommand = slashCommand.kind === "compact";
		if (isNewCommand) {
			// 不写乐观用户气泡、不 ensureSessionId：/new 是桌面 chrome，不是发给模型的消息。
			clearComposerSnapshot(sourceSessionId, keepDraft);
			resetComposerEphemeralUi(keepDraft);
			try {
				await options.createNewSession?.();
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error);
				setSendState({
					sessionId: sourceSessionId,
					state: { status: "error", error: errorMessage },
				});
				options.showError?.(errorMessage, 4000);
			} finally {
				releaseSendLock();
			}
			return;
		}
		const usesLocalQueue = queueingWhileBusy;
		let snapshotConsumed = false;
		// 在任何异步准备之前消费本次快照；后续入队或队列满转直发不能再次清空新输入。
		const consumeSnapshot = (targetSessionId: string) => {
			if (snapshotConsumed) return;
			clearComposerSnapshot(targetSessionId, keepDraft, consumeAnns);
			resetComposerEphemeralUi(keepDraft);
			snapshotConsumed = true;
		};

		// 首次发送的运行时启动可能包含 spawn/get_state/会话绑定；先发布用户可见状态，
		// 让输入反馈与后台准备解耦，避免用户把冷启动时间误判成点击无效。
		// 队列和 /compact 保留原路径，因为它们分别需要排队快照或运行时命令语义。
		const publishOptimisticSubmission = (targetSessionId: string, agentId?: string) => {
			setSendState({
				sessionId: targetSessionId,
				state: { status: agentId ? "sending" : "activating", requestId },
			});
			consumeSnapshot(targetSessionId);
			updateLocalMessages(targetSessionId, (previous) => [
				...previous,
				{
					id: requestId,
					agentId: agentId ?? "",
					role: "user" as const,
					text: message,
					timestamp: Date.now(),
					images: imageSnapshot,
					// 待宿主确认：DSH 模型解析失败时用户消息从未写入会话日志，
					// 快照里没有它——带标记才能在快照合并时接回（见 pendingUserMessage）。
					meta: { pendingUserMessage: true, requestId },
				},
			]);
		};

		const publishBeforeActivation = !usesLocalQueue && !isCompactCommand;
		if (publishBeforeActivation) publishOptimisticSubmission(sourceSessionId);
		else if (usesLocalQueue && !isCompactCommand) consumeSnapshot(sourceSessionId);

		let sessionId = sourceSessionId;
		let trackedRecord = recordAtEntry;
		let submissionPublished = publishBeforeActivation;
		// 身份由来源会话与 requestId 决定，不由焦点或组件挂载决定：切栏仍可后台完成，
		// 删除/新请求接管后则禁止恢复草稿、回绑 runtime 或发布迟到状态。
		const isCurrentRequest = () => (!trackedRecord || Boolean(store.get(sessionRecordsAtom)[sessionId])) && (!submissionPublished || store.get(sessionSendStateByIdAtom)[sessionId]?.requestId === requestId);
		const releaseIfRetired = () => {
			if (isCurrentRequest()) return false;
			releaseSendLock();
			return true;
		};
		try {
			sessionId = options.ensureSessionId ? await options.ensureSessionId(sourceSessionId) : sourceSessionId;
		} catch (error) {
			if (releaseIfRetired()) return;
			// 仅恢复已消费的快照；尚未消费的 /compact 不能重复回填。
			if (snapshotConsumed) {
				restoreRejectedPrompt(sourceSessionId, keepDraft, rawDraft, originalImages, quoteMap, restoreAnns);
				dropPendingUserMessage(sourceSessionId, requestId);
			}
			const errorMessage = error instanceof Error ? error.message : String(error);
			setSendState({
				sessionId: sourceSessionId,
				state: { status: "error", error: errorMessage },
			});
			options.showError?.(errorMessage, 4000);
			releaseSendLock();
			return;
		}

		trackedRecord = store.get(sessionRecordsAtom)[sessionId] ?? trackedRecord;
		if (releaseIfRetired()) return;
		const runtime = store.get(sessionRuntimeByIdAtom)[sessionId];
		const runtimeTarget = runtime?.agentId
			? {
					sessionId,
					agentId: runtime.agentId,
					runtimeGeneration: runtime.runtimeGeneration,
				}
			: undefined;
		const runtimeAgentId = runtimeTarget?.agentId;
		if (publishBeforeActivation && runtimeAgentId) {
			setSendState({
				sessionId,
				state: { status: "sending", requestId },
			});
			updateLocalMessages(sessionId, (messages) => messages.map((item) => (item.id === requestId ? { ...item, agentId: runtimeAgentId } : item)));
		}
		if (isCompactCommand) {
			if (!runtimeAgentId) {
				// No Agent yet — let normal send path start Agent first;
				// pi will handle /compact command once active.
			} else {
				// 提示词由分类器统一剥离（`/compact` 后的内容按 pi 语义是自定义提示词）。
				const compactPrompt = slashCommand.kind === "compact" ? slashCommand.prompt : "";
				clearComposerSnapshot(sessionId, keepDraft);
				resetComposerEphemeralUi(keepDraft);
				try {
					await options.compact(runtimeTarget, compactPrompt || undefined);
				} finally {
					// /compact 是 chrome 命令，不能占用 sending 锁；否则后续消息被静默丢掉。
					releaseSendLock();
				}
				return;
			}
		}

		consumeSnapshot(sessionId);
		let expandedMessage = message;
		let description: string | undefined;
		try {
			// 入队与直发共用准备管线，会话引用必须在进入队列前展开为自包含正文。
			if (usesLocalQueue) await options.ensureTemplates?.(message).catch(() => undefined);
			const preparedMessage = options.prepareMessage ? await options.prepareMessage(message) : message;
			if (releaseIfRetired()) return;
			const expanded = expandPromptTemplates(preparedMessage, options.getTemplates(), { reservedNames: options.getReservedCommandNames?.() });
			if (expanded.emptyTemplateName) {
				restoreRejectedPrompt(sessionId, keepDraft, rawDraft, originalImages, quoteMap, restoreAnns);
				dropPendingUserMessage(sessionId, requestId);
				rejectEmptyTemplate(sessionId, expanded.emptyTemplateName);
				releaseSendLock();
				return;
			}
			expandedMessage = expanded.message;
			description = expanded.description;
			if (usesLocalQueue && options.enqueue) {
				const runtimeBeforeQueue = store.get(sessionRuntimeByIdAtom)[sessionId];
				logFromRenderer("debug", "session", "Prompt queued", {
					sessionId,
					behavior: streamingBehavior,
					status: runtimeBeforeQueue?.status,
					turnActive: runtimeBeforeQueue?.state?.isTurnActive,
					backend: store.get(sessionRecordsAtom)[sessionId]?.backend ?? runtimeBeforeQueue?.backend,
				});
				const enqueued = options.enqueue(sessionId, {
					displayText: message,
					message: expandedMessage,
					images: imageSnapshot,
					agentMode: resolveSendMode(sessionId),
					behavior: streamingBehavior,
				});
				if (enqueued) {
					releaseSendLock();
					return;
				}
			}
		} catch (error) {
			if (releaseIfRetired()) return;
			// 准备或入队失败：恢复原始 token/图片，与等待期间新增的内容合并。
			restoreRejectedPrompt(sessionId, keepDraft, rawDraft, originalImages, quoteMap, restoreAnns);
			dropPendingUserMessage(sessionId, requestId);
			const errorMessage = error instanceof Error ? error.message : String(error);
			setSendState({ sessionId, state: { status: "error", requestId, error: errorMessage } });
			options.showError?.(errorMessage, 4000);
			releaseSendLock();
			return;
		}
		// 队列满时回落直发；已消费的快照不能再次清空用户新输入。
		if (!submissionPublished) {
			submissionPublished = true;
			publishOptimisticSubmission(sessionId, runtimeAgentId);
		}
		const record = store.get(sessionRecordsAtom)[sessionId];
		const liveRuntime = store.get(sessionRuntimeByIdAtom)[sessionId];
		const isDshSend = record?.backend === "dsh" || liveRuntime?.backend === "dsh";
		const sendMode: ComposerAgentMode = deriveComposerAgentMode({
			backend: isDshSend ? "dsh" : "pi",
			localMode: store.get(sessionComposerModeByIdAtom)[sessionId],
			planModeActive: liveRuntime?.state?.planModeActive === true,
			goalPhase: liveRuntime?.state?.goal?.phase,
		});
		// DSH 拒绝 agentMessage：首次目标改写成 /goal；已有目标则原文推进。
		const visibleMessage = isDshSend
			? applyDshGoalSendTransform({
					message: expandedMessage,
					mode: sendMode,
					goal: liveRuntime?.state?.goal,
				})
			: expandedMessage;
		const submission = buildComposerPromptSubmission(visibleMessage, isDshSend ? "normal" : sendMode);
		const pendingSideContext = store.get(sideChatPendingContextByIdAtom)[sessionId];
		const restorePendingSideContext = () => {
			if (!pendingSideContext) return;
			store.set(sideChatPendingContextByIdAtom, { ...store.get(sideChatPendingContextByIdAtom), [sessionId]: pendingSideContext });
		};
		if (pendingSideContext) {
			const next = { ...store.get(sideChatPendingContextByIdAtom) };
			delete next[sessionId];
			store.set(sideChatPendingContextByIdAtom, next);
		}
		const finalSubmission = pendingSideContext ? composeSideChatPendingContext({ backend: record?.backend ?? liveRuntime?.backend, message: submission.message, agentMessage: submission.agentMessage, pendingContext: pendingSideContext }) : submission;

		try {
			const result = await options.sendPrompt({
				sessionId,
				requestId,
				message: finalSubmission.message,
				...(imageSnapshot ? { images: imageSnapshot } : {}),
				...(finalSubmission.agentMessage ? { agentMessage: finalSubmission.agentMessage } : {}),
				...(description ? { description } : {}),
				...(streamingBehavior ? { streamingBehavior } : {}),
			});
			if (!isCurrentRequest()) return;
			const currentRuntime = store.get(sessionRuntimeByIdAtom)[sessionId];
			// 新代可来自本次启动；旧代/同代异进程不能回写运行时、路径或历史。
			// 但拒收/未知仍要按本请求结算，不能因换代丢掉草稿或未知投递提示。
			const staleRuntime = result.agentId && currentRuntime && ((result.runtimeGeneration !== undefined && result.runtimeGeneration < currentRuntime.runtimeGeneration) || ((result.runtimeGeneration ?? currentRuntime.runtimeGeneration) === currentRuntime.runtimeGeneration && currentRuntime.agentId !== result.agentId));
			if (staleRuntime && result.accepted) {
				setSendState({ sessionId, state: { status: "idle" } });
				return;
			}
			// 只有已接受的消息才开始新一轮；拒绝/未知投递不能折叠现有时间线。
			if (result.accepted) store.set(bumpNewTurnCollapseTickAtom, sessionId);
			if (result.agentId && !staleRuntime) {
				// ACP 的 sessions.sendPrompt 要等整个回合结束才返回：此刻 manager 已经推过
				// status=idle，再写 running 会把刚结束的回合重新标成运行中。随后预测 ghost
				// 按 isTurnActive=false 出现，用户 Tab 采纳发送时却被判忙碌、排进 followUp
				// 队列（输入框上方凭空多出一条「发送中」）。回合已结算时不要覆盖 status，
				// 让 bindSessionRuntimeAtom 保留 runtime 事件给出的 idle。
				bindRuntime({
					sessionId,
					agentId: result.agentId,
					runtimeGeneration: result.runtimeGeneration,
					status: shouldMarkRuntimeRunningAfterSend({
						accepted: result.accepted,
						backend: currentRuntime?.backend ?? store.get(sessionRecordsAtom)[sessionId]?.backend,
					})
						? "running"
						: undefined,
				});
			}

			const record = store.get(sessionRecordsAtom)[sessionId];
			if (record && result.accepted) {
				// DSH 的 sessionPath 是 host zstd，不能当 pi JSONL 写进 filePath。
				upsertSession({
					...record,
					...(record.backend === "dsh" || !result.sessionPath ? {} : { filePath: result.sessionPath }),
					status: "active",
					updatedAt: Date.now(),
				});
			}

			const outcome = classifySessionPromptResult(result);
			// toast 文案 = 本地化提示 + 具体原因：translateI18nDescriptor 命中通用 key 时
			// 只返回“消息发送失败。”这类概括，debugDetails（RPC 超时/pi 拒绝原文）必须带出，
			// 否则用户无从知道失败根因；同值去重、截断防 toast 过长。
			let deliveryError = "Prompt was not accepted";
			let toastMessage = deliveryError;
			if ("error" in result) {
				deliveryError = translateI18nDescriptor(result, result.error);
				const details = result.debugDetails && result.debugDetails !== deliveryError ? `（${result.debugDetails.length > 140 ? `${result.debugDetails.slice(0, 140)}…` : result.debugDetails}）` : "";
				toastMessage = `${deliveryError}${details}`;
			}
			if (outcome === "accepted") {
				options.recordPromptHistory?.(sessionId, message);
				setSendState({ sessionId, state: { status: "idle" } });
				if (record) options.refreshProject?.(record.projectId);
			} else if (outcome === "deferred") {
				// 宿主判定此刻不可投递（压缩中 / abort 在飞）：它确实没收这条（不会进会话日志），
				// 但用户按的是一次正常发送，不该看到「发送失败」。撤掉乐观气泡后改排本地队列，
				// 等不可投递的原因消失后由队列 drain 自动补发；队列不可用（未注入/已满）时把原文
				// 还给输入框，用户回头自己重发。
				const deferredByAbort = !result.accepted && result.delivery !== "unknown" && result.deferral === "abort-in-progress";
				dropPendingUserMessage(sessionId, requestId);
				const queued = options.enqueue?.(sessionId, {
					displayText: message,
					message: expandedMessage,
					images: imageSnapshot,
					agentMode: sendMode,
					behavior: "followUp",
					// abort 在飞时被退回的那条：它是用户停止后的新发，排到队首（旧队列）并由它重开回合。
					atFront: deferredByAbort,
				});
				setSendState({ sessionId, state: { status: "idle" } });
				if (queued) {
					options.showError?.(t(deferredByAbort ? "app.promptQueuedForAbort" : "app.promptQueuedForCompaction"), 4000);
					return;
				}
				restorePendingSideContext();
				restoreRejectedPrompt(sessionId, keepDraft, rawDraft, originalImages, quoteMap, restoreAnns);
				options.showError?.(deferredByAbort ? deliveryError : t("app.compactInProgress"), 4000);
			} else if (outcome === "unknown") {
				const turnInterrupted = isInterruptedTurn(result);
				setSendState({
					sessionId,
					state: {
						status: "unknown",
						requestId,
						error: deliveryError,
						turnInterrupted,
						unknownSnapshot: {
							message,
							...(imageSnapshot ? { images: imageSnapshot } : {}),
						},
					},
				});
				options.showUnknown?.(turnInterrupted ? deliveryError : toastMessage);
			} else {
				restorePendingSideContext();
				// 拒绝时回填原始草稿（含 token）保留 chip 形态；unknown 快照仍存展开后文本（已实际投递的内容）
				restoreRejectedPrompt(sessionId, keepDraft, rawDraft, originalImages, quoteMap, restoreAnns);
				// 宿主明确拒绝 = 消息不会进日志：撤掉乐观气泡，避免幽灵消息。
				dropPendingUserMessage(sessionId, requestId);
				setSendState({
					sessionId,
					state: { status: "error", requestId, error: deliveryError },
				});
				options.showError?.(toastMessage, 4000);
				// ACP 首启失败回收：激活从未成功（result 无 agentId，agent 侧会话未建、无任何消息）
				// 的 acp 会话是纯垃圾条目（spawn/session-new 失败都走这）——外层删会话并把回填后的
				// 草稿搬回引导页，不在历史列表留「xxx agent」空会话。prune 成功即结算：后续状态都指向已删会话。
				// !result.agentId 是必要条件：runtime 已激活、agent 侧会话已建，只是 prompt 被 agent
				// 拒收（如网关 token 失效的 -32000 Authentication required）时，会话与错误现场都必须保留。
				// 不能只靠 record.status === "draft"：catalog 的 promoteToActive 是 void 异步写，
				// 失败帧到达时渲染层 record 常仍停在 draft，判定会随竞态漂移（2026-10 用户反馈：
				// 首启失败被弹回引导页，看不到失败原因）。
				if (!staleRuntime && !result.agentId && record?.backend === "acp" && record.status === "draft") {
					const pruned = await options.pruneFailedAcpDraft?.(sessionId);
					if (pruned) {
						releaseSendLock();
						return;
					}
				}
			}
		} catch (error) {
			if (!isCurrentRequest()) return;
			// 用户主动停止（ACP "Interrupted by user"）：与 pi/DSH abort 同语义——
			// 用户消息留在时间线，草稿不回填、不弹错，发送锁立刻释放。
			if (error instanceof PromptCancelledError) {
				setSendState({ sessionId, state: { status: "idle" } });
				releaseSendLock();
				return;
			}
			restorePendingSideContext();
			setSendState({
				sessionId,
				state: {
					status: "unknown",
					requestId,
					error: error instanceof Error ? error.message : String(error),
					unknownSnapshot: {
						message,
						...(imageSnapshot ? { images: imageSnapshot } : {}),
					},
				},
			});
			options.showUnknown?.();
		} finally {
			releaseSendLock();
		}
	};

	return { send: sendSessionPrompt, resetActiveSend, getActiveSendRequestId };
}
