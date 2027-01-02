export type SendMessageBaseline = {
	ownerKey: string;
	messageId: string | undefined;
	entryId: string | undefined;
	pending: boolean;
	lastConfirmedId: string | undefined;
};

/** 最新 user 身份不依赖后端 ID 格式，也不要求它仍是数组最后一条。
 * entryId 跨投影稳定（磁盘页 `_viewer-history-X` 与运行时 `<agentId>-history-X` 同指一条），
 * pending 标出尚未被宿主确认的乐观气泡，供控制器识别「同一消息被确认或改写 id」，不误触发定位也不丢失垫片追踪。 */
export function latestUserMessage(messages: readonly { id: string; role: string; meta?: Record<string, unknown> }[]): { id: string; entryId: string | undefined; pending: boolean } | undefined {
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		if (messages[index].role === "user") {
			const entryId = messages[index].meta?.entryId;
			return {
				id: messages[index].id,
				entryId: typeof entryId === "string" && entryId ? entryId : undefined,
				pending: messages[index].meta?.pendingUserMessage === true,
			};
		}
	}
	return undefined;
}

/** 最近一条已确认（非乐观待确认）的 user 消息 id：用于区分「乐观气泡被确认换新 id」与「发送被拒回滚到旧消息」。 */
export function latestConfirmedUserMessageId(messages: readonly { id: string; role: string; meta?: Record<string, unknown> }[], pendingRequestId?: string): string | undefined {
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (message.role !== "user") continue;
		if (message.meta?.pendingUserMessage === true || (pendingRequestId && message.id === pendingRequestId)) continue;
		return message.id;
	}
	return undefined;
}

export type SendBaselineTransition =
	| { kind: "none" }
	/** 同一用户消息被重投影（同 entryId）或乐观气泡被后端确认换 id：只迁移追踪目标，不重播定位。 */
	| { kind: "rebind"; previousId: string; nextId: string }
	/** 乐观气泡被投递拒绝/回滚，或被追踪消息移出当前列表：清理残留定位与垫片。 */
	| { kind: "reset"; previousId: string };

/**
 * 判别最新 user 消息 id 变化属于「身份迁移 / 回滚清理」还是「普通新提交」。
 * - 同一持久消息换成新的投影 ID：迁移提交身份，不重复取得跟随权；
 * - 乐观气泡被确认、替换或回滚：更新或清理待处理的提交。
 */
export function resolveSendBaselineTransition(input: { baseline: SendMessageBaseline; nextMessageId: string | undefined; nextEntryId: string | undefined; nextPending: boolean; baselineStillInMessages: boolean }): SendBaselineTransition {
	const { baseline, nextMessageId, nextEntryId, nextPending, baselineStillInMessages } = input;
	if (!baseline.messageId) return { kind: "none" };
	const changed = Boolean(nextMessageId) && baseline.messageId !== nextMessageId;
	if (changed && nextMessageId && baseline.entryId !== undefined && nextEntryId !== undefined && baseline.entryId === nextEntryId) {
		return { kind: "rebind", previousId: baseline.messageId, nextId: nextMessageId };
	}
	if (baseline.pending && !baselineStillInMessages) {
		if (baseline.pending && nextMessageId && !nextPending && nextMessageId !== baseline.lastConfirmedId) {
			return { kind: "rebind", previousId: baseline.messageId, nextId: nextMessageId };
		}
		return { kind: "reset", previousId: baseline.messageId };
	}
	return { kind: "none" };
}
